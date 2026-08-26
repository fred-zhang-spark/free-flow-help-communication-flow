// Acoustic tension scoring against a per-session calibrated baseline.
//
// During calibration (~10s of normal talk/room noise) we collect loudness and
// pitch statistics. Live scoring then measures deviation from that baseline:
//   - loudness elevation (talking louder than baseline)
//   - pitch elevation (raised/strained voices)
//   - pitch variance (agitated prosody)
//   - voice-activity density (rapid-fire exchange / talking over each other)
// All fused into a 0–100 tension score with EMA smoothing.

const CALIBRATION_MS = 10000;

export function createAcoustic({ sensitivity = 1.0 } = {}) {
  let mode = 'calibrating';
  let calStart = 0;
  const cal = { rms: [], pitch: [] };
  let base = { rms: 0.02, pitch: 160 };

  // rolling windows (~3s at 20 fps)
  const WIN = 60;
  const rmsWin = [], pitchWin = [], voicedWin = [];

  let smoothed = 0;

  function push(arr, v) { arr.push(v); if (arr.length > WIN) arr.shift(); }
  function mean(a) { return a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0; }
  function std(a) {
    if (a.length < 2) return 0;
    const m = mean(a);
    return Math.sqrt(mean(a.map(v => (v - m) ** 2)));
  }

  return {
    startCalibration() {
      mode = 'calibrating';
      calStart = performance.now();
      cal.rms.length = cal.pitch.length = 0;
    },

    // Returns {mode, progress} while calibrating, {mode, score} when live.
    onFrame({ rms, pitchHz, voiced }) {
      if (mode === 'calibrating') {
        if (voiced) {
          cal.rms.push(rms);
          if (pitchHz > 0) cal.pitch.push(pitchHz);
        }
        const progress = Math.min(1, (performance.now() - calStart) / CALIBRATION_MS);
        if (progress < 1) return { mode, progress };
        // Fall back to defaults if the room stayed silent during calibration.
        if (cal.rms.length > 20) base.rms = median(cal.rms);
        if (cal.pitch.length > 20) base.pitch = median(cal.pitch);
        mode = 'live';
        // fall through to live scoring so this frame already carries a score
      }

      push(rmsWin, rms);
      push(voicedWin, voiced ? 1 : 0);
      if (voiced && pitchHz > 0) push(pitchWin, pitchHz);

      const loudRatio = mean(rmsWin.filter(v => v > 0.005)) / base.rms || 1;
      const pitchRatio = (mean(pitchWin) || base.pitch) / base.pitch;
      const pitchJitter = std(pitchWin) / base.pitch;
      const density = mean(voicedWin);

      // Each component mapped to 0..1 above its comfort threshold.
      const loudC = clamp01((loudRatio - 1.3) / 2.2);      // >1.3× baseline starts counting
      const pitchC = clamp01((pitchRatio - 1.12) / 0.5);   // >12% raised pitch
      const jitterC = clamp01((pitchJitter - 0.18) / 0.35);
      const densityC = clamp01((density - 0.75) / 0.25);   // near-continuous voice

      const raw = 100 * clamp01(
        (0.42 * loudC + 0.25 * pitchC + 0.15 * jitterC + 0.18 * densityC) * sensitivity
      );

      // Rise fairly fast (~1s), decay slowly (~8s) so brief spikes register
      // but the score relaxes gently.
      const alpha = raw > smoothed ? 0.10 : 0.012;
      smoothed += (raw - smoothed) * alpha;

      return { mode, score: smoothed };
    },

    setSensitivity(s) { sensitivity = s; },
    getScore() { return smoothed; },
  };
}

function clamp01(v) { return Math.max(0, Math.min(1, v)); }

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}
