package com.gilj011.lgweboscontroller

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.util.concurrent.Executors

@CapacitorPlugin(name = "LGWebOS")
class LGWebOSPlugin : Plugin() {

    private lateinit var client: LGWebOSClient
    private val executor = Executors.newCachedThreadPool()
    private val pointerExecutor = Executors.newSingleThreadExecutor()

    private val pointerButtons = mapOf(
        "up" to "UP",
        "down" to "DOWN",
        "left" to "LEFT",
        "right" to "RIGHT",
        "enter" to "ENTER",
        "back" to "BACK",
        "home" to "HOME",
        "menu" to "MENU",
        "info" to "INFO",
        "exit" to "EXIT",
        "red" to "RED",
        "green" to "GREEN",
        "yellow" to "YELLOW",
        "blue" to "BLUE",
        "ch_up" to "CHANNELUP",
        "ch_down" to "CHANNELDOWN",
        "guide" to "GUIDE",
        "cc" to "CC",
        "sap" to "SAP",
        "0" to "0", "1" to "1", "2" to "2", "3" to "3", "4" to "4",
        "5" to "5", "6" to "6", "7" to "7", "8" to "8", "9" to "9"
    )

    private val simpleRequests = mapOf(
        "vol_up" to ("ssap://audio/volumeUp" to "Volume +"),
        "vol_down" to ("ssap://audio/volumeDown" to "Volume -"),
        "play" to ("ssap://media.controls/play" to "Play enviado"),
        "pause" to ("ssap://media.controls/pause" to "Pause enviado"),
        "stop" to ("ssap://media.controls/stop" to "Stop enviado"),
        "rewind" to ("ssap://media.controls/rewind" to "Retroceder enviado"),
        "forward" to ("ssap://media.controls/fastForward" to "Avançar enviado")
    )

    private val inputCommands = mapOf(
        "hdmi_1" to "HDMI_1",
        "hdmi_2" to "HDMI_2",
        "hdmi_3" to "HDMI_3"
    )

    private val appCommands = mapOf(
        "youtube" to ("youtube.leanback.v4" to "YouTube"),
        "netflix" to ("netflix" to "Netflix"),
        "prime_video" to ("amazon" to "Prime Video"),
        "stremio" to ("com.stremio.app" to "Stremio")
    )

    override fun load() {
        client = LGWebOSClient(context)
    }

    private fun <T> runSafe(block: () -> T): T {
        return try {
            block()
        } catch (e: TVCommandException) {
            throw e
        } catch (_: Exception) {
            client.resetConnections()
            block()
        }
    }

    private fun toJSObject(json: JSONObject): JSObject {
        return JSObject(json.toString())
    }

    private fun rejectError(call: PluginCall, e: Throwable) {
        val status = if (e is TVCommandException) e.status.toString() else "500"
        val msg = e.message ?: "Erro desconhecido"
        call.reject(msg, status)
    }

    @PluginMethod
    fun getConfig(call: PluginCall) {
        val res = JSObject()
        res.put("tv_ip", client.getTvIp())
        res.put("tv_mac", client.getTvMac())
        res.put("wol_configured", client.getTvMac().isNotEmpty())
        res.put("paired", client.getClientKey() != null)
        call.resolve(res)
    }

    @PluginMethod
    fun setConfig(call: PluginCall) {
        val ip = call.getString("tv_ip") ?: ""
        val mac = call.getString("tv_mac") ?: ""
        val resetKey = call.getBoolean("reset_key", false) ?: false
        client.setConfig(ip, mac, resetKey)
        getConfig(call)
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        executor.execute {
            try {
                val status = client.getStatus()
                call.resolve(toJSObject(status))
            } catch (e: Exception) {
                rejectError(call, e)
            }
        }
    }

    @PluginMethod
    fun cmd(call: PluginCall) {
        val action = call.getString("action") ?: ""
        executor.execute {
            try {
                when {
                    action == "power" -> {
                        val res = client.powerToggle()
                        call.resolve(toJSObject(res.put("ok", true)))
                    }
                    action == "screen_off" -> {
                        val res = runSafe { client.screenOff() }
                        call.resolve(toJSObject(res.put("ok", true)))
                    }
                    pointerButtons.containsKey(action) -> {
                        val btn = pointerButtons.getValue(action)
                        runSafe { client.sendButton(btn) }
                        call.resolve(
                            JSObject().put("ok", true).put("action", action).put("message", "Botão $btn")
                        )
                    }
                    simpleRequests.containsKey(action) -> {
                        val (uri, label) = simpleRequests.getValue(action)
                        runSafe { client.request(uri, null, checkError = true) }
                        call.resolve(
                            JSObject().put("ok", true).put("action", action).put("message", label)
                        )
                    }
                    action == "mute" -> {
                        val muted = runSafe {
                            val res = client.request("ssap://audio/getVolume")
                            val payload = res.optJSONObject("payload") ?: JSONObject()
                            val currentMute = if (payload.has("muted")) {
                                payload.optBoolean("muted")
                            } else {
                                payload.optJSONObject("volumeStatus")?.optBoolean("muteStatus", false) ?: false
                            }
                            val nextMute = !currentMute
                            client.request("ssap://audio/setMute", JSONObject().put("mute", nextMute), checkError = true)
                            nextMute
                        }
                        val label = if (muted) "Mudo ativado" else "Mudo desativado"
                        call.resolve(JSObject().put("ok", true).put("action", action).put("message", label))
                    }
                    inputCommands.containsKey(action) -> {
                        val inputId = inputCommands.getValue(action)
                        runSafe {
                            client.request("ssap://tv/switchInput", JSONObject().put("inputId", inputId), checkError = true)
                        }
                        call.resolve(
                            JSObject().put("ok", true).put("action", action).put("message", "Entrada alterada para $inputId")
                        )
                    }
                    appCommands.containsKey(action) -> {
                        val (appId, appName) = appCommands.getValue(action)
                        runSafe {
                            client.request("ssap://system.launcher/launch", JSONObject().put("id", appId), checkError = true)
                        }
                        call.resolve(
                            JSObject().put("ok", true).put("action", action).put("message", "Abrindo $appName")
                        )
                    }
                    else -> {
                        call.reject("Comando desconhecido: $action", "404")
                    }
                }
            } catch (e: Exception) {
                rejectError(call, e)
            }
        }
    }

    @PluginMethod
    fun setVolume(call: PluginCall) {
        val rawVol = call.getInt("volume")
        if (rawVol == null) {
            call.reject("Volume inválido (0-100)", "400")
            return
        }
        val level = rawVol.coerceIn(0, 100)
        executor.execute {
            try {
                runSafe {
                    client.request("ssap://audio/setVolume", JSONObject().put("volume", level), checkError = true)
                }
                call.resolve(JSObject().put("ok", true).put("volume", level).put("message", "Volume $level"))
            } catch (e: Exception) {
                rejectError(call, e)
            }
        }
    }

    @PluginMethod
    fun sendText(call: PluginCall) {
        val text = call.getString("text") ?: ""
        executor.execute {
            try {
                runSafe {
                    client.request(
                        "ssap://com.webos.service.ime/insertText",
                        JSONObject().put("text", text).put("replace", 0)
                    )
                    client.request("ssap://com.webos.service.ime/sendEnterKey")
                }
                call.resolve(JSObject().put("ok", true).put("message", "Texto enviado para a TV"))
            } catch (e: Exception) {
                rejectError(call, e)
            }
        }
    }

    @PluginMethod
    fun ime(call: PluginCall) {
        val action = call.getString("action") ?: ""
        val text = call.getString("text") ?: ""
        val replace = if (call.getBoolean("replace", false) == true) 1 else 0
        val count = (call.getInt("count", 1) ?: 1).coerceAtLeast(1)

        executor.execute {
            try {
                val msg = runSafe {
                    when (action) {
                        "insert" -> {
                            client.request(
                                "ssap://com.webos.service.ime/insertText",
                                JSONObject().put("text", text).put("replace", replace),
                                checkError = true
                            )
                            "Texto inserido"
                        }
                        "delete" -> {
                            client.request(
                                "ssap://com.webos.service.ime/deleteCharacters",
                                JSONObject().put("count", count),
                                checkError = true
                            )
                            "Caractere apagado"
                        }
                        "enter" -> {
                            client.request("ssap://com.webos.service.ime/sendEnterKey", checkError = true)
                            "Enter enviado"
                        }
                        else -> throw TVCommandException("Ação IME inválida: $action", 400)
                    }
                }
                call.resolve(JSObject().put("ok", true).put("message", msg))
            } catch (e: Exception) {
                rejectError(call, e)
            }
        }
    }

    @PluginMethod
    fun pointer(call: PluginCall) {
        val type = call.getString("type") ?: ""
        val dx = call.getInt("dx", 0) ?: 0
        val dy = call.getInt("dy", 0) ?: 0
        val down = if (call.getBoolean("down", false) == true) 1 else 0

        pointerExecutor.execute {
            try {
                val msg = runSafe {
                    when (type) {
                        "move" -> {
                            client.movePointer(dx, dy, down)
                            "Cursor movido"
                        }
                        "click" -> {
                            client.clickPointer()
                            "Clique enviado"
                        }
                        "scroll" -> {
                            client.scrollPointer(dx, dy)
                            "Scroll enviado"
                        }
                        else -> throw TVCommandException("Evento de ponteiro inválido: $type", 400)
                    }
                }
                call.resolve(JSObject().put("ok", true).put("message", msg))
            } catch (e: Exception) {
                rejectError(call, e)
            }
        }
    }
}
