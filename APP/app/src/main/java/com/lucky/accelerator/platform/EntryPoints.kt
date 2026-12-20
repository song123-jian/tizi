package com.lucky.accelerator.platform

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.widget.RemoteViews
import com.lucky.accelerator.LuckyApp
import com.lucky.accelerator.MainActivity
import com.lucky.accelerator.R
import com.lucky.accelerator.data.VpnPhase

class LuckyTileService : TileService() {
    override fun onStartListening() {
        val connected = (application as LuckyApp).repository.status.value.phase == VpnPhase.CONNECTED
        qsTile.state = if (connected) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        qsTile.subtitle = if (connected) "已连接" else "未连接"
        qsTile.updateTile()
    }
    override fun onClick() {
        val intent = Intent(this, MainActivity::class.java).setAction("com.lucky.CONNECT").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pending = PendingIntent.getActivity(this, 41, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        if (android.os.Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(pending)
        else @Suppress("DEPRECATION") startActivityAndCollapse(intent)
    }
}

class LuckyWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) = refresh(context)
    companion object {
        fun refresh(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, LuckyWidget::class.java))
            val repo = (context.applicationContext as LuckyApp).repository
            val views = RemoteViews(context.packageName, R.layout.lucky_widget)
            val intent = Intent(context, MainActivity::class.java).setAction("com.lucky.CONNECT")
            views.setOnClickPendingIntent(R.id.widget_root, PendingIntent.getActivity(context, 42, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            views.setTextViewText(R.id.widget_status, if (repo.status.value.phase == VpnPhase.CONNECTED) "已连接 · 轻点管理" else "轻点连接")
            manager.updateAppWidget(ids, views)
        }
    }
}
