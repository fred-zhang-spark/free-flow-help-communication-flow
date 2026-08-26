// FreeFlow app state machine: idle → calibrating → live → reflect.

import { settings, bindSettingsUI } from './settings.js';
import { createGlow } from './glow.js';
import { startAudio } from './audio.js';
import { createAcoustic } from './acoustic.js';
import { createTranscriber } from './transcribe.js';
import { createLocalTranscriber, preloadLocalModel } from './asr-local.js';
import { scoreLive, generateReflection, VIOLENT_FLAG_TYPES } from './llm.js';
import { instantScore } from './lexicon.js';
import { showReflection, hideReflection, renderReflection } from './reflection.js';

const $ = id => document.getElementById(id);

const glow = createGlow();
let state = 'idle';

// ---- session data ----
let session = null;

function newSession() {
  return {
    startedAt: 0,
    segments: [],        // {t(ms epoch), text, pitch} — raw recognizer output
    corrected: [],       // {t(sec into session), speaker, text} — AI-corrected lines
    speakers: {},        // {A: "音高偏低~130Hz，语气平和", ...} — evolving profiles
    timeline: [],        // {t(sec into session), acoustic, content, fused}
    flags: [],           // {t, quote, type}
    lastScoredCount: 0,  // segments already sent for live scoring
    scoringBusy: false,
    apiErrors: 0,
  };
}

// ---- live scoring state ----
let acoustic = null;
let audioHandle = null;
let transcriber = null;
let contentScore = 0;          // decays over time between LLM updates
let acousticScore = 0;
let timers = [];

// Event-driven scoring: flush ~1.5s after the speaker pauses (so complete
// expressions are scored together), with a max-wait cap during nonstop talk
// and a minimum gap between API calls.
const FLUSH_SETTLE_MS = 1500, FLUSH_MAX_WAIT_MS = 7000, MIN_CALL_GAP_MS = 2500;
let flushTimer = null;
let firstUnscoredAt = 0;   // when the oldest not-yet-scored segment arrived
let lastScoreCallAt = 0;

function scheduleFlush(delay = FLUSH_SETTLE_MS) {
  clearTimeout(flushTimer);
  const overdue = firstUnscoredAt && Date.now() - firstUnscoredAt >= FLUSH_MAX_WAIT_MS;
  flushTimer = setTimeout(maybeScoreContent, overdue ? 0 : delay);
}

// Zero-latency provisional reaction to unmistakable phrases in live text;
// the next LLM result replaces it (confirming or reverting).
function applyInstant(text) {
  const s = instantScore(text);
  if (s !== null && Math.abs(s) > Math.abs(contentScore)) contentScore = s;
}

// Rolling pitch samples (~30s) so each finalized transcript segment can carry
// a median-pitch hint — the acoustic clue for speaker attribution.
const pitchBuf = [];
function medianPitchNear(epochMs, windowMs = 6000) {
  const inWin = pitchBuf.filter(p => p.t >= epochMs - windowMs && p.t <= epochMs);
  if (inWin.length < 5) return null;
  const s = inWin.map(p => p.hz).sort((a, b) => a - b);
  return Math.round(s[Math.floor(s.length / 2)]);
}

// ---- debug ----
const DEBUG = new URLSearchParams(location.search).has('debug');
if (DEBUG) $('debug').classList.remove('hidden');

// ---------------------------------------------------------------- UI wiring

bindSettingsUI({
  onSave(s) {
    acoustic?.setSensitivity(s.sensitivity);
    transcriber?.setLang(s.lang);
    updateRibbonVisibility();
    preloadIfLocal();
  },
});

// Load + warm up the local model in the background as soon as the app knows
// it will be used, so pressing Start never waits on GPU shader compilation.
function preloadIfLocal() {
  if (settings.asrEngine !== 'cloud') {
    preloadLocalModel(settings.asrEngine === 'local-large' ? 'large' : 'small',
      msg => { if (state === 'idle') setStatus(msg); });
  }
}
preloadIfLocal();

$('btn-start').addEventListener('click', start);
$('btn-stop').addEventListener('click', stop);
$('btn-reflection-close').addEventListener('click', () => { hideReflection(); });
$('btn-ribbon-toggle').addEventListener('click', () => {
  $('ribbon-text').classList.toggle('hidden');
});

function updateRibbonVisibility() {
  const live = state === 'live' || state === 'calibrating';
  $('ribbon').classList.toggle('hidden', !(live && settings.showRibbon));
}

function setStatus(text) { $('status-text').textContent = text; }

// ---------------------------------------------------------------- start/stop

async function start() {
  if (!settings.apiKey && !DEBUG) {
    setStatus('请先在 ⚙ 设置中填入 OpenAI API Key（仅音调分析可跳过，但无法识别语言内容）。点击"开始"再次确认仅用音调模式。');
    if (!confirm('未设置 OpenAI API Key：只用声音音调分析（无文字识别与深度回顾）。继续吗？\nNo API key set — tone-only mode. Continue?')) return;
  }

  session = newSession();
  contentScore = 0;
  acousticScore = 0;
  acoustic = createAcoustic({ sensitivity: settings.sensitivity });

  try {
    audioHandle = await startAudio(onAudioFrame);
  } catch (e) {
    if (DEBUG) {
      audioHandle = startFakeAudio(onAudioFrame);  // simulated mic for tuning
    } else {
      setStatus(`无法访问麦克风：${e.message}。请允许麦克风权限后重试。`);
      return;
    }
  }

  acoustic.startCalibration();
  state = 'calibrating';
  session.startedAt = Date.now();

  pitchBuf.length = 0;
  const transcriberOpts = {
    lang: settings.lang,
    onSegment: seg => {
      seg.pitch = medianPitchNear(seg.t);
      session.segments.push(seg);
      appendRibbon(seg.text, false);
      applyInstant(seg.text);
      if (!firstUnscoredAt) firstUnscoredAt = Date.now();
      scheduleFlush();
    },
    onInterim: text => {
      appendRibbon(text, true);
      applyInstant(text);
    },
    onUnavailable: () =>
      setStatus(settings.asrEngine === 'cloud'
        ? '此浏览器不支持语音识别（请用 Chrome）。将仅使用音调分析。'
        : '本地识别启动失败（见控制台）。将仅使用音调分析。'),
    onStatus: st => {
      if (st === 'network') appendRibbon('（网络不稳，识别重连中…）', true);
      else appendRibbon(`（${st}）`, true);   // local engine load/download progress
    },
  };
  transcriber = settings.asrEngine === 'cloud'
    ? createTranscriber(transcriberOpts)
    : createLocalTranscriber({ ...transcriberOpts, model: settings.asrEngine === 'local-large' ? 'large' : 'small' });
  transcriber.start();

  $('btn-start').classList.add('hidden');
  $('btn-stop').classList.remove('hidden');
  $('privacy-note').classList.add('hidden');
  $('app-title').classList.add('hidden');
  document.body.classList.add('live');   // enables the water-drift blobs
  updateRibbonVisibility();
  setStatus('正在校准环境基线，请正常交谈…');

  // Timeline sampling + timer display (scoring is event-driven via scheduleFlush).
  timers.push(setInterval(sampleTimeline, 1000));
  timers.push(setInterval(updateTimer, 1000));
}

async function stop() {
  state = 'reflecting';
  timers.forEach(clearInterval);
  timers = [];
  clearTimeout(flushTimer);
  firstUnscoredAt = 0;
  audioHandle?.stop();

  $('btn-stop').classList.add('hidden');
  $('btn-start').classList.remove('hidden');
  $('privacy-note').classList.remove('hidden');
  $('app-title').classList.remove('hidden');
  document.body.classList.remove('live');
  $('live-info').classList.add('hidden');
  $('ribbon').classList.add('hidden');
  setStatus('聆听沟通的温度 · A gentle mirror for how we talk');
  glow.setScore(0);

  showReflection();
  // Wait for the transcriber to flush its tail (the local engine may still be
  // transcribing the last chunk; the cloud engine salvages pending interim
  // synchronously) so the final words make it into the reflection.
  await transcriber?.stop();
  const durationSec = (Date.now() - session.startedAt) / 1000;
  // Prefer the AI-corrected, speaker-labeled transcript; append any raw tail.
  const rawTail = session.segments.slice(session.lastScoredCount).map(s => s.text);
  const transcript = session.corrected.length
    ? [...session.corrected.map(c => `${c.speaker ? c.speaker + ': ' : ''}${c.text}`), ...rawTail].join('\n')
    : session.segments.map(s => s.text).join('\n');

  let report;
  if (settings.apiKey && (transcript.trim() || session.timeline.length)) {
    try {
      report = await generateReflection(settings.apiKey, {
        transcript, timeline: session.timeline, durationSec,
        diarize: settings.speakerBeta,
      });
    } catch (e) {
      report = { error: `生成回顾失败：${e.message}` };
    }
  } else {
    report = localFallbackReport(durationSec);
  }
  // Show what the recognizer actually heard, per segment, so recognition
  // accuracy can be checked against what was really said.
  const rawSegments = session.segments.map(
    s => ({ t: (s.t - session.startedAt) / 1000, text: s.text }));
  renderReflection(report, session.timeline, rawSegments, session.corrected);
  state = 'idle';
}

function localFallbackReport(durationSec) {
  const peak = Math.max(0, ...session.timeline.map(p => p.fused));
  const warmest = Math.min(0, ...session.timeline.map(p => p.fused));
  const avg = session.timeline.length
    ? session.timeline.reduce((s, p) => s + p.fused, 0) / session.timeline.length : 0;
  return {
    summary: `本次对话约 ${Math.round(durationSec / 60)} 分钟。平均气氛指数 ${Math.round(avg)}，紧张峰值 ${Math.round(peak)}，最暖时刻 ${Math.round(warmest)}。（未设置 API Key，此为本地统计概览；填入 Key 可获得 AI 的深度回顾。）`,
    moments: session.flags.map(f => ({
      time: '', quote: f.quote, type: f.type,
      analysis: '', reframe: '',
    })),
    highlights: [], suggestions: [],
  };
}

// ---------------------------------------------------------------- live loops

function onAudioFrame(frame) {
  if (!acoustic) return;
  if (frame.voiced && frame.pitchHz > 0) {
    pitchBuf.push({ t: Date.now(), hz: frame.pitchHz });
    if (pitchBuf.length > 600) pitchBuf.shift();
  }
  const r = acoustic.onFrame(frame);

  if (r.mode === 'calibrating') {
    setStatus(`正在校准环境基线 ${Math.round(r.progress * 100)}% · 请正常交谈…`);
    return;
  }
  if (state === 'calibrating') {
    state = 'live';
    setStatus('');
    $('status-line').classList.add('hidden');
    $('live-info').classList.remove('hidden');
    updateRibbonVisibility();
  }
  if (state !== 'live') return;

  acousticScore = r.score;
  updateFused();
}

function updateFused() {
  // Content score decays gently between Claude updates (~halves in 15s;
  // called from audio frames at ~20/s, so 0.9977^300 ≈ 0.5).
  contentScore *= 0.9977;
  let a = acousticScore || 0, c = contentScore || 0;
  if (DEBUG && $('dbg-fake').checked) {
    a = Number($('dbg-acoustic').value);
    c = Number($('dbg-content').value);
  }
  // Content-primary fusion: what is said drives the score. Tone (volume/pitch)
  // never grades on its own — it only amplifies an already high-mood content
  // judgment (louder anger reads angrier, livelier warmth reads warmer), and
  // adds at most a small nudge when content is near neutral (so singing or a
  // loud "Ahhh" with no meaningful words stays calm).
  const toneHeat = Math.max(0, a - 30);   // acoustic arousal above comfort level
  let fused;
  if (!settings.apiKey && !(DEBUG && $('dbg-fake').checked) && c === 0) {
    fused = a;   // no content signal at all (no key, no lexicon hit): tone only
  } else if (c >= 30) {
    fused = c + Math.min(20, toneHeat * 0.5);
  } else if (c <= -30) {
    fused = c - Math.min(15, toneHeat * 0.4);
  } else {
    fused = c + Math.min(10, toneHeat * 0.2);
  }
  fused = Math.max(-100, Math.min(100, fused));
  glow.setScore(fused);
  if (DEBUG) {
    $('dbg-readout').textContent =
      `acoustic ${a.toFixed(1)}\ncontent  ${c.toFixed(1)}\nfused    ${fused.toFixed(1)}`;
  }
  return fused;
}

function sampleTimeline() {
  if (state !== 'live') return;
  const fused = updateFused();
  session.timeline.push({
    t: (Date.now() - session.startedAt) / 1000,
    acoustic: acousticScore,
    content: contentScore,
    fused,
  });
}

async function maybeScoreContent() {
  if (state !== 'live' || !settings.apiKey) return;
  if (session.segments.length === session.lastScoredCount) { firstUnscoredAt = 0; return; }
  // In-flight call or too soon after the last one: try again shortly.
  if (session.scoringBusy || Date.now() - lastScoreCallAt < MIN_CALL_GAP_MS) {
    scheduleFlush(600);
    return;
  }

  // Non-overlapping window of new segments (so corrected windows concatenate
  // into a clean transcript), plus a little prior context for understanding.
  const context = session.segments
    .slice(Math.max(0, session.lastScoredCount - 2), session.lastScoredCount)
    .map(s => s.text).join('\n').slice(-300);
  const newSegs = session.segments.slice(session.lastScoredCount);
  const text = newSegs
    .map(s => (settings.speakerBeta && s.pitch ? `【~${s.pitch}Hz】` : '') + s.text)
    .join('\n').slice(-700);
  const windowT = (newSegs[0].t - session.startedAt) / 1000;
  session.lastScoredCount = session.segments.length;
  firstUnscoredAt = 0;
  if (!text.trim()) return;

  session.scoringBusy = true;
  lastScoreCallAt = Date.now();
  try {
    const { score, flags, lines, speakers } = await scoreLive(settings.apiKey, {
      context, text, speakers: session.speakers, diarize: settings.speakerBeta,
    });
    Object.assign(session.speakers, speakers);
    if (lines.length) {
      for (const l of lines) session.corrected.push({ t: windowT, speaker: l.speaker, text: l.text });
      setRibbonScored(lines);   // relabel the visible subtitles with speakers
    }
    contentScore = score;  // fresh assessment replaces the decayed one
    for (const f of flags) {
      session.flags.push({ t: (Date.now() - session.startedAt) / 1000, ...f });
      showFlag(f);
      if (VIOLENT_FLAG_TYPES.has(f.type)) contentScore = Math.min(100, contentScore + 8);
    }
  } catch (e) {
    session.apiErrors++;
    console.warn('live scoring failed:', e.message);
    if (session.apiErrors === 3) appendRibbon('（AI 分析暂不可用，仅音调模式）', false);
  } finally {
    session.scoringBusy = false;
    // Segments that finalized while this call was in flight: flush them soon.
    if (session.segments.length > session.lastScoredCount) {
      if (!firstUnscoredAt) firstUnscoredAt = Date.now();
      scheduleFlush(400);
    }
  }
}

// ---------------------------------------------------------------- widgets

let flagTimer = null;
function showFlag(f) {
  glow.pulse();
  $('flag-type').textContent = f.type;
  $('flag-quote').textContent = `“${f.quote}”`;
  $('flag-toast').classList.remove('hidden');
  clearTimeout(flagTimer);
  flagTimer = setTimeout(() => $('flag-toast').classList.add('hidden'), 6000);
}

const ribbonFinals = [];
let ribbonInterim = '';

// Once a scoring window returns, replace the visible finals with the
// corrected, speaker-labeled versions of those same utterances.
function setRibbonScored(lines) {
  ribbonFinals.length = 0;
  for (const l of lines.slice(-2)) ribbonFinals.push(`${l.speaker ? l.speaker + ' · ' : ''}${l.text}`);
  appendRibbon(ribbonInterim, true);
}

function appendRibbon(text, interim) {
  if (interim) {
    ribbonInterim = text;
  } else {
    ribbonFinals.push(text);
    if (ribbonFinals.length > 2) ribbonFinals.shift();
    ribbonInterim = '';
  }
  const el = $('ribbon-text');
  el.innerHTML = '';
  const lines = [...ribbonFinals, ribbonInterim].filter(Boolean).slice(-3);
  lines.forEach((t, i) => {
    const div = document.createElement('div');
    div.textContent = t;
    if (ribbonInterim && i === lines.length - 1) div.className = 'interim';
    el.appendChild(div);
  });
}

function updateTimer() {
  if (!session?.startedAt) return;
  const s = Math.floor((Date.now() - session.startedAt) / 1000);
  $('session-timer').textContent =
    `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

// Synthetic mic frames: quiet speech-like signal so calibration completes and
// the live pipeline runs; the fake-score sliders then drive the glow.
function startFakeAudio(onFrame) {
  const timer = setInterval(() => {
    onFrame({
      rms: 0.02 + Math.random() * 0.01,
      pitchHz: 150 + Math.random() * 30,
      voiced: Math.random() > 0.4,
      t: performance.now(),
    });
  }, 50);
  return { stop() { clearInterval(timer); } };
}

// ---------------------------------------------------------------- debug hooks

if (DEBUG) {
  // console access for testing: __ff.renderReflection(mockReport, mockTimeline)
  window.__ff = { renderReflection, showReflection, showFlag, session: () => session };
  $('dbg-say').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const text = $('dbg-say').value.trim();
    if (!text) return;
    $('dbg-say').value = '';
    session?.segments.push({ t: Date.now(), text });
    appendRibbon(text, false);
    applyInstant(text);
    if (!firstUnscoredAt) firstUnscoredAt = Date.now();
    scheduleFlush();
  });
  // Fake-score sliders drive the glow even in idle, for visual tuning.
  // The content slider (which can go negative/warm) wins when nonzero.
  setInterval(() => {
    if ($('dbg-fake').checked && state !== 'live') {
      const a = Number($('dbg-acoustic').value), c = Number($('dbg-content').value);
      const preview = c !== 0 ? c : a;
      glow.setScore(preview);
      $('dbg-readout').textContent = `preview ${preview}`;
    }
  }, 200);
}
