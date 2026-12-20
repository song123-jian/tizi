package com.lucky.accelerator.data

import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

class NodeDelayTesterTest {
    @Test fun boundedWorkersMergeResultsAndFailures() = runBlocking {
        val active = AtomicInteger()
        val maximum = AtomicInteger()
        val output = mutableMapOf<String, Int>()
        val progress = mutableListOf<DelayProgress>()
        NodeDelayTester().run((1..20).map(Int::toString), test = { name ->
            val count = active.incrementAndGet()
            maximum.updateAndGet { maxOf(it, count) }
            try { delay(20); if (name == "7") error("controlled failure") else name.toInt() }
            finally { active.decrementAndGet() }
        }, result = { name, delay, state -> output[name] = delay; progress.add(state) })
        assertEquals(4, maximum.get())
        assertEquals(0, active.get())
        assertEquals(20, output.size)
        assertEquals(-1, output["7"])
        assertEquals((1..20).toList(), progress.map { it.completed })
        assertEquals(DelayProgress(20, 20, 1), progress.last())
    }

    @Test fun cancellationStopsQueueAndResults() = runBlocking {
        val started = AtomicInteger()
        val completed = AtomicInteger()
        val job = launch {
            NodeDelayTester().run((1..84).map(Int::toString), test = {
                started.incrementAndGet(); delay(5000); 1
            }, result = { _, _, _ -> completed.incrementAndGet() })
        }
        withTimeout(2000) { while (started.get() != 4) delay(5) }
        job.cancelAndJoin()
        assertEquals(4, started.get())
        assertEquals(0, completed.get())
        assertTrue(job.isCompleted)
    }

    @Test fun duplicateNamesAreTestedOnce() = runBlocking {
        val names = mutableListOf<String>()
        NodeDelayTester().run(listOf("A", "A", "B"), test = { 12 }, result = { name, _, _ -> names.add(name) })
        assertEquals(setOf("A", "B"), names.toSet())
        assertEquals(2, names.size)
    }

    @Test fun fourWorkersHaveComparableCorrectnessAndLowerControlledElapsed() = runBlocking {
        val names = (1..12).map(Int::toString)
        val times = mutableMapOf<Int, MutableList<Long>>()
        for (workers in listOf(1, 4, 4, 1)) {
            val results = mutableMapOf<String, Int>()
            val start = System.nanoTime()
            NodeDelayTester(workers).run(names, test = { delay(80); it.toInt() }, result = { name, value, _ -> results[name] = value })
            times.getOrPut(workers) { mutableListOf() }.add((System.nanoTime() - start) / 1_000_000)
            assertEquals(names.associateWith(String::toInt), results)
        }
        println("CONTROLLED_DELAY_WORKERS $times")
        assertTrue(times.getValue(4).average() < times.getValue(1).average() * 0.7)
    }
}
