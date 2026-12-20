package com.lucky.accelerator.data

import android.content.Context
import android.util.AtomicFile
import com.lucky.accelerator.BuildConfig
import com.lucky.accelerator.core.NativeBridge
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

class AppRepository(
    private val context: Context,
    private val validateConfig: (String, String) -> JSONObject = { text, home ->
        NativeBridge.call(0, JSONObject().put("config", text).put("home", home))
    }
) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val profileFile = AtomicFile(File(context.filesDir, "profiles.json"))
    private val transaction = Mutex()
    private val delayTransaction = Mutex()
    private val profileState = Any()
    private var profileReadFailed = false
    private val _profiles = MutableStateFlow(readProfiles())
    val profiles = _profiles.asStateFlow()
    val activeId = MutableStateFlow(prefs.getString("activeId", "") ?: "")
    val theme = MutableStateFlow(prefs.getString("theme", "system") ?: "system")
    val scenario = MutableStateFlow(prefs.getString("scenario", "日常") ?: "日常")
    val routingMode = MutableStateFlow((prefs.getString("routingMode", "rule") ?: "rule").takeIf { it in listOf("rule", "global", "direct") } ?: "rule")
    val favorites = MutableStateFlow(prefs.getStringSet("favorites", emptySet())!!.toSet())
    val selection = MutableStateFlow(prefs.getString(selectionKey(), "") ?: "")
    val appMode = MutableStateFlow(prefs.getString("appMode", "all") ?: "all")
    val appPackages = MutableStateFlow(prefs.getStringSet("appPackages", emptySet())!!.toSet())
    val changes = MutableStateFlow(0)
    val delays = MutableStateFlow<Map<String, Int>>(emptyMap())
    val status = MutableStateFlow(VpnStatus())
    val traffic = MutableStateFlow(Traffic())
    val history = MutableStateFlow<List<Long>>(emptyList())
    val events = MutableStateFlow<List<String>>(emptyList())
    val active: Profile? get() = profiles.value.firstOrNull { it.id == activeId.value }
    val coreHome: String get() = File(context.filesDir, "core").absolutePath

    private fun readProfiles(): List<Profile> = try {
        val j = JSONArray(profileFile.openRead().bufferedReader().use { it.readText() })
        (0 until j.length()).map { Profile.from(j.getJSONObject(it)) }
    } catch (_: java.io.FileNotFoundException) { emptyList() }
      catch (_: Exception) { profileReadFailed = true; emptyList() }

    private fun selectionKey(id: String = prefs.getString("activeId", "") ?: "", scene: String = prefs.getString("scenario", "日常") ?: "日常") = "selection_${id}_$scene"
    private fun requireIdle() = check(status.value.phase in listOf(VpnPhase.DISCONNECTED, VpnPhase.ERROR)) { "请先断开 VPN，再修改当前订阅" }

    private fun persist(list: List<Profile>) {
        val stream = profileFile.startWrite()
        try {
            stream.write(JSONArray(list.map { it.json() }).toString().toByteArray(Charsets.UTF_8))
            profileFile.finishWrite(stream)
        } catch (e: Exception) { profileFile.failWrite(stream); throw e }
        _profiles.value = list
    }

    suspend fun importText(name: String, text: String, source: String = "", existingId: String? = null, usage: String = "",
        session: ImportSession = ImportSession(), progress: (ImportProgress) -> Unit = {}): Profile =
        withContext(Dispatchers.IO) {
            transaction.withLock {
                check(!profileReadFailed) { "订阅存储损坏，原文件已保留，请先恢复备份" }
                if (existingId == activeId.value) requireIdle()
                require(name.trim().isNotBlank()) { "请输入订阅名称" }
                require(name.length <= 80) { "订阅名称最多 80 字" }
                require(text.toByteArray().size <= 8 * 1024 * 1024) { "配置超过 8 MB" }
                currentCoroutineContext().ensureActive()
                session.check()
                progress(ImportProgress(ImportStage.VALIDATING))
                val checked = validateConfig(text, coreHome)
                currentCoroutineContext().ensureActive()
                session.check()
                val id = existingId ?: UUID.randomUUID().toString()
                val item = Profile(id, name.trim(), source, System.currentTimeMillis(), checked.getString("config"), checked.getJSONArray("nodes").strings(), usage)
                val context = currentCoroutineContext()
                session.commit { synchronized(profileState) {
                    context.ensureActive()
                    if (id == activeId.value || activeId.value.isEmpty()) requireIdle()
                    progress(ImportProgress(ImportStage.SAVING))
                    persist(profiles.value.filterNot { it.id == id } + item)
                    if (activeId.value.isEmpty()) setActive(id)
                    if (activeId.value == id) delays.value = emptyMap()
                } }
                event("订阅校验并保存成功")
                item
            }
        }

    suspend fun importUrl(name: String, address: String, existingId: String? = null,
        session: ImportSession = ImportSession(), progress: (ImportProgress) -> Unit = {}): Profile {
        require(name.trim().isNotBlank()) { "请输入订阅名称" }
        require(name.length <= 80) { "订阅名称最多 80 字" }
        session.check()
        val body = SubscriptionDownload("mihomo.party/v${BuildConfig.VERSION_NAME} (clash.meta)").fetch(address, progress)
        return importText(name, body.text, address.trim(), existingId, body.usage, session, progress)
    }

    suspend fun update(profile: Profile, session: ImportSession = ImportSession(), progress: (ImportProgress) -> Unit = {}) =
        importUrl(profile.name, profile.source, profile.id, session, progress)

    suspend fun testDelays(profile: Profile, names: List<String>, progress: (DelayProgress) -> Unit) = delayTransaction.withLock {
        check(active == profile) { "订阅已变化，请重新测试" }
        val url = string("testUrl", "https://www.gstatic.com/generate_204")
        NodeDelayTester().run(names, test = { name ->
            if (active != profile) throw kotlinx.coroutines.CancellationException("订阅已变化")
            NativeBridge.call(6, JSONObject().put("name", name).put("url", url)).getInt("delay")
        }, result = { name, delay, state ->
            synchronized(profileState) {
                if (active != profile) throw kotlinx.coroutines.CancellationException("订阅已变化")
                delays.update { it + (name to delay) }
                progress(state)
            }
        })
    }
    suspend fun remove(id: String) = withContext(Dispatchers.IO) {
        transaction.withLock {
            synchronized(profileState) {
                requireIdle()
                persist(profiles.value.filterNot { it.id == id })
                if (activeId.value == id) setActive(profiles.value.firstOrNull()?.id ?: "")
            }
        }
    }
    fun markConnecting(): Profile = synchronized(profileState) {
        val profile = active ?: error("请先导入订阅")
        status.value = VpnStatus(VpnPhase.CONNECTING, "正在建立 VPN 连接")
        profile
    }
    fun setActive(id: String) = synchronized(profileState) {
        requireIdle()
        require(id.isEmpty() || profiles.value.any { it.id == id }) { "订阅不存在" }
        activeId.value = id
        prefs.edit().putString("activeId",id).apply()
        selection.value = prefs.getString(selectionKey(id, scenario.value), "") ?: ""
        delays.value = emptyMap()
    }
    fun setTheme(value: String) { theme.value = value; prefs.edit().putString("theme", value).apply() }
    suspend fun setRoutingMode(value: String) = withContext(Dispatchers.IO) {
        transaction.withLock {
            require(value in listOf("rule", "global", "direct")) { "不支持的分流模式" }
            synchronized(profileState) {
                check(status.value.phase !in listOf(VpnPhase.CONNECTING, VpnPhase.STOPPING)) { "连接状态正在变化，请稍后重试" }
                val actual = NativeBridge.call(9, JSONObject().put("mode", value)).getString("mode")
                check(actual == value) { "分流模式回读不一致，请重试" }
                prefs.edit().putString("routingMode", actual).apply()
                routingMode.value = actual
            }
        }
    }
    fun setEngine(value: String) {
        require(value in listOf("mihomo", "luckycore"))
        check(status.value.phase !in listOf(VpnPhase.CONNECTING, VpnPhase.STOPPING)) { "连接状态正在变化，请稍后重试" }
        setString("engine", value)
    }
    suspend fun setScenario(value: String) = withContext(Dispatchers.IO) {
        transaction.withLock {
            require(value in listOf("日常", "AI办公", "影音", "游戏"))
            check(status.value.phase !in listOf(VpnPhase.CONNECTING, VpnPhase.STOPPING)) { "连接状态正在变化，请稍后重试" }
            val saved = prefs.getString(selectionKey(activeId.value, value), "") ?: ""
            active?.let { profile ->
                if (status.value.phase != VpnPhase.CONNECTED) NativeBridge.call(8, JSONObject().put("config", profile.config).put("home", coreHome).put("mode", routingMode.value))
                applySelection(saved, resetDefault = true)
            }
            prefs.edit().putString("scenario", value).apply()
            selection.value = saved
            scenario.value = value
        }
    }

    fun applySelection(value: String = selection.value, resetDefault: Boolean = false): Int {
        val proxies = NativeBridge.call(4).getJSONObject("proxies")
        var applied = 0
        proxies.keys().forEach { group ->
            val proxy = proxies.getJSONObject(group)
            val members = proxy.optJSONArray("all")?.strings() ?: emptyList()
            if (proxy.optString("type") == "Selector") {
                val target = value.takeIf { it in members } ?: if (resetDefault) members.firstOrNull() else null
                if (target != null) {
                    NativeBridge.call(5, JSONObject().put("group", group).put("name", target))
                    if (target == value) applied++
                }
            }
        }
        return applied
    }

    suspend fun chooseNode(value: String) = withContext(Dispatchers.IO) {
        transaction.withLock {
            check(status.value.phase !in listOf(VpnPhase.CONNECTING, VpnPhase.STOPPING)) { "连接状态正在变化，请稍后重试" }
            check(applySelection(value) > 0) { "该节点不属于可选择分组" }
            selection.value = value
            prefs.edit().putString(selectionKey(activeId.value, scenario.value), value).apply()
        }
    }
    fun toggleFavorite(name: String) {
        val next = favorites.value.toMutableSet()
        if (!next.add(name)) next.remove(name)
        favorites.value = next
        prefs.edit().putStringSet("favorites", next).apply()
    }
    fun saveAppScope(mode: String, packages: Set<String>) {
        require(mode in listOf("all", "include", "exclude"))
        val effective = packages - context.packageName
        require(mode != "include" || effective.isNotEmpty()) { "仅代理所选应用时，至少选择一个其他应用" }
        appMode.value = mode
        appPackages.value = effective
        prefs.edit().putString("appMode", mode).putStringSet("appPackages", effective).apply()
    }
    fun bool(key: String, default: Boolean = false) = prefs.getBoolean(key, default)
    fun setBool(key: String, value: Boolean) { prefs.edit().putBoolean(key, value).apply(); changes.value++ }
    fun string(key: String, default: String = "") = prefs.getString(key, default) ?: default
    fun setString(key: String, value: String) { prefs.edit().putString(key, value).apply(); changes.value++ }
    fun event(text: String) {
        val time = java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.ROOT).format(java.util.Date())
        events.update { (listOf("$time  $text") + it).take(100) }
    }
    fun diagnostics() = buildString {
        appendLine("好运加速器 Android ${BuildConfig.VERSION_NAME}")
        appendLine("Android ${android.os.Build.VERSION.RELEASE} / API ${android.os.Build.VERSION.SDK_INT}")
        appendLine("ABI ${android.os.Build.SUPPORTED_ABIS.firstOrNull()}")
        appendLine("状态 ${status.value.phase}")
        appendLine("兼容宿主 Mihomo v1.19.35 / af0c8cd6")
        appendLine("传输模式 ${string("engine", "mihomo")}")
        appendLine("订阅数量 ${profiles.value.size}，不含地址和节点凭据")
        if (profileReadFailed) appendLine("订阅存储校验失败，原文件已保留")
        events.value.forEach { appendLine(it) }
    }
}
