const statusBadge = document.getElementById("status-badge");
const tvMetaEl = document.getElementById("tv-meta");
const tvDotEl = document.getElementById("tv-dot");
const toastEl = document.getElementById("toast");
const textForm = document.getElementById("text-form");
const textInput = document.getElementById("txt");
const livePanel = document.getElementById("live-panel");
const liveInput = document.getElementById("live-txt");
const liveBackspaceBtn = document.getElementById("live-backspace");
const liveEnterBtn = document.getElementById("live-enter");
const modeButtons = document.querySelectorAll("[data-input-mode]");
const trackpadEl = document.getElementById("trackpad");
const trackpadDot = document.getElementById("trackpad-dot");
const padClickBtn = document.getElementById("pad-click");
const padScrollUpBtn = document.getElementById("pad-scroll-up");
const padScrollDownBtn = document.getElementById("pad-scroll-down");
const padSensSelect = document.getElementById("pad-sens");
const volSlider = document.getElementById("vol-slider");
const volValueEl = document.getElementById("vol-value");
const muteBtn = document.getElementById("btn-mute");
const screenBtn = document.getElementById("btn-screen");
const screenLabelEl = document.getElementById("screen-label");

const APP_CMD_BY_ID = {
  "youtube.leanback.v4": ["youtube", "YouTube"],
  netflix: ["netflix", "Netflix"],
  amazon: ["prime_video", "Prime Video"],
  "com.stremio.app": ["stremio", "Stremio"],
  "com.webos.app.hdmi1": ["hdmi_1", "HDMI 1"],
  "com.webos.app.hdmi2": ["hdmi_2", "HDMI 2"],
  "com.webos.app.hdmi3": ["hdmi_3", "HDMI 3"],
  "com.webos.app.livetv": [null, "TV ao vivo"],
  "com.webos.app.home": [null, "Home"],
};

let toastTimer = null;
let isPlaying = true;
let lastLiveValue = "";
let isComposing = false;
let imeQueue = Promise.resolve();
let pointerWs = null;
let pointerWsConnecting = false;
let statusPollTimer = null;
let isSlidingVolume = false;

function setStatus(text, state = "ok") {
  statusBadge.textContent = text;
  statusBadge.classList.remove("pending", "error");
  if (state === "pending") statusBadge.classList.add("pending");
  if (state === "error") statusBadge.classList.add("error");
}

function showToast(message, variant = "info", duration = 3200) {
  toastEl.textContent = message;
  toastEl.className = "toast show";
  if (variant === "warn") toastEl.classList.add("warn");
  if (variant === "error") toastEl.classList.add("error");

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove("show");
  }, duration);
}

function flashButton(action) {
  const btn = document.querySelector(`[data-cmd="${action}"]`);
  if (!btn) return;
  btn.classList.add("is-active");
  setTimeout(() => btn.classList.remove("is-active"), 140);
}

function applyTvStatus(data) {
  const wolLabel = data.wol_configured ? "WoL" : "Sem MAC";
  tvDotEl.classList.remove("online", "offline", "screen-off");

  if (!data.online) {
    tvDotEl.classList.add("offline");
    tvMetaEl.textContent = `TV ${data.tv_ip} · Standby · ${wolLabel}`;
    volSlider.disabled = true;
    volValueEl.textContent = "--";
    muteBtn.classList.remove("is-muted");
    screenBtn.classList.remove("is-screen-off");
    screenLabelEl.textContent = "Tela Off";
    document.querySelectorAll(".is-current").forEach((el) => el.classList.remove("is-current"));
    return;
  }

  const isScreenOff = String(data.power_state || "").toLowerCase() === "screen off";
  tvDotEl.classList.add(isScreenOff ? "screen-off" : "online");
  screenBtn.classList.toggle("is-screen-off", isScreenOff);
  screenLabelEl.textContent = isScreenOff ? "Tela On" : "Tela Off";

  let appLabel = isScreenOff ? "Tela apagada" : "Online";
  const mappedApp = data.app_id ? APP_CMD_BY_ID[data.app_id] : null;
  if (mappedApp && !isScreenOff) {
    appLabel = mappedApp[1];
  } else if (data.app_id && !isScreenOff) {
    appLabel = data.app_id.split(".").pop();
  }
  tvMetaEl.textContent = `TV ${data.tv_ip} · ${appLabel}`;

  document.querySelectorAll(".is-current").forEach((el) => el.classList.remove("is-current"));
  if (mappedApp && mappedApp[0]) {
    const activeBtn = document.querySelector(`[data-cmd="${mappedApp[0]}"]`);
    if (activeBtn) activeBtn.classList.add("is-current");
  }

  if (typeof data.volume === "number") {
    volSlider.disabled = false;
    if (!isSlidingVolume) {
      volSlider.value = String(data.volume);
    }
    volValueEl.textContent = String(data.volume);
  }
  muteBtn.classList.toggle("is-muted", Boolean(data.muted));
}

async function refreshStatus() {
  try {
    const res = await fetch("/api/status");
    if (!res.ok) return;
    const data = await res.json();
    applyTvStatus(data);
  } catch {
    tvDotEl.classList.remove("online", "screen-off");
    tvDotEl.classList.add("offline");
    tvMetaEl.textContent = "Servidor desconectado";
  }
}

function scheduleStatusRefresh(delayMs = 350) {
  setTimeout(refreshStatus, delayMs);
}

async function cmd(action) {
  flashButton(action);
  setStatus(`Enviando: ${action}...`, "pending");

  try {
    const res = await fetch(`/cmd/${encodeURIComponent(action)}`);
    const raw = await res.text();
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      data = { ok: res.ok, message: raw };
    }

    if (res.ok && data.ok !== false) {
      const msg = data.message || `OK: ${action}`;
      setStatus(msg, "ok");
      if (action === "play") isPlaying = true;
      if (action === "pause") isPlaying = false;
      if (action === "power" || action === "screen_off" || action.startsWith("hdmi_")) {
        showToast(msg, "info", 2800);
      }
      if (
        action === "vol_up" ||
        action === "vol_down" ||
        action === "mute" ||
        action === "power" ||
        action === "screen_off" ||
        action.startsWith("hdmi_") ||
        ["youtube", "netflix", "prime_video", "stremio"].includes(action)
      ) {
        scheduleStatusRefresh(action === "power" ? 1500 : 350);
      }
    } else {
      const errMsg = data.message || raw || "Falha ao executar comando";
      setStatus("Erro", "error");
      showToast(errMsg, res.status === 403 ? "warn" : "error", 5500);
    }
  } catch (err) {
    setStatus("Sem conexão", "error");
    showToast(`Falha na requisição: ${err.message}`, "error", 4000);
  }
}

async function setVolume(level) {
  try {
    const res = await fetch("/volume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ volume: level }),
    });
    const data = await res.json().catch(() => ({ ok: res.ok }));
    if (res.ok && data.ok !== false) {
      setStatus(`Volume ${level}`, "ok");
      volValueEl.textContent = String(level);
      scheduleStatusRefresh(300);
    } else {
      setStatus("Erro volume", "error");
      if (data.message) showToast(data.message, "error", 3000);
    }
  } catch {
    setStatus("Sem conexão", "error");
  }
}

async function sendText() {
  const val = textInput.value;
  if (!val.trim()) return;

  textInput.value = "";
  setStatus("Enviando texto...", "pending");

  try {
    const res = await fetch("/text", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: val }),
    });
    const data = await res.json().catch(() => ({ ok: res.ok, message: "Texto enviado" }));

    if (res.ok && data.ok !== false) {
      setStatus(data.message || "Texto enviado", "ok");
      showToast("Texto enviado para a TV", "info", 2000);
    } else {
      setStatus("Erro no texto", "error");
      showToast(data.message || "Erro ao enviar texto", "error", 4000);
    }
  } catch (err) {
    setStatus("Sem conexão", "error");
    showToast(`Falha ao enviar texto: ${err.message}`, "error", 4000);
  }
}

function enqueueIme(payload) {
  imeQueue = imeQueue.then(async () => {
    try {
      const res = await fetch("/ime", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({ ok: res.ok }));
      if (res.ok && data.ok !== false) {
        setStatus(data.message || "Teclado OK", "ok");
      } else {
        setStatus("Erro IME", "error");
        showToast(data.message || "Falha no teclado ao vivo", "error", 3500);
      }
    } catch (err) {
      setStatus("Sem conexão", "error");
      showToast(`Falha no teclado: ${err.message}`, "error", 3500);
    }
  });
  return imeQueue;
}

function syncLiveDiff() {
  const nextVal = liveInput.value;
  if (nextVal === lastLiveValue) return;

  let prefix = 0;
  const maxPrefix = Math.min(lastLiveValue.length, nextVal.length);
  while (prefix < maxPrefix && lastLiveValue[prefix] === nextVal[prefix]) {
    prefix += 1;
  }

  const deletedCount = lastLiveValue.length - prefix;
  const addedText = nextVal.slice(prefix);
  lastLiveValue = nextVal;

  if (deletedCount > 0) {
    enqueueIme({ action: "delete", count: deletedCount });
  }
  if (addedText.length > 0) {
    enqueueIme({ action: "insert", text: addedText });
  }
}

function setInputMode(mode) {
  const isLive = mode === "live";
  textForm.hidden = isLive;
  livePanel.hidden = !isLive;
  lastLiveValue = "";
  liveInput.value = "";

  modeButtons.forEach((btn) => {
    const selected = btn.dataset.inputMode === mode;
    btn.classList.toggle("is-selected", selected);
    btn.setAttribute("aria-selected", selected ? "true" : "false");
  });

  try {
    localStorage.setItem("lg_input_mode", mode);
  } catch {
    // ignore storage errors
  }
}

function ensurePointerWs() {
  if (pointerWs && pointerWs.readyState === WebSocket.OPEN) return;
  if (pointerWsConnecting) return;

  pointerWsConnecting = true;
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws/pointer`);

  ws.addEventListener("open", () => {
    pointerWs = ws;
    pointerWsConnecting = false;
  });

  ws.addEventListener("message", (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.ok === false && data.message) {
        setStatus("Erro cursor", "error");
        showToast(data.message, "error", 3000);
      }
    } catch {
      // ignore non-JSON messages
    }
  });

  ws.addEventListener("close", () => {
    if (pointerWs === ws) pointerWs = null;
    pointerWsConnecting = false;
  });

  ws.addEventListener("error", () => {
    pointerWsConnecting = false;
  });
}

async function sendPointerEvent(payload) {
  if (pointerWs && pointerWs.readyState === WebSocket.OPEN) {
    pointerWs.send(JSON.stringify(payload));
    return;
  }
  ensurePointerWs();
  try {
    const res = await fetch("/pointer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setStatus("Erro cursor", "error");
      if (data.message) showToast(data.message, "error", 3000);
    }
  } catch {
    setStatus("Sem conexão", "error");
  }
}

function showPadDot(clientX, clientY) {
  const rect = trackpadEl.getBoundingClientRect();
  trackpadDot.style.left = `${clientX - rect.left}px`;
  trackpadDot.style.top = `${clientY - rect.top}px`;
  trackpadDot.classList.add("visible");
}

function setupTrackpad() {
  let activeId = null;
  let lastX = 0;
  let lastY = 0;
  let startTime = 0;
  let totalDist = 0;
  let accX = 0;
  let accY = 0;
  let rafPending = false;

  try {
    const savedSens = localStorage.getItem("lg_pad_sens");
    if (savedSens) padSensSelect.value = savedSens;
  } catch {
    // ignore storage errors
  }

  padSensSelect.addEventListener("change", () => {
    try {
      localStorage.setItem("lg_pad_sens", padSensSelect.value);
    } catch {
      // ignore
    }
  });

  function flushMove() {
    rafPending = false;
    const dx = Math.trunc(accX);
    const dy = Math.trunc(accY);
    if (dx === 0 && dy === 0) return;
    accX -= dx;
    accY -= dy;
    sendPointerEvent({ type: "move", dx, dy, down: 0 });
  }

  trackpadEl.addEventListener("pointerdown", (e) => {
    if (activeId !== null) return;
    activeId = e.pointerId;
    trackpadEl.setPointerCapture(activeId);
    ensurePointerWs();
    lastX = e.clientX;
    lastY = e.clientY;
    startTime = performance.now();
    totalDist = 0;
    accX = 0;
    accY = 0;
    trackpadEl.classList.add("is-touching");
    showPadDot(e.clientX, e.clientY);
  });

  trackpadEl.addEventListener("pointermove", (e) => {
    if (e.pointerId !== activeId) return;
    const sens = parseFloat(padSensSelect.value) || 1.6;
    const rawDx = e.clientX - lastX;
    const rawDy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    totalDist += Math.hypot(rawDx, rawDy);
    accX += rawDx * sens;
    accY += rawDy * sens;
    showPadDot(e.clientX, e.clientY);

    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(flushMove);
    }
  });

  function endPointer(e, cancelled) {
    if (e.pointerId !== activeId) return;
    activeId = null;
    trackpadEl.classList.remove("is-touching");
    setTimeout(() => trackpadDot.classList.remove("visible"), 140);

    if (!cancelled && totalDist < 7 && performance.now() - startTime < 280) {
      sendPointerEvent({ type: "click" });
      setStatus("Clique", "ok");
    }
  }

  trackpadEl.addEventListener("pointerup", (e) => endPointer(e, false));
  trackpadEl.addEventListener("pointercancel", (e) => endPointer(e, true));

  trackpadEl.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const dy = e.deltaY < 0 ? 5 : -5;
      sendPointerEvent({ type: "scroll", dx: 0, dy });
    },
    { passive: false }
  );

  padClickBtn.addEventListener("click", () => {
    sendPointerEvent({ type: "click" });
    setStatus("Clique", "ok");
  });
  padScrollUpBtn.addEventListener("click", () => {
    sendPointerEvent({ type: "scroll", dx: 0, dy: 8 });
    setStatus("Rolar ↑", "ok");
  });
  padScrollDownBtn.addEventListener("click", () => {
    sendPointerEvent({ type: "scroll", dx: 0, dy: -8 });
    setStatus("Rolar ↓", "ok");
  });
}

function setupDrawers() {
  document.querySelectorAll(".drawer").forEach((drawer) => {
    const name = drawer.dataset.drawer;
    const toggle = drawer.querySelector(".drawer-toggle");
    const body = drawer.querySelector(".drawer-body");

    function setOpen(open) {
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      body.hidden = !open;
      if (open && name === "trackpad") {
        ensurePointerWs();
      }
      try {
        localStorage.setItem(`lg_drawer_${name}`, open ? "1" : "0");
      } catch {
        // ignore
      }
    }

    toggle.addEventListener("click", () => {
      const currentlyOpen = toggle.getAttribute("aria-expanded") === "true";
      setOpen(!currentlyOpen);
    });

    try {
      if (localStorage.getItem(`lg_drawer_${name}`) === "1") {
        setOpen(true);
      }
    } catch {
      // ignore
    }
  });
}

volSlider.addEventListener("input", () => {
  isSlidingVolume = true;
  volValueEl.textContent = volSlider.value;
});

volSlider.addEventListener("change", () => {
  isSlidingVolume = false;
  setVolume(parseInt(volSlider.value, 10));
});

document.querySelectorAll("[data-cmd]").forEach((btn) => {
  btn.addEventListener("click", () => cmd(btn.dataset.cmd));
});

modeButtons.forEach((btn) => {
  btn.addEventListener("click", () => setInputMode(btn.dataset.inputMode));
});

textForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sendText();
});

liveInput.addEventListener("compositionstart", () => {
  isComposing = true;
});

liveInput.addEventListener("compositionend", () => {
  isComposing = false;
  syncLiveDiff();
});

liveInput.addEventListener("input", () => {
  if (!isComposing) {
    syncLiveDiff();
  }
});

liveInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    if (!isComposing) syncLiveDiff();
    lastLiveValue = "";
    liveInput.value = "";
    enqueueIme({ action: "enter" });
    return;
  }

  if (e.key === "Backspace" && liveInput.value.length === 0) {
    e.preventDefault();
    enqueueIme({ action: "delete", count: 1 });
  }
});

liveBackspaceBtn.addEventListener("click", () => {
  if (liveInput.value.length > 0) {
    liveInput.value = liveInput.value.slice(0, -1);
    syncLiveDiff();
  } else {
    enqueueIme({ action: "delete", count: 1 });
  }
  liveInput.focus();
});

liveEnterBtn.addEventListener("click", () => {
  lastLiveValue = "";
  liveInput.value = "";
  enqueueIme({ action: "enter" });
  liveInput.focus();
});

document.addEventListener("keydown", (e) => {
  if (document.activeElement === textInput || document.activeElement === liveInput) return;

  const keyMap = {
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
    Enter: "enter",
    Escape: "back",
    "+": "vol_up",
    "=": "vol_up",
    "-": "vol_down",
    "_": "vol_down",
    m: "mute",
    M: "mute",
  };

  if (/^[0-9]$/.test(e.key)) {
    e.preventDefault();
    cmd(e.key);
    return;
  }

  if (e.code === "Space" || e.key === " ") {
    e.preventDefault();
    const nextAction = isPlaying ? "pause" : "play";
    isPlaying = !isPlaying;
    cmd(nextAction);
    return;
  }

  const mapped = keyMap[e.key];
  if (mapped) {
    e.preventDefault();
    cmd(mapped);
  }
});

function startStatusPolling() {
  clearInterval(statusPollTimer);
  statusPollTimer = setInterval(() => {
    if (!document.hidden) refreshStatus();
  }, 8000);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshStatus();
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

const savedMode = (() => {
  try {
    return localStorage.getItem("lg_input_mode");
  } catch {
    return null;
  }
})();
setInputMode(savedMode === "live" ? "live" : "text");
setupDrawers();
setupTrackpad();
refreshStatus();
startStatusPolling();
