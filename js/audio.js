// Mic capture + low-level acoustic features.
// Emits a feature frame ~20×/s: { rms, pitchHz, voiced }
// Pitch via time-domain autocorrelation over 80–400 Hz (speech fundamentals).

const FRAME_MS = 50;
const MIN_PITCH = 80, MAX_PITCH = 400;

export async function startAudio(onFrame) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
  });
  const ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);

  const buf = new Float32Array(analyser.fftSize);
  const sampleRate = ctx.sampleRate;

  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(buf);

    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);

    const voiced = rms > 0.008;
    const pitchHz = voiced ? detectPitch(buf, sampleRate) : 0;

    onFrame({ rms, pitchHz, voiced, t: performance.now() });
  }, FRAME_MS);

  return {
    stop() {
      clearInterval(timer);
      stream.getTracks().forEach(t => t.stop());
      ctx.close();
    },
  };
}

// Normalized autocorrelation pitch detector; returns 0 if no clear pitch.
function detectPitch(buf, sampleRate) {
  const minLag = Math.floor(sampleRate / MAX_PITCH);
  const maxLag = Math.floor(sampleRate / MIN_PITCH);
  let bestLag = 0, bestCorr = 0;

  let energy = 0;
  for (let i = 0; i < buf.length; i++) energy += buf[i] * buf[i];
  if (energy < 1e-6) return 0;

  for (let lag = minLag; lag <= maxLag && lag < buf.length; lag++) {
    let corr = 0;
    for (let i = 0; i < buf.length - lag; i++) corr += buf[i] * buf[i + lag];
    corr /= energy;
    if (corr > bestCorr) { bestCorr = corr; bestLag = lag; }
  }

  if (bestCorr < 0.4 || bestLag === 0) return 0;
  return sampleRate / bestLag;
}
