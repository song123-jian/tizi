package com.lucky.accelerator.data

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URI
import java.util.concurrent.atomic.AtomicReference

enum class ImportStage(val label: String) {
    CONNECTING("正在连接"), DOWNLOADING("正在下载"), VALIDATING("正在校验"), SAVING("正在保存")
}

data class ImportProgress(val stage: ImportStage = ImportStage.CONNECTING, val bytes: Int = 0, val total: Long = -1)
data class SubscriptionBody(val text: String, val usage: String)

/** Explicit UI cancellation and the atomic save share one commit boundary. */
class ImportSession {
    private var cancelled = false
    private var committing = false
    @Synchronized fun cancel(): Boolean {
        if (committing) return false
        cancelled = true
        return true
    }
    @Synchronized fun check() { if (cancelled) throw CancellationException("导入已取消") }
    @Synchronized fun <T> commit(block: () -> T): T {
        check()
        committing = true
        return block()
    }
}

/** A single download deadline covers all redirects and response bytes. */
class SubscriptionDownload(
    private val userAgent: String,
    private val totalTimeoutMs: Long = 30_000,
    private val connectTimeoutMs: Int = 10_000,
    private val readTimeoutMs: Int = 20_000
) {
    suspend fun fetch(address: String, progress: (ImportProgress) -> Unit = {}): SubscriptionBody {
        val uri = URI(address.trim())
        require(uri.scheme == "https" && uri.host != null && uri.userInfo == null) { "订阅地址需要使用 HTTPS" }
        try {
            return withTimeout(totalTimeoutMs) {
                coroutineScope {
                    val connection = AtomicReference<HttpURLConnection?>()
                    // Cancellation must disconnect blocking I/O, including a slow response body.
                    val closer = launch(Dispatchers.IO, start = CoroutineStart.UNDISPATCHED) {
                        try { awaitCancellation() } finally { connection.get()?.disconnect() }
                    }
                    try {
                        withContext(Dispatchers.IO) {
                            var current = uri
                            for (redirect in 0..4) {
                                currentCoroutineContext().ensureActive()
                                progress(ImportProgress())
                                val c = current.toURL().openConnection() as HttpURLConnection
                                connection.set(c)
                                try {
                                    currentCoroutineContext().ensureActive()
                                    c.instanceFollowRedirects = false
                                    c.connectTimeout = connectTimeoutMs
                                    c.readTimeout = readTimeoutMs
                                    c.useCaches = false
                                    c.setRequestProperty("User-Agent", userAgent)
                                    c.setRequestProperty("Accept-Encoding", "identity")
                                    val code = c.responseCode
                                    if (code in listOf(301, 302, 303, 307, 308)) {
                                        require(redirect < 4) { "订阅重定向过多" }
                                        current = current.resolve(c.getHeaderField("Location") ?: error("订阅重定向无效"))
                                        require(current.scheme == "https" && current.host != null && current.userInfo == null) { "拒绝不安全的重定向" }
                                        continue
                                    }
                                    check(code in 200..299) { "订阅服务器返回 $code" }
                                    val total = c.contentLengthLong
                                    require(total <= 8L * 1024 * 1024) { "订阅超过 8 MB" }
                                    val context = currentCoroutineContext()
                                    progress(ImportProgress(ImportStage.DOWNLOADING, total = total))
                                    val bytes = c.inputStream.use { stream ->
                                        stream.readBounded(onRead = { count ->
                                            context.ensureActive()
                                            progress(ImportProgress(ImportStage.DOWNLOADING, count, total))
                                        })
                                    }
                                    context.ensureActive()
                                    return@withContext SubscriptionBody(bytes.toString(Charsets.UTF_8), c.getHeaderField("subscription-userinfo") ?: "")
                                } finally {
                                    connection.compareAndSet(c, null)
                                    c.disconnect()
                                }
                            }
                            error("订阅下载失败")
                        }
                    } finally { closer.cancelAndJoin() }
                }
            }
        } catch (timeout: TimeoutCancellationException) {
            currentCoroutineContext().ensureActive()
            throw SocketTimeoutException("订阅下载超过总时限").apply { initCause(timeout) }
        }
    }
}
