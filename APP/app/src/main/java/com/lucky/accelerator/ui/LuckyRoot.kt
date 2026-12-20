@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.lucky.accelerator.ui

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.BackHandler
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.automirrored.outlined.ShowChart
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.lucky.accelerator.BuildConfig
import com.lucky.accelerator.R
import com.lucky.accelerator.core.NativeBridge
import com.lucky.accelerator.data.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.Date
import java.util.Locale
import javax.net.ssl.SSLException

private fun subscriptionImportFailure(failure: Throwable, input: String): String {
    val causes = generateSequence(failure) { it.cause }.take(8).toList()
    return when {
        causes.any { it is SocketTimeoutException } -> "订阅下载超时，请检查网络后重试"
        causes.any { it is UnknownHostException } -> "无法连接订阅服务器，请检查网络后重试"
        causes.any { it is ConnectException } -> "无法连接订阅服务器，请稍后重试"
        causes.any { it is SSLException } -> "订阅安全连接失败，请检查网络或证书"
        else -> failure.message.orEmpty().trim()
            .replace(input.trim(), "订阅地址")
            .take(240)
            .ifBlank { "订阅导入失败，请检查网络和订阅内容后重试" }
    }
}

@Composable
fun LuckyRoot(repo: AppRepository, toggle: () -> Unit, restart: () -> Unit) {
    val theme by repo.theme.collectAsState()
    var page by rememberSaveable { mutableIntStateOf(0) }
    var detail by rememberSaveable { mutableStateOf("") }
    BackHandler(detail.isNotEmpty()) { detail = "" }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val message: (String) -> Unit = { scope.launch { snackbar.showSnackbar(it) } }
    LuckyTheme(theme) {
        Scaffold(
            containerColor = MaterialTheme.colorScheme.background,
            snackbarHost = { SnackbarHost(snackbar) },
            bottomBar = {
                if (detail.isEmpty()) NavigationBar(containerColor = MaterialTheme.colorScheme.surface, tonalElevation = 0.dp) {
                    listOf("首页" to Icons.Outlined.Home, "订阅" to Icons.Outlined.FolderOpen,
                        "流量" to Icons.AutoMirrored.Outlined.ShowChart, "设置" to Icons.Outlined.Tune).forEachIndexed { index, (title, icon) ->
                        NavigationBarItem(page == index, { page = index }, { Icon(icon, title) }, label = { Text(title) },
                            colors = NavigationBarItemDefaults.colors(indicatorColor = MaterialTheme.colorScheme.primaryContainer))
                    }
                }
            }
        ) { padding ->
            Box(Modifier.padding(padding).fillMaxSize()) {
                when (detail) {
                    "nodes" -> NodesPage(repo, { detail = "" }, message)
                    "apps" -> AppsPage(repo, { detail = "" }, restart, message)
                    "diagnostics" -> DiagnosticsPage(repo, { detail = "" }, message)
                    "" -> when (page) {
                        0 -> HomePage(repo, toggle, { page = 1 }, { detail = "nodes" }, message)
                        1 -> SubscriptionPage(repo, message)
                        2 -> TrafficPage(repo, { detail = "diagnostics" })
                        3 -> SettingsPage(repo, { detail = it }, restart, message)
                    }
                    else -> SettingDetail(repo, detail, { detail = "" }, restart, message)
                }
            }
        }
    }
}

@Composable private fun PageHeading(title: String, caption: String = "", action: @Composable RowScope.() -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 20.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            if (caption.isNotEmpty()) Text(caption, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp, modifier = Modifier.padding(top = 5.dp))
        }
        action()
    }
}

@Composable private fun BackHeading(title: String, back: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(back) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "返回") }
        Text(title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
    }
}

@Composable private fun Panel(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Surface(modifier.fillMaxWidth(), shape = RoundedCornerShape(22.dp), color = MaterialTheme.colorScheme.surface) {
        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
    }
}

@Composable private fun Muted(text: String, modifier: Modifier = Modifier) = Text(text, modifier, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp, lineHeight = 19.sp)

@Composable private fun SectionLabel(title: String, subtitle: String = "") {
    Row(Modifier.fillMaxWidth().padding(top = 5.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f), fontSize = 17.sp)
        if (subtitle.isNotEmpty()) Muted(subtitle)
    }
}

@Composable private fun HomePage(repo: AppRepository, toggle: () -> Unit, subscriptions: () -> Unit, nodes: () -> Unit, message: (String) -> Unit) {
    val context = LocalContext.current
    val routingMode by repo.routingMode.collectAsState()
    var changingMode by remember { mutableStateOf(false) }
    var showProxyInfo by remember { mutableStateOf(false) }
    val profiles by repo.profiles.collectAsState()
    val activeId by repo.activeId.collectAsState()
    val status by repo.status.collectAsState()
    val traffic by repo.traffic.collectAsState()
    val scenario by repo.scenario.collectAsState()
    val selection by repo.selection.collectAsState()
    val active = profiles.firstOrNull { it.id == activeId }
    val scope = rememberCoroutineScope()
    val connected = status.phase == VpnPhase.CONNECTED
    val busy = status.phase == VpnPhase.CONNECTING || status.phase == VpnPhase.STOPPING
    if (showProxyInfo) AlertDialog(onDismissRequest = { showProxyInfo = false }, title = { Text("Android 连接方式") },
        text = { Text("当前使用 Android VpnService 的 TUN 模式。普通应用无法直接切换设备全局系统代理，此入口用于说明。规则、全局、直连控制核心的流量分流方式。") },
        confirmButton = { TextButton({ showProxyInfo = false }) { Text("知道了") } })

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        PageHeading("好运加速器", "让每一次连接，都有好运相伴") {
            Image(painterResource(R.drawable.lucky_icon), "好运标志", Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)))
        }
        Panel {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton({ showProxyInfo = true }, Modifier.weight(1f), shape = RoundedCornerShape(12.dp)) {
                    Icon(Icons.Outlined.Public, null, Modifier.size(17.dp))
                    Text("系统代理", Modifier.padding(start = 6.dp), fontSize = 12.sp)
                }
                FilledTonalButton({ showProxyInfo = true }, Modifier.weight(1f), shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.filledTonalButtonColors(containerColor = MaterialTheme.colorScheme.primaryContainer, contentColor = MaterialTheme.colorScheme.onPrimaryContainer)) {
                    Icon(Icons.Outlined.Shield, null, Modifier.size(17.dp))
                    Text("TUN 模式", Modifier.padding(start = 6.dp), fontSize = 12.sp)
                }
            }
            Button({ if (active == null) subscriptions() else toggle() }, Modifier.fillMaxWidth().heightIn(min = 48.dp),
                enabled = !busy, shape = RoundedCornerShape(12.dp)) {
                if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                else Icon(Icons.Outlined.PowerSettingsNew, if (connected) "断开连接" else "开始连接", Modifier.size(20.dp))
                Text(when { busy -> status.message; connected -> "断开连接"; else -> "连接" }, Modifier.padding(start = 8.dp), fontWeight = FontWeight.SemiBold)
            }
            Text(when { busy -> status.message; connected -> "VPN 连接已建立"; active == null -> "导入订阅后即可连接"; else -> status.message },
                color = if (status.phase == VpnPhase.ERROR) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp)
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceVariant).padding(4.dp)) {
                listOf("rule" to "规则", "global" to "全局", "direct" to "直连").forEach { (value, label) ->
                    val selectedMode = routingMode == value
                    Surface(onClick = {
                        changingMode = true
                        scope.launch {
                            try { repo.setRoutingMode(value); message("已切换至${label}模式") }
                            catch (cancelled: CancellationException) { throw cancelled }
                            catch (failure: Exception) { message(failure.message ?: "模式切换失败") }
                            finally { changingMode = false }
                        }
                    }, enabled = !busy && !changingMode, modifier = Modifier.weight(1f).semantics { selected = selectedMode; role = Role.Tab }, shape = RoundedCornerShape(9.dp),
                        color = if (selectedMode) MaterialTheme.colorScheme.primary else Color.Transparent,
                        contentColor = if (selectedMode) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant) {
                        Box(Modifier.heightIn(min = 40.dp).padding(horizontal = 4.dp, vertical = 10.dp), contentAlignment = Alignment.Center) { Text(label, fontSize = 13.sp, fontWeight = if (selectedMode) FontWeight.SemiBold else FontWeight.Normal) }
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                RateCard("↓ 下载", traffic.down, Modifier.weight(1f))
                RateCard("↑ 上传", traffic.up, Modifier.weight(1f))
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(Modifier.fillMaxWidth().heightIn(min = 40.dp).clickable(onClick = subscriptions), verticalAlignment = Alignment.CenterVertically) {
                Muted("当前订阅")
                Text(active?.name ?: "添加订阅", modifier = Modifier.weight(1f).padding(start = 16.dp), maxLines = 2, overflow = TextOverflow.Ellipsis,
                    color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold, textAlign = androidx.compose.ui.text.style.TextAlign.End)
                Icon(Icons.Outlined.ChevronRight, "管理订阅", Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Panel {
            Row(Modifier.fillMaxWidth().clickable(onClick = nodes), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Public, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.background(MaterialTheme.colorScheme.primaryContainer, RoundedCornerShape(12.dp)).padding(10.dp))
                Column(Modifier.padding(start = 13.dp).weight(1f)) {
                    Muted("当前线路")
                    Text(selection.ifBlank { active?.name ?: "尚未选择订阅" }, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Icon(Icons.Outlined.ChevronRight, "选择节点", tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        SectionLabel("为你的场景而设", "一触切换")
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("日常" to Icons.Outlined.WbSunny, "AI办公" to Icons.Outlined.AutoAwesome, "影音" to Icons.Outlined.PlayCircle, "游戏" to Icons.Outlined.SportsEsports).forEach { (label, icon) ->
                FilterChip(scenario == label, { scope.launch { runCatching { repo.setScenario(label) }.onSuccess { message("已应用${label}场景的线路偏好") }.onFailure { message(it.message ?: "切换场景失败") } } }, label = { Text(label, fontSize = 12.sp) }, leadingIcon = { Icon(icon, null, Modifier.size(17.dp)) })
            }
        }
        Panel {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) { Text("网页测速", fontWeight = FontWeight.SemiBold); Muted("speedtest.im · 下载、上传与网络质量") }
                OutlinedButton({
                    try { context.startActivity(speedTestIntent()) }
                    catch (_: ActivityNotFoundException) { message("未找到浏览器，请先安装浏览器后重试") }
                    catch (_: SecurityException) { message("系统阻止打开浏览器，请检查应用权限") }
                }) { Text("开始测速") }
            }
            Muted("将在系统浏览器打开，手动开始后会消耗流量。浏览器受分应用名单影响。")
        }
        Text("每一程，都顺畅", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, modifier = Modifier.align(Alignment.CenterHorizontally).padding(bottom = 20.dp))
    }
}

internal fun speedTestIntent() = Intent(Intent.ACTION_VIEW, Uri.parse("https://speedtest.im/")).addCategory(Intent.CATEGORY_BROWSABLE)

@Composable private fun RateCard(label: String, bytes: Long, modifier: Modifier) {
    Surface(modifier, color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(12.dp)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Muted(label)
            Text("${formatBytes(bytes)}/s", fontWeight = FontWeight.SemiBold, fontSize = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable private fun SubscriptionPage(repo: AppRepository, message: (String) -> Unit) {
    val profiles by repo.profiles.collectAsState()
    val activeId by repo.activeId.collectAsState()
    val status by repo.status.collectAsState()
    var add by rememberSaveable { mutableStateOf(false) }
    var importMode by rememberSaveable { mutableStateOf("url") }
    var importBody by rememberSaveable { mutableStateOf("") }
    var importName by rememberSaveable { mutableStateOf("") }
    var importError by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var importJob by remember { mutableStateOf<Job?>(null) }
    var session by remember { mutableStateOf<ImportSession?>(null) }
    var cancelling by remember { mutableStateOf(false) }
    val importProgress = remember { MutableStateFlow(ImportProgress()) }
    val progress by importProgress.collectAsState()
    var elapsed by remember { mutableLongStateOf(0) }
    var confirmDelete by remember { mutableStateOf<Profile?>(null) }
    var qrChoice by rememberSaveable { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    LaunchedEffect(add) { if (add) importError = "" }
    LaunchedEffect(busy) {
        if (busy) {
            val began = android.os.SystemClock.elapsedRealtime()
            while (true) { elapsed = (android.os.SystemClock.elapsedRealtime() - began) / 1000; delay(250) }
        }
    }
    fun cancelImport() {
        if (session?.cancel() == true) { cancelling = true; importJob?.cancel() }
    }
    fun beginImport(profile: Profile? = null) {
        if (busy) return
        val name = importName
        val body = importBody
        val mode = importMode
        val request = ImportSession()
        session = request
        busy = true
        cancelling = false
        elapsed = 0
        importError = ""
        importProgress.value = ImportProgress()
        importJob = scope.launch {
            try {
                val report: (ImportProgress) -> Unit = { importProgress.value = it }
                if (profile != null) repo.update(profile, request, report)
                else if (mode == "url") repo.importUrl(name, body, session = request, progress = report)
                else repo.importText(name, body, session = request, progress = report)
                if (profile == null) { add = false; importBody = ""; importName = "" }
                message(if (profile == null) "订阅已导入 · 用时 ${elapsed} 秒" else "订阅已更新 · 用时 ${elapsed} 秒")
            } catch (cancelled: CancellationException) {
                importError = "已取消导入，原配置和输入已保留"
                throw cancelled
            } catch (failure: Exception) {
                importError = subscriptionImportFailure(failure, profile?.source ?: body)
                message(importError)
            } finally { busy = false; cancelling = false; session = null }
        }
    }
    val file = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            runCatching { withContext(Dispatchers.IO) { context.contentResolver.openInputStream(uri)?.use { stream ->
                val bytes = stream.readBounded()
                require(bytes.size <= 8 * 1024 * 1024) { "文件超过 8 MB" }; bytes.toString(Charsets.UTF_8)
            } ?: error("无法读取文件") } }.onSuccess { importBody = it; importMode = "text"; add = true }.onFailure { message(it.message ?: "文件读取失败") }
        }
    }
    val qr = rememberLauncherForActivityResult(ScanContract()) { result ->
        result.contents?.let { importBody = it; importMode = if (it.startsWith("https://")) "url" else "text"; add = true }
    }
    val qrImage = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            runCatching { withContext(Dispatchers.IO) {
                val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBounded() } ?: error("无法读取图片")
                decodeQrImage(bytes)
            } }.onSuccess { importBody = it; importMode = if (it.startsWith("https://")) "url" else "text"; add = true }
                .onFailure { message(it.message ?: "二维码识别失败") }
        }
    }
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 22.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        item { PageHeading("订阅", "把你的连接，妥善收好") { FilledTonalIconButton({ add = true }, enabled = !busy) { Icon(Icons.Outlined.Add, "添加订阅") } } }
        item {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedButton({ importMode = "url"; importBody = ""; add = true }, Modifier.weight(1f), enabled = !busy) { Icon(Icons.Outlined.Link, null, Modifier.size(18.dp)); Text("链接", Modifier.padding(start = 6.dp)) }
                OutlinedButton({ file.launch(arrayOf("*/*")) }, Modifier.weight(1f), enabled = !busy) { Icon(Icons.Outlined.InsertDriveFile, null, Modifier.size(18.dp)); Text("文件", Modifier.padding(start = 6.dp)) }
                OutlinedButton({ qrChoice = true }, Modifier.weight(1f), enabled = !busy) { Icon(Icons.Outlined.QrCodeScanner, null, Modifier.size(18.dp)); Text("扫码", Modifier.padding(start = 6.dp)) }
            }
        }
        if (busy && !add) item {
            Panel {
                ImportFeedback(progress, elapsed, cancelling)
                TextButton(::cancelImport, enabled = !cancelling && progress.stage != ImportStage.SAVING) { Text("取消更新") }
            }
        }
        if (!busy && !add && importError.isNotBlank()) item { Text(importError, color = MaterialTheme.colorScheme.error) }
        if (profiles.isEmpty()) item { EmptyState(Icons.Outlined.CloudDownload, "好连接，从这里开始", "添加订阅链接或导入配置文件。所有订阅保存在本机。") { Button({ add = true }) { Text("添加订阅") } } }
        items(profiles, key = { it.id }) { p ->
            Panel {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.FolderOpen, null, tint = MaterialTheme.colorScheme.primary)
                    Column(Modifier.padding(start = 12.dp).weight(1f)) { Text(p.name, fontWeight = FontWeight.SemiBold); Muted("${p.nodes.size} 个节点与分组 · ${SimpleDateFormat("MM-dd HH:mm", Locale.ROOT).format(Date(p.updated))}") }
                    if (activeId == p.id) Icon(Icons.Filled.CheckCircle, "正在使用", tint = MaterialTheme.colorScheme.primary)
                }
                Muted(if (p.source.isBlank()) "本地配置文件" else "HTTPS 订阅 · 地址已隐藏")
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    TextButton({ runCatching { repo.setActive(p.id) }.onSuccess { message("已切换订阅") }.onFailure { message(it.message ?: "切换失败") } }, enabled = !busy && activeId != p.id) { Text(if (activeId == p.id) "当前订阅" else "使用此订阅") }
                    if (p.source.isNotEmpty()) TextButton({
                        beginImport(p)
                    }, enabled = !busy) { Text("更新") }
                    IconButton({ confirmDelete = p }, enabled = !busy) { Icon(Icons.Outlined.DeleteOutline, "删除${p.name}") }
                }
            }
        }
        item { Muted("导入和更新先由内核校验，成功后原子保存。失败时保留可用配置。", Modifier.padding(vertical = 12.dp)) }
    }
    if (qrChoice) AlertDialog(onDismissRequest = { qrChoice = false }, title = { Text("导入二维码") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedButton({ qrChoice = false; qr.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("扫描订阅二维码").setBeepEnabled(false)) }, Modifier.fillMaxWidth()) { Text("相机扫码") }
            OutlinedButton({ qrChoice = false; qrImage.launch(arrayOf("image/*")) }, Modifier.fillMaxWidth()) { Text("选择二维码图片") }
        }
    }, confirmButton = { TextButton({ qrChoice = false }) { Text("取消") } })
    if (add) AlertDialog(onDismissRequest = { if (!busy) add = false }, title = { Text("添加订阅") }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(importMode == "url", { importMode = "url"; importError = "" }, enabled = !busy, label = { Text("订阅链接") })
                FilterChip(importMode == "text", { importMode = "text"; importError = "" }, enabled = !busy, label = { Text("配置文本") })
            }
            OutlinedTextField(importName, { importName = it; importError = "" }, enabled = !busy, label = { Text("订阅名称") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(importBody, { importBody = it; importError = "" }, label = { Text(if (importMode == "url") "HTTPS 订阅地址" else "Mihomo / Clash YAML") },
                enabled = !busy, minLines = if (importMode == "url") 2 else 5, maxLines = 8, modifier = Modifier.fillMaxWidth())
            if (importError.isNotBlank()) Text(
                importError,
                color = MaterialTheme.colorScheme.error,
                fontSize = 12.sp,
                lineHeight = 18.sp,
                maxLines = 4,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth()
            )
            if (busy) ImportFeedback(progress, elapsed, cancelling)
            Muted("订阅可能包含访问凭据，请仅导入可信来源。")
        }
    }, confirmButton = { TextButton({ beginImport() }, enabled = !busy && importName.isNotBlank() && importBody.isNotBlank()) { Text(if (busy) progress.stage.label else "校验并导入") } },
        dismissButton = { TextButton({ if (busy) cancelImport() else add = false }, enabled = !cancelling && (!busy || progress.stage != ImportStage.SAVING)) { Text(if (busy) "取消导入" else "取消") } })
    confirmDelete?.let { p -> AlertDialog(onDismissRequest = { confirmDelete = null }, title = { Text("删除订阅？") }, text = { Text("将从本机移除“${p.name}”及其配置。") },
        confirmButton = { TextButton({ scope.launch { runCatching { repo.remove(p.id) }.onFailure { message(it.message ?: "删除失败") }; confirmDelete = null } }) { Text("删除") } }, dismissButton = { TextButton({ confirmDelete = null }) { Text("取消") } }) }
}

@Composable private fun ImportFeedback(progress: ImportProgress, seconds: Long, cancelling: Boolean) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("${if (cancelling) "正在取消，等待当前操作结束" else progress.stage.label} · 已用 ${seconds} 秒", fontSize = 12.sp)
        if (progress.stage == ImportStage.DOWNLOADING && progress.total > 0) {
            LinearProgressIndicator(progress = { (progress.bytes.toFloat() / progress.total).coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth())
            Muted("${formatBytes(progress.bytes.toLong())} / ${formatBytes(progress.total)}")
        } else LinearProgressIndicator(Modifier.fillMaxWidth())
        if (progress.stage in listOf(ImportStage.CONNECTING, ImportStage.DOWNLOADING)) Muted("网络获取总时限 30 秒，可随时取消。")
        if (progress.stage == ImportStage.VALIDATING) Muted("正在检查节点和规则。取消后会在当前内核校验结束时停止保存。")
    }
}

@Composable private fun EmptyState(icon: ImageVector, title: String, description: String, action: @Composable () -> Unit = {}) {
    Column(Modifier.fillMaxWidth().padding(vertical = 45.dp, horizontal = 18.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Icon(icon, null, Modifier.size(64.dp).background(MaterialTheme.colorScheme.primaryContainer, CircleShape).padding(15.dp), tint = MaterialTheme.colorScheme.primary)
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        Muted(description)
        action()
    }
}

@Composable private fun NodesPage(repo: AppRepository, back: () -> Unit, message: (String) -> Unit) {
    val activeId by repo.activeId.collectAsState()
    val profiles by repo.profiles.collectAsState()
    val favorites by repo.favorites.collectAsState()
    val delays by repo.delays.collectAsState()
    val selected by repo.selection.collectAsState()
    val status by repo.status.collectAsState()
    var nodes by remember { mutableStateOf<List<Node>>(emptyList()) }
    var query by rememberSaveable { mutableStateOf("") }
    var onlyFavorites by rememberSaveable { mutableStateOf(false) }
    var sorted by rememberSaveable { mutableStateOf(false) }
    var groupFilter by rememberSaveable { mutableStateOf("全部") }
    var testing by remember { mutableStateOf(false) }
    var testJob by remember { mutableStateOf<Job?>(null) }
    var cancellingTest by remember { mutableStateOf(false) }
    val delayProgress = remember { MutableStateFlow(DelayProgress()) }
    val testProgress by delayProgress.collectAsState()
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val profile = profiles.firstOrNull { it.id == activeId }
    suspend fun load() {
        loading = true
        runCatching { withContext(Dispatchers.IO) {
            val j = if (status.phase == VpnPhase.CONNECTED) NativeBridge.call(4) else NativeBridge.call(8, JSONObject().put("config", profile?.config ?: error("请先导入订阅")).put("home", repo.coreHome).put("mode", repo.routingMode.value))
            val proxies = j.getJSONObject("proxies")
            proxies.keys().asSequence().map { name ->
                val p = proxies.getJSONObject(name)
                val all = p.optJSONArray("all")?.strings() ?: emptyList()
                Node(name, p.optString("type"), group = all.isNotEmpty(), members = all, selected = p.optString("now"))
            }.filter { it.name !in listOf("GLOBAL", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE") }.sortedBy { it.name }.toList()
        } }.onSuccess { nodes = it; error = "" }.onFailure { if (it is CancellationException) throw it; error = it.message ?: "节点加载失败" }
        loading = false
    }
    LaunchedEffect(activeId, profile?.updated) { testJob?.cancel(); if (profile != null) load() }
    suspend fun choose(name: String) {
        repo.chooseNode(name)
        message("已切换至 $name")
    }
    val groups = nodes.filter { it.group }
    val members = groups.firstOrNull { it.name == groupFilter }?.members
    val filtered = nodes.filter { !it.group && (members == null || it.name in members) && it.name.contains(query, true) && (!onlyFavorites || it.name in favorites) }
        .let { if (sorted) it.sortedBy { n -> delays[n.name]?.takeIf { d -> d >= 0 } ?: Int.MAX_VALUE } else it }
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        BackHeading("选择线路", back)
        OutlinedTextField(query, { query = it }, leadingIcon = { Icon(Icons.Outlined.Search, null) }, placeholder = { Text("搜索节点、地区或名称") }, singleLine = true, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(16.dp))
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(onlyFavorites, { onlyFavorites = !onlyFavorites }, label = { Text("收藏") }, leadingIcon = { Icon(Icons.Outlined.StarOutline, null, Modifier.size(16.dp)) })
            FilterChip(sorted, { sorted = !sorted }, label = { Text("延迟排序") })
            FilterChip(groupFilter == "全部", { groupFilter = "全部" }, label = { Text("全部") })
            groups.forEach { g -> FilterChip(groupFilter == g.name, { groupFilter = g.name }, label = { Text(g.name, maxLines = 1) }) }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            TextButton({
                val input = profile ?: return@TextButton
                val names = filtered.map { it.name }
                testing = true
                cancellingTest = false
                delayProgress.value = DelayProgress(total = names.size)
                testJob = scope.launch {
                    try {
                        repo.testDelays(input, names) { delayProgress.value = it }
                        message("延迟测试完成 · ${names.size} 项，失败 ${delayProgress.value.failed} 项")
                    } catch (cancelled: CancellationException) { throw cancelled }
                    catch (failure: Exception) { message(failure.message ?: "延迟测试失败") }
                    finally { testing = false; cancellingTest = false }
                }
            }, enabled = !testing && !loading && filtered.isNotEmpty()) { Icon(Icons.Outlined.Speed, null, Modifier.size(18.dp)); Text(if (testing) "${testProgress.completed}/${testProgress.total}" else "测试延迟", Modifier.padding(start = 5.dp)) }
            if (testing) TextButton({ cancellingTest = true; testJob?.cancel() }, enabled = !cancellingTest) { Text("取消测试") }
            TextButton({
                val best = filtered.filter { (delays[it.name] ?: -1) >= 0 }.minByOrNull { delays[it.name]!! }
                if (best == null) message("请先测试延迟，取得有效样本") else scope.launch { runCatching { choose(best.name) }.onFailure { message(it.message ?: "选择失败") } }
            }, enabled = !testing) { Icon(Icons.Outlined.AutoAwesome, null, Modifier.size(18.dp)); Text("智能推荐", Modifier.padding(start = 5.dp)) }
        }
        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (testing) {
            LinearProgressIndicator(progress = { testProgress.completed.toFloat() / testProgress.total.coerceAtLeast(1) }, modifier = Modifier.fillMaxWidth())
            Muted(if (cancellingTest) "正在停止，等待当前请求结束（最多约 5 秒）" else "最多 4 项同时测试 · 已完成 ${testProgress.completed}/${testProgress.total} · 失败 ${testProgress.failed}")
        }
        if (error.isNotEmpty()) { Text(error, color = MaterialTheme.colorScheme.error); TextButton({ scope.launch { load() } }) { Text("重试") } }
        if (profile == null) EmptyState(Icons.Outlined.Public, "先添加一份订阅", "节点会在配置校验后显示。")
        else if (!loading && filtered.isEmpty()) EmptyState(Icons.Outlined.SearchOff, "没有匹配的节点", "试试其他名称，或取消筛选条件。")
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(bottom = 22.dp)) {
            items(filtered, key = { it.name }) { n ->
                Surface(shape = RoundedCornerShape(17.dp), color = if (n.name == selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
                    onClick = { scope.launch { runCatching { choose(n.name) }.onFailure { message(it.message ?: "切换失败") } } }) {
                    Row(Modifier.padding(start = 16.dp, top = 11.dp, bottom = 11.dp, end = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(if (n.name == selected) Icons.Filled.CheckCircle else Icons.Outlined.Language, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(23.dp))
                        Column(Modifier.padding(start = 12.dp).weight(1f)) { Text(n.name, fontWeight = FontWeight.Medium, maxLines = 2, fontSize = 14.sp); Muted(n.type) }
                        Text(delays[n.name]?.let { if (it < 0) "超时" else "$it ms" } ?: "—", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        IconButton({ repo.toggleFavorite(n.name) }) { Icon(if (n.name in favorites) Icons.Filled.Star else Icons.Outlined.StarOutline, "收藏${n.name}", tint = if (n.name in favorites) Color(0xFFBC8E2C) else MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(21.dp)) }
                    }
                }
            }
        }
    }
}

@Composable private fun TrafficPage(repo: AppRepository, diagnostics: () -> Unit) {
    val traffic by repo.traffic.collectAsState()
    val history by repo.history.collectAsState()
    val status by repo.status.collectAsState()
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp), verticalArrangement = Arrangement.spacedBy(17.dp)) {
        PageHeading("流量", "每一份连接，都清晰可见")
        Panel {
            Muted("本次 VPN 会话累计")
            Text(formatBytes(traffic.uploadTotal + traffic.downloadTotal), fontSize = 36.sp, fontWeight = FontWeight.SemiBold)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Column { Muted("↑ 已上传"); Text(formatBytes(traffic.uploadTotal), fontWeight = FontWeight.Medium) }
                Column { Muted("↓ 已下载"); Text(formatBytes(traffic.downloadTotal), fontWeight = FontWeight.Medium) }
            }
        }
        Panel {
            SectionLabel("下载速率", "最近 60 秒")
            Text("${formatBytes(traffic.down)}/s", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.primary)
            val color = MaterialTheme.colorScheme.primary
            val faint = MaterialTheme.colorScheme.outlineVariant
            Canvas(Modifier.fillMaxWidth().height(130.dp)) {
                for (i in 0..3) drawLine(faint, androidx.compose.ui.geometry.Offset(0f, size.height * i / 3), androidx.compose.ui.geometry.Offset(size.width, size.height * i / 3), 1f)
                if (history.size > 1) {
                    val max = (history.maxOrNull() ?: 1).coerceAtLeast(1)
                    val path = Path()
                    history.forEachIndexed { i, value -> val x = size.width * i / (history.size - 1); val y = size.height - size.height * value.toFloat() / max; if (i == 0) path.moveTo(x, y) else path.lineTo(x, y) }
                    drawPath(path, color, style = Stroke(2.dp.toPx(), cap = StrokeCap.Round))
                }
            }
            Muted(if (status.phase == VpnPhase.CONNECTED) "数据来自 Mihomo 实际传输计数，单位 B/s。" else "连接 VPN 后显示真实速率。当前无实时采样。")
        }
        Panel {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { Text("活动连接"); Text("${traffic.connections}", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary) }
            Muted("仅统计当前 VPN 会话。应用自身的订阅下载与更新不计入 VPN 流量。")
        }
        OutlinedButton(diagnostics, Modifier.fillMaxWidth()) { Icon(Icons.Outlined.MedicalServices, null, Modifier.size(18.dp)); Text("查看连接诊断", Modifier.padding(start = 8.dp)) }
        Spacer(Modifier.height(12.dp))
    }
}

private val settingNames = listOf("外观与显示", "连接与启动", "订阅管理", "节点与智能选择", "场景策略", "分应用代理", "DNS 与分流", "核心管理", "流量与统计", "通知与快捷入口", "诊断与日志", "关于与许可")
private val settingIcons = listOf(Icons.Outlined.Palette, Icons.Outlined.PowerSettingsNew, Icons.Outlined.FolderOpen, Icons.Outlined.AutoAwesome,
    Icons.Outlined.Widgets, Icons.Outlined.Apps, Icons.Outlined.Dns, Icons.Outlined.Memory, Icons.AutoMirrored.Outlined.ShowChart,
    Icons.Outlined.NotificationsNone, Icons.Outlined.MedicalServices, Icons.Outlined.Info)

@Composable private fun SettingsPage(repo: AppRepository, detail: (String) -> Unit, restart: () -> Unit, message: (String) -> Unit) {
    Column(Modifier.fillMaxSize().padding(horizontal = 22.dp)) {
        PageHeading("设置", "按你的习惯，连接你的世界")
        LazyColumn(verticalArrangement = Arrangement.spacedBy(2.dp), contentPadding = PaddingValues(bottom = 22.dp)) {
            items(settingNames.indices.toList()) { i ->
                Surface(onClick = { detail(when (i) { 5 -> "apps"; 10 -> "diagnostics"; else -> settingNames[i] }) }, color = MaterialTheme.colorScheme.surface,
                    shape = RoundedCornerShape(if (i % 3 == 0) 18.dp else 5.dp)) {
                    Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(settingIcons[i], null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(22.dp))
                        Text(settingNames[i], Modifier.weight(1f).padding(start = 13.dp), fontSize = 14.sp)
                        Icon(Icons.Outlined.ChevronRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(19.dp))
                    }
                }
                if (i % 3 == 2) Spacer(Modifier.height(12.dp))
            }
        }
    }
}

@Composable private fun SettingDetail(repo: AppRepository, title: String, back: () -> Unit, restart: () -> Unit, message: (String) -> Unit) {
    val theme by repo.theme.collectAsState()
    val scenario by repo.scenario.collectAsState()
    val changes by repo.changes.collectAsState()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var dns by rememberSaveable { mutableStateOf(repo.string("dns")) }
    var testUrl by rememberSaveable { mutableStateOf(repo.string("testUrl", "https://www.gstatic.com/generate_204")) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        BackHeading(title, back)
        when (title) {
            "外观与显示" -> Panel {
                Text("主题", fontWeight = FontWeight.SemiBold)
                listOf("system" to "跟随系统", "light" to "浅色", "dark" to "深色").forEach { (value, label) ->
                    Row(Modifier.fillMaxWidth().clickable { repo.setTheme(value) }, verticalAlignment = Alignment.CenterVertically) { RadioButton(theme == value, { repo.setTheme(value) }); Text(label) }
                }
                Muted("采用系统字体，支持系统字号与无障碍缩放。")
            }
            "连接与启动" -> Panel {
                Text("连接控制", fontWeight = FontWeight.SemiBold)
                Muted("VPN 由系统授权后启动前台服务。授权取消不会建立虚拟网卡。应用进程退出后由系统关闭 VPN。")
                Button({ restart(); message("已请求重新连接") }) { Text("重新连接") }
                Muted("网络切换后更新底层网络与系统 DNS。IPv6 当前由 VPN 阻止，避免未代理流量旁路。")
            }
            "订阅管理" -> Panel { Text("校验后保存", fontWeight = FontWeight.SemiBold); Muted("支持 HTTPS 链接、YAML 文件和二维码。配置下载、解析或保存失败时保留原订阅。订阅地址与配置只保存在应用私有目录，关闭云备份。"); Text("${repo.profiles.value.size} 份本地订阅") }
            "节点与智能选择" -> Panel {
                Text("同一地址测试延迟", fontWeight = FontWeight.SemiBold)
                OutlinedTextField(testUrl, { testUrl = it }, label = { Text("测试地址") }, modifier = Modifier.fillMaxWidth())
                Button({ if (!testUrl.startsWith("https://")) message("请输入 HTTPS 地址") else { repo.setString("testUrl", testUrl); message("测速地址已保存") } }) { Text("保存") }
                Muted("通过真实节点发起请求，超时为 5 秒。智能推荐从本次有效样本中选择最低延迟节点，可手动覆盖。单次延迟不能证明吞吐和稳定性。")
            }
            "场景策略" -> Panel {
                Text("当前使用场景", fontWeight = FontWeight.SemiBold)
                listOf("日常", "AI办公", "影音", "游戏").forEach { label ->
                    val apply = { scope.launch { runCatching { repo.setScenario(label) }.onFailure { message(it.message ?: "切换失败") } }; Unit }
                    Row(Modifier.fillMaxWidth().clickable(onClick = apply), verticalAlignment = Alignment.CenterVertically) { RadioButton(scenario == label, apply); Text(label) }
                }
                Muted("场景用于分别保存偏好线路，实际分流沿用订阅规则。可在节点页为当前场景选择线路。")
            }
            "DNS 与分流" -> Panel {
                Text("上游 DNS", fontWeight = FontWeight.SemiBold)
                OutlinedTextField(dns, { dns = it }, label = { Text("留空使用底层网络 DNS") }, supportingText = { Text("多个 IPv4 地址用英文逗号分隔") }, modifier = Modifier.fillMaxWidth())
                Button({
                    val valid = dns.isBlank() || dns.split(',').all { part -> part.trim().split('.').let { it.size == 4 && it.all { octet -> octet.toIntOrNull() in 0..255 } } }
                    if (valid) { repo.setString("dns", dns); restart(); message("DNS 已保存") } else message("请输入有效 IPv4 地址")
                }) { Text("保存并应用") }
                Muted("DNS 请求由 TUN 接管。分流使用订阅中的规则，平台控制 TUN、监听器和文件路径。")
            }
            "核心管理" -> Panel {
                Text("Mihomo", fontWeight = FontWeight.SemiBold); Text("v1.19.35 · af0c8cd6")
                Muted("原生库支持 arm64-v8a 与 x86_64。Android 管理 VPN 和应用名单，Mihomo 负责代理、规则、DNS 与传输。")
                HorizontalDivider()
                listOf("mihomo" to "Mihomo 兼容宿主", "luckycore" to "LuckyCore 兼容模式").forEach { (value, label) ->
                    Row(Modifier.fillMaxWidth().clickable {
                        runCatching { repo.setEngine(value) }.onSuccess { restart(); message("核心模式已保存") }.onFailure { message(it.message ?: "切换失败") }
                    }, verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(repo.string("engine", "mihomo") == value, {
                            runCatching { repo.setEngine(value) }.onSuccess { restart(); message("核心模式已保存") }.onFailure { message(it.message ?: "切换失败") }
                        }); Text(label)
                    }
                }
                Muted("LuckyCore 为实验性 Hysteria2 生命周期兼容。两种模式共用 Mihomo 的 TUN、DNS、规则和受控 sing-quic 补丁。其他协议保持原实现，暂无提速结论。")
                Muted("连接中切换会重新连接，现有连接会中断。启动失败自动回退，网络不通时可手动选回 Mihomo。")
            }
            "流量与统计" -> Panel { Text("数据口径", fontWeight = FontWeight.SemiBold); Muted("上传、下载与活动连接来自 Mihomo。速率每秒采样，曲线保留最近 60 个样本。累计数据限本次 VPN 会话，断开后保留显示，重新连接重新计数。") }
            "通知与快捷入口" -> Panel {
                Text("连接随手可达", fontWeight = FontWeight.SemiBold)
                Muted("长按桌面图标可连接。可从系统快捷设置编辑器添加“好运加速”磁贴，或在桌面添加好运小组件。快捷入口会打开应用并走系统授权。")
                OutlinedButton({ context.startActivity(Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, context.packageName)) }) { Text("系统通知设置") }
            }
            "关于与许可" -> Panel {
                Image(painterResource(R.drawable.lucky_icon), "好运标志", Modifier.size(72.dp).clip(RoundedCornerShape(20.dp)))
                Text("好运加速器", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Text("Android ${BuildConfig.VERSION_NAME} · 候选版")
                Muted("Mihomo 基于 GPL-3.0。应用源码、原生桥接与构建说明随候选交付，第三方组件保持各自许可。")
                Text("Jetpack Compose · Kotlin · Mihomo", fontSize = 12.sp)
            }
        }
        Spacer(Modifier.height(15.dp))
    }
}

@Composable private fun AppsPage(repo: AppRepository, back: () -> Unit, restart: () -> Unit, message: (String) -> Unit) {
    val context = LocalContext.current
    var apps by remember { mutableStateOf<List<Pair<String,String>>>(emptyList()) }
    var mode by rememberSaveable { mutableStateOf(repo.appMode.value) }
    var selected by remember { mutableStateOf(repo.appPackages.value) }
    var query by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) {
        apps = withContext(Dispatchers.IO) {
            val pm = context.packageManager
            pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), PackageManager.MATCH_ALL)
                .map { it.activityInfo.packageName to it.loadLabel(pm).toString() }.distinctBy { it.first }
                .filter { it.first != context.packageName }.sortedBy { it.second }
        }
    }
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        BackHeading("分应用代理", back)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("all" to "全部应用", "include" to "仅代理所选", "exclude" to "绕过所选").forEach { (value, label) -> FilterChip(mode == value, { mode = value }, label = { Text(label) }) }
        }
        OutlinedTextField(query, { query = it }, placeholder = { Text("搜索应用") }, leadingIcon = { Icon(Icons.Outlined.Search, null) }, singleLine = true, modifier = Modifier.fillMaxWidth())
        Muted("已选择 ${selected.size} 个应用。允许与排除名单互斥，保存后重连生效。")
        Button({ runCatching { repo.saveAppScope(mode, selected) }.onSuccess { restart(); message("分应用规则已保存") }.onFailure { message(it.message ?: "保存失败") } }, Modifier.fillMaxWidth()) { Text("保存并应用") }
        LazyColumn {
            items(apps.filter { it.second.contains(query, true) || it.first.contains(query, true) }, key = { it.first }) { (pkg, name) ->
                Row(Modifier.fillMaxWidth().clickable(enabled = mode != "all") { selected = if (pkg in selected) selected - pkg else selected + pkg }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(pkg in selected, { selected = if (it) selected + pkg else selected - pkg }, enabled = mode != "all")
                    Column(Modifier.weight(1f)) { Text(name, fontSize = 14.sp); Muted(pkg) }
                }
            }
        }
    }
}

@Composable private fun DiagnosticsPage(repo: AppRepository, back: () -> Unit, message: (String) -> Unit) {
    val events by repo.events.collectAsState()
    val status by repo.status.collectAsState()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val create = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) { uri ->
        if (uri != null) scope.launch {
            runCatching { withContext(Dispatchers.IO) {
                val output = context.contentResolver.openOutputStream(uri) ?: error("无法打开目标文件")
                output.bufferedWriter(Charsets.UTF_8).use { it.write(repo.diagnostics()) }
            } }.onSuccess { message("脱敏诊断已导出") }.onFailure { message("诊断导出失败，请检查目标文件权限与空间") }
        }
    }
    Column(Modifier.fillMaxSize().padding(horizontal = 18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        BackHeading("诊断与日志", back)
        Panel { Text(status.message, fontWeight = FontWeight.SemiBold); Muted("Mihomo v1.19.35 · Android API ${android.os.Build.VERSION.SDK_INT}"); Muted("诊断仅包含状态、时间和通用事件，不包含订阅地址、节点凭据或访问记录。") }
        OutlinedButton({ create.launch("好运加速器-诊断.txt") }, Modifier.fillMaxWidth()) { Icon(Icons.Outlined.FileDownload, null, Modifier.size(18.dp)); Text("导出脱敏诊断", Modifier.padding(start = 8.dp)) }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (events.isEmpty()) item { Muted("还没有连接事件。") }
            items(events) { Text(it, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(vertical = 5.dp)) }
        }
    }
}
