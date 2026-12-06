package com.gilj011.lgweboscontroller

import android.content.Context
import android.content.SharedPreferences
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

class TVCommandException(message: String, val status: Int = 422) : Exception(message)

class LGWebOSClient(context: Context) {

    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("lg_remote_prefs", Context.MODE_PRIVATE)

    private val lock = Any()
    private val reqCounter = AtomicInteger(0)
    private val pendingRequests = ConcurrentHashMap<String, CompletableFuture<JSONObject>>()

    @Volatile
    private var mainWs: WebSocket? = null

    @Volatile
    private var mainOpen = false

    @Volatile
    private var pointerWs: WebSocket? = null

    @Volatile
    private var pointerOpen = false

    @Volatile
    private var registrationFuture: CompletableFuture<JSONObject>? = null

    private val trustManager: X509TrustManager = object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }

    private val sslSocketFactory: SSLSocketFactory by lazy {
        val ctx = SSLContext.getInstance("TLS")
        ctx.init(null, arrayOf<TrustManager>(trustManager), SecureRandom())
        ctx.socketFactory
    }

    private fun buildHttpClient(connectTimeoutMs: Long): OkHttpClient {
        return OkHttpClient.Builder()
            .sslSocketFactory(sslSocketFactory, trustManager)
            .hostnameVerifier { _, _ -> true }
            .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .writeTimeout(5, TimeUnit.SECONDS)
            .pingInterval(0, TimeUnit.MILLISECONDS)
            .build()
    }

    fun getTvIp(): String = prefs.getString("tv_ip", "")?.trim() ?: ""

    fun getTvMac(): String = prefs.getString("tv_mac", "")?.trim() ?: ""

    fun getClientKey(): String? = prefs.getString("client_key", null)?.takeIf { it.isNotBlank() }

    fun setConfig(ip: String, mac: String, resetKey: Boolean = false) {
        val cleanIp = ip.trim()
        val cleanMac = mac.trim()
        val oldIp = getTvIp()
        prefs.edit().apply {
            putString("tv_ip", cleanIp)
            putString("tv_mac", cleanMac)
            if (resetKey || (oldIp.isNotEmpty() && oldIp != cleanIp)) {
                remove("client_key")
            }
            apply()
        }
        resetConnections()
    }

    private fun saveClientKey(key: String) {
        prefs.edit().putString("client_key", key).apply()
    }

    fun resetConnections() {
        try {
            pointerWs?.close(1000, "reset")
        } catch (_: Exception) {
        }
        try {
            mainWs?.close(1000, "reset")
        } catch (_: Exception) {
        }
        pointerWs = null
        pointerOpen = false
        mainWs = null
        mainOpen = false
        failPending(RuntimeException("Conexão reiniciada"))
    }

    private fun failPending(err: Throwable) {
        registrationFuture?.completeExceptionally(err)
        registrationFuture = null
        for ((_, future) in pendingRequests) {
            future.completeExceptionally(err)
        }
        pendingRequests.clear()
    }

    private fun buildHandshake(): JSONObject {
        val permissions = JSONArray(
            listOf(
                "LAUNCH",
                "LAUNCH_WEBAPP",
                "APP_TO_APP",
                "CLOSE",
                "CONTROL_AUDIO",
                "CONTROL_DISPLAY",
                "CONTROL_INPUT_JOYSTICK",
                "CONTROL_INPUT_MEDIA_PLAYBACK",
                "CONTROL_INPUT_TV",
                "CONTROL_POWER",
                "CONTROL_TV_SCREEN",
                "READ_APP_STATUS",
                "READ_CURRENT_CHANNEL",
                "READ_INPUT_DEVICE_LIST",
                "READ_RUNNING_APPS",
                "WRITE_NOTIFICATION_TOAST",
                "READ_POWER_STATE",
                "CONTROL_INPUT_TEXT",
                "CONTROL_MOUSE_AND_KEYBOARD"
            )
        )

        val manifest = JSONObject()
            .put("manifestVersion", 1)
            .put("permissions", permissions)

        val payload = JSONObject()
            .put("forcePairing", false)
            .put("pairingType", "PROMPT")
            .put("manifest", manifest)

        getClientKey()?.let { payload.put("client-key", it) }

        return JSONObject()
            .put("type", "register")
            .put("id", "reg_1")
            .put("payload", payload)
    }

    private fun ensureConnected(openTimeoutMs: Long = 5000L) {
        val ip = getTvIp()
        if (ip.isEmpty()) {
            throw TVCommandException("Configure o IP da TV nas configurações.", 400)
        }
        if (mainOpen && mainWs != null) return

        resetConnections()
        val openFuture = CompletableFuture<Boolean>()
        val regFuture = CompletableFuture<JSONObject>()
        registrationFuture = regFuture

        val client = buildHttpClient(openTimeoutMs)
        val req = Request.Builder().url("wss://$ip:3001").build()

        val ws = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                mainWs = webSocket
                mainOpen = true
                openFuture.complete(true)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    val msg = JSONObject(text)
                    val id = msg.optString("id", "")
                    if (id.isNotEmpty() && pendingRequests.containsKey(id)) {
                        pendingRequests.remove(id)?.complete(msg)
                        return
                    }
                    val reg = registrationFuture
                    if (reg != null && !reg.isDone) {
                        when (msg.optString("type")) {
                            "registered" -> {
                                val key = msg.optJSONObject("payload")?.optString("client-key", "") ?: ""
                                if (key.isNotEmpty()) saveClientKey(key)
                                reg.complete(msg)
                            }
                            "error" -> {
                                reg.completeExceptionally(
                                    RuntimeException("Erro no pareamento: $text")
                                )
                            }
                        }
                    }
                } catch (e: Exception) {
                    registrationFuture?.completeExceptionally(e)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                mainOpen = false
                mainWs = null
                pointerOpen = false
                pointerWs = null
                failPending(RuntimeException("Conexão fechada pela TV ($reason)"))
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                mainOpen = false
                mainWs = null
                pointerOpen = false
                pointerWs = null
                if (!openFuture.isDone) openFuture.completeExceptionally(t)
                failPending(t)
            }
        })

        try {
            openFuture.get(openTimeoutMs + 500L, TimeUnit.MILLISECONDS)
        } catch (e: Exception) {
            ws.cancel()
            resetConnections()
            throw e
        }

        val handshakeSent = ws.send(buildHandshake().toString())
        if (!handshakeSent) {
            resetConnections()
            throw RuntimeException("Falha ao enviar handshake para a TV")
        }

        try {
            regFuture.get(30L, TimeUnit.SECONDS)
        } catch (e: Exception) {
            resetConnections()
            throw e
        } finally {
            registrationFuture = null
        }
    }

    private fun rawRequest(
        uri: String,
        payload: JSONObject? = null,
        timeoutMs: Long = 5000L,
        openTimeoutMs: Long = 5000L
    ): JSONObject {
        ensureConnected(openTimeoutMs)
        val ws = mainWs ?: throw RuntimeException("WebSocket desconectado")
        val reqId = "req_${reqCounter.incrementAndGet()}"
        val msg = JSONObject()
            .put("type", "request")
            .put("id", reqId)
            .put("uri", uri)
        if (payload != null) {
            msg.put("payload", payload)
        }

        val future = CompletableFuture<JSONObject>()
        pendingRequests[reqId] = future

        if (!ws.send(msg.toString())) {
            pendingRequests.remove(reqId)
            throw RuntimeException("Falha ao enviar comando para a TV")
        }

        return try {
            future.get(timeoutMs, TimeUnit.MILLISECONDS)
        } finally {
            pendingRequests.remove(reqId)
        }
    }

    private fun extractError(resp: JSONObject): String? {
        if (resp.optString("type") == "error") {
            return resp.optString("error").ifBlank { "Erro retornado pela TV" }
        }
        val payload = resp.optJSONObject("payload") ?: return null
        if (payload.has("returnValue") && !payload.optBoolean("returnValue", true)) {
            return payload.optString("errorText").ifBlank {
                payload.optString("errorCode").ifBlank { "Comando recusado pela TV" }
            }
        }
        return null
    }

    fun request(uri: String, payload: JSONObject? = null, checkError: Boolean = false): JSONObject {
        val resp = synchronized(lock) {
            rawRequest(uri, payload)
        }
        if (checkError) {
            extractError(resp)?.let { throw TVCommandException(it) }
        }
        return resp
    }

    private fun ensurePointerOpen(): WebSocket {
        val existing = pointerWs
        if (pointerOpen && existing != null) return existing

        val resp = rawRequest("ssap://com.webos.service.networkinput/getPointerInputSocket")
        var socketPath = resp.optJSONObject("payload")?.optString("socketPath", "") ?: ""
        if (socketPath.isBlank()) {
            throw RuntimeException("TV recusou socket de controle: $resp")
        }
        if (socketPath.startsWith("ws://")) {
            socketPath = "wss://" + socketPath.substring(5)
        }
        socketPath = socketPath.replace(":3000/", ":3001/")

        val openFuture = CompletableFuture<Boolean>()
        val client = buildHttpClient(5000L)
        val req = Request.Builder().url(socketPath).build()

        val ws = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                pointerWs = webSocket
                pointerOpen = true
                openFuture.complete(true)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                pointerOpen = false
                pointerWs = null
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                pointerOpen = false
                pointerWs = null
                if (!openFuture.isDone) openFuture.completeExceptionally(t)
            }
        })

        try {
            openFuture.get(5500L, TimeUnit.MILLISECONDS)
        } catch (e: Exception) {
            ws.cancel()
            pointerOpen = false
            pointerWs = null
            throw e
        }
        return ws
    }

    fun sendPointerRaw(message: String) {
        val fastWs = pointerWs
        if (pointerOpen && fastWs != null && fastWs.send(message)) {
            return
        }
        synchronized(lock) {
            val ws = ensurePointerOpen()
            if (!ws.send(message)) {
                pointerOpen = false
                pointerWs = null
                throw RuntimeException("Falha ao enviar comando no socket de ponteiro")
            }
        }
    }

    fun sendButton(name: String) = sendPointerRaw("type:button\nname:$name\n\n")

    fun movePointer(dx: Int, dy: Int, down: Int = 0) =
        sendPointerRaw("type:move\ndx:$dx\ndy:$dy\ndown:$down\n\n")

    fun clickPointer() = sendPointerRaw("type:click\n\n")

    fun scrollPointer(dx: Int, dy: Int) = sendPointerRaw("type:scroll\ndx:$dx\ndy:$dy\n\n")

    fun sendWol() {
        val mac = getTvMac()
        val ip = getTvIp()
        val cleaned = mac.replace(":", "").replace("-", "").replace(".", "").trim()
        if (cleaned.length != 12) {
            throw TVCommandException(
                "TV_MAC não configurado ou inválido (ex: AA:BB:CC:DD:EE:FF).",
                400
            )
        }
        val macBytes = try {
            ByteArray(6) { i -> cleaned.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
        } catch (_: Exception) {
            throw TVCommandException("TV_MAC inválido (use apenas dígitos hexadecimais).", 400)
        }

        val packet = ByteArray(102)
        for (i in 0 until 6) packet[i] = 0xFF.toByte()
        for (i in 1..16) System.arraycopy(macBytes, 0, packet, i * 6, 6)

        val targets = mutableListOf("255.255.255.255")
        if (ip.isNotEmpty()) {
            val parts = ip.split(".")
            if (parts.size == 4) {
                targets.add("${parts[0]}.${parts[1]}.${parts[2]}.255")
            }
            targets.add(ip)
        }

        var sentAny = false
        var lastErr: Exception? = null
        DatagramSocket().use { sock ->
            sock.broadcast = true
            for (target in targets.distinct()) {
                try {
                    val addr = InetAddress.getByName(target)
                    sock.send(DatagramPacket(packet, packet.size, addr, 9))
                    sentAny = true
                } catch (e: Exception) {
                    lastErr = e
                }
            }
        }
        if (!sentAny && lastErr != null) {
            throw lastErr
        }
    }

    fun powerToggle(): JSONObject {
        val ip = getTvIp()
        if (ip.isEmpty()) {
            throw TVCommandException("Configure o IP da TV nas configurações.", 400)
        }
        synchronized(lock) {
            if (mainOpen && mainWs != null) {
                try {
                    rawRequest("ssap://system/turnOff", timeoutMs = 1500L)
                    resetConnections()
                    return JSONObject()
                        .put("action", "power_off")
                        .put("message", "TV desligada.")
                } catch (_: Exception) {
                    resetConnections()
                }
            }

            try {
                rawRequest("ssap://system/turnOff", timeoutMs = 1500L, openTimeoutMs = 1500L)
                resetConnections()
                return JSONObject()
                    .put("action", "power_off")
                    .put("message", "TV desligada.")
            } catch (e: TVCommandException) {
                throw e
            } catch (_: Exception) {
                resetConnections()
                sendWol()
                return JSONObject()
                    .put("action", "wol")
                    .put("message", "TV offline: Wake-on-LAN enviado para ligar a TV.")
            }
        }
    }

    fun screenOff(): JSONObject {
        val powerState = try {
            val resp = request("ssap://com.webos.service.tvpower/power/getPowerState")
            resp.optJSONObject("payload")?.optString("state", "") ?: ""
        } catch (_: Exception) {
            ""
        }

        if (powerState.equals("Screen Off", ignoreCase = true)) {
            val onEndpoints = listOf(
                "ssap://com.webos.service.tvpower/power/turnOnScreen" to JSONObject().put("standbyMode", "active"),
                "ssap://com.webos.service.panelcontroller/setScreenOnOff" to JSONObject().put("OnOff", true),
                "ssap://com.webos.service.tv.power/turnOnScreen" to JSONObject().put("standbyMode", "active")
            )
            for ((uri, payload) in onEndpoints) {
                val resp = request(uri, payload)
                if (extractError(resp) == null) {
                    return JSONObject().put("action", "screen_on").put("message", "Tela religada.")
                }
            }
        }

        val offEndpoints = listOf(
            "ssap://com.webos.service.tvpower/power/turnOffScreen" to JSONObject().put("standbyMode", "active"),
            "ssap://com.webos.service.panelcontroller/setScreenOnOff" to JSONObject().put("OnOff", false),
            "ssap://com.webos.service.tv.power/turnOffScreen" to JSONObject().put("standbyMode", "active")
        )
        var lastError: String? = null
        for ((uri, payload) in offEndpoints) {
            val resp = request(uri, payload)
            val err = extractError(resp)
            if (err == null) {
                return JSONObject().put("action", "screen_off").put("message", "Tela apagada (áudio mantido).")
            }
            lastError = err
        }

        val hint = if (lastError != null && (lastError.contains("401") || lastError.contains("permission", true))) {
            " Limpe o pareamento nas configurações e aceite novamente na TV para liberar CONTROL_TV_SCREEN."
        } else {
            ""
        }
        throw TVCommandException("Não foi possível apagar a tela ($lastError).$hint", 403)
    }

    fun getStatus(): JSONObject {
        val ip = getTvIp()
        val mac = getTvMac()
        val paired = getClientKey() != null
        val base = JSONObject()
            .put("online", false)
            .put("paired", paired)
            .put("tv_ip", ip)
            .put("tv_mac", mac)
            .put("wol_configured", mac.isNotEmpty())

        if (ip.isEmpty()) return base

        if (!paired && !(mainOpen && mainWs != null)) {
            try {
                Socket().use { s ->
                    s.connect(InetSocketAddress(ip, 3001), 1200)
                }
                base.put("online", true)
            } catch (_: Exception) {
            }
            return base
        }

        synchronized(lock) {
            if (!(mainOpen && mainWs != null)) {
                try {
                    ensureConnected(openTimeoutMs = 1500L)
                } catch (_: Exception) {
                    resetConnections()
                    return base
                }
            }

            var volume: Int? = null
            var muted: Boolean? = null
            var appId: String? = null
            var powerState: String? = null

            try {
                val volResp = rawRequest("ssap://audio/getVolume", timeoutMs = 1500L)
                val volPayload = volResp.optJSONObject("payload")
                if (volPayload != null && volPayload.optBoolean("returnValue", true)) {
                    volume = when {
                        volPayload.has("volume") -> volPayload.optInt("volume")
                        volPayload.optJSONObject("volumeStatus")?.has("volume") == true ->
                            volPayload.getJSONObject("volumeStatus").optInt("volume")
                        else -> null
                    }
                    muted = when {
                        volPayload.has("muted") -> volPayload.optBoolean("muted")
                        volPayload.optJSONObject("volumeStatus")?.has("muteStatus") == true ->
                            volPayload.getJSONObject("volumeStatus").optBoolean("muteStatus")
                        else -> null
                    }
                }
            } catch (_: Exception) {
                resetConnections()
                return base
            }

            try {
                val appResp = rawRequest("ssap://com.webos.applicationManager/getForegroundAppInfo", timeoutMs = 1500L)
                val appPayload = appResp.optJSONObject("payload")
                if (appPayload != null && appPayload.optBoolean("returnValue", true)) {
                    appId = appPayload.optString("appId", "").ifBlank { null }
                }
            } catch (_: Exception) {
            }

            try {
                val pwrResp = rawRequest("ssap://com.webos.service.tvpower/power/getPowerState", timeoutMs = 1500L)
                val pwrPayload = pwrResp.optJSONObject("payload")
                if (pwrPayload != null && pwrPayload.optBoolean("returnValue", true)) {
                    powerState = pwrPayload.optString("state", "").ifBlank { null }
                }
            } catch (_: Exception) {
            }

            return base
                .put("online", true)
                .put("paired", true)
                .put("volume", volume ?: JSONObject.NULL)
                .put("muted", muted ?: JSONObject.NULL)
                .put("app_id", appId ?: JSONObject.NULL)
                .put("power_state", powerState ?: JSONObject.NULL)
        }
    }
}
