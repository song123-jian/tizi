package com.lucky.accelerator.ui

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.graphics.Color
import androidx.core.view.WindowCompat

val LuckyGreen = Color(0xFF138A57)
val LuckyMint = Color(0xFFB9F5CF)
private val Light = lightColorScheme(
    primary = LuckyGreen, onPrimary = Color.White, primaryContainer = Color(0xFFD5F4E1),
    onPrimaryContainer = Color(0xFF123D2E), secondary = Color(0xFF52705F),
    background = Color(0xFFF4F7F4), surface = Color.White, surfaceVariant = Color(0xFFEDF2ED),
    onSurface = Color(0xFF192D25), onSurfaceVariant = Color(0xFF6D7D73), outlineVariant = Color(0xFFE2E9E2)
)
private val Dark = darkColorScheme(
    primary = Color(0xFF83DEAA), onPrimary = Color(0xFF00391E), primaryContainer = Color(0xFF174C36),
    onPrimaryContainer = LuckyMint, secondary = Color(0xFFAFCAB8),
    background = Color(0xFF101B16), surface = Color(0xFF18271F), surfaceVariant = Color(0xFF24352B),
    onSurface = Color(0xFFE5EFE7), onSurfaceVariant = Color(0xFFA0B6A7), outlineVariant = Color(0xFF31483A)
)

@Composable fun LuckyTheme(mode: String, content: @Composable () -> Unit) {
    val dark = mode == "dark" || mode == "system" && isSystemInDarkTheme()
    val activity = LocalActivity.current
    SideEffect {
        activity?.window?.let { window ->
            WindowCompat.getInsetsController(window, window.decorView).apply {
                isAppearanceLightStatusBars = !dark
                isAppearanceLightNavigationBars = !dark
            }
        }
    }
    MaterialTheme(colorScheme = if (dark) Dark else Light, content = content)
}
