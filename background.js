// ============================================================
//  background.js — Service Worker: coordina todo, pasa config
//  de velocidad al content script
// ============================================================

let isRunning = false;
let currentConfig = null;
let activeTabId = null;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.type) {

    case 'GET_STATUS':
      sendResponse({ running: isRunning });
      return true;

    case 'START_TRANSLATION':
      handleStart(msg.config, msg.tabId, sendResponse);
      return true;

    case 'STOP_TRANSLATION':
      handleStop(sendResponse);
      return true;

    case 'TRANSCRIPTION_RESULT':
      handleTranscription(msg.text);
      return false;

    case 'MIC_TRANSCRIPTION':
      handleMicTranscription(msg.text, sender.tab?.id);
      return false;

    // Relay de métricas TTS desde content → popup
    case 'TTS_METRICS':
      chrome.runtime.sendMessage(msg).catch(() => {});
      return false;
  }
});

// ── Iniciar ──────────────────────────────────────────────────
async function handleStart(config, tabId, sendResponse) {
  try {
    currentConfig = config;
    activeTabId = tabId;

    if (config.mode === 'mic') {
      await chrome.tabs.sendMessage(tabId, {
        type: 'START_MIC_RECOGNITION',
        sourceLang:   config.sourceLang,
        targetLang:   config.targetLang,
        showOriginal: config.showOriginal,
        speak:        config.speak,
        // Velocidad
        autoSpeed:    config.autoSpeed,
        baseSpeed:    config.baseSpeed,
        maxSpeed:     config.maxSpeed,
        queuePolicy:  config.queuePolicy
      });
      isRunning = true;
      sendResponse({ success: true });

    } else {
      const streamId = await getTabMediaStreamId(tabId);
      await ensureOffscreen();

      chrome.runtime.sendMessage({
        type: 'START_TAB_CAPTURE',
        streamId,
        config
      });

      // Enviar config de velocidad al content
      await chrome.tabs.sendMessage(tabId, {
        type: 'CONFIGURE_TTS',
        speak:       config.speak,
        autoSpeed:   config.autoSpeed,
        baseSpeed:   config.baseSpeed,
        maxSpeed:    config.maxSpeed,
        queuePolicy: config.queuePolicy,
        targetLang:  config.targetLang
      });

      isRunning = true;
      sendResponse({ success: true });
    }
  } catch (error) {
    console.error('Error starting:', error);
    sendResponse({ success: false, error: error.message });
  }
}

// ── Detener ──────────────────────────────────────────────────
async function handleStop(sendResponse) {
  isRunning = false;

  if (currentConfig?.mode === 'mic' && activeTabId) {
    try { await chrome.tabs.sendMessage(activeTabId, { type: 'STOP_MIC_RECOGNITION' }); }
    catch (e) {}
  }

  chrome.runtime.sendMessage({ type: 'STOP_TAB_CAPTURE' });

  try { await chrome.offscreen.closeDocument(); } catch (e) {}

  if (activeTabId) {
    try { await chrome.tabs.sendMessage(activeTabId, { type: 'CLEAR_SUBTITLES' }); }
    catch (e) {}
  }

  currentConfig = null;
  sendResponse?.({ success: true });
}

// ── Procesar transcripción (tab) ─────────────────────────────
async function handleTranscription(text) {
  if (!text?.trim() || !currentConfig || !activeTabId) return;

  try {
    const translated = await translateText(text, currentConfig.sourceLang, currentConfig.targetLang);

    const wordCount = text.split(/\s+/).filter(Boolean).length;

    chrome.tabs.sendMessage(activeTabId, {
      type:        'SHOW_SUBTITLE',
      original:    currentConfig.showOriginal ? text : '',
      translated,
      speak:       currentConfig.speak,
      targetLang:  currentConfig.targetLang,
      wordCount                             // para calcular WPM
    });

    chrome.runtime.sendMessage({
      type: 'TRANSLATION_RESULT', original: text, translated
    }).catch(() => {});

  } catch (error) {
    console.error('Translation error:', error);
  }
}

// ── Procesar transcripción (mic) ─────────────────────────────
async function handleMicTranscription(text, tabId) {
  if (!text?.trim() || !currentConfig) return;

  try {
    const translated = await translateText(text, currentConfig.sourceLang, currentConfig.targetLang);
    const sendTabId = tabId || activeTabId;
    const wordCount = text.split(/\s+/).filter(Boolean).length;

    chrome.tabs.sendMessage(sendTabId, {
      type:        'SHOW_SUBTITLE',
      original:    currentConfig.showOriginal ? text : '',
      translated,
      speak:       currentConfig.speak,
      targetLang:  currentConfig.targetLang,
      wordCount
    });

    chrome.runtime.sendMessage({
      type: 'TRANSLATION_RESULT', original: text, translated
    }).catch(() => {});

  } catch (error) {
    console.error('Translation error:', error);
  }
}

// ── Traducción ───────────────────────────────────────────────
async function translateText(text, from, to) {
  if (from === to) return text;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${from}|${to}`;
  const resp = await fetch(url);
  const data = await resp.json();
  if (data.responseStatus === 200 && data.responseData?.translatedText) {
    return data.responseData.translatedText;
  }
  throw new Error('Translation API error');
}

// ── Tab Capture ──────────────────────────────────────────────
function getTabMediaStreamId(tabId) {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(streamId);
    });
  });
}

// ── Offscreen ────────────────────────────────────────────────
async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length === 0) {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'],
      justification: 'Captura audio de pestaña para traducción en tiempo real'
    });
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === activeTabId && isRunning) handleStop();
});