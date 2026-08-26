// Vibe score (-100…+100) → ambient glow color, breathing pace, labels.
// Negative = warm/appreciative communication (encouraging colors);
// positive = rising tension. Slow easing keeps the glow a gentle ambient
// hint rather than an alarm.

const STOPS = [
  { at: -100, rgb: [244, 114, 182] }, // soft pink — heartfelt warmth
  { at: -50,  rgb: [96, 165, 250] },  // sky blue — supportive
  { at: 0,    rgb: [45, 212, 191] },  // calm teal
  { at: 40,   rgb: [163, 217, 120] }, // soft green-yellow
  { at: 60,   rgb: [251, 191, 36] },  // amber
  { at: 80,   rgb: [249, 115, 22] },  // orange
  { at: 100,  rgb: [239, 68, 68] },   // warm red
];

const LABELS = [
  { at: -60, zh: '暖心', en: 'Heartwarming' },
  { at: -20, zh: '温暖', en: 'Warm' },
  { at: 40,  zh: '平和', en: 'Calm' },
  { at: 60,  zh: '起伏', en: 'Stirring' },
  { at: 80,  zh: '紧张', en: 'Tense' },
  { at: 101, zh: '激烈', en: 'Heated' },
];

function colorAt(score) {
  const s = Math.max(-100, Math.min(100, score));
  if (s <= STOPS[0].at) return STOPS[0].rgb;
  for (let i = 1; i < STOPS.length; i++) {
    if (s <= STOPS[i].at) {
      const a = STOPS[i - 1], b = STOPS[i];
      const t = (s - a.at) / (b.at - a.at);
      return a.rgb.map((v, k) => Math.round(v + (b.rgb[k] - v) * t));
    }
  }
  return STOPS[STOPS.length - 1].rgb;
}

export function labelAt(score) {
  return LABELS.find(l => score < l.at) || LABELS[LABELS.length - 1];
}

// Exported so the reflection timeline can reuse the exact glow palette.
export function cssColorAt(score, alpha = 1) {
  const [r, g, b] = colorAt(score);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function createGlow() {
  const root = document.documentElement.style;
  const vibeLabel = document.getElementById('vibe-label');
  const orb = document.getElementById('orb');

  let displayed = 0;   // eased score actually shown
  let target = 0;
  let lastT = performance.now();
  // Asymmetric easing: intensifying (toward a more extreme score) is quick
  // (~2s) so feedback feels timely; relaxing back is slow (~5s) and gentle.
  const TAU_RISE_MS = 900, TAU_FALL_MS = 2600;

  // setInterval rather than rAF: 10Hz is plenty for slow color easing, and it
  // keeps ticking when the tab is hidden (rAF pauses entirely).
  function frame() {
    const now = performance.now();
    const dt = Math.min(500, now - lastT);
    lastT = now;
    const tau = Math.abs(target) > Math.abs(displayed) ? TAU_RISE_MS : TAU_FALL_MS;
    displayed += (target - displayed) * (1 - Math.exp(-dt / tau));
    const [r, g, b] = colorAt(displayed);
    root.setProperty('--vibe-r', r);
    root.setProperty('--vibe-g', g);
    root.setProperty('--vibe-b', b);
    // Breathing quickens as tension rises (7s calm → 3.5s heated) and slows
    // further into the warm range (up to 8.5s).
    const breath = displayed >= 0 ? 7 - displayed * 0.035 : 7 - displayed * 0.015;
    root.setProperty('--breath', `${breath.toFixed(2)}s`);
    const l = labelAt(displayed);
    if (vibeLabel) vibeLabel.textContent = `${l.zh} · ${l.en}`;
  }
  setInterval(frame, 100);

  return {
    setScore(s) { if (Number.isFinite(s)) target = Math.max(-100, Math.min(100, s)); },
    getDisplayed() { return displayed; },
    pulse() {
      orb.classList.remove('pulse');
      void orb.offsetWidth;  // restart animation
      orb.classList.add('pulse');
    },
  };
}
