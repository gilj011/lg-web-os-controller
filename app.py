import argparse
import asyncio
import json
import os
import socket
import ssl
import sys
from aiohttp import web
import websockets

try:
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover - fallback when python-dotenv is absent
    def load_dotenv(dotenv_path=None):
        if not dotenv_path or not os.path.exists(dotenv_path):
            return False
        with open(dotenv_path, "r", encoding="utf-8") as f:
            for raw_line in f:
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                key = key.strip()
                value = value.strip().strip('"').strip("'")
                os.environ.setdefault(key, value)
        return True


BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
KEY_FILE = os.path.join(BASE_DIR, "tv_key.txt")

load_dotenv(os.path.join(BASE_DIR, ".env"))

HANDSHAKE = {
    "type": "register",
    "id": "reg_1",
    "payload": {
        "forcePairing": False,
        "pairingType": "PROMPT",
        "manifest": {
            "manifestVersion": 1,
            "permissions": [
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
                "CONTROL_MOUSE_AND_KEYBOARD",
            ],
        },
    },
}

POINTER_BUTTONS = {
    "up": "UP",
    "down": "DOWN",
    "left": "LEFT",
    "right": "RIGHT",
    "enter": "ENTER",
    "back": "BACK",
    "home": "HOME",
    "menu": "MENU",
    "info": "INFO",
    "exit": "EXIT",
    "red": "RED",
    "green": "GREEN",
    "yellow": "YELLOW",
    "blue": "BLUE",
    "ch_up": "CHANNELUP",
    "ch_down": "CHANNELDOWN",
    "guide": "GUIDE",
    "cc": "CC",
    "sap": "SAP",
    **{str(d): str(d) for d in range(10)},
}

SIMPLE_REQUESTS = {
    "vol_up": ("ssap://audio/volumeUp", None, "Volume +"),
    "vol_down": ("ssap://audio/volumeDown", None, "Volume -"),
    "play": ("ssap://media.controls/play", None, "Play enviado"),
    "pause": ("ssap://media.controls/pause", None, "Pause enviado"),
    "stop": ("ssap://media.controls/stop", None, "Stop enviado"),
    "rewind": ("ssap://media.controls/rewind", None, "Retroceder enviado"),
    "forward": ("ssap://media.controls/fastForward", None, "Avançar enviado"),
}

INPUT_COMMANDS = {
    "hdmi_1": "HDMI_1",
    "hdmi_2": "HDMI_2",
    "hdmi_3": "HDMI_3",
}

APP_COMMANDS = {
    "youtube": ("youtube.leanback.v4", "YouTube"),
    "netflix": ("netflix", "Netflix"),
    "prime_video": ("amazon", "Prime Video"),
    "stremio": ("com.stremio.app", "Stremio"),
}

NETWORK_ERRORS = (
    OSError,
    TimeoutError,
    asyncio.TimeoutError,
    websockets.WebSocketException,
)


class TVCommandError(Exception):
    """Raised when the TV responds with an SSAP error or missing config."""

    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


def send_wol(mac_address: str, tv_ip: str | None = None) -> None:
    """Send a Wake-on-LAN magic packet via UDP to broadcast and TV IP (port 9)."""
    cleaned = (
        mac_address.strip()
        .replace(":", "")
        .replace("-", "")
        .replace(".", "")
    )
    if len(cleaned) != 12:
        raise TVCommandError(
            "TV_MAC não configurado ou inválido no .env (ex: AA:BB:CC:DD:EE:FF).",
            status=400,
        )
    try:
        mac_bytes = bytes.fromhex(cleaned)
    except ValueError as exc:
        raise TVCommandError(
            "TV_MAC inválido no .env (use apenas dígitos hexadecimais).",
            status=400,
        ) from exc

    packet = b"\xff" * 6 + mac_bytes * 16
    targets = [("255.255.255.255", 9)]
    if tv_ip:
        targets.append((tv_ip, 9))

    sent_any = False
    last_exc = None
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        for target in targets:
            try:
                sock.sendto(packet, target)
                sent_any = True
            except OSError as exc:
                last_exc = exc

    if not sent_any and last_exc is not None:
        raise last_exc


class LGTVClient:
    """Async client for LG webOS TVs over secure WebSocket (wss://IP:3001)."""

    def __init__(self, ip: str, mac: str = "", key_file: str = KEY_FILE):
        self.ip = ip
        self.mac = mac
        self.key_file = key_file
        self.ws = None
        self.pointer_ws = None
        self.req_counter = 0
        self.lock = asyncio.Lock()
        self.ssl_ctx = ssl.create_default_context()
        self.ssl_ctx.check_hostname = False
        self.ssl_ctx.verify_mode = ssl.CERT_NONE

    def _load_key(self):
        if os.path.exists(self.key_file):
            with open(self.key_file, "r", encoding="utf-8") as f:
                return f.read().strip()
        return None

    def _save_key(self, key: str):
        with open(self.key_file, "w", encoding="utf-8") as f:
            f.write(key)

    @staticmethod
    def _is_open(ws) -> bool:
        return ws is not None and ws.state.name == "OPEN"

    async def reset_connections(self):
        for sock in (self.pointer_ws, self.ws):
            if sock is not None:
                try:
                    await sock.close()
                except Exception:
                    pass
        self.pointer_ws = None
        self.ws = None

    async def _register_ws(self):
        payload = json.loads(json.dumps(HANDSHAKE))
        saved_key = self._load_key()
        if saved_key:
            payload["payload"]["client-key"] = saved_key

        await self.ws.send(json.dumps(payload))
        while True:
            raw = await asyncio.wait_for(self.ws.recv(), timeout=30)
            msg = json.loads(raw)
            msg_type = msg.get("type")
            if msg_type == "registered":
                key = msg.get("payload", {}).get("client-key")
                if key:
                    self._save_key(key)
                print("Conectado e pareado com a TV!")
                break
            if msg_type == "response" and msg.get("payload", {}).get("pairingType") == "PROMPT":
                print("Aceite o pedido de pareamento na tela da TV com o controle fisico...")
            elif msg_type == "error":
                raise RuntimeError(f"Erro no pareamento: {msg}")

    async def ensure_connected(self, open_timeout: float = 5.0):
        if self._is_open(self.ws):
            return
        self.pointer_ws = None
        self.ws = await websockets.connect(
            f"wss://{self.ip}:3001",
            ssl=self.ssl_ctx,
            open_timeout=open_timeout,
            ping_interval=None,
        )
        await self._register_ws()

    async def _raw_request(self, uri: str, payload=None, timeout: float = 5.0):
        await self.ensure_connected()
        self.req_counter += 1
        req_id = f"req_{self.req_counter}"
        msg = {"type": "request", "id": req_id, "uri": uri}
        if payload is not None:
            msg["payload"] = payload
        await self.ws.send(json.dumps(msg))
        while True:
            raw = await asyncio.wait_for(self.ws.recv(), timeout=timeout)
            resp = json.loads(raw)
            if resp.get("id") == req_id:
                return resp

    @staticmethod
    def _extract_error(resp: dict) -> str | None:
        if resp.get("type") == "error":
            return resp.get("error") or str(resp.get("payload") or "Erro retornado pela TV")
        payload = resp.get("payload") or {}
        if payload.get("returnValue") is False:
            return payload.get("errorText") or payload.get("errorCode") or "Comando recusado pela TV"
        return None

    async def request(self, uri: str, payload=None, check_error: bool = False):
        async with self.lock:
            resp = await self._raw_request(uri, payload)
        if check_error:
            err = self._extract_error(resp)
            if err:
                raise TVCommandError(err)
        return resp

    async def _send_pointer_raw(self, message: str):
        async with self.lock:
            if not self._is_open(self.pointer_ws):
                resp = await self._raw_request(
                    "ssap://com.webos.service.networkinput/getPointerInputSocket"
                )
                socket_path = resp.get("payload", {}).get("socketPath", "")
                if not socket_path:
                    raise RuntimeError(f"TV recusou socket de controle: {resp}")
                if socket_path.startswith("ws://"):
                    socket_path = "wss://" + socket_path[5:]
                socket_path = socket_path.replace(":3000/", ":3001/")
                self.pointer_ws = await websockets.connect(
                    socket_path,
                    ssl=self.ssl_ctx,
                    open_timeout=5,
                    ping_interval=None,
                )
            await self.pointer_ws.send(message)

    async def send_button(self, name: str):
        await self._send_pointer_raw(f"type:button\nname:{name}\n\n")

    async def move_pointer(self, dx: int, dy: int, down: int = 0):
        await self._send_pointer_raw(f"type:move\ndx:{int(dx)}\ndy:{int(dy)}\ndown:{int(down)}\n\n")

    async def click_pointer(self):
        await self._send_pointer_raw("type:click\n\n")

    async def scroll_pointer(self, dx: int, dy: int):
        await self._send_pointer_raw(f"type:scroll\ndx:{int(dx)}\ndy:{int(dy)}\n\n")

    async def power_toggle(self) -> dict:
        """Turn TV off if reachable within 1.5s, otherwise send Wake-on-LAN."""
        async with self.lock:
            if self._is_open(self.ws):
                try:
                    await asyncio.wait_for(
                        self._raw_request("ssap://system/turnOff", timeout=1.5),
                        timeout=1.5,
                    )
                    await self.reset_connections()
                    return {"action": "power_off", "message": "TV desligada."}
                except (asyncio.TimeoutError, TimeoutError):
                    await self.reset_connections()
                    send_wol(self.mac, self.ip)
                    return {
                        "action": "wol",
                        "message": "TV offline: Wake-on-LAN enviado para ligar a TV.",
                    }
                except NETWORK_ERRORS:
                    await self.reset_connections()

            try:
                self.ws = await websockets.connect(
                    f"wss://{self.ip}:3001",
                    ssl=self.ssl_ctx,
                    open_timeout=1.5,
                    ping_interval=None,
                )
            except NETWORK_ERRORS:
                await self.reset_connections()
                send_wol(self.mac, self.ip)
                return {
                    "action": "wol",
                    "message": "TV offline: Wake-on-LAN enviado para ligar a TV.",
                }

            try:
                await self._register_ws()
                await self._raw_request("ssap://system/turnOff")
            finally:
                await self.reset_connections()
            return {"action": "power_off", "message": "TV desligada."}

    async def screen_off(self) -> dict:
        """Toggle display panel off/on while keeping audio active."""
        try:
            state_resp = await self.request("ssap://com.webos.service.tvpower/power/getPowerState")
            power_state = (state_resp.get("payload") or {}).get("state", "")
        except Exception:
            power_state = ""

        if str(power_state).lower() == "screen off":
            on_endpoints = (
                ("ssap://com.webos.service.tvpower/power/turnOnScreen", {"standbyMode": "active"}),
                ("ssap://com.webos.service.panelcontroller/setScreenOnOff", {"OnOff": True}),
                ("ssap://com.webos.service.tv.power/turnOnScreen", {"standbyMode": "active"}),
            )
            for uri, payload in on_endpoints:
                resp = await self.request(uri, payload)
                if self._extract_error(resp) is None:
                    return {"action": "screen_on", "message": "Tela religada."}

        off_endpoints = (
            ("ssap://com.webos.service.tvpower/power/turnOffScreen", {"standbyMode": "active"}),
            ("ssap://com.webos.service.panelcontroller/setScreenOnOff", {"OnOff": False}),
            ("ssap://com.webos.service.tv.power/turnOffScreen", {"standbyMode": "active"}),
        )
        last_error = None
        for uri, payload in off_endpoints:
            resp = await self.request(uri, payload)
            err = self._extract_error(resp)
            if err is None:
                return {"action": "screen_off", "message": "Tela apagada (áudio mantido)."}
            last_error = err

        hint = ""
        if last_error and ("401" in str(last_error) or "permission" in str(last_error).lower()):
            hint = " Apague tv_key.txt, reinicie e aceite o pareamento na TV para liberar CONTROL_TV_SCREEN."
        raise TVCommandError(
            f"Não foi possível apagar a tela ({last_error}).{hint}",
            status=403,
        )

    async def get_status(self) -> dict:
        """Return live TV state (online, volume, mute, foreground app, power state) without blocking."""
        base = {
            "online": False,
            "paired": bool(self._load_key()),
            "tv_ip": self.ip,
            "wol_configured": bool(self.mac),
        }

        if not base["paired"] and not self._is_open(self.ws):
            try:
                _reader, writer = await asyncio.wait_for(
                    asyncio.open_connection(self.ip, 3001, ssl=self.ssl_ctx),
                    timeout=1.2,
                )
                writer.close()
                try:
                    await writer.wait_closed()
                except Exception:
                    pass
                base["online"] = True
            except NETWORK_ERRORS:
                pass
            return base

        async with self.lock:
            if not self._is_open(self.ws):
                try:
                    await asyncio.wait_for(self.ensure_connected(open_timeout=1.5), timeout=2.0)
                except NETWORK_ERRORS + (RuntimeError,):
                    await self.reset_connections()
                    return base

            volume = None
            muted = None
            app_id = None
            power_state = None

            try:
                vol_resp = await asyncio.wait_for(
                    self._raw_request("ssap://audio/getVolume", timeout=1.5),
                    timeout=1.5,
                )
                vol_payload = vol_resp.get("payload") or {}
                if vol_payload.get("returnValue") is not False:
                    volume = vol_payload.get("volume")
                    if volume is None:
                        volume = vol_payload.get("volumeStatus", {}).get("volume")
                    muted = vol_payload.get("muted")
                    if muted is None:
                        muted = vol_payload.get("volumeStatus", {}).get("muteStatus")
            except NETWORK_ERRORS:
                await self.reset_connections()
                return base

            try:
                app_resp = await asyncio.wait_for(
                    self._raw_request("ssap://com.webos.applicationManager/getForegroundAppInfo", timeout=1.5),
                    timeout=1.5,
                )
                app_payload = app_resp.get("payload") or {}
                if app_payload.get("returnValue") is not False:
                    app_id = app_payload.get("appId")
            except Exception:
                pass

            try:
                pwr_resp = await asyncio.wait_for(
                    self._raw_request("ssap://com.webos.service.tvpower/power/getPowerState", timeout=1.5),
                    timeout=1.5,
                )
                pwr_payload = pwr_resp.get("payload") or {}
                if pwr_payload.get("returnValue") is not False:
                    power_state = pwr_payload.get("state")
            except Exception:
                pass

        return {
            **base,
            "online": True,
            "paired": True,
            "volume": volume,
            "muted": muted,
            "app_id": app_id,
            "power_state": power_state,
        }


def load_config(argv=None):
    parser = argparse.ArgumentParser(description="Controle remoto web para TVs LG webOS")
    parser.add_argument("tv_ip", nargs="?", help="Endereço IP da TV LG (sobrescreve TV_IP do .env)")
    args, _ = parser.parse_known_args(argv)

    tv_ip = args.tv_ip or os.getenv("TV_IP") or "192.168.100.103"
    tv_mac = os.getenv("TV_MAC", "").strip()
    host = os.getenv("HOST", "0.0.0.0").strip() or "0.0.0.0"
    port = int(os.getenv("PORT", "8085"))
    return tv_ip, tv_mac, host, port


async def run_safe(tv: LGTVClient, coro_fn):
    try:
        return await coro_fn()
    except TVCommandError:
        raise
    except NETWORK_ERRORS + (RuntimeError,):
        await tv.reset_connections()
        return await coro_fn()


def create_app(tv: LGTVClient) -> web.Application:
    async def index(_request):
        return web.FileResponse(os.path.join(STATIC_DIR, "index.html"))

    async def info(_request):
        return web.json_response(
            {
                "tv_ip": tv.ip,
                "wol_configured": bool(tv.mac),
                "paired": os.path.exists(tv.key_file),
            }
        )

    async def status(_request):
        data = await tv.get_status()
        return web.json_response(data)

    async def handle_volume(request):
        try:
            data = await request.json()
            level = max(0, min(100, int(data.get("volume"))))
        except Exception:
            return web.json_response({"ok": False, "message": "Volume inválido (0-100)"}, status=400)

        try:
            await run_safe(
                tv,
                lambda: tv.request("ssap://audio/setVolume", {"volume": level}, check_error=True),
            )
            return web.json_response({"ok": True, "volume": level, "message": f"Volume {level}"})
        except TVCommandError as exc:
            return web.json_response({"ok": False, "message": str(exc)}, status=exc.status)
        except Exception as exc:
            return web.json_response({"ok": False, "message": f"Erro: {exc}"}, status=500)

    async def handle_cmd(request):
        action = request.match_info["action"]

        try:
            if action == "power":
                result = await tv.power_toggle()
                return web.json_response({"ok": True, **result})

            if action == "screen_off":
                result = await run_safe(tv, tv.screen_off)
                return web.json_response({"ok": True, **result})

            if action in POINTER_BUTTONS:
                button = POINTER_BUTTONS[action]
                await run_safe(tv, lambda: tv.send_button(button))
                return web.json_response({"ok": True, "action": action, "message": f"Botão {button}"})

            if action in SIMPLE_REQUESTS:
                uri, payload, label = SIMPLE_REQUESTS[action]
                await run_safe(tv, lambda: tv.request(uri, payload, check_error=True))
                return web.json_response({"ok": True, "action": action, "message": label})

            if action == "mute":
                async def toggle_mute():
                    res = await tv.request("ssap://audio/getVolume")
                    payload = res.get("payload", {})
                    muted = payload.get("muted")
                    if muted is None:
                        muted = payload.get("volumeStatus", {}).get("muteStatus", False)
                    new_mute = not muted
                    await tv.request("ssap://audio/setMute", {"mute": new_mute}, check_error=True)
                    return new_mute

                muted = await run_safe(tv, toggle_mute)
                label = "Mudo ativado" if muted else "Mudo desativado"
                return web.json_response({"ok": True, "action": action, "message": label})

            if action in INPUT_COMMANDS:
                input_id = INPUT_COMMANDS[action]
                await run_safe(
                    tv,
                    lambda: tv.request("ssap://tv/switchInput", {"inputId": input_id}, check_error=True),
                )
                return web.json_response(
                    {"ok": True, "action": action, "message": f"Entrada alterada para {input_id}"}
                )

            if action in APP_COMMANDS:
                app_id, app_name = APP_COMMANDS[action]
                await run_safe(
                    tv,
                    lambda: tv.request("ssap://system.launcher/launch", {"id": app_id}, check_error=True),
                )
                return web.json_response(
                    {"ok": True, "action": action, "message": f"Abrindo {app_name}"}
                )

            return web.json_response(
                {"ok": False, "message": f"Comando desconhecido: {action}"},
                status=404,
            )
        except TVCommandError as exc:
            return web.json_response({"ok": False, "message": str(exc)}, status=exc.status)
        except Exception as exc:
            print("Erro ao executar comando:", exc)
            return web.json_response({"ok": False, "message": f"Erro: {exc}"}, status=500)

    async def handle_text(request):
        raw_body = await request.text()
        text = raw_body
        if request.content_type == "application/json":
            try:
                data = json.loads(raw_body)
                text = data.get("text", "")
            except json.JSONDecodeError:
                return web.json_response({"ok": False, "message": "JSON inválido"}, status=400)

        async def execute():
            await tv.request("ssap://com.webos.service.ime/insertText", {"text": text, "replace": 0})
            await tv.request("ssap://com.webos.service.ime/sendEnterKey")

        try:
            await run_safe(tv, execute)
            return web.json_response({"ok": True, "message": "Texto enviado para a TV"})
        except Exception as exc:
            print("Erro ao enviar texto:", exc)
            return web.json_response({"ok": False, "message": f"Erro: {exc}"}, status=500)

    async def handle_ime(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"ok": False, "message": "JSON inválido"}, status=400)

        action = data.get("action")

        async def execute():
            if action == "insert":
                text = str(data.get("text", ""))
                replace = 1 if data.get("replace") else 0
                await tv.request(
                    "ssap://com.webos.service.ime/insertText",
                    {"text": text, "replace": replace},
                    check_error=True,
                )
                return "Texto inserido"
            if action == "delete":
                count = max(1, int(data.get("count", 1)))
                await tv.request(
                    "ssap://com.webos.service.ime/deleteCharacters",
                    {"count": count},
                    check_error=True,
                )
                return "Caractere apagado"
            if action == "enter":
                await tv.request("ssap://com.webos.service.ime/sendEnterKey", check_error=True)
                return "Enter enviado"
            raise TVCommandError(f"Ação IME inválida: {action}", status=400)

        try:
            msg = await run_safe(tv, execute)
            return web.json_response({"ok": True, "message": msg})
        except TVCommandError as exc:
            return web.json_response({"ok": False, "message": str(exc)}, status=exc.status)
        except Exception as exc:
            print("Erro no teclado IME:", exc)
            return web.json_response({"ok": False, "message": f"Erro: {exc}"}, status=500)

    async def _dispatch_pointer(data: dict):
        ptype = data.get("type")
        if ptype == "move":
            dx = int(data.get("dx", 0))
            dy = int(data.get("dy", 0))
            down = 1 if data.get("down") else 0
            await run_safe(tv, lambda: tv.move_pointer(dx, dy, down))
            return "Cursor movido"
        if ptype == "click":
            await run_safe(tv, tv.click_pointer)
            return "Clique enviado"
        if ptype == "scroll":
            dx = int(data.get("dx", 0))
            dy = int(data.get("dy", 0))
            await run_safe(tv, lambda: tv.scroll_pointer(dx, dy))
            return "Scroll enviado"
        raise TVCommandError(f"Evento de ponteiro inválido: {ptype}", status=400)

    async def handle_pointer(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"ok": False, "message": "JSON inválido"}, status=400)
        try:
            msg = await _dispatch_pointer(data)
            return web.json_response({"ok": True, "message": msg})
        except TVCommandError as exc:
            return web.json_response({"ok": False, "message": str(exc)}, status=exc.status)
        except Exception as exc:
            print("Erro no ponteiro:", exc)
            return web.json_response({"ok": False, "message": f"Erro: {exc}"}, status=500)

    async def handle_pointer_ws(request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        async for msg in ws:
            if msg.type == web.WSMsgType.TEXT:
                try:
                    data = json.loads(msg.data)
                    await _dispatch_pointer(data)
                except Exception as exc:
                    await ws.send_json({"ok": False, "message": str(exc)})
            elif msg.type == web.WSMsgType.ERROR:
                break
        return ws

    async def manifest(_request):
        return web.FileResponse(
            os.path.join(STATIC_DIR, "manifest.webmanifest"),
            headers={"Content-Type": "application/manifest+json"},
        )

    async def service_worker(_request):
        return web.FileResponse(
            os.path.join(STATIC_DIR, "sw.js"),
            headers={"Content-Type": "application/javascript"},
        )

    application = web.Application()
    application.router.add_get("/", index)
    application.router.add_get("/manifest.webmanifest", manifest)
    application.router.add_get("/sw.js", service_worker)
    application.router.add_get("/api/info", info)
    application.router.add_get("/api/status", status)
    application.router.add_get("/cmd/{action}", handle_cmd)
    application.router.add_post("/volume", handle_volume)
    application.router.add_post("/text", handle_text)
    application.router.add_post("/ime", handle_ime)
    application.router.add_post("/pointer", handle_pointer)
    application.router.add_get("/ws/pointer", handle_pointer_ws)
    application.router.add_static("/static", STATIC_DIR)
    return application


if __name__ == "__main__":
    tv_ip, tv_mac, host, port = load_config(sys.argv[1:])
    client = LGTVClient(ip=tv_ip, mac=tv_mac)
    app = create_app(client)
    print(f"Controle LG webOS iniciado em http://{host}:{port} (TV: {tv_ip})")
    web.run_app(app, host=host, port=port)
