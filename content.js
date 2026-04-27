// ============================================================
//  Añadir al inicio de content.js — Captura de audio en iframes
// ============================================================

(() => {
  if (window.__translatorInjected) return;
  window.__translatorInjected = true;

  // ════════════════════════════════════════════════════════════
  //  IframeAudioCapture — Busca elementos <video>/<audio>
  //  dentro de iframes y en la página principal
  // ════════════════════════════════════════════════════════════

  class IframeAudioCapture {
    constructor() {
      this.capturedElements = new WeakSet();
      this.mediaStreams = [];
      this.observer = null;
    }

    // Buscar todos los elementos multimedia en la página
    findAllMedia() {
      const media = [];

      // Página principal
      document.querySelectorAll('video, audio').forEach(el => media.push(el));

      // Iframes del mismo origen
      document.querySelectorAll('iframe').forEach(iframe => {
        try {
          const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
          if (iframeDoc) {
            iframeDoc.querySelectorAll('video, audio').forEach(el => media.push(el));
          }
        } catch (e) {
          // Cross-origin iframe — no podemos acceder al DOM
          // La captura por tabCapture sí funciona para estos
          console.log('[AudioCapture] Iframe cross-origin detectado, usando tabCapture');
        }
      });

      return media;
    }

    // Capturar stream de un elemento multimedia
    captureElement(mediaElement) {
      if (this.capturedElements.has(mediaElement)) return null;

      try {
        // captureStream() obtiene el audio/video como MediaStream
        const stream = mediaElement.captureStream
          ? mediaElement.captureStream()
          : mediaElement.mozCaptureStream?.();

        if (stream) {
          this.capturedElements.add(mediaElement);
          this.mediaStreams.push(stream);
          console.log('[AudioCapture] Elemento capturado:', mediaElement.tagName);
          return stream;
        }
      } catch (e) {
        console.warn('[AudioCapture] No se pudo capturar:', e.message);
      }

      return null;
    }

    // Observar nuevos elementos multimedia que aparezcan
    startObserving() {
      this.observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (node.nodeType !== 1) continue;

            // Elemento directo
            if (node.matches?.('video, audio')) {
              this.captureElement(node);
            }

            // Hijos
            node.querySelectorAll?.('video, audio').forEach(el => {
              this.captureElement(el);
            });

            // Iframe nuevo
            if (node.matches?.('iframe')) {
              node.addEventListener('load', () => {
                try {
                  const doc = node.contentDocument;
                  doc?.querySelectorAll('video, audio').forEach(el => {
                    this.captureElement(el);
                  });
                } catch (e) { /* cross-origin */ }
              });
            }
          }
        }
      });

      this.observer.observe(document.body, {
        childList: true,
        subtree: true
      });
    }

    // Limpiar
    destroy() {
      this.observer?.disconnect();
      this.mediaStreams.forEach(stream => {
        stream.getTracks().forEach(t => t.stop());
      });
      this.mediaStreams = [];
    }
  }


  // ════════════════════════════════════════════════════════════
  //  TTSEngine (sin cambios, como en la versión anterior)
  // ════════════════════════════════════════════════════════════

  class TTSEngine {
    constructor() {
      this.queue = [];
      this.isSpeaking = false;
      this.enabled    = false;
      this.autoSpeed  = true;
      this.baseSpeed  = 1.2;
      this.maxSpeed   = 2.5;
      this.policy     = 'hybrid';
      this.targetLang = 'es';
      this.speakerSamples = [];
      this.speakerWPM     = 0;
      this.currentRate    = this.baseSpeed;
      this.metricsInterval = null;
    }

    configure({ speak, autoSpeed, baseSpeed, maxSpeed, queuePolicy, targetLang }) {
      if (speak !== undefined)       this.enabled   = speak;
      if (autoSpeed !== undefined)   this.autoSpeed = autoSpeed;
      if (baseSpeed !== undefined)   this.baseSpeed = baseSpeed;
      if (maxSpeed !== undefined)    this.maxSpeed  = maxSpeed;
      if (queuePolicy !== undefined) this.policy    = queuePolicy;
      if (targetLang !== undefined)  this.targetLang = targetLang;
      if (!this.autoSpeed) this.currentRate = this.baseSpeed;
      this.startMetrics();
    }

    recordSpeakerInput(wordCount) {
      const now = Date.now();
      this.speakerSamples.push({ timestamp: now, wordCount });
      const cutoff = now - 30000;
      this.speakerSamples = this.speakerSamples.filter(s => s.timestamp > cutoff);
      this.recalculateSpeakerWPM();
    }

    recalculateSpeakerWPM() {
      if (this.speakerSamples.length < 2) { this.speakerWPM = 0; return; }
      const first = this.speakerSamples[0];
      const last  = this.speakerSamples[this.speakerSamples.length - 1];
      const totalWords = this.speakerSamples.reduce((s, x) => s + x.wordCount, 0);
      const elapsedMin = (last.timestamp - first.timestamp) / 60000;
      if (elapsedMin > 0) this.speakerWPM = Math.round(totalWords / elapsedMin);
    }

    calculateOptimalRate() {
      if (!this.autoSpeed) return this.baseSpeed;

      const NORMAL_WPM = 140;
      let rate = this.baseSpeed;

      if (this.speakerWPM > 0) {
        rate = Math.max(this.baseSpeed, (this.speakerWPM / NORMAL_WPM) * 1.1);
      }

      const qLen = this.queue.length;
      if (qLen >= 2) {
        rate *= 1 + (qLen - 1) * 0.15;
      }
      if (this.isSpeaking && qLen > 0) rate *= 1.05;

      return Math.round(Math.max(this.baseSpeed, Math.min(this.maxSpeed, rate)) * 10) / 10;
    }

    enqueue(text, wordCount = 0) {
      if (!this.enabled || !text?.trim()) return;
      if (wordCount > 0) this.recordSpeakerInput(wordCount);
      this.applyQueuePolicy();
      this.queue.push({ text: text.trim(), timestamp: Date.now(), wordCount });
      if (!this.isSpeaking) this.processNext();
    }

    applyQueuePolicy() {
      const SOFT = 3, HARD = 6;
      if (this.queue.length < SOFT) return;

      switch (this.policy) {
        case 'speed_up':
          if (this.queue.length >= HARD) this.queue.splice(0, this.queue.length - SOFT);
          break;
        case 'skip_old':
          if (this.queue.length >= SOFT) this.queue.splice(0, this.queue.length - 2);
          break;
        case 'hybrid':
        default:
          if (this.queue.length >= HARD) this.queue.splice(0, this.queue.length - 3);
          break;
      }
    }

    processNext() {
      if (this.queue.length === 0) { this.isSpeaking = false; this.emitMetrics(); return; }

      this.isSpeaking = true;
      const item = this.queue.shift();
      this.currentRate = this.calculateOptimalRate();

      const utt = new SpeechSynthesisUtterance(item.text);
      utt.lang   = this.langToLocale(this.targetLang);
      utt.rate   = this.currentRate;
      utt.pitch  = 1.0;
      utt.volume = 0.85;

      const voice = this.getBestVoice(this.targetLang);
      if (voice) utt.voice = voice;

      utt.onend   = () => { this.emitMetrics(); setTimeout(() => this.processNext(), 50); };
      utt.onerror = () => { setTimeout(() => this.processNext(), 50); };

      speechSynthesis.cancel();
      requestAnimationFrame(() => { speechSynthesis.speak(utt); this.emitMetrics(); });
    }

    getBestVoice(lang) {
      const voices = speechSynthesis.getVoices();
      const locale = this.langToLocale(lang);
      return voices.find(v => v.lang === locale && v.localService) ||
             voices.find(v => v.lang === locale) ||
             voices.find(v => v.lang.startsWith(lang)) || null;
    }

    langToLocale(lang) {
      const m = {
        'en':'en-US','es':'es-ES','fr':'fr-FR','de':'de-DE',
        'it':'it-IT','pt':'pt-BR','ja':'ja-JP','ko':'ko-KR',
        'zh':'zh-CN','ru':'ru-RU','ar':'ar-SA','hi':'hi-IN'
      };
      return m[lang] || lang;
    }

    startMetrics() {
      if (this.metricsInterval) clearInterval(this.metricsInterval);
      this.metricsInterval = setInterval(() => this.emitMetrics(), 1000);
    }

    emitMetrics() {
      try {
        chrome.runtime.sendMessage({
          type: 'TTS_METRICS',
          speakerWPM:  this.speakerWPM,
          currentRate: this.currentRate,
          queueSize:   this.queue.length + (this.isSpeaking ? 1 : 0)
        });
      } catch (e) {}
    }

    clear() {
      this.queue = [];
      this.isSpeaking = false;
      this.speakerSamples = [];
      this.speakerWPM = 0;
      speechSynthesis.cancel();
      if (this.metricsInterval) { clearInterval(this.metricsInterval); this.metricsInterval = null; }
    }
  }


  // ════════════════════════════════════════════════════════════
  //  Instancias globales
  // ════════════════════════════════════════════════════════════

  const tts = new TTSEngine();
  const audioCapture = new IframeAudioCapture();

  speechSynthesis.getVoices();
  speechSynthesis.addEventListener('voiceschanged', () => speechSynthesis.getVoices());


  // ════════════════════════════════════════════════════════════
  //  Subtítulos
  // ════════════════════════════════════════════════════════════

  let subtitleContainer = null;
  let hideTimeout = null;
  let recognition = null;

  function ensureSubtitleUI() {
    if (subtitleContainer && document.contains(subtitleContainer)) return;
    subtitleContainer = document.createElement('div');
    subtitleContainer.id = 'rt-translator-subtitles';
    subtitleContainer.innerHTML = `
      <div id="rt-translator-queue-indicator"></div>
      <div id="rt-translator-original"></div>
      <div id="rt-translator-translated"></div>
      <div id="rt-translator-speed-badge"></div>
    `;
    document.body.appendChild(subtitleContainer);
  }

  function showSubtitle(original, translated, speak, targetLang, wordCount = 0) {
    ensureSubtitleUI();

    const origEl   = document.getElementById('rt-translator-original');
    const transEl  = document.getElementById('rt-translator-translated');
    const badge    = document.getElementById('rt-translator-speed-badge');
    const queueInd = document.getElementById('rt-translator-queue-indicator');

    if (origEl)  { origEl.textContent = original || ''; origEl.style.display = original ? 'block' : 'none'; }
    if (transEl) { transEl.textContent = translated || ''; }

    if (badge && speak && tts.autoSpeed) {
      const qLen = tts.queue.length;
      badge.textContent = `${tts.currentRate.toFixed(1)}x` + (qLen > 0 ? ` 📋${qLen}` : '');
      badge.style.display = 'block';
      badge.className = qLen > 3 ? 'speed-badge warning' : qLen > 1 ? 'speed-badge active' : 'speed-badge';
    } else if (badge) {
      badge.style.display = 'none';
    }

    if (queueInd) {
      const total = tts.queue.length + (tts.isSpeaking ? 1 : 0);
      queueInd.innerHTML = total > 1 ? '●'.repeat(Math.min(total, 8)) : '';
      queueInd.style.display = total > 1 ? 'block' : 'none';
    }

    subtitleContainer.classList.add('visible');
    clearTimeout(hideTimeout);
    hideTimeout = setTimeout(() => subtitleContainer.classList.remove('visible'), 10000);

    if (speak && translated) tts.enqueue(translated, wordCount);
  }


  // ════════════════════════════════════════════════════════════
  //  Micrófono
  // ════════════════════════════════════════════════════════════

  function startMicRecognition(config) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;

    tts.configure(config);

    // Empezar a observar elementos multimedia
    audioCapture.startObserving();

    recognition = new SR();
    recognition.lang           = tts.langToLocale(config.sourceLang);
    recognition.interimResults = true;
    recognition.continuous     = true;

    recognition.onresult = (event) => {
      let interim = '', finalT = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const t = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalT += t;
        else interim += t;
      }

      if (interim) {
        ensureSubtitleUI();
        const el = document.getElementById('rt-translator-original');
        if (el) { el.textContent = '🎤 ' + interim; el.style.display = 'block'; }
        subtitleContainer.classList.add('visible');
      }

      if (finalT.trim()) {
        chrome.runtime.sendMessage({ type: 'MIC_TRANSCRIPTION', text: finalT.trim() });
      }
    };

    recognition.onerror = (e) => {
      if (['no-speech', 'audio-capture', 'aborted'].includes(e.error)) {
        setTimeout(() => { if (recognition) try { recognition.start(); } catch(x){} }, 500);
      }
    };

    recognition.onend = () => {
      if (recognition) setTimeout(() => { try { recognition.start(); } catch(x){} }, 300);
    };

    recognition.start();
  }

  function stopMicRecognition() {
    if (recognition) { const r = recognition; recognition = null; r.abort(); }
    audioCapture.destroy();
  }

  function clearSubtitles() {
    tts.clear();
    audioCapture.destroy();
    if (subtitleContainer) {
      subtitleContainer.classList.remove('visible');
      setTimeout(() => { subtitleContainer?.remove(); subtitleContainer = null; }, 500);
    }
  }


  // ════════════════════════════════════════════════════════════
  //  Mensajes
  // ════════════════════════════════════════════════════════════

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg.type) {
      case 'START_MIC_RECOGNITION':
        startMicRecognition(msg);
        sendResponse({ success: true });
        break;
      case 'STOP_MIC_RECOGNITION':
        stopMicRecognition();
        clearSubtitles();
        sendResponse({ success: true });
        break;
      case 'CONFIGURE_TTS':
        tts.configure(msg);
        audioCapture.startObserving();
        sendResponse({ success: true });
        break;
      case 'SHOW_SUBTITLE':
        showSubtitle(msg.original, msg.translated, msg.speak, msg.targetLang, msg.wordCount || 0);
        break;
      case 'CLEAR_SUBTITLES':
        clearSubtitles();
        break;
    }
  });

})();