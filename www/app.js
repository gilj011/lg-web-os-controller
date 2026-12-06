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
const settingsBtn = document.getElementById("btn-settings");
const settingsModal = document.getElementById("settings-modal");
const settingsForm = document.getElementById("settings-form");
const cfgIpInput = document.getElementById("cfg-ip");
const cfgMacInput = document.getElementById("cfg-mac");
const cfgResetKey = document.getElementById("cfg-reset-key");
const cfgCancelBtn = document.getElementById("cfg-cancel");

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
let statusPollTimer = null;
let isSlidingVolume = false;

function getNativePlugin() {
  return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LGWebOS;
}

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

  if (!data.tv_ip) {
    tvDotEl.classList.add("offline");
    tvMetaEl.textContent = "Toque na engrenagem para configurar a TV";
    volSlider.disabled = true;
    volValueEl.textContent = "--";
    return;
  }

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
  const plugin = getNativePlugin();
  if (!plugin) return;
  try {
    const data = await plugin.getStatus();
    applyTvStatus(data);
  } catch {
    tvDotEl.classList.remove("online", "screen-off");
    tvDotEl.classList.add("offline");
  }
}

function scheduleStatusRefresh(delayMs = 350) {
  setTimeout(refreshStatus, delayMs);
}

async function cmd(action) {
  const plugin = getNativePlugin();
  if (!plugin) {
    showToast("Plugin nativo LGWebOS indisponível.", "error");
    return;
  }
  flashButton(action);
  setStatus(`Enviando: ${action}...`, "pending");

  try {
    const data = await plugin.cmd({ action });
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
  } catch (err) {
    const errMsg = err && err.message ? err.message : "Falha ao executar comando";
    setStatus("Erro", "error");
    const isPerm = String(err && err.code) === "403";
    showToast(errMsg, isPerm ? "warn" : "error", 5500);
    if (String(err && err.code) === "400") {
      openSettings();
    }
  }
}

async function setVolume(level) {
  const plugin = getNativePlugin();
  if (!plugin) return;
  try {
    await plugin.setVolume({ volume: level });
    setStatus(`Volume ${level}`, "ok");
    volValueEl.textContent = String(level);
    scheduleStatusRefresh(300);
  } catch (err) {
    setStatus("Erro volume", "error");
    if (err && err.message) showToast(err.message, "error", 3000);
  }
}

async function sendText() {
  const plugin = getNativePlugin();
  if (!plugin) return;
  const val = textInput.value;
  if (!val.trim()) return;

  textInput.value = "";
  setStatus("Enviando texto...", "pending");

  try {
    const data = await plugin.sendText({ text: val });
    setStatus(data.message || "Texto enviado", "ok");
    showToast("Texto enviado para a TV", "info", 2000);
  } catch (err) {
    setStatus("Erro no texto", "error");
    showToast((err && err.message) || "Erro ao enviar texto", "error", 4000);
  }
}

function enqueueIme(payload) {
  const plugin = getNativePlugin();
  if (!plugin) return Promise.resolve();
  imeQueue = imeQueue.then(async () => {
    try {
      const data = await plugin.ime(payload);
      setStatus(data.message || "Teclado OK", "ok");
    } catch (err) {
      setStatus("Erro IME", "error");
      showToast((err && err.message) || "Falha no teclado ao vivo", "error", 3500);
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
    // ignore
  }
}

function sendPointerEvent(payload) {
  const plugin = getNativePlugin();
  if (!plugin) return;
  plugin.pointer(payload).catch((err) => {
    setStatus("Erro cursor", "error");
    if (err && err.message) showToast(err.message, "error", 3000);
  });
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
    // ignore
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
    sendPointerEvent({ type: "move", dx, dy, down: false });
  }

  trackpadEl.addEventListener("pointerdown", (e) => {
    if (activeId !== null) return;
    activeId = e.pointerId;
    trackpadEl.setPointerCapture(activeId);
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

async function openSettings() {
  const plugin = getNativePlugin();
  if (plugin) {
    try {
      const cfg = await plugin.getConfig();
      cfgIpInput.value = cfg.tv_ip || "";
      cfgMacInput.value = cfg.tv_mac || "";
    } catch {
      // ignore
    }
  }
  cfgResetKey.checked = false;
  settingsModal.hidden = false;
}

function closeSettings() {
  settingsModal.hidden = true;
}

settingsBtn.addEventListener("click", openSettings);
cfgCancelBtn.addEventListener("click", closeSettings);
settingsModal.addEventListener("click", (e) => {
  if (e.target === settingsModal) closeSettings();
});

settingsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const plugin = getNativePlugin();
  if (!plugin) return;

  try {
    await plugin.setConfig({
      tv_ip: cfgIpInput.value.trim(),
      tv_mac: cfgMacInput.value.trim(),
      reset_key: cfgResetKey.checked,
    });
    closeSettings();
    showToast("Configurações salvas", "info", 2200);
    refreshStatus();
  } catch (err) {
    showToast((err && err.message) || "Erro ao salvar", "error", 3000);
  }
});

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

function startStatusPolling() {
  clearInterval(statusPollTimer);
  statusPollTimer = setInterval(() => {
    if (!document.hidden) refreshStatus();
  }, 8000);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshStatus();
});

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

(async () => {
  const plugin = getNativePlugin();
  if (plugin) {
    const cfg = await plugin.getConfig().catch(() => ({ tv_ip: "" }));
    if (!cfg.tv_ip) {
      openSettings();
    }
  }
  await refreshStatus();
  startStatusPolling();
})();
