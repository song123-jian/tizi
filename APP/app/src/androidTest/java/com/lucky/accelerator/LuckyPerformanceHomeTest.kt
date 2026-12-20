package com.lucky.accelerator

import android.net.VpnService
import android.os.Debug
import android.os.SystemClock
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import androidx.core.view.WindowCompat
import com.lucky.accelerator.core.NativeBridge
import com.lucky.accelerator.data.*
import com.lucky.accelerator.ui.speedTestIntent
import com.lucky.accelerator.vpn.LuckyVpnService
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import org.junit.*
import org.junit.Assert.*
import java.io.File
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class LuckyPerformanceHomeTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val repo get() = (compose.activity.application as LuckyApp).repository
    private val device get() = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private fun await(condition: () -> Boolean) = compose.waitUntil(20_000, condition)
    private fun stop() { LuckyVpnService.stop(compose.activity); await { repo.status.value.phase == VpnPhase.DISCONNECTED } }
    @Before fun isolate() { stop(); repo.saveAppScope("all", emptySet()); runBlocking { repo.setRoutingMode("rule") } }
    @After fun release() { stop(); runBlocking { repo.setRoutingMode("rule") }; repo.setString("testUrl", "https://www.gstatic.com/generate_204") }

    private fun direct(name: String = "并发隔离") = runBlocking {
        repo.importText(name, DIRECT).also {
            repo.setActive(it.id)
            NativeBridge.call(8, JSONObject().put("config", it.config).put("home", repo.coreHome).put("mode", repo.routingMode.value))
        }
    }

    @Test fun a_cancelDownloadKeepsInputAndExistingProfiles() {
        val before = repo.profiles.value.toList()
        val name = "取消导入 ${SystemClock.uptimeMillis()}"
        compose.onNodeWithText("订阅").performClick()
        compose.onNodeWithText("链接", useUnmergedTree = true).performClick()
        compose.onNode(hasSetTextAction() and hasText("订阅名称")).performTextInput(name)
        compose.onNode(hasSetTextAction() and hasText("HTTPS 订阅地址")).performTextInput("$BASE/slow-config")
        compose.onNodeWithText("校验并导入").performClick()
        await { compose.onAllNodesWithText("取消导入").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(name).assertIsNotEnabled()
        val began = SystemClock.elapsedRealtime()
        compose.onNodeWithText("取消导入").performClick()
        await { compose.onAllNodesWithText("已取消导入，原配置和输入已保留").fetchSemanticsNodes().isNotEmpty() }
        val elapsed = SystemClock.elapsedRealtime() - began
        assertTrue("Cancel latency $elapsed", elapsed < 4000)
        compose.onNode(hasSetTextAction() and hasText(name)).assertIsEnabled()
        assertEquals(before, repo.profiles.value)
        assertEquals(before, AppRepository(compose.activity).profiles.value)
        println("IMPORT_CANCEL_MS $elapsed")
    }

    @Test fun b_totalDeadlineIncludesTrickleAndRedirects() = runBlocking {
        val downloader = SubscriptionDownload("Lucky-controlled-test")
        var began = SystemClock.elapsedRealtime()
        try { downloader.fetch("$BASE/trickle"); fail("Trickle exceeded total deadline") }
        catch (_: SocketTimeoutException) { }
        val trickleMs = SystemClock.elapsedRealtime() - began
        assertTrue("Total deadline $trickleMs", trickleMs in 29_000..34_000)
        began = SystemClock.elapsedRealtime()
        try { SubscriptionDownload("Lucky-controlled-test", totalTimeoutMs = 1100).fetch("$BASE/redirect-slow"); fail("Redirect deadline reset") }
        catch (_: SocketTimeoutException) { }
        val redirectMs = SystemClock.elapsedRealtime() - began
        assertTrue("Redirect deadline $redirectMs", redirectMs in 1000..3000)
        println("IMPORT_DEADLINES trickleMs=$trickleMs redirectMs=$redirectMs")
    }

    @Test fun c_cancelledValidationCannotSaveLate() = runBlocking {
        val before = repo.profiles.value.toList()
        val entered = CountDownLatch(1)
        val resume = CountDownLatch(1)
        val local = AppRepository(compose.activity) { text, home ->
            val checked = NativeBridge.call(0, JSONObject().put("config", text).put("home", home))
            entered.countDown()
            check(resume.await(5, TimeUnit.SECONDS))
            checked
        }
        val session = ImportSession()
        val job = launch(Dispatchers.IO) { local.importText("取消后不得写入", DIRECT, session = session) }
        try {
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            assertTrue(session.cancel())
            job.cancel()
        } finally { resume.countDown() }
        job.join()
        assertTrue(job.isCancelled)
        assertEquals(before, AppRepository(compose.activity).profiles.value)
    }

    @Test fun d_sameNativeInputsCompareSerialAndFourWorkers() = runBlocking {
        val item = direct()
        val names = (1..8).map { "受控节点$it" }
        val url = "http://10.0.2.2:18080/slow_204"
        repo.setString("testUrl", url)
        val samples = JSONArray()
        val times = mutableMapOf<Int, MutableList<Long>>()
        for (workers in listOf(1, 4, 4, 1, 1, 4)) {
            val begin = SystemClock.elapsedRealtime()
            val results = mutableMapOf<String, Int>()
            if (workers == 1) names.forEach { name -> results[name] = NativeBridge.call(6, JSONObject().put("name", name).put("url", url)).getInt("delay") }
            else {
                repo.testDelays(item, names) { }
                results.putAll(repo.delays.value.filterKeys { it in names })
            }
            val ms = SystemClock.elapsedRealtime() - begin
            assertEquals(8, results.size)
            assertTrue(results.toString(), results.values.all { it >= 0 })
            times.getOrPut(workers) { mutableListOf() }.add(ms)
            val c = URL("http://10.0.2.2:18080/metrics").openConnection() as HttpURLConnection
            val metrics = try { JSONObject(c.inputStream.bufferedReader().use { it.readText() }) } finally { c.disconnect() }
            assertTrue(metrics.toString(), metrics.getLong("delayMaximum") <= 4)
            samples.put(JSONObject().put("workers", workers).put("elapsedMs", ms).put("count", results.size).put("failures", results.values.count { it < 0 })
                .put("nativeHeapBytes", Debug.getNativeHeapAllocatedSize()).put("threadCount", File("/proc/self/task").list()?.size ?: -1).put("fixture", metrics))
        }
        File(compose.activity.filesDir, "delay-performance-0.1.2.json").writeText(samples.toString(2))
        println("NATIVE_DELAY_SAMPLES $samples")
        assertTrue(times.toString(), times.getValue(4).average() < times.getValue(1).average() * 0.7)
    }

    @Test fun e_oldResultsAndCancelledQueueAreIsolated() = runBlocking {
        val item = direct("旧订阅测试")
        repo.setString("testUrl", "http://10.0.2.2:18080/slow_204")
        val job = launch { repo.testDelays(item, (1..8).map { "受控节点$it" }) { } }
        delay(100)
        val next = repo.importText("新订阅测试", DIRECT)
        repo.setActive(next.id)
        job.join()
        assertTrue(repo.delays.value.isEmpty())
        assertEquals(next.id, repo.activeId.value)
        val began = SystemClock.elapsedRealtime()
        val cancelled = launch { repo.testDelays(next, (1..8).map { "受控节点$it" }) { } }
        delay(100)
        cancelled.cancelAndJoin()
        assertTrue(SystemClock.elapsedRealtime() - began < 6000)
        assertTrue(repo.delays.value.isEmpty())
    }

    @Test fun f_homeModesPersistAndApplyOnVpnStart() {
        direct("当前订阅长中文名称用于窄屏换行验证与内容完整性")
        compose.onNodeWithText("系统代理", useUnmergedTree = true).performClick()
        compose.onNodeWithText("Android 连接方式").assertIsDisplayed()
        compose.onNodeWithText("知道了").performClick()
        for ((label, value) in listOf("全局" to "global", "直连" to "direct", "规则" to "rule")) {
            compose.onNodeWithText(label).performClick()
            await { repo.routingMode.value == value }
            assertEquals(value, NativeBridge.call(3).getString("mode"))
            assertEquals(value, AppRepository(compose.activity).routingMode.value)
        }
        runBlocking { repo.setRoutingMode("direct") }
        compose.onNodeWithContentDescription("开始连接").performScrollTo().performClick()
        if (VpnService.prepare(compose.activity) != null) device.wait(Until.findObject(By.res("android:id/button1")), 5000)?.click()
        device.wait(Until.findObject(By.res("com.android.permissioncontroller:id/permission_allow_button")), 1000)?.click()
        await { repo.status.value.phase in listOf(VpnPhase.CONNECTED, VpnPhase.ERROR) }
        assertEquals(repo.status.value.message, VpnPhase.CONNECTED, repo.status.value.phase)
        assertEquals("direct", NativeBridge.call(3).getString("mode"))
        compose.onNodeWithText("全局").performClick()
        await { repo.routingMode.value == "global" }
        assertEquals("global", NativeBridge.call(3).getString("mode"))
        compose.onNodeWithContentDescription("断开连接").performClick()
        await { repo.status.value.phase == VpnPhase.DISCONNECTED }
        repo.traffic.value = Traffic(up = 2048, down = 4096)
        compose.onNodeWithText("4.0 KB/s").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("2.0 KB/s").assertIsDisplayed()
        compose.activityRule.scenario.recreate()
        compose.onNodeWithText("全局").assertIsSelected()
        assertEquals("global", repo.routingMode.value)
    }

    @Test fun g_speedWebsiteButtonLaunchesCorrectBrowserIntent() {
        val intent = speedTestIntent()
        assertEquals("https://speedtest.im/", intent.dataString)
        val resolved = compose.activity.packageManager.resolveActivity(intent, 0)
        compose.onNodeWithText("开始测速").performScrollTo().performClick()
        if (resolved == null) await { compose.onAllNodesWithText("未找到浏览器，请先安装浏览器后重试").fetchSemanticsNodes().isNotEmpty() }
        else {
            assertTrue(device.wait(Until.hasObject(By.pkg(resolved.activityInfo.packageName)), 5000))
            println("SPEEDTEST_BROWSER ${resolved.activityInfo.packageName}")
            device.pressBack()
        }
    }

    @Test fun h_nodeUiCancelStopsQueuedWorkAndKeepsControlsUsable() {
        direct("节点界面取消验收")
        repo.setString("testUrl", "http://10.0.2.2:18080/slow_204?hold=1")
        compose.onNodeWithContentDescription("选择节点").performScrollTo().performClick()
        await { compose.onAllNodesWithText("受控节点1").fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasSetTextAction()).performTextInput("受控节点")
        compose.onNodeWithText("测试延迟", useUnmergedTree = true).performClick()
        compose.onNodeWithText("取消测试", useUnmergedTree = true).assertIsDisplayed()
        val began = SystemClock.elapsedRealtime()
        compose.onNodeWithText("取消测试", useUnmergedTree = true).performClick()
        await { compose.onAllNodesWithText("测试延迟").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(SystemClock.elapsedRealtime() - began < 6000)
        assertTrue(repo.delays.value.isEmpty())
        compose.onNodeWithText("测试延迟", useUnmergedTree = true).assertIsEnabled()
        compose.onNodeWithText("智能推荐", useUnmergedTree = true).assertIsEnabled()
    }

    @Test fun i_themeUpdatesSystemBarContrast() {
        compose.onNodeWithText("设置").performClick()
        compose.onNodeWithText("外观与显示").performScrollTo().performClick()
        compose.onNodeWithText("深色").performClick()
        await { !WindowCompat.getInsetsController(compose.activity.window, compose.activity.window.decorView).isAppearanceLightStatusBars }
        compose.runOnIdle {
            val bars = WindowCompat.getInsetsController(compose.activity.window, compose.activity.window.decorView)
            assertFalse(bars.isAppearanceLightStatusBars)
            assertFalse(bars.isAppearanceLightNavigationBars)
        }
        compose.onNodeWithText("浅色").performClick()
        await { WindowCompat.getInsetsController(compose.activity.window, compose.activity.window.decorView).isAppearanceLightStatusBars }
        compose.runOnIdle {
            val bars = WindowCompat.getInsetsController(compose.activity.window, compose.activity.window.decorView)
            assertTrue(bars.isAppearanceLightStatusBars)
            assertTrue(bars.isAppearanceLightNavigationBars)
        }
    }

    companion object {
        private const val BASE = "https://10.0.2.2:18443"
        val DIRECT = "proxies:\n" + (1..8).joinToString("") { "  - {name: 受控节点$it, type: direct}\n" } +
            "proxy-groups:\n  - {name: 手动选择, type: select, proxies: [" + (1..8).joinToString(",") { "受控节点$it" } + "]}\nrules: [\"MATCH,手动选择\"]\n"
    }
}
