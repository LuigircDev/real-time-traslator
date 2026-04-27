// ============================================================
//  popup.js — UI con controles de velocidad avanzados
// ============================================================

const $ = (sel) => document.querySelector(sel);
let isRunning = false;
let currentMode = 'mic';

// ── Elementos ────────────────────────────────────────────────
const modeMic       = $('#modeMic');
const modeTab       = $('#modeTab');
const modeHint      = $('#modeHint');
const apiSection    = $('#apiSection');
const sourceLang    = $('#sourceLang');
const targetLang    = $('#targetLang');
const swapLangs     = $('#swapLangs');
const apiProvider   = $('#apiProvider');
const apiKey        = $('#apiKey');
const speakCheck    = $('#speakTranslation');
const showOrig      = $('#showOriginal');
const startBtn      = $('#startBtn');
const statusDot     = $('#statusDot');
const statusText    = $('#statusText');
const preview       = $('#preview');
const previewOrig   = $('#previewOriginal');
const previewTrans  = $('#previewTranslated');

// Velocidad
const speedControls   = $('#speedControls');
const autoSpeedCheck  = $('#autoSpeed');
const autoSpeedBadge  = $('#autoSpeedBadge');
const autoSpeedHint   = $('#autoSpeedHint');
const speedSlider     = $('#speedSlider');
const speedValue      = $('#speedValue');
const speedLabel      = $('#speedLabel');
const maxSpeedSlider  = $('#maxSpeedSlider');
const maxSpeedValue   = $('#maxSpeedValue');
const queuePolicy     = $('#queuePolicy');
const effectiveSpeed  = $('#effectiveSpeed');
const speedBarFill    = $('#speedBarFill');
const speakerWPMEl    = $('#speakerWPM');
const ttsRateEl       = $('#ttsRate');
const queueSizeEl     = $('#queueSize');

// ── Cargar configuración ─────────────────────────────────────
chrome.storage.local.get(null, (data) => {
  if (data.mode)         { currentMode = data.mode; updateModeUI(); }
  if (data.sourceLang)   sourceLang.value  = data.sourceLang;
  if (data.targetLang)   targetLang.value  = data.targetLang;
  if (data.apiProvider)  apiProvider.value  = data.apiProvider;
  if (data.apiKey)       apiKey.value       = data.apiKey;
  if (data.speak !== undefined)        speakCheck.checked   = data.speak;
  if (data.showOriginal !== undefined) showOrig.checked     = data.showOriginal;
  if (data.autoSpeed !== undefined)    autoSpeedCheck.checked = data.autoSpeed;
  if (data.baseSpeed)    speedSlider.value    = data.baseSpeed;
  if (data.maxSpeed)     maxSpeedSlider.value = data.maxSpeed;
  if (data.queuePolicy)  queuePolicy.value   = data.queuePolicy;

  updateSpeedDisplay();
  updateAutoSpeedUI();
  toggleSpeedControls();
});

chrome.runtime.sendMessage({ type: 'GET_STATUS' }, (resp) => {
  if (resp?.running) {
    isRunning = true;
    updateRunningUI();
    setStatus('listening', 'Traduciendo en tiempo real...');
    effectiveSpeed.style.display = 'block';
  }
});

// ── Modo ─────────────────────────────────────────────────────
modeMic.addEventListener('click', () => { currentMode = 'mic'; updateModeUI(); });
modeTab.addEventListener('click', () => { currentMode = 'tab'; updateModeUI(); });

function updateModeUI() {
  modeMic.classList.toggle('active', currentMode === 'mic');
  modeTab.classList.toggle('active', currentMode === 'tab');
  apiSection.style.display = currentMode === 'tab' ? 'block' : 'none';
  modeHint.textContent = currentMode === 'mic'
    ? 'Escucha desde el micrófono (gratis, sin API key)'
    : 'Captura audio de la pestaña (requiere API key)';
}

// ── Idiomas ──────────────────────────────────────────────────
swapLangs.addEventListener('click', () => {
  [sourceLang.value, targetLang.value] = [targetLang.value, sourceLang.value];
});

// ── Controles de velocidad ───────────────────────────────────
speakCheck.addEventListener('change', toggleSpeedControls);

function toggleSpeedControls() {
  speedControls.style.display = speakCheck.checked ? 'block' : 'none';
}

autoSpeedCheck.addEventListener('change', updateAutoSpeedUI);

function updateAutoSpeedUI() {
  const on = autoSpeedCheck.checked;
  autoSpeedBadge.textContent = on ? 'ON' : 'OFF';
  autoSpeedBadge.classList.toggle('off', !on);
  autoSpeedHint.textContent = on
    ? 'Se adapta al ritmo del hablante, siempre más rápido para no acumular cola'
    : 'Velocidad fija definida por el slider';
  speedLabel.textContent = on ? 'Velocidad base (mínima)' : 'Velocidad fija';
  maxSpeedSlider.parentElement.style.display = on ? 'block' : 'none';
  queuePolicy.parentElement.style.display = on ? 'block' : 'none';
}

speedSlider.addEventListener('input', updateSpeedDisplay);
maxSpeedSlider.addEventListener('input', () => {
  maxSpeedValue.textContent = parseFloat(maxSpeedSlider.value).toFixed(1) + 'x';
  // No permitir máximo menor que base
  if (parseFloat(maxSpeedSlider.value) < parseFloat(speedSlider.value)) {
    maxSpeedSlider.value = speedSlider.value;
    maxSpeedValue.textContent = parseFloat(speedSlider.value).toFixed(1) + 'x';
  }
});

function updateSpeedDisplay() {
  speedValue.textContent = parseFloat(speedSlider.value).toFixed(1) + 'x';
  maxSpeedValue.textContent = parseFloat(maxSpeedSlider.value).toFixed(1) + 'x';
}

// ── Iniciar / Detener ────────────────────────────────────────
startBtn.addEventListener('click', async () => {
  if (isRunning) { await stop(); } else { await start(); }
});

async function start() {
  const config = {
    mode:         currentMode,
    sourceLang:   sourceLang.value,
    targetLang:   targetLang.value,
    apiProvider:  apiProvider.value,
    apiKey:       apiKey.value,
    speak:        speakCheck.checked,
    showOriginal: showOrig.checked,
    // Velocidad
    autoSpeed:    autoSpeedCheck.checked,
    baseSpeed:    parseFloat(speedSlider.value),
    maxSpeed:     parseFloat(maxSpeedSlider.value),
    queuePolicy:  queuePolicy.value
  };

  chrome.storage.local.set(config);

  if (currentMode === 'tab' && !apiKey.value.trim()) {
    setStatus('error', 'Se necesita una API key para el modo Tab');
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id }, files: ['content.js']
    });
    await chrome.scripting.insertCSS({
      target: { tabId: tab.id }, files: ['content.css']
    });
  } catch (e) { /* ya inyectado */ }

  chrome.runtime.sendMessage({
    type: 'START_TRANSLATION', config, tabId: tab.id
  }, (response) => {
    if (response?.success) {
      isRunning = true;
      updateRunningUI();
      setStatus('listening', 'Traduciendo en tiempo real...');
      effectiveSpeed.style.display = speakCheck.checked ? 'block' : 'none';
    } else {
      setStatus('error', response?.error || 'Error al iniciar');
    }
  });
}

async function stop() {
  chrome.runtime.sendMessage({ type: 'STOP_TRANSLATION' }, () => {
    isRunning = false;
    updateRunningUI();
    setStatus('stopped', 'Detenido');
    preview.style.display = 'none';
    effectiveSpeed.style.display = 'none';
  });
}

function updateRunningUI() {
  startBtn.textContent = isRunning ? '⏹ Detener traducción' : '▶ Iniciar traducción';
  startBtn.classList.toggle('active', isRunning);
}

function setStatus(type, text) {
  statusDot.className = 'dot ' + (type === 'listening' ? 'listening' : type === 'error' ? 'error' : '');
  statusText.textContent = text;
}

// ── Recibir datos en tiempo real ─────────────────────────────
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'TRANSLATION_RESULT') {
    preview.style.display = 'block';
    previewOrig.textContent  = msg.original || '';
    previewTrans.textContent = msg.translated || '';
  }

  // Actualizar métricas de velocidad en tiempo real
  if (msg.type === 'TTS_METRICS') {
    speakerWPMEl.textContent = msg.speakerWPM || '--';
    ttsRateEl.textContent    = (msg.currentRate || 1.0).toFixed(1);
    queueSizeEl.textContent  = msg.queueSize || '0';

    // Barra visual: 0.5x-3.5x mapeado a 0%-100%
    const pct = Math.min(100, Math.max(0, ((msg.currentRate - 0.5) / 3.0) * 100));
    speedBarFill.style.width = pct + '%';

    effectiveSpeed.style.display = 'block';
  }

  if (msg.type === 'TRANSLATION_ERROR') {
    setStatus('error', msg.error);
  }
});