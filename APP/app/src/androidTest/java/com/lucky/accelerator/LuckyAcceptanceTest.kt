package com.lucky.accelerator

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.os.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import com.lucky.accelerator.core.NativeBridge
import com.lucky.accelerator.data.*
import com.lucky.accelerator.vpn.LuckyVpnService
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.*
import org.junit.Assert.*
import org.junit.runners.MethodSorters
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class LuckyAcceptanceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val repo get() = (compose.activity.application as LuckyApp).repository
    private val device get() = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private fun await(condition: () -> Boolean) = compose.waitUntil(15_000, condition)

    @Before fun isolateConnection() {
        LuckyVpnService.stop(compose.activity)
        await { repo.status.value.phase == VpnPhase.DISCONNECTED }
    }

    @After fun releaseConnection() {
        LuckyVpnService.stop(compose.activity)
        await { repo.status.value.phase == VpnPhase.DISCONNECTED }
        assertFalse("Native core must stop after each test", NativeBridge.call(3).getBoolean("running"))
    }

    @Test fun a_importThroughActualForm() {
        val name = "受控验收配置 ${SystemClock.uptimeMillis()}"
        val count = repo.profiles.value.size
        compose.onNodeWithText("订阅").performClick()
        compose.onNodeWithContentDescription("添加订阅").performClick()
        compose.onNodeWithText("配置文本").performClick()
        compose.onNode(hasSetTextAction() and hasText("订阅名称")).performTextInput(name)
        compose.onNode(hasSetTextAction() and hasText("Mihomo / Clash YAML")).performTextInput(CONFIG)
        compose.onNodeWithText("校验并导入").performClick()
        await { repo.profiles.value.any { it.name == name } }
        await { compose.onAllNodesWithText("校验并导入").fetchSemanticsNodes().isEmpty() }
        assertEquals(count + 1, repo.profiles.value.size)
        compose.onNodeWithText("校验并导入").assertDoesNotExist()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(name))
        compose.onNodeWithText(name).assertIsDisplayed()
        repo.setActive(repo.profiles.value.single { it.name == name }.id)
        val before = repo.active!!
        assertTrue(runCatching { runBlocking { repo.importText("无效配置", "[broken", existingId = before.id) } }.isFailure)
        assertEquals(before, repo.active)
    }

    @Test fun b_scenariosAndScopePersist() = runBlocking {
        NativeBridge.call(8, JSONObject().put("config", repo.active!!.config).put("home", repo.coreHome))
        repo.setScenario("日常")
        repo.chooseNode("实测直连A")
        repo.setScenario("影音")
        repo.chooseNode("实测直连B")
        repo.setScenario("日常")
        assertEquals("实测直连A", repo.selection.value)
        assertTrue(runCatching { repo.saveAppScope("include", emptySet()) }.isFailure)
        assertTrue(runCatching { repo.saveAppScope("include", setOf(compose.activity.packageName)) }.isFailure)
        repo.saveAppScope("include", setOf("com.lucky.probe"))
        val reopened = AppRepository(compose.activity)
        assertEquals("include", reopened.appMode.value)
        assertEquals(setOf("com.lucky.probe"), reopened.appPackages.value)
        assertEquals("实测直连A", reopened.selection.value)
        repo.saveAppScope("all", emptySet())
    }

    @Test fun c_themeAndNavigation() {
        compose.onNodeWithText("设置").performClick()
        compose.onNodeWithText("外观与显示").performClick()
        compose.onNodeWithText("深色", useUnmergedTree = true).performClick()
        assertEquals("dark", AppRepository(compose.activity).theme.value)
        compose.onNodeWithContentDescription("返回").performClick()
        compose.onNodeWithText("流量").performClick()
        compose.onNodeWithText("查看连接诊断").performScrollTo().performClick()
        compose.onNodeWithText("导出脱敏诊断").assertIsDisplayed()
        device.pressBack()
        compose.onAllNodesWithText("流量").assertCountEquals(2)
        repo.setTheme("light")
    }

    @Test fun d_permissionAndVpnTraffic() {
        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(
            "appops set ${compose.activity.packageName} ACTIVATE_VPN deny").close()
        compose.onNodeWithContentDescription("开始连接").performClick()
        val cancel = device.wait(Until.findObject(By.res("android:id/button2")), 5000)
        assertNotNull("Expected system VPN permission", cancel)
        cancel.click()
        await { repo.status.value.message == "VPN 授权已取消" }
        assertEquals(VpnPhase.DISCONNECTED, repo.status.value.phase)
        compose.onNodeWithContentDescription("开始连接").performClick()
        device.wait(Until.findObject(By.res("android:id/button1")), 5000).click()
        val notification = device.wait(Until.findObject(By.res("com.android.permissioncontroller:id/permission_allow_button")), 2000)
        notification?.click()
        await { repo.status.value.phase in listOf(VpnPhase.CONNECTED, VpnPhase.ERROR) }
        assertEquals(repo.status.value.message, VpnPhase.CONNECTED, repo.status.value.phase)
        val result = probe()
        for (key in listOf("tcp", "udp", "dns")) assertTrue("$key ${result.getString(key)}", result.getString(key)?.startsWith("OK") == true)
        await { repo.traffic.value.downloadTotal >= 1024 * 1024 }
        assertTrue(repo.traffic.value.uploadTotal > 0)
        println("LUCKY_NETWORK ${result} traffic=${repo.traffic.value}")
        compose.onNodeWithContentDescription("断开连接").performClick()
        await { repo.status.value.phase == VpnPhase.DISCONNECTED }
        assertFalse(NativeBridge.call(3).getBoolean("running"))
    }

    @Test fun e_reconnectAndUpdateProtection() {
        repeat(3) {
            compose.onNodeWithContentDescription("开始连接").performClick()
            await { repo.status.value.phase in listOf(VpnPhase.CONNECTED, VpnPhase.ERROR) }
            assertEquals(repo.status.value.message, VpnPhase.CONNECTED, repo.status.value.phase)
            assertTrue(runCatching { repo.setActive(repo.activeId.value) }.isFailure)
            assertTrue("TCP reconnect ${it}", probe().getString("tcp")?.startsWith("OK") == true)
            compose.onNodeWithContentDescription("断开连接").performClick()
            await { repo.status.value.phase == VpnPhase.DISCONNECTED }
        }
    }

    private fun probe(): Bundle {
        val latch = CountDownLatch(1)
        var output = Bundle()
        val receiver = object : ResultReceiver(Handler(Looper.getMainLooper())) {
            override fun onReceiveResult(resultCode: Int, resultData: Bundle?) {
                output = resultData ?: Bundle()
                latch.countDown()
            }
        }
        // Send the framework parcelable class across UIDs, keeping the local Binder callback.
        val parcel = Parcel.obtain()
        val remoteReceiver = try {
            receiver.writeToParcel(parcel, 0)
            parcel.setDataPosition(0)
            ResultReceiver.CREATOR.createFromParcel(parcel)
        } finally { parcel.recycle() }
        compose.activity.startActivity(Intent().setComponent(ComponentName("com.lucky.probe", "com.lucky.probe.ProbeActivity"))
            .putExtra("receiver", remoteReceiver).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        assertTrue("Probe result timeout", latch.await(25, TimeUnit.SECONDS))
        await { compose.activity.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED) }
        return output
    }

    companion object {
        val CONFIG = """
            proxies:
              - {name: 实测直连A, type: direct, udp: true}
              - {name: 实测直连B, type: direct, udp: true}
            proxy-groups:
              - name: 手动选择
                type: select
                proxies: [实测直连A, 实测直连B]
            rules: ["MATCH,手动选择"]
        """.trimIndent()
    }
}
