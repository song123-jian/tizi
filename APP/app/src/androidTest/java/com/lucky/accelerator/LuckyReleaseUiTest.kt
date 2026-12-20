package com.lucky.accelerator

import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Parcel
import android.os.ResultReceiver
import android.os.SystemClock
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.FixMethodOrder
import org.junit.runners.MethodSorters
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Requires the owned ReleaseUpgrade012 fixture imported through the previous release UI. */
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class LuckyReleaseUiTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val device get() = UiDevice.getInstance(instrumentation)
    private val context get() = instrumentation.targetContext
    private val pkg = "com.lucky.accelerator"
    private val ownedProfile = "ReleaseUpgrade012"

    private fun text(value: String): UiObject2 =
        device.wait(Until.findObject(By.text(value)), 7000) ?: error("Missing release control $value")

    private fun home() {
        context.startActivity(Intent().setComponent(ComponentName(pkg, "$pkg.MainActivity")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        device.waitForIdle()
        assertTrue("Release is visible", device.wait(Until.hasObject(By.pkg(pkg)), 5000))
        clickControl("首页")
        assertTrue("Home tab is selected", device.wait(Until.hasObject(By.selected(true).hasDescendant(By.text("首页"))), 5000))
        device.waitForIdle()
        repeat(7) {
            if (device.findObject(By.text("系统代理")) != null) {
                SystemClock.sleep(350)
                return
            }
            device.swipe(device.displayWidth / 2, device.displayHeight / 3,
                device.displayWidth / 2, device.displayHeight * 4 / 5, 35)
            device.waitForIdle()
        }
        hierarchy("home-navigation-failure")
        error("Release home header is unavailable after scrolling to the top")
    }

    private fun hierarchy(name: String) = device.dumpWindowHierarchy(File(context.filesDir, "release-012-$name.xml"))

    private fun clickControl(value: String) {
        var target = text(value)
        while (!target.isClickable && target.parent != null) target = target.parent
        assertTrue("Enabled clickable control $value", target.isClickable && target.isEnabled)
        target.click()
        device.waitForIdle()
        SystemClock.sleep(350)
    }

    private fun probe(): Bundle {
        val done = CountDownLatch(1)
        var output = Bundle()
        val local = object : ResultReceiver(Handler(Looper.getMainLooper())) {
            override fun onReceiveResult(resultCode: Int, resultData: Bundle?) {
                output = resultData ?: Bundle()
                done.countDown()
            }
        }
        val parcel = Parcel.obtain()
        val receiver = try {
            local.writeToParcel(parcel, 0)
            parcel.setDataPosition(0)
            ResultReceiver.CREATOR.createFromParcel(parcel)
        } finally { parcel.recycle() }
        context.startActivity(Intent().setComponent(ComponentName("com.lucky.probe", "com.lucky.probe.ProbeActivity"))
            .putExtra("receiver", receiver).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        assertTrue("Release probe deadline", done.await(25, TimeUnit.SECONDS))
        assertTrue(device.wait(Until.hasObject(By.pkg(pkg)), 5000))
        return output
    }

    private fun scrollTo(value: String): UiObject2 {
        repeat(9) {
            device.findObject(By.text(value))?.let {
                val bounds = it.visibleBounds
                if (bounds.top > 0 && bounds.bottom < device.displayHeight * 4 / 5 && bounds.height() > 0) return it
            }
            device.swipe(device.displayWidth / 2, device.displayHeight * 4 / 5,
                device.displayWidth / 2, device.displayHeight / 3, 35)
            device.waitForIdle()
            SystemClock.sleep(350)
        }
        error("Release control is outside the safe click area $value")
    }

    @Test fun a_signedReleaseUpgradeAndNetwork() {
        home()
        text(ownedProfile)
        clickControl("系统代理")
        text("Android 连接方式")
        clickControl("知道了")
        assertTrue(device.wait(Until.gone(By.text("Android 连接方式")), 5000))
        clickControl("直连")
        assertTrue(device.wait(Until.hasObject(By.selected(true).hasDescendant(By.text("直连"))), 5000))
        hierarchy("upgraded-home")
        try {
            clickControl("连接")
            device.wait(Until.findObject(By.res("android:id/button1")), 2500)?.click()
            device.wait(Until.findObject(By.res("com.android.permissioncontroller:id/permission_allow_button")), 1200)?.click()
            text("VPN 连接已建立")
            val result = probe()
            for (key in listOf("tcp", "udp", "dns")) assertTrue("$key ${result.getString(key)}", result.getString(key)?.startsWith("OK") == true)
            val json = JSONObject().apply { result.keySet().forEach { put(it, result.get(it)) } }
            File(context.filesDir, "release-012-probe.json").writeText(json.toString(2))
            clickControl("流量")
            assertTrue(device.wait(Until.hasObject(By.text("1.0 MB")), 5000))
            hierarchy("traffic")
        } finally {
            home()
            device.findObject(By.text("断开连接"))?.let { clickControl("断开连接") }
        }
        text("未连接")
    }

    @Test fun b_releaseBrowserTheme() {
        val density = device.executeShellCommand("wm density")
        val fontScale = device.executeShellCommand("settings get system font_scale").trim()
        val overrideDensity = Regex("Override density: (\\d+)").find(density)?.groupValues?.get(1)
        try {
            home()
            clickControl("设置")
            clickControl("外观与显示")
            clickControl("深色")
            device.pressBack()
            clickControl("首页")
            device.executeShellCommand("settings put system font_scale 1.3")
            device.executeShellCommand("wm density 540")
            device.waitForIdle()
            SystemClock.sleep(1000)
            scrollTo("开始测速")
            hierarchy("browser-control")
            clickControl("开始测速")
            val opened = device.wait(Until.hasObject(By.pkg("com.android.chromium")), 7000)
            hierarchy("browser-after-click")
            val activities = device.executeShellCommand("dumpsys activity activities")
            File(context.filesDir, "release-012-browser-activities.txt").writeText(activities)
            assertTrue("System browser opened from the visible speed-test button", opened)
            assertTrue("Browser received the requested URL", activities.contains("https://speedtest.im/"))
            device.pressBack()
        } finally {
            device.executeShellCommand("settings put system font_scale $fontScale")
            device.executeShellCommand(if (overrideDensity == null) "wm density reset" else "wm density $overrideDensity")
            device.waitForIdle()
            SystemClock.sleep(1000)
            home()
        }
    }

    @Test fun c_releaseRestoreAndCleanup() {
        home()
        clickControl("设置")
        clickControl("外观与显示")
        clickControl("浅色")
        device.pressBack()
        home()
        scrollTo("规则")
        clickControl("规则")
        assertTrue(device.wait(Until.hasObject(By.selected(true).hasDescendant(By.text("规则"))), 5000))
        clickControl("订阅")
        val remove = device.wait(Until.findObject(By.desc("删除$ownedProfile")), 5000)
        assertNotNull("Only the owned upgrade fixture is removed", remove)
        remove.click()
        clickControl("删除")
        assertTrue(device.wait(Until.gone(By.text(ownedProfile)), 5000))
        home()
        text("导入订阅后即可连接")
        hierarchy("final-home")
        assertTrue(device.takeScreenshot(File(context.filesDir, "release-012-final-home.png")))
        println("RELEASE_UI owned-fixture-cleanup, light-theme, rule-mode")
    }

    @Test fun d_releaseThemeContrast() {
        val density = device.executeShellCommand("wm density")
        val fontScale = device.executeShellCommand("settings get system font_scale").trim()
        val overrideDensity = Regex("Override density: (\\d+)").find(density)?.groupValues?.get(1)
        try {
            home()
            clickControl("设置")
            clickControl("外观与显示")
            clickControl("深色")
            device.pressBack()
            home()
            device.executeShellCommand("settings put system font_scale 1.3")
            device.executeShellCommand("wm density 540")
            device.waitForIdle()
            SystemClock.sleep(1000)
            home()
            hierarchy("theme-fixed-dark-large-text")
            assertTrue(device.takeScreenshot(File(context.filesDir, "release-012-theme-fixed-dark-large-text.png")))
            scrollTo("开始测速")
            hierarchy("theme-fixed-scrolled")
        } finally {
            device.executeShellCommand("settings put system font_scale $fontScale")
            device.executeShellCommand(if (overrideDensity == null) "wm density reset" else "wm density $overrideDensity")
            device.waitForIdle()
            SystemClock.sleep(1000)
            home()
            clickControl("设置")
            clickControl("外观与显示")
            clickControl("浅色")
            device.pressBack()
            home()
        }
        text("导入订阅后即可连接")
        hierarchy("theme-fixed-final-home")
        assertTrue(device.takeScreenshot(File(context.filesDir, "release-012-theme-fixed-final-home.png")))
    }
}
