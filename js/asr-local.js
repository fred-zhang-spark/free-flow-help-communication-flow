// Local Whisper speech recognition — audio never leaves the device.
// transformers.js (WebGPU, wasm fallback) + VAD chunking: speech is cut into
// chunks at natural pauses (or 10s max) and transcribed on-device. The model
// is downloaded once on first use and cached by the browser.
//
// Same interface as createTranscriber in transcribe.js, so main.js can swap
// engines: { start, stop, setLang }.

// dtype variants must match the files pre-downloaded into /models/ (see
// README); anything missing locally falls back to the HuggingFace CDN.
const MODELS = {
  small: { id: 'onnx-community/whisper-small', dtype: { encoder_model: 'fp16', decoder_model_merged: 'q4' } },
  // q4f16 (4-bit weights, fp16 compute) is the WebGPU-safe quantization; plain
  // q4 encoders hang WebGPU session creation (worked only on the wasm path).
  large: { id: 'onnx-community/whisper-large-v3-turbo', dtype: { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' } },
};

const TRANSFORMERS_CDN = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3/+esm';

const TARGET_SR = 16000;
const VOICE_RMS = 0.008;
const SILENCE_END_MS = 700;    // pause length that closes a chunk
const MIN_SPEECH_MS = 800;     // ignore blips shorter than this
const MAX_CHUNK_MS = 10000;    // force-cut nonstop speech
const PREROLL_MS = 300;        // audio kept from just before voice onset

// Model pipelines are cached per model id across sessions (as promises, so
// concurrent callers — e.g. preload + session start — share one load).
const pipelines = {};

function loadPipeline(modelKey, onStatus) {
  if (!pipelines[modelKey]) pipelines[modelKey] = buildPipeline(modelKey, onStatus);
  return pipelines[modelKey];
}

// Kick off model load + GPU warm-up ahead of time (e.g. on app start) so the
// first real utterance isn't stuck behind 10-30s of WebGPU shader compilation.
export function preloadLocalModel(modelKey, onStatus) {
  return loadPipeline(modelKey, onStatus).catch(e => console.warn('preload failed:', e.message));
}

async function buildPipeline(modelKey, onStatus) {
  onStatus?.('加载本地识别引擎…');
  const { pipeline, env } = await import(TRANSFORMERS_CDN);
  // Serve model files from this app's own server first (pre-downloaded into
  // /models/ — instant, offline); fall back to HuggingFace for missing files.
  env.allowLocalModels = true;
  env.localModelPath = '/models/';
  env.allowRemoteModels = true;
  const { id: model, dtype } = MODELS[modelKey];
  const progress = (p) => {
    if (p.status === 'progress' && p.total) {
      onStatus?.(`加载模型 ${p.file?.split('/').pop() || ''} ${Math.round(p.progress || 0)}%`);
    }
  };
  let pipe;
  try {
    pipe = await pipeline('automatic-speech-recognition', model, {
      device: 'webgpu',
      dtype,
      progress_callback: progress,
    });
  } catch (e) {
    console.warn('WebGPU pipeline failed, falling back to wasm:', e.message);
    onStatus?.('WebGPU 不可用，使用 CPU 模式…');
    pipe = await pipeline('automatic-speech-recognition', model, {
      dtype,
      progress_callback: progress,
    });
  }
  // Warm up: the first inference compiles WebGPU shaders (10-30s). Doing it
  // here on dummy audio means real speech is never stuck behind compilation.
  onStatus?.('预热识别引擎（首次约 10-30 秒）…');
  try { await pipe(new Float32Array(8000), { language: 'chinese', task: 'transcribe' }); } catch {}
  onStatus?.('本地识别就绪');
  return pipe;
}

// Whisper output sanitation — drops or trims hallucinations:
//  - pure punctuation/symbol output like "(((((((" (no CJK/latin content)
//  - decoder repetition loops ("我再也不想…" ×50): collapse 3+ consecutive
//    repeats of any short phrase, then cap length by what fits the chunk's
//    real duration (Mandarin ≈ up to ~14 chars/s).
function sanitize(text, durSec) {
  let t = (text || '').trim();
  if (!/[一-鿿A-Za-z0-9]/.test(t)) return '';
  let prev;
  do { prev = t; t = t.replace(/(.{2,30}?)\1{2,}/g, '$1'); } while (t !== prev);
  const maxChars = Math.max(20, Math.ceil(durSec * 14));
  if (t.length > maxChars) t = t.slice(0, maxChars);
  return t;
}

export function createLocalTranscriber({ model = 'small', lang, onSegment, onInterim, onUnavailable, onStatus }) {
  let running = false;
  let stream = null, ctx = null, proc = null;
  let pipe = null;
  let currentLang = lang;

  // chunking state
  let chunk = [];             // Float32Array pieces at context sample rate
  let chunkStartAt = 0;       // epoch ms of chunk start
  let speechMs = 0;
  let silenceMs = 0;
  let preroll = [];           // recent quiet audio to prepend on voice onset
  let inSpeech = false;

  // transcription queue (chunks processed sequentially)
  const queue = [];
  let busy = false;

  function whisperLang() {
    return currentLang?.startsWith('zh') ? 'chinese' : 'english';
  }

  async function drainQueue() {
    if (busy || !queue.length || !pipe) return;
    busy = true;
    const { audio, t } = queue.shift();
    try {
      onInterim?.('（本地转写中…）');
      const out = await pipe(audio, { language: whisperLang(), task: 'transcribe' });
      const text = sanitize(out?.text, audio.length / TARGET_SR);
      if (text) onSegment?.({ t, text });
    } catch (e) {
      console.warn('local transcription failed:', e.message);
    } finally {
      busy = false;
      drainQueue();
    }
  }

  // Downsample to 16kHz mono via linear interpolation.
  function toWhisperRate(samples, fromRate) {
    const ratio = fromRate / TARGET_SR;
    const outLen = Math.floor(samples.length / ratio);
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio, lo = Math.floor(pos), hi = Math.min(lo + 1, samples.length - 1);
      out[i] = samples[lo] + (samples[hi] - samples[lo]) * (pos - lo);
    }
    return out;
  }

  function finalizeChunk(sampleRate) {
    if (speechMs >= MIN_SPEECH_MS && chunk.length) {
      const total = chunk.reduce((n, a) => n + a.length, 0);
      const joined = new Float32Array(total);
      let off = 0;
      for (const a of chunk) { joined.set(a, off); off += a.length; }
      queue.push({ audio: toWhisperRate(joined, sampleRate), t: chunkStartAt });
      drainQueue();
    }
    chunk = []; speechMs = 0; silenceMs = 0; inSpeech = false;
  }

  function onAudio(buf, sampleRate) {
    const frameMs = (buf.length / sampleRate) * 1000;
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const voiced = Math.sqrt(sum / buf.length) > VOICE_RMS;

    if (!inSpeech) {
      // keep a short pre-roll so word onsets aren't clipped
      preroll.push(buf.slice(0));
      while (preroll.length * frameMs > PREROLL_MS) preroll.shift();
      if (voiced) {
        inSpeech = true;
        chunkStartAt = Date.now();
        chunk = [...preroll];
        preroll = [];
        speechMs = frameMs; silenceMs = 0;
      }
      return;
    }

    chunk.push(buf.slice(0));
    if (voiced) { speechMs += frameMs; silenceMs = 0; }
    else silenceMs += frameMs;

    const chunkMs = chunk.reduce((n, a) => n + a.length, 0) / sampleRate * 1000;
    if (silenceMs >= SILENCE_END_MS || chunkMs >= MAX_CHUNK_MS) finalizeChunk(sampleRate);
  }

  return {
    async start() {
      running = true;
      try {
        // Model load and mic capture proceed in parallel.
        const pipePromise = loadPipeline(model, onStatus);
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
        });
        ctx = new AudioContext();
        const source = ctx.createMediaStreamSource(stream);
        proc = ctx.createScriptProcessor(4096, 1, 1);
        proc.onaudioprocess = (e) => {
          if (running) onAudio(e.inputBuffer.getChannelData(0), ctx.sampleRate);
        };
        source.connect(proc);
        proc.connect(ctx.destination);   // required for ScriptProcessor to fire
        pipe = await pipePromise;
        drainQueue();
      } catch (e) {
        console.warn('local ASR unavailable:', e.message);
        running = false;
        onUnavailable?.(e.message);
      }
    },
    // Async: flushes the in-progress chunk and waits (max 4s) for queued
    // chunks to finish transcribing, so the last words reach the reflection.
    async stop() {
      if (ctx && inSpeech) finalizeChunk(ctx.sampleRate);
      running = false;
      proc?.disconnect();
      stream?.getTracks().forEach(t => t.stop());
      ctx?.close();
      const deadline = Date.now() + 4000;
      while ((queue.length || busy) && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 150));
      }
      queue.length = 0;
    },
    setLang(l) { currentLang = l; },
  };
}
