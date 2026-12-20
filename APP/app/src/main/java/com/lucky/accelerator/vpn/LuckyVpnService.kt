package com.lucky.accelerator.vpn

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.VpnService
import android.os.Build
import android.os.ParcelFileDescriptor
import com.lucky.accelerator.LuckyApp
import com.lucky.accelerator.MainActivity
import com.lucky.accelerator.R
import com.lucky.accelerator.core.NativeBridge
import com.lucky.accelerator.data.Traffic
import com.lucky.accelerator.data.VpnPhase
import com.lucky.accelerator.data.VpnStatus
import com.lucky.accelerator.platform.LuckyWidget
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

class LuckyVpnService : VpnService() {
    private val repo get() = (application as LuckyApp).repository
    private val worker = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    private val scope = CoroutineScope(SupervisorJob() + worker)
    private val generation = generations.incrementAndGet()
    private val lock = Mutex()
    private var ownsCore = false
    @Volatile private var destroyed = false
    @Volatile private var stopRequested = false
    private var tun: ParcelFileDescriptor? = null
    private var ticker: Job? = null
    private var watching = false
    private var startedAt = 0L
    private val manager get() = getSystemService(ConnectivityManager::class.java)
    @Volatile private var underlying: Network? = null

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { updateNetwork() }
        override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) { updateNetwork() }
        override fun onLost(network: Network) { updateNetwork() }
    }

    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "VPN 连接状态", NotificationManager.IMPORTANCE_LOW))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            stopRequested = true
            repo.status.value = repo.status.value.copy(phase = VpnPhase.STOPPING, message = "正在断开")
            scope.launch { lock.withLock { disconnect(); stopSelfResult(startId) } }
            return START_NOT_STICKY
        }
        stopRequested = false
        try {
            val notification = notification(if (repo.status.value.phase == VpnPhase.CONNECTED && intent?.action != RESTART) "已连接 · ${engineLabel()}" else "正在连接")
            if (Build.VERSION.SDK_INT >= 34) startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED)
            else startForeground(ID, notification)
        } catch (e: Exception) {
            repo.status.value = VpnStatus(VpnPhase.ERROR, "无法启动前台 VPN，请重新授权")
            stopSelf()
            return START_NOT_STICKY
        }
        scope.launch {
            lock.withLock {
                if (intent?.action == RESTART) releaseResources()
                if (tun != null) return@withLock
                if (destroyed || stopRequested) return@withLock
                connect(startId)
            }
        }
        return START_NOT_STICKY
    }

    // Called by JNI on Go worker threads. Never bind the entire app process to a network.
    @Suppress("unused")
    fun protectFromNative(fd: Int): Boolean = !destroyed && protect(fd)

    @Suppress("DEPRECATION")
    private fun chooseUnderlying(): Network? = manager.allNetworks.mapNotNull { network ->
        val caps = manager.getNetworkCapabilities(network) ?: return@mapNotNull null
        if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return@mapNotNull null
        val score = (if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) 100 else 0) + when {
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> 40
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> 30
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> 20
            else -> 0
        }
        network to score
    }.maxByOrNull { it.second }?.first

    private fun currentDns(): List<String> {
        val configured = repo.string("dns", "").trim()
        if (configured.isNotEmpty()) return configured.split(',').map { it.trim() }.filter { it.isNotEmpty() }
        val network = underlying ?: chooseUnderlying()
        return network?.let { manager.getLinkProperties(it)?.dnsServers?.mapNotNull { a -> a.hostAddress } }
            ?.filter { ':' !in it }?.takeIf { it.isNotEmpty() } ?: listOf("1.1.1.1", "223.5.5.5")
    }

    private fun updateNetwork() {
        if (destroyed) return
        scope.launch {
            lock.withLock {
                if (tun != null && !destroyed) {
                    val next = chooseUnderlying()
                    if (next != underlying) repo.event(if (next == null) "底层网络断开，等待恢复" else "底层网络已更新")
                    underlying = next
                    setUnderlyingNetworks(next?.let { arrayOf(it) } ?: emptyArray())
                    runCatching { NativeBridge.call(7, JSONObject().put("dns", JSONArray(currentDns()))) }
                    repo.status.value = repo.status.value.copy(message = if (next == null) "VPN 已建立，等待底层网络" else "VPN 已建立")
                }
            }
        }
    }

    private fun engineLabel() = if (repo.string("engine", "mihomo") == "luckycore") "LuckyCore 兼容" else "Mihomo"

    private suspend fun connect(startId: Int) {
        try {
            check(prepare(this) == null) { "VPN 授权已失效" }
            val profile = repo.markConnecting()
            val packages = repo.appPackages.value - packageName
            check(repo.appMode.value != "include" || packages.isNotEmpty()) { "至少选择一个其他应用" }
            underlying = chooseUnderlying()
            val builder = Builder().setSession("好运加速器").setMtu(1500)
                .addAddress("172.19.0.1", 30).addRoute("0.0.0.0", 0).addDnsServer("172.19.0.2")
                .setBlocking(false)
                .setConfigureIntent(openIntent())
            if (Build.VERSION.SDK_INT >= 29) builder.setMetered(false)
            underlying?.let { builder.setUnderlyingNetworks(arrayOf(it)) }
            when (repo.appMode.value) {
                "include" -> packages.forEach { builder.addAllowedApplication(it) }
                "exclude" -> {
                    builder.addDisallowedApplication(packageName)
                    repo.appPackages.value.filter { it != packageName }.forEach { builder.addDisallowedApplication(it) }
                }
                else -> builder.addDisallowedApplication(packageName)
            }
            synchronized(coreOwnership) {
                check(!destroyed && !stopRequested) { "连接已取消" }
                NativeBridge.bind(this)
                ownsCore = true
                tun = builder.establish() ?: error("系统未建立 VPN，请重新授权")
                val request = JSONObject().put("config", profile.config).put("home", repo.coreHome)
                    .put("fd", tun!!.fd).put("dns", JSONArray(currentDns())).put("engine", repo.string("engine", "mihomo")).put("mode", repo.routingMode.value)
                try { NativeBridge.call(1, request) }
                catch (failure: Exception) {
                    if (repo.string("engine", "mihomo") != "luckycore") throw failure
                    NativeBridge.call(2)
                    repo.setString("engine", "mihomo")
                    repo.event("LuckyCore 启动失败，已回退 Mihomo")
                    NativeBridge.call(1, request.put("engine", "mihomo"))
                }
                repo.applySelection()
            }
            check(!destroyed && !stopRequested) { "连接已取消" }
            repo.traffic.value = Traffic()
            repo.history.value = emptyList()
            startedAt = System.currentTimeMillis()
            repo.status.value = VpnStatus(VpnPhase.CONNECTED, "VPN 已建立", startedAt)
            repo.event("VPN 已连接，Android TUN 与 ${engineLabel()} 已就绪")
            getSystemService(NotificationManager::class.java).notify(ID, notification("已连接 · ${engineLabel()}"))
            if (!watching) {
                manager.registerNetworkCallback(NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build(), callback)
                watching = true
            }
            LuckyWidget.refresh(this)
            ticker = scope.launch {
                while (isActive) {
                    runCatching {
                        val j = NativeBridge.call(3)
                        val traffic = Traffic(j.optLong("upload"), j.optLong("download"), j.optLong("uploadTotal"), j.optLong("downloadTotal"), j.optInt("connections"))
                        repo.traffic.value = traffic
                        repo.history.value = (repo.history.value + traffic.down).takeLast(60)
                    }
                    delay(1000)
                }
            }
        } catch (e: Exception) {
            releaseResources()
            if (generation == generations.get()) repo.status.value = if (destroyed || stopRequested) VpnStatus() else VpnStatus(VpnPhase.ERROR, e.message ?: "连接失败")
            repo.event("VPN 启动失败，资源已释放")
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelfResult(startId)
        }
    }

    private fun releaseResources() {
        ticker?.cancel()
        ticker = null
        if (watching) { runCatching { manager.unregisterNetworkCallback(callback) }; watching = false }
        synchronized(coreOwnership) {
            if (ownsCore) {
                runCatching { NativeBridge.call(2) }
                NativeBridge.bind(null)
                ownsCore = false
            }
            runCatching { tun?.close() }
            tun = null
        }
        underlying = null
    }

    private fun disconnect() {
        repo.status.value = VpnStatus(VpnPhase.STOPPING, "正在断开")
        releaseResources()
        if (generation == generations.get()) repo.status.value = VpnStatus()
        repo.traffic.value = repo.traffic.value.copy(up = 0, down = 0, connections = 0)
        repo.event("VPN 已断开，虚拟网卡已释放")
        LuckyWidget.refresh(this)
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    override fun onRevoke() {
        stopRequested = true
        repo.event("系统已撤销 VPN 授权")
        scope.launch { lock.withLock { disconnect(); stopSelf() } }
    }

    override fun onDestroy() {
        destroyed = true
        scope.launch {
            lock.withLock {
                releaseResources()
                if (generation == generations.get() && repo.status.value.phase != VpnPhase.ERROR) repo.status.value = VpnStatus()
            }
            scope.cancel()
            worker.close()
        }
        super.onDestroy()
    }

    private fun openIntent() = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    private fun notification(text: String): Notification {
        val stop = PendingIntent.getService(this, 1, Intent(this, LuckyVpnService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return Notification.Builder(this, CHANNEL).setContentTitle("好运加速器").setContentText(text)
            .setSmallIcon(R.drawable.ic_notification).setContentIntent(openIntent()).setOngoing(true)
            .addAction(Notification.Action.Builder(null, "断开", stop).build()).build()
    }

    companion object {
        const val START = "com.lucky.START"
        const val STOP = "com.lucky.STOP"
        const val RESTART = "com.lucky.RESTART"
        private const val CHANNEL = "lucky_vpn"
        private const val ID = 7
        private val generations = AtomicLong()
        private val coreOwnership = Any()
        fun start(context: Context) = context.startForegroundService(Intent(context, LuckyVpnService::class.java).setAction(START))
        fun stop(context: Context) = context.startService(Intent(context, LuckyVpnService::class.java).setAction(STOP))
        fun restart(context: Context) = context.startForegroundService(Intent(context, LuckyVpnService::class.java).setAction(RESTART))
    }
}
