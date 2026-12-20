package com.lucky.accelerator.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicInteger

data class DelayProgress(val completed: Int = 0, val total: Int = 0, val failed: Int = 0)

class NodeDelayTester(private val parallelism: Int = 4) {
    init { require(parallelism in 1..4) }

    suspend fun run(names: List<String>, test: suspend (String) -> Int, result: (String, Int, DelayProgress) -> Unit) = coroutineScope {
        val queue = names.distinct()
        val next = AtomicInteger()
        val results = Any()
        var completed = 0
        var failed = 0
        repeat(minOf(parallelism, queue.size)) {
            launch(Dispatchers.IO) {
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val name = queue.getOrNull(next.getAndIncrement()) ?: break
                    val delay = try { test(name) } catch (cancelled: CancellationException) { throw cancelled } catch (_: Exception) { -1 }
                    currentCoroutineContext().ensureActive()
                    synchronized(results) {
                        completed++
                        if (delay < 0) failed++
                        result(name, delay, DelayProgress(completed, queue.size, failed))
                    }
                }
            }
        }
    }
}
