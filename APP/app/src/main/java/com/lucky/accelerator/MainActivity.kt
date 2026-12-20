package com.lucky.accelerator

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import com.lucky.accelerator.data.VpnPhase
import com.lucky.accelerator.data.VpnStatus
import com.lucky.accelerator.ui.LuckyRoot
import com.lucky.accelerator.vpn.LuckyVpnService
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

class MainActivity : ComponentActivity() {
    private val repo get() = (application as LuckyApp).repository
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }
    private val vpnPermission = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (it.resultCode == Activity.RESULT_OK) beginVpn()
        else {
            repo.status.value = VpnStatus(VpnPhase.DISCONNECTED, "VPN 授权已取消")
            repo.event("用户取消 VPN 授权")
        }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { LuckyRoot(repo, ::toggleVpn, ::restartVpn) }
        if (intent.action == "com.lucky.CONNECT") toggleVpn()
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == "com.lucky.CONNECT") toggleVpn()
    }
    private fun beginVpn() {
        runCatching {
            repo.markConnecting()
            if (Build.VERSION.SDK_INT >= 33) notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
            LuckyVpnService.start(this)
        }.onFailure {
            repo.status.value = VpnStatus(VpnPhase.ERROR, it.message ?: "无法启动 VPN 服务")
        }
    }
    private fun toggleVpn() {
        when (repo.status.value.phase) {
            VpnPhase.CONNECTED -> LuckyVpnService.stop(this)
            VpnPhase.CONNECTING, VpnPhase.STOPPING -> Unit
            else -> {
                if (repo.active == null) {
                    repo.status.value = VpnStatus(VpnPhase.DISCONNECTED, "请先在订阅页导入配置")
                    return
                }
                val prepare = VpnService.prepare(this)
                if (prepare == null) beginVpn() else vpnPermission.launch(prepare)
            }
        }
    }
    private fun restartVpn() {
        if (repo.status.value.phase != VpnPhase.CONNECTED) return
        LuckyVpnService.restart(this)
    }
}
