// ============================================================
//  offscreen.js — Captura audio, transcribe con Whisper
//  Ahora envía wordCount para cálculo de WPM
// ============================================================

let mediaStream = null;
let mediaRecorder = null;
let audioContext = null;
let isCapturing = false;
let recordingInterval = null;
let config = null;

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'START_TAB_CAPTURE')  startCapture(msg.streamId, msg.config);
  if (msg.type === 'STOP_TAB_CAPTURE')   stopCapture();
});

async function startCapture(streamId, cfg) {
  config = cfg;
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      }
    });

    audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(mediaStream);
    source.connect(audioContext.destination);

    isCapturing = true;
    startChunkedRecording();
    console.log('[Offscreen] Captura iniciada');
  } catch (error) {
    console.error('[Offscreen] Error:', error);
    chrome.runtime.sendMessage({ type: 'TRANSLATION_ERROR', error: error.message });
  }
}

function startChunkedRecording() {
  const CHUNK_DURATION = 4000;

  function createRecorder() {
    if (!isCapturing || !mediaStream) return;

    let audioChunks = [];
    mediaRecorder = new MediaRecorder(mediaStream, {
      mimeType: 'audio/webm;codecs=opus'
    });

    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) audioChunks.push(e.data);
    };

    mediaRecorder.onstop = async () => {
      if (audioChunks.length === 0) return;
      const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
      if (audioBlob.size > 1000) {
        await transcribeAudio(audioBlob);
      }
      if (isCapturing) createRecorder();
    };

    mediaRecorder.start();
    recordingInterval = setTimeout(() => {
      if (mediaRecorder?.state === 'recording') mediaRecorder.stop();
    }, CHUNK_DURATION);
  }

  createRecorder();
}

async function transcribeAudio(audioBlob) {
  try {
    const formData = new FormData();
    formData.append('file', audioBlob, 'audio.webm');
    formData.append('model', config.apiProvider === 'openai' ? 'whisper-1' : 'whisper-large-v3');
    formData.append('language', config.sourceLang);
    formData.append('response_format', 'json');

    const apiUrl = config.apiProvider === 'groq'
      ? 'https://api.groq.com/openai/v1/audio/transcriptions'
      : 'https://api.openai.com/v1/audio/transcriptions';

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${config.apiKey}` },
      body: formData
    });

    if (!response.ok) {
      console.error('[Offscreen] API error:', await response.text());
      return;
    }

    const data = await response.json();
    const text = data.text?.trim();

    if (text) {
      chrome.runtime.sendMessage({
        type: 'TRANSCRIPTION_RESULT',
        text
      });
    }
  } catch (error) {
    console.error('[Offscreen] Transcription error:', error);
  }
}

function stopCapture() {
  isCapturing = false;
  if (recordingInterval) { clearTimeout(recordingInterval); recordingInterval = null; }
  if (mediaRecorder?.state === 'recording') mediaRecorder.stop();
  mediaRecorder = null;
  if (mediaStream) { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
  if (audioContext) { audioContext.close(); audioContext = null; }
  console.log('[Offscreen] Captura detenida');
}