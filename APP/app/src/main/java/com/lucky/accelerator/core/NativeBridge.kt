package com.lucky.accelerator.core

import org.json.JSONObject

object NativeBridge {
    init { System.loadLibrary("lucky") }
    external fun bind(service: Any?)
    private external fun dispatch(op: Int, payload: ByteArray): ByteArray

    fun call(op: Int, payload: JSONObject = JSONObject()): JSONObject {
        val result = JSONObject(dispatch(op, payload.toString().toByteArray(Charsets.UTF_8)).toString(Charsets.UTF_8))
        check(result.optBoolean("ok")) { result.optString("error", "内核请求失败") }
        return result
    }
}
