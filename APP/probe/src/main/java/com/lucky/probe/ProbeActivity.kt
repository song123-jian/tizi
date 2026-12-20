package com.lucky.probe

import android.app.Activity
import android.os.Bundle
import android.os.ResultReceiver
import android.widget.TextView
import org.json.JSONObject
import java.net.*
import java.io.File

/** Separate UID exercises the VPN as an ordinary Android application. Test APK only. */
class ProbeActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(TextView(this).apply { text = "正在执行受控 TCP / UDP / DNS 验收" })
        @Suppress("DEPRECATION")
        val receiver = intent.getParcelableExtra<ResultReceiver>("receiver")
        val host = intent.getStringExtra("host") ?: "10.0.2.2"
        val port = intent.getIntExtra("port", 18080)
        val udpPort = intent.getIntExtra("udpPort", 18081)
        val dnsName = intent.getStringExtra("dnsName") ?: "example.com"
        val output = Bundle()
        Thread {
            val start = System.nanoTime()
            fun check(name: String, operation: () -> String) {
                val began = System.nanoTime()
                try { output.putString(name, operation()) }
                catch (e: Exception) { output.putString(name, "ERROR ${e.javaClass.simpleName} ${e.message}") }
                finally { output.putLong("${name}Ms", (System.nanoTime() - began) / 1_000_000) }
            }
            check("tcp") {
                val connection = URL("http://$host:$port/payload").openConnection() as HttpURLConnection
                try {
                    connection.connectTimeout = 5000
                    connection.readTimeout = 5000
                    val bytes = connection.inputStream.use { it.readBytes() }
                    require(bytes.size == 1024 * 1024 && bytes.all { it == 76.toByte() }) { "Payload mismatch ${bytes.size}" }
                    "OK ${bytes.size}"
                } finally { connection.disconnect() }
            }
            check("udp") {
                DatagramSocket().use { socket ->
                    socket.soTimeout = 5000
                    val message = "lucky-udp-acceptance".toByteArray()
                    socket.send(DatagramPacket(message, message.size, InetAddress.getByName(host), udpPort))
                    val packet = DatagramPacket(ByteArray(256), 256)
                    socket.receive(packet)
                    require(String(packet.data, 0, packet.length) == "lucky-udp-acceptance") { "UDP payload mismatch" }
                    "OK ${packet.length}"
                }
            }
            check("dns") { InetAddress.getAllByName(dnsName).joinToString { it.hostAddress ?: "" }.also { require(it.isNotBlank()) }.let { "OK $it" } }
            output.putLong("elapsedMs", (System.nanoTime() - start) / 1_000_000)
            val json = JSONObject().apply { output.keySet().forEach { key -> put(key, output.get(key)) } }
            File(filesDir, "last-result.json").writeText(json.toString(), Charsets.UTF_8)
            receiver?.send(Activity.RESULT_OK, output)
            runOnUiThread { finish() }
        }.start()
    }
}
