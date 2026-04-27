// ============================================================
//  translation-manager.js — Cola inteligente anti-colisión
//
//  Resuelve:
//  1. Debounce — acumula texto rápido y espera pausa
//  2. Cancelación — aborta peticiones obsoletas con AbortController
//  3. Secuencia — descarta resultados que llegan fuera de orden
//  4. Dedup — no traduce si el texto no cambió
//  5. Rate limit — máximo N peticiones por segundo
//  6. Retry — reintenta en errores transitorios
// ============================================================

class TranslationManager {
  constructor(options = {}) {
    // Configuración
    this.debounceMs      = options.debounceMs      || 900;
    this.maxRetries      = options.maxRetries      || 2;
    this.rateLimitMs     = options.rateLimitMs     || 300;
    this.maxQueueSize    = options.maxQueueSize    || 3;
    this.onResult        = options.onResult        || (() => {});
    this.onInterim       = options.onInterim       || (() => {});
    this.onError         = options.onError         || (() => {});
    this.translateFn     = options.translateFn     || (async (text) => text);

    // Estado interno
    this._sequence         = 0;     // Contador global
    this._lastDisplayedSeq = 0;     // Última secuencia mostrada
    this._debounceTimer    = null;
    this._pendingText      = '';
    this._lastTranslated   = '';    // Evitar duplicados
    this._currentAbort     = null;  // AbortController activo
    this._lastRequestTime  = 0;
    this._queue            = [];    // Cola de peticiones pendientes
    this._processing       = false;
    this._cache            = new Map(); // Cache de traducciones
    this._cacheMaxSize     = 200;
  }

  // ────────────────────────────────────────────────────────
  //  API PÚBLICA
  // ────────────────────────────────────────────────────────

  /**
   * Añade texto con debounce (ideal para modo micrófono).
   * Acumula texto rápido y solo traduce tras una pausa.
   */
  addDebounced(text) {
    if (!text?.trim()) return;

    this._pendingText = text.trim();
    this._sequence++;

    // Mostrar texto como "interim" inmediatamente
    this.onInterim(this._pendingText);

    // Resetear timer de debounce
    clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      const textToSend = this._pendingText;
      this._pendingText = '';

      if (textToSend && textToSend !== this._lastTranslated) {
        this._enqueue(textToSend);
      }
    }, this.debounceMs);
  }

  /**
   * Añade texto inmediato (ideal para modo tab donde
   * los chunks ya vienen temporizados por el MediaRecorder).
   * Cancela petición anterior si aún estaba en vuelo.
   */
  addImmediate(text) {
    if (!text?.trim()) return;

    const trimmed = text.trim();
    this._sequence++;

    // Si el texto es igual al último traducido, ignorar
    if (trimmed === this._lastTranslated) return;

    // Cancelar petición anterior en vuelo
    this._cancelCurrent();

    this._enqueue(trimmed);
  }

  /**
   * Forzar traducción de lo que haya pendiente (ej: al pausar)
   */
  flush() {
    clearTimeout(this._debounceTimer);
    if (this._pendingText) {
      const text = this._pendingText;
      this._pendingText = '';
      if (text !== this._lastTranslated) {
        this._enqueue(text);
      }
    }
  }

  /**
   * Limpiar todo: cancelar peticiones, vaciar cola, resetear
   */
  destroy() {
    clearTimeout(this._debounceTimer);
    this._cancelCurrent();
    this._queue = [];
    this._processing = false;
    this._pendingText = '';
    this._sequence = 0;
    this._lastDisplayedSeq = 0;
    this._lastTranslated = '';
    this._cache.clear();
  }

  // ────────────────────────────────────────────────────────
  //  INTERNO
  // ────────────────────────────────────────────────────────

  _enqueue(text) {
    const seq = this._sequence;

    // Si la cola está llena, descartar los más antiguos
    while (this._queue.length >= this.maxQueueSize) {
      const dropped = this._queue.shift();
      console.log(`[TM] Descartado (cola llena): "${dropped.text.slice(0, 30)}..."`);
    }

    this._queue.push({ text, seq });
    this._processQueue();
  }

  async _processQueue() {
    if (this._processing) return;
    if (this._queue.length === 0) return;

    this._processing = true;

    while (this._queue.length > 0) {
      // Tomar el último elemento y descartar los anteriores
      // (si hay 3 en cola, solo el más reciente importa)
      const job = this._queue.pop();
      this._queue = []; // Limpiar cola — solo el más reciente

      // Rate limiting
      const timeSinceLast = Date.now() - this._lastRequestTime;
      if (timeSinceLast < this.rateLimitMs) {
        await this._sleep(this.rateLimitMs - timeSinceLast);
      }

      // Verificar si ya fue superado por una secuencia más nueva
      if (job.seq < this._lastDisplayedSeq) {
        console.log(`[TM] Saltado (obsoleto seq ${job.seq} < ${this._lastDisplayedSeq})`);
        continue;
      }

      await this._translateWithRetry(job);
    }

    this._processing = false;
  }

  async _translateWithRetry(job) {
    const abort = new AbortController();
    this._currentAbort = abort;

    // Verificar cache primero
    const cached = this._cache.get(job.text);
    if (cached) {
      console.log(`[TM] Cache hit: "${job.text.slice(0, 30)}..."`);
      this._deliverResult(job, cached);
      return;
    }

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        this._lastRequestTime = Date.now();

        const translated = await this.translateFn(job.text, abort.signal);

        if (abort.signal.aborted) {
          console.log(`[TM] Abortado: "${job.text.slice(0, 30)}..."`);
          return;
        }

        // Guardar en cache
        this._addToCache(job.text, translated);

        // Entregar resultado
        this._deliverResult(job, translated);
        return;

      } catch (error) {
        if (error.name === 'AbortError') {
          console.log(`[TM] Petición cancelada (nueva disponible)`);
          return;
        }

        console.warn(`[TM] Intento ${attempt + 1} fallido:`, error.message);

        if (attempt < this.maxRetries) {
          await this._sleep(500 * (attempt + 1)); // Backoff exponencial
        } else {
          this.onError(`Error traduciendo: ${error.message}`);
        }
      }
    }
  }

  _deliverResult(job, translated) {
    // Solo mostrar si es más reciente que lo último mostrado
    if (job.seq >= this._lastDisplayedSeq) {
      this._lastDisplayedSeq = job.seq;
      this._lastTranslated = job.text;
      this.onResult(job.text, translated, job.seq);
    } else {
      console.log(`[TM] Resultado descartado (seq ${job.seq} < ${this._lastDisplayedSeq})`);
    }
  }

  _cancelCurrent() {
    if (this._currentAbort) {
      this._currentAbort.abort();
      this._currentAbort = null;
    }
  }

  _addToCache(key, value) {
    if (this._cache.size >= this._cacheMaxSize) {
      // Eliminar la entrada más antigua
      const firstKey = this._cache.keys().next().value;
      this._cache.delete(firstKey);
    }
    this._cache.set(key, value);
  }

  _sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
  }
}

// Exportar para uso en diferentes contextos
if (typeof module !== 'undefined') {
  module.exports = TranslationManager;
}