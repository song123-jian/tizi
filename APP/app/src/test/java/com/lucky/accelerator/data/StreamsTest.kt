package com.lucky.accelerator.data

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream

class StreamsTest {
    @Test fun exactLimitIsAccepted() {
        val data = ByteArray(32) { it.toByte() }
        assertArrayEquals(data, ByteArrayInputStream(data).readBounded(32))
    }
    @Test fun oversizeIsRejected() {
        assertThrows(IllegalArgumentException::class.java) { ByteArrayInputStream(ByteArray(33)).readBounded(32) }
    }
    @Test fun emptyIsAccepted() {
        assertEquals(0, ByteArrayInputStream(byteArrayOf()).readBounded(32).size)
    }
}
