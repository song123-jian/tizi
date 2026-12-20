package com.lucky.accelerator

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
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
import kotlinx.coroutines.*
import org.json.JSONObject
import org.junit.*
import org.junit.Assert.*
import org.junit.runners.MethodSorters
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class LuckyLifecycleTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val repo get() = (compose.activity.application as LuckyApp).repository
    private val device get() = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private fun await(condition: () -> Boolean) = compose.waitUntil(30_000, condition)
    private fun shell(command: String): String = InstrumentationRegistry.getInstrumentation().uiAutomation
        .executeShellCommand(command).use { ParcelFileDescriptor.AutoCloseInputStream(it).bufferedReader().use { stream -> stream.readText() } }
    private fun stop() {
        LuckyVpnService.stop(compose.activity)
        await { repo.status.value.phase == VpnPhase.DISCONNECTED }
        assertFalse(NativeBridge.call(3).getBoolean("running"))
    }
    private fun start() {
        if (VpnService.prepare(compose.activity) != null) {
            compose.onNodeWithContentDescription("开始连接").performClick()
            device.wait(Until.findObject(By.res("android:id/button1")), 5000).click()
            device.wait(Until.findObject(By.res("com.android.permissioncontroller:id/permission_allow_button")), 1000)?.click()
        } else LuckyVpnService.start(compose.activity)
        await { repo.status.value.phase in listOf(VpnPhase.CONNECTED, VpnPhase.ERROR) }
        assertEquals(repo.status.value.message, VpnPhase.CONNECTED, repo.status.value.phase)
    }
    @Before fun isolate() {
        stop()
        repo.saveAppScope("all", emptySet())
        repo.setEngine("mihomo")
        val item = runBlocking { repo.importText("生命周期隔离 ${SystemClock.uptimeMillis()}", LuckyAcceptanceTest.CONFIG) }
        repo.setActive(item.id)
    }
    @After fun release() { stop() }
    @Test fun a_activeUpdateCannotCommitAcrossConnectionStart() = runBlocking {
        val ready = CountDownLatch(1)
        val resume = CountDownLatch(1)
        val block = AtomicBoolean(false)
        val local = AppRepository(compose.activity) { text, home ->
            val checked = NativeBridge.call(0, JSONObject().put("config", text).put("home", home))
            if (block.get()) { ready.countDown(); check(resume.await(10, TimeUnit.SECONDS)) }
            checked
        }
        val before = local.active!!
        block.set(true)
        val update = async(Dispatchers.IO) { runCatching { local.importText("并发覆盖不应保存", before.config, existingId = before.id) } }
        try {
            assertTrue(ready.await(5, TimeUnit.SECONDS))
            assertEquals(before, local.markConnecting())
        } finally { resume.countDown() }
        assertTrue("Late update must be rejected", update.await().isFailure)
        assertEquals(before, AppRepository(compose.activity).active)
        local.status.value = VpnStatus()
        block.set(false)
        val updated = local.importText("先完成更新", before.config, existingId = before.id)
        assertEquals(updated, local.markConnecting())
        assertEquals(updated, AppRepository(compose.activity).active)
        local.status.value = VpnStatus()
        repo.setActive(before.id)
    }
    @Test fun b_repeatedCommandsReleaseDescriptors() {
        start(); stop()
        val observations = org.json.JSONArray()
        val activeObservations = org.json.JSONArray()
        repeat(8) {
            repeat(3) { LuckyVpnService.start(compose.activity) }
            await { repo.status.value.phase in listOf(VpnPhase.CONNECTED, VpnPhase.ERROR) }
            assertEquals(repo.status.value.message, VpnPhase.CONNECTED, repo.status.value.phase)
            activeObservations.put(fdSnapshot())
            repeat(2) { LuckyVpnService.restart(compose.activity) }
            await { repo.status.value.phase == VpnPhase.CONNECTED }
            repeat(3) { LuckyVpnService.stop(compose.activity) }
            await { repo.status.value.phase == VpnPhase.DISCONNECTED }
            SystemClock.sleep(250)
            observations.put(fdSnapshot())
            assertFalse(NativeBridge.call(3).getBoolean("running"))
        }
        File(compose.activity.filesDir, "lifecycle-fd.json").writeText(JSONObject()
            .put("active", activeObservations).put("disconnected", observations).toString(2), Charsets.UTF_8)
        val counts = (0 until observations.length()).map { observations.getJSONObject(it).getInt("total") }
        assertTrue("Descriptors should settle after two warm-up cycles $counts", counts.drop(2).max() - counts.drop(2).min() <= 1)
    }
    @Test fun c_backgroundAndNotificationStop() {
        start()
        device.pressHome()
        SystemClock.sleep(15_000)
        assertEquals(VpnPhase.CONNECTED, repo.status.value.phase)
        assertTrue(NativeBridge.call(3).getBoolean("running"))
        val notification = compose.activity.getSystemService(NotificationManager::class.java).activeNotifications.single { it.id == 7 }
        assertEquals("断开", notification.notification.actions.single().title.toString())
        notification.notification.actions.single().actionIntent.send()
        await { repo.status.value.phase == VpnPhase.DISCONNECTED }
        await { compose.activity.getSystemService(NotificationManager::class.java).activeNotifications.none { it.id == 7 } }
        assertFalse(NativeBridge.call(3).getBoolean("running"))
        compose.activity.startActivity(Intent(compose.activity, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    @Test fun d_networkLossAndRecovery() {
        val cm = compose.activity.getSystemService(ConnectivityManager::class.java)
        fun wifiAvailable() = cm.allNetworks.any { cm.getNetworkCapabilities(it)?.let { caps ->
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
        } == true }
        assertTrue("Expected simulator Wi-Fi baseline", wifiAvailable())
        start()
        try {
            // Independent watchdog survives a temporary loss of the host ADB transport.
            shell("nohup sh -c 'sleep 12; svc wifi enable' >/data/local/tmp/lucky-wifi-restore.log 2>&1 </dev/null & echo scheduled")
            shell("svc wifi disable")
            await { !wifiAvailable() }
            await { repo.events.value.any { it.contains("底层网络断开") } }
            assertEquals(VpnPhase.CONNECTED, repo.status.value.phase)
        } finally { shell("svc wifi enable") }
        await { wifiAvailable() }
        await { repo.status.value.message == "VPN 已建立" }
        val result = probe()
        for (key in listOf("tcp", "udp", "dns")) assertTrue("$key ${result.getString(key)}", result.getString(key)?.startsWith("OK") == true)
    }
    @Test fun e_systemRevocationStopsNativeCore() {
        start()
        shell("am start -a android.net.vpn.SETTINGS")
        val details = device.wait(Until.findObject(By.res("com.android.settings:id/settings_button")), 5000)
        val opened = if (details != null) { details.click(); true } else device.click(924, 732)
        assertTrue("Tap the observed VPN row details control", opened)
        device.waitForIdle()
        device.dumpWindowHierarchy(File(compose.activity.filesDir, "revoke-vpn-window.xml"))
        val forget = device.wait(Until.findObject(By.text("忘记 VPN")), 3000)
            ?: device.findObject(By.text("删除 VPN"))
            ?: device.findObject(By.text("取消保存 VPN"))
        assertNotNull("System VPN details must offer forget", forget)
        forget.click()
        val confirmRevoke = device.wait(Until.findObject(By.res("android:id/button2")), 3000)
        assertNotNull("System confirmation must show the revoke action", confirmRevoke)
        assertEquals("取消保存", confirmRevoke!!.text)
        val revokeBounds = confirmRevoke.visibleBounds
        assertTrue("Tap the visible system revoke action", device.click(revokeBounds.centerX(), revokeBounds.centerY()))
        assertTrue("System confirmation must close", device.wait(Until.gone(By.res("android:id/button2")), 3000) == true)
        assertTrue("System VPN list must become empty", device.wait(Until.hasObject(By.text("尚未添加任何 VPN")), 3000) == true)
        await { repo.status.value.phase == VpnPhase.DISCONNECTED }
        assertTrue(repo.events.value.any { it.contains("撤销 VPN 授权") })
        assertFalse(NativeBridge.call(3).getBoolean("running"))
        assertNotNull(VpnService.prepare(compose.activity))
        device.pressBack()
    }
    private fun fdSnapshot(): JSONObject {
        val fds = File("/proc/self/fd").listFiles()!!.associate { file ->
            file.name to runCatching { android.system.Os.readlink(file.absolutePath) }.getOrDefault("<closed>")
        }
        val counts = fds.values.groupingBy { it }.eachCount()
        val entries = JSONObject()
        fds.forEach { (number, target) -> entries.put(number, target) }
        return JSONObject().put("pid", android.os.Process.myPid()).put("total", fds.size)
            .put("targets", JSONObject(counts)).put("fds", entries)
    }
    private fun probe(): Bundle {
        val latch = CountDownLatch(1)
        var output = Bundle()
        val receiver = object : ResultReceiver(Handler(Looper.getMainLooper())) {
            override fun onReceiveResult(resultCode: Int, resultData: Bundle?) { output = resultData ?: Bundle(); latch.countDown() }
        }
        val parcel = Parcel.obtain()
        val remote = try { receiver.writeToParcel(parcel, 0); parcel.setDataPosition(0); ResultReceiver.CREATOR.createFromParcel(parcel) }
        finally { parcel.recycle() }
        compose.activity.startActivity(Intent().setComponent(ComponentName("com.lucky.probe", "com.lucky.probe.ProbeActivity"))
            .putExtra("receiver", remote).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        assertTrue(latch.await(25, TimeUnit.SECONDS))
        await { compose.activity.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED) }
        return output
    }
}
