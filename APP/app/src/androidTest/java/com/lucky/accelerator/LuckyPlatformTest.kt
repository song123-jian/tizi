package com.lucky.accelerator

import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Environment
import android.os.SystemClock
import android.provider.MediaStore
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import com.google.zxing.BarcodeFormat
import com.google.zxing.MultiFormatWriter
import com.lucky.accelerator.data.*
import com.lucky.accelerator.vpn.LuckyVpnService
import org.junit.*
import org.junit.Assert.*
import org.junit.runners.MethodSorters
import java.io.ByteArrayOutputStream
import java.io.File

@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class LuckyPlatformTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val repo get() = (compose.activity.application as LuckyApp).repository
    private val device get() = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private val owned = mutableListOf<Uri>()
    private val ownedExports = mutableListOf<String>()
    private val resolver get() = compose.activity.contentResolver
    private fun await(condition: () -> Boolean) = compose.waitUntil(20_000, condition)
    @Before fun isolate() {
        LuckyVpnService.stop(compose.activity)
        await { repo.status.value.phase == VpnPhase.DISCONNECTED }
    }
    @After fun cleanup() {
        owned.forEach { resolver.delete(it, null, null) }
        ownedExports.forEach { name -> shell("rm /sdcard/Download/$name") }
        repeat(4) {
            if (device.currentPackageName == "com.android.documentsui") { device.pressBack(); device.waitForIdle() }
        }
    }
    private fun document(name: String, type: String, data: ByteArray): Uri {
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, type)
            put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
        owned.add(uri)
        resolver.openOutputStream(uri)!!.use { it.write(data) }
        values.clear()
        values.put(MediaStore.MediaColumns.IS_PENDING, 0)
        resolver.update(uri, values, null, null)
        return uri
    }
    private fun shell(command: String): String = InstrumentationRegistry.getInstrumentation().uiAutomation
        .executeShellCommand(command).use { android.os.ParcelFileDescriptor.AutoCloseInputStream(it).bufferedReader().use { stream -> stream.readText() } }
    private fun waitForMessages() = await {
        compose.onAllNodes(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.PaneTitle, "提醒")).fetchSemanticsNodes().isEmpty()
    }
    private fun pick(name: String) {
        assertTrue("System picker must open", device.wait(Until.hasObject(By.pkg("com.android.documentsui")), 5000))
        val fileResult = By.res("android:id/title").text(name)
            .hasAncestor(By.res("com.android.documentsui:id/dir_list"))
        val imageResult = By.descContains(name)
            .hasAncestor(By.res("com.android.documentsui:id/dir_list"))
        var file = device.wait(Until.findObject(fileResult), 2000)
        if (file == null) file = device.wait(Until.findObject(imageResult), 500)
        if (file == null) {
            val search = device.findObject(By.res("com.android.documentsui:id/option_menu_search"))
            if (search == null) {
                device.dumpWindowHierarchy(File(compose.activity.filesDir, "picker-diagnostic.xml"))
                fail("System picker search unavailable")
            }
            search.click()
            device.wait(Until.findObject(By.res("com.android.documentsui:id/search_src_text")), 3000).text = name
            device.pressEnter()
            device.waitForIdle()
            file = device.wait(Until.findObject(fileResult), 5000)
            if (file == null) file = device.wait(Until.findObject(imageResult), 2000)
        }
        if (file == null) {
            File(compose.activity.filesDir, "picker-selection-failure.txt").writeText(
                "name=$name\ntop=${device.currentPackageName}\n",
                Charsets.UTF_8
            )
            device.dumpWindowHierarchy(File(compose.activity.filesDir, "picker-selection-failure.xml"))
        }
        assertNotNull("Owned document $name must appear in the document list", file)
        val bounds = file!!.visibleBounds
        assertTrue("Tap the visible document row", device.click(bounds.centerX(), bounds.centerY()))
        try {
            await { compose.activity.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED) }
        } catch (failure: Throwable) {
            File(compose.activity.filesDir, "picker-return-failure.txt").writeText("top=${device.currentPackageName}\n${failure.message}", Charsets.UTF_8)
            device.dumpWindowHierarchy(File(compose.activity.filesDir, "picker-return-failure.xml"))
            throw failure
        }
    }
    private fun saveImported(name: String) {
        compose.onNode(hasSetTextAction() and hasText("订阅名称")).performTextReplacement(name)
        val count = repo.profiles.value.size
        compose.onNodeWithText("校验并导入").performClick()
        await { repo.profiles.value.any { it.name == name } }
        await { compose.onAllNodesWithText("校验并导入").fetchSemanticsNodes().isEmpty() }
        assertEquals(count + 1, repo.profiles.value.size)
        compose.onNodeWithText("校验并导入").assertDoesNotExist()
        assertEquals(repo.profiles.value.single { it.name == name }, AppRepository(compose.activity).profiles.value.single { it.name == name })
    }
    @Test fun a_filePickerImport() {
        val name = "lucky-file-${SystemClock.uptimeMillis()}.yaml"
        document(name, "application/yaml", LuckyAcceptanceTest.CONFIG.toByteArray())
        compose.onNodeWithText("订阅").performClick()
        compose.onNodeWithText("文件", useUnmergedTree = true).performClick()
        pick(name)
        compose.onNode(hasSetTextAction() and hasText("Mihomo / Clash YAML")).assertTextContains("实测直连A", substring = true)
        saveImported("文件实际入口 ${SystemClock.uptimeMillis()}")
    }
    @Test fun b_qrImagePickerDecodeAndImport() {
        val name = "lucky-qr-${SystemClock.uptimeMillis()}.png"
        val link = "https://10.0.2.2:18443/config"
        val matrix = MultiFormatWriter().encode(link, BarcodeFormat.QR_CODE, 640, 640)
        val bitmap = Bitmap.createBitmap(640, 640, Bitmap.Config.ARGB_8888)
        for (y in 0 until 640) for (x in 0 until 640) bitmap.setPixel(x, y, if (matrix[x, y]) Color.BLACK else Color.WHITE)
        val data = ByteArrayOutputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it); it.toByteArray() }
        bitmap.recycle()
        assertEquals(link, decodeQrImage(data))
        assertTrue(runCatching { decodeQrImage(byteArrayOf(1, 2, 3)) }.isFailure)
        document(name, "image/png", data)
        compose.onNodeWithText("订阅").performClick()
        compose.onNodeWithText("扫码", useUnmergedTree = true).performClick()
        compose.onNodeWithText("选择二维码图片").performClick()
        pick(name)
        compose.onNode(hasSetTextAction() and hasText("HTTPS 订阅地址")).assertTextContains(link)
        saveImported("二维码实际解码 ${SystemClock.uptimeMillis()}")
    }
    @Test fun c_allSettingsPersistAndValidate() {
        compose.onNodeWithText("设置").performClick()
        val settings = listOf("外观与显示", "连接与启动", "订阅管理", "节点与智能选择", "场景策略", "分应用代理", "DNS 与分流", "核心管理", "流量与统计", "通知与快捷入口", "诊断与日志", "关于与许可")
        for (title in settings) {
            waitForMessages()
            println("LUCKY_SETTING $title")
            compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(title))
            compose.onNodeWithText(title).performClick()
            try { compose.onNodeWithContentDescription("返回").assertIsDisplayed() }
            catch (failure: Throwable) {
                File(compose.activity.filesDir, "settings-diagnostic.txt").writeText("$title\n${compose.onRoot().printToString()}", Charsets.UTF_8)
                device.dumpWindowHierarchy(File(compose.activity.filesDir, "settings-window.xml"))
                throw failure
            }
            when (title) {
                "外观与显示" -> {
                    for ((label, value) in listOf("深色" to "dark", "浅色" to "light", "跟随系统" to "system")) {
                        compose.onNodeWithText(label, useUnmergedTree = true).performClick()
                        assertEquals(value, AppRepository(compose.activity).theme.value)
                    }
                }
                "节点与智能选择" -> {
                    val old = repo.string("testUrl", "https://www.gstatic.com/generate_204")
                    compose.onNode(hasSetTextAction()).performTextReplacement("http://invalid.local")
                    compose.onNodeWithText("保存", useUnmergedTree = true).performClick()
                    assertEquals(old, repo.string("testUrl", "https://www.gstatic.com/generate_204"))
                    compose.onNode(hasSetTextAction()).performTextReplacement("https://example.com/")
                    compose.onNodeWithText("保存", useUnmergedTree = true).performClick()
                    assertEquals("https://example.com/", AppRepository(compose.activity).string("testUrl"))
                    repo.setString("testUrl", old)
                }
                "DNS 与分流" -> {
                    val old = repo.string("dns")
                    compose.onNode(hasSetTextAction()).performTextReplacement("999.1.1.1")
                    compose.onNodeWithText("保存并应用", useUnmergedTree = true).performClick()
                    assertEquals(old, repo.string("dns"))
                    compose.onNode(hasSetTextAction()).performTextReplacement("1.1.1.1,223.5.5.5")
                    compose.onNodeWithText("保存并应用", useUnmergedTree = true).performClick()
                    assertEquals("1.1.1.1,223.5.5.5", AppRepository(compose.activity).string("dns"))
                    repo.setString("dns", old)
                }
                "核心管理" -> {
                    compose.onNodeWithText("LuckyCore 兼容模式", useUnmergedTree = true).performScrollTo().performClick()
                    assertEquals("luckycore", AppRepository(compose.activity).string("engine"))
                    compose.onNodeWithText("Mihomo 兼容宿主", useUnmergedTree = true).performClick()
                    assertEquals("mihomo", AppRepository(compose.activity).string("engine"))
                }
                "通知与快捷入口" -> {
                    compose.onNodeWithText("系统通知设置", useUnmergedTree = true).performClick()
                    assertTrue(device.wait(Until.hasObject(By.pkg("com.android.settings")), 5000))
                    device.pressBack()
                }
                "关于与许可" -> compose.onNodeWithText("Android ${BuildConfig.VERSION_NAME} · 候选版").assertIsDisplayed()
            }
            compose.onNodeWithContentDescription("返回").performClick()
        }
        compose.activityRule.scenario.recreate()
        compose.onAllNodesWithText("设置").assertCountEquals(2)
        assertEquals("system", repo.theme.value)
    }
    @Test fun d_exportActualDocument() {
        val name = "lucky-diagnostics-${SystemClock.uptimeMillis()}.txt"
        compose.onNodeWithText("设置").performClick()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("诊断与日志"))
        compose.onNodeWithText("诊断与日志").performClick()
        compose.onNodeWithText("导出脱敏诊断", useUnmergedTree = true).performClick()
        device.wait(Until.findObject(By.text("Download")), 3000)?.click()
        val field = device.wait(Until.findObject(By.clazz("android.widget.EditText")), 5000)
        assertNotNull("System save picker must open", field)
        field.text = name
        val save = device.wait(Until.findObject(By.res("com.android.documentsui:id/button1")), 3000)
            ?: device.findObject(By.res("android:id/button1"))
        assertNotNull("System save action", save)
        save.click()
        await { compose.onAllNodesWithText("脱敏诊断已导出").fetchSemanticsNodes().isNotEmpty() }
        ownedExports.add(name)
        val text = shell("cat /sdcard/Download/$name")
        assertTrue(text.contains("好运加速器 Android ${BuildConfig.VERSION_NAME}"))
        for (secret in listOf("https://", "password:", "lucky-local-fixture-only", "10.0.2.2")) assertFalse("Export must omit $secret", text.contains(secret))
        File(compose.activity.filesDir, "diagnostics-export-verified.txt").writeText(text, Charsets.UTF_8)
    }
    @Test fun e_failedUrlImportKeepsFormAndShowsActionableMessage() {
        val name = "失败反馈 ${SystemClock.uptimeMillis()}"
        val address = "http://example.invalid/sub"
        val before = repo.profiles.value.toList()
        compose.onNodeWithText("订阅").performClick()
        compose.onNodeWithText("链接", useUnmergedTree = true).performClick()
        compose.onNode(hasSetTextAction() and hasText("订阅名称")).performTextInput(name)
        compose.onNode(hasSetTextAction() and hasText("HTTPS 订阅地址")).performTextInput(address)
        compose.onNodeWithText("校验并导入").performClick()
        await { compose.onAllNodesWithText("订阅地址需要使用 HTTPS").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(before, repo.profiles.value)
        compose.onNode(hasSetTextAction() and hasText(name)).assertExists()
        compose.onNode(hasSetTextAction() and hasText(address)).assertExists()
        compose.onNodeWithText("校验并导入").assertIsDisplayed()
    }
}
