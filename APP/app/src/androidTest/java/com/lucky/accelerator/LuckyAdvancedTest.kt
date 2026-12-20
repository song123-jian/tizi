package com.lucky.accelerator

import android.content.ComponentName
import android.content.Intent
import android.net.VpnService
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
import org.json.JSONArray
import org.json.JSONObject
import org.junit.*
import org.junit.Assert.*
import org.junit.runners.MethodSorters
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class LuckyAdvancedTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val repo get() = (compose.activity.application as LuckyApp).repository
    private val device get() = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private fun await(condition: () -> Boolean) = compose.waitUntil(20_000, condition)
    private fun stop() {
        LuckyVpnService.stop(compose.activity)
        await { repo.status.value.phase == VpnPhase.DISCONNECTED }
        assertFalse(NativeBridge.call(3).getBoolean("running"))
    }
    @Before fun isolate() { stop(); repo.saveAppScope("all", emptySet()); repo.setEngine("mihomo") }
    @After fun release() { stop(); repo.saveAppScope("all", emptySet()); repo.setEngine("mihomo") }

    private fun config() = runBlocking {
        val item = repo.importUrl("本机 HTTPS 加密验收", "$BASE/config")
        repo.setActive(item.id)
        item
    }
    private fun start() {
        if (VpnService.prepare(compose.activity) != null) {
            compose.onNodeWithContentDescription("开始连接").performClick()
            device.wait(Until.findObject(By.res("android:id/button1")), 5000).click()
            device.wait(Until.findObject(By.res("com.android.permissioncontroller:id/permission_allow_button")), 1500)?.click()
        } else LuckyVpnService.start(compose.activity)
        await { repo.status.value.phase in listOf(VpnPhase.CONNECTED, VpnPhase.ERROR) }
        assertEquals(repo.status.value.message, VpnPhase.CONNECTED, repo.status.value.phase)
    }
    private fun metrics(): JSONObject {
        val c = URL("http://10.0.2.2:18080/metrics").openConnection() as HttpURLConnection
        return try { c.connectTimeout=3000; c.readTimeout=3000; JSONObject(c.inputStream.bufferedReader().use { it.readText() }) }
        finally { c.disconnect() }
    }

    @Test fun a_httpsImportAndAtomicFailures() {
        val name = "HTTPS 界面验收 ${SystemClock.uptimeMillis()}"
        val beforeCount = repo.profiles.value.size
        compose.onNodeWithText("订阅").performClick()
        compose.onNodeWithText("链接", useUnmergedTree = true).performClick()
        compose.onNode(hasSetTextAction() and hasText("订阅名称")).performTextInput(name)
        compose.onNode(hasSetTextAction() and hasText("HTTPS 订阅地址")).performTextInput("$BASE/config")
        compose.onNodeWithText("校验并导入").performClick()
        await { repo.profiles.value.any { it.name == name } }
        assertEquals(beforeCount + 1, repo.profiles.value.size)
        compose.waitUntil(5000) {
            compose.onAllNodesWithText("订阅名称").fetchSemanticsNodes().isEmpty()
        }
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(name))
        compose.onNodeWithText(name).assertIsDisplayed()
        compose.onAllNodesWithText("HTTPS 订阅 · 地址已隐藏").onLast().performScrollTo().assertIsDisplayed()
        val item = repo.profiles.value.single { it.name == name }
        assertTrue(item.usage.contains("total=1073741824"))
        repo.setActive(item.id)
        for (endpoint in listOf("invalid", "fail", "downgrade")) {
            val failure = runCatching { runBlocking { repo.importUrl(item.name, "$BASE/$endpoint", item.id) } }
            assertTrue("Expected rejection for $endpoint", failure.isFailure)
            assertEquals(item, repo.active)
        }
        assertTrue(runCatching { runBlocking { repo.importUrl("HTTP", "http://10.0.2.2:18080/config") } }.isFailure)
        assertEquals(item, AppRepository(compose.activity).active)
    }

    @Test fun b_hysteria2ModesAndLiveSwitch() {
        config()
        start()
        val baseline = metrics()
        assertNetwork(probe())
        assertTrue(metrics().getLong("tcp") > baseline.getLong("tcp"))
        assertTrue(metrics().getLong("udp") > baseline.getLong("udp"))
        val clients = NativeBridge.call(3).getLong("luckyClientsCreated")
        compose.onNodeWithText("设置").performClick()
        compose.onNodeWithText("核心管理").performScrollTo().performClick()
        compose.onNodeWithText("LuckyCore 兼容模式", useUnmergedTree = true).performClick()
        await { repo.status.value.phase == VpnPhase.CONNECTED && NativeBridge.call(3).getString("engine") == "luckycore" }
        assertTrue(NativeBridge.call(3).getLong("luckyClientsCreated") > clients)
        assertEquals("luckycore", AppRepository(compose.activity).string("engine"))
        assertNetwork(probe())
        compose.onNodeWithText("Mihomo 兼容宿主", useUnmergedTree = true).performClick()
        await { repo.status.value.phase == VpnPhase.CONNECTED && NativeBridge.call(3).getString("engine") == "mihomo" }
        assertNetwork(probe())
    }

    @Test fun c_includeAndExcludeActualUidTraffic() {
        config()
        for (mode in listOf("include", "exclude")) {
            repo.saveAppScope(mode, setOf("com.lucky.probe"))
            start()
            val before = metrics()
            assertNetwork(probe(if (mode == "exclude") "example.com" else "lucky-fixture.test"))
            val after = metrics()
            if (mode == "include") {
                assertTrue(after.getLong("tcp") > before.getLong("tcp"))
                assertTrue(after.getLong("udp") > before.getLong("udp"))
            } else {
                assertEquals(before.getLong("tcp"), after.getLong("tcp"))
                assertEquals(before.getLong("udp"), after.getLong("udp"))
            }
            stop()
        }
    }

    @Test fun d_nodesSearchFavoriteDelayAndRecommend() {
        config()
        repo.setString("testUrl", "http://10.0.2.2:18080/generate_204")
        compose.onNodeWithContentDescription("选择节点").performScrollTo().performClick()
        try { await { compose.onAllNodesWithText("本机加密验收").fetchSemanticsNodes().isNotEmpty() } }
        catch (failure: Throwable) {
            File(compose.activity.filesDir, "nodes-semantics.txt").writeText(compose.onRoot().printToString(), Charsets.UTF_8)
            throw failure
        }
        compose.onNode(hasSetTextAction()).performTextInput("不存在的长中文线路名称")
        compose.onNodeWithText("没有匹配的节点").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).performTextClearance()
        if ("本机加密验收" in repo.favorites.value) repo.toggleFavorite("本机加密验收")
        compose.onNodeWithContentDescription("收藏本机加密验收").performClick()
        assertTrue("本机加密验收" in AppRepository(compose.activity).favorites.value)
        compose.onNodeWithText("收藏", useUnmergedTree = true).performClick()
        compose.onNodeWithText("本机加密验收").assertIsDisplayed()
        compose.onNodeWithText("测试延迟", useUnmergedTree = true).performClick()
        await { repo.delays.value["本机加密验收"] != null }
        assertTrue(repo.delays.value.toString(), repo.delays.value.getValue("本机加密验收") >= 0)
        compose.onNodeWithText("智能推荐", useUnmergedTree = true).performClick()
        await { repo.selection.value == "本机加密验收" }
        runBlocking {
            repo.setScenario("游戏")
            repo.chooseNode("本机加密验收")
            repo.setScenario("日常")
            repo.setScenario("游戏")
        }
        assertEquals("本机加密验收", AppRepository(compose.activity).selection.value)
        repo.setString("testUrl", "https://www.gstatic.com/generate_204")
    }

    @Test fun e_interleavedControlledPerformanceSamples() {
        config()
        val samples = JSONArray()
        for ((round, mode) in listOf("mihomo", "luckycore", "luckycore", "mihomo", "mihomo", "luckycore").withIndex()) {
            repo.setEngine(mode)
            val began = SystemClock.elapsedRealtime()
            start()
            val connectedMs = SystemClock.elapsedRealtime() - began
            assertNetwork(probe()) // Warm the transport using the identical payload.
            val result = probe()
            assertNetwork(result)
            val sample = JSONObject().put("round", round + 1).put("mode", mode).put("connectMs", connectedMs)
                .put("tcpMs", result.getLong("tcpMs")).put("udpMs", result.getLong("udpMs"))
                .put("dnsMs", result.getLong("dnsMs")).put("elapsedMs", result.getLong("elapsedMs"))
                .put("payloadBytes", 1048576).put("nativeHeapBytes", Debug.getNativeHeapAllocatedSize())
            samples.put(sample)
            println("LUCKY_SAMPLE $sample")
            stop()
        }
        File(compose.activity.filesDir, "performance-samples.json").writeText(samples.toString(2), Charsets.UTF_8)
    }

    private fun assertNetwork(result: Bundle) {
        for (name in listOf("tcp", "udp", "dns")) assertTrue("$name ${result.getString(name)}", result.getString(name)?.startsWith("OK") == true)
        println("LUCKY_HY2 $result")
    }
    private fun probe(dnsName: String = "lucky-fixture.test"): Bundle {
        val latch = CountDownLatch(1)
        var output = Bundle()
        val local = object : ResultReceiver(Handler(Looper.getMainLooper())) {
            override fun onReceiveResult(resultCode: Int, resultData: Bundle?) { output = resultData ?: Bundle(); latch.countDown() }
        }
        val parcel = Parcel.obtain()
        val remote = try { local.writeToParcel(parcel, 0); parcel.setDataPosition(0); ResultReceiver.CREATOR.createFromParcel(parcel) }
        finally { parcel.recycle() }
        compose.activity.startActivity(Intent().setComponent(ComponentName("com.lucky.probe", "com.lucky.probe.ProbeActivity"))
            .putExtra("receiver", remote).putExtra("dnsName", dnsName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        assertTrue("Probe timeout", latch.await(25, TimeUnit.SECONDS))
        await { compose.activity.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED) }
        return output
    }
    companion object { private const val BASE = "https://10.0.2.2:18443" }
}
