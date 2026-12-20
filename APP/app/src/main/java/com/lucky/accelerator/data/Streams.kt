package com.lucky.accelerator.data

import java.io.ByteArrayOutputStream
import java.io.InputStream

fun InputStream.readBounded(limit: Int = 8 * 1024 * 1024, onRead: (Int) -> Unit = {}): ByteArray {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (true) {
        val count = read(buffer, 0, minOf(buffer.size, limit + 1 - output.size()))
        if (count == -1) return output.toByteArray()
        if (count == 0) continue
        output.write(buffer, 0, count)
        require(output.size() <= limit) { "文件超过 8 MB" }
        onRead(output.size())
    }
}
