package com.lucky.accelerator.data

import org.json.JSONArray
import org.json.JSONObject

enum class VpnPhase { DISCONNECTED, CONNECTING, CONNECTED, STOPPING, ERROR }
data class VpnStatus(val phase: VpnPhase = VpnPhase.DISCONNECTED, val message: String = "未连接", val started: Long = 0)
data class Traffic(val up: Long = 0, val down: Long = 0, val uploadTotal: Long = 0, val downloadTotal: Long = 0, val connections: Int = 0)
data class Profile(
    val id: String, val name: String, val source: String, val updated: Long,
    val config: String, val nodes: List<String>, val usage: String = ""
) {
    fun json() = JSONObject().put("id", id).put("name", name).put("source", source)
        .put("updated", updated).put("config", config).put("nodes", JSONArray(nodes)).put("usage", usage)
    companion object {
        fun from(j: JSONObject) = Profile(j.getString("id"), j.getString("name"), j.optString("source"),
            j.getLong("updated"), j.getString("config"), j.getJSONArray("nodes").strings(), j.optString("usage"))
    }
}
data class Node(val name: String, val type: String = "", val delay: Int? = null, val group: Boolean = false, val members: List<String> = emptyList(), val selected: String = "")
fun JSONArray.strings() = (0 until length()).map { getString(it) }
fun formatBytes(value: Long): String = when {
    value >= 1024L * 1024 * 1024 -> "%.2f GB".format(value / (1024.0 * 1024 * 1024))
    value >= 1024L * 1024 -> "%.1f MB".format(value / (1024.0 * 1024))
    value >= 1024 -> "%.1f KB".format(value / 1024.0)
    else -> "$value B"
}
