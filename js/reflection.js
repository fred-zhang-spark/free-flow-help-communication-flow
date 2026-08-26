// Post-session reflection view: vibe timeline chart + Claude's report.

import { cssColorAt } from './glow.js';

export function showReflection() {
  document.getElementById('reflection').classList.remove('hidden');
  document.getElementById('reflection-loading').classList.remove('hidden');
  document.getElementById('reflection-body').classList.add('hidden');
}

export function hideReflection() {
  document.getElementById('reflection').classList.add('hidden');
}

export function renderReflection(report, timeline, debugSegments, corrected) {
  document.getElementById('reflection-loading').classList.add('hidden');
  document.getElementById('reflection-body').classList.remove('hidden');
  drawTimeline(document.getElementById('timeline-chart'), timeline);

  const el = document.getElementById('reflection-content');
  el.innerHTML = '';

  if (report.error) {
    el.appendChild(h('p', {}, report.error));
    return;
  }

  if (report.speakerCount || report.speakers) {
    el.appendChild(h('p', { class: 'speakers-line' },
      report.speakerCount ? `检测到 ${report.speakerCount} 位说话人。` : '',
      report.speakers || ''));
  }
  el.appendChild(h('p', {}, report.summary || ''));

  if (report.moments?.length) {
    el.appendChild(h('h3', {}, '值得回顾的时刻 · Moments to revisit'));
    for (const m of report.moments) {
      const d = h('div', { class: 'moment' });
      d.appendChild(h('div', { class: 'quote' },
        m.speaker && m.speaker !== '?' ? speakerChip(m.speaker) : '',
        h('span', { class: 'tag' }, m.type || ''),
        `“${m.quote || ''}”`,
        m.time ? h('span', { style: 'color:var(--fg-dim);font-size:12px;font-style:normal' }, `　${m.time}`) : ''));
      if (m.analysis) d.appendChild(h('div', { class: 'analysis' }, m.analysis));
      if (m.reframe) d.appendChild(h('div', { class: 'reframe' }, `💬 试试这样说：${m.reframe}`));
      el.appendChild(d);
    }
  }

  if (report.highlights?.length) {
    el.appendChild(h('h3', {}, '做得好的地方 · What went well'));
    const ul = h('ul', {});
    report.highlights.forEach(t => ul.appendChild(h('li', {}, t)));
    el.appendChild(ul);
  }

  if (report.suggestions?.length) {
    el.appendChild(h('h3', {}, '下次可以试试 · For next time'));
    const ul = h('ul', {});
    report.suggestions.forEach(t => ul.appendChild(h('li', {}, t)));
    el.appendChild(ul);
  }

  // Debug mode only: the raw per-segment transcript, so recognition accuracy
  // can be checked against what was actually said. Timestamps are tinted with
  // the vibe color at that moment.
  if (corrected?.length) {
    el.appendChild(h('h3', {}, 'AI 修正转写 · Corrected transcript'));
    el.appendChild(transcriptBox(corrected, timeline));
  }
  if (debugSegments?.length) {
    el.appendChild(h('h3', {}, '识别转写 · Raw transcript'));
    el.appendChild(transcriptBox(debugSegments, timeline));
  }
}

function transcriptBox(lines, timeline) {
  const box = h('div', { class: 'transcript-debug' });
  for (const seg of lines) {
    const score = scoreNear(timeline, seg.t);
    box.appendChild(h('div', { class: 'line' },
      h('span', { class: 'ts', style: `color:${cssColorAt(score, 0.9)}` }, fmtTime(seg.t)),
      seg.speaker ? speakerChip(seg.speaker) : '',
      h('span', {}, seg.text)));
  }
  return box;
}

// Consistent per-speaker chip colors: A teal, B violet, C amber, else gray.
const SPEAKER_HUES = { A: '#2dd4bf', B: '#a78bfa', C: '#fbbf24' };
function speakerChip(sp) {
  const color = SPEAKER_HUES[sp] || '#8b98a5';
  return h('span', { class: 'spk', style: `color:${color};border-color:${color}` }, sp);
}

function scoreNear(timeline, t) {
  if (!timeline?.length) return 0;
  let best = timeline[0];
  for (const p of timeline) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
  return best.fused;
}

// Timeline drawn in the app's own glow palette: an area chart whose fill color
// follows the vibe color at each moment.
function drawTimeline(canvas, timeline) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 672, hgt = 120;
  canvas.width = w * dpr;
  canvas.height = hgt * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, hgt);

  if (!timeline?.length) {
    ctx.fillStyle = 'rgba(139,152,165,0.6)';
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('无时间线数据', w / 2, hgt / 2);
    return;
  }

  const pad = { l: 10, r: 10, t: 14, b: 18 };
  const iw = w - pad.l - pad.r, ih = hgt - pad.t - pad.b;
  const tMax = timeline[timeline.length - 1].t || 1;
  const x = t => pad.l + (t / tMax) * iw;
  // Score range -100 (warm) … +100 (heated); 0 sits at the middle baseline.
  const y = s => pad.t + (1 - (s + 100) / 200) * ih;

  // Faint zero baseline.
  ctx.strokeStyle = 'rgba(139,152,165,0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad.l, y(0));
  ctx.lineTo(w - pad.r, y(0));
  ctx.stroke();

  // Color-graded area: vertical slices tinted by that moment's vibe color.
  for (let i = 1; i < timeline.length; i++) {
    const a = timeline[i - 1], b = timeline[i];
    ctx.fillStyle = cssColorAt(b.fused, 0.30);
    ctx.beginPath();
    ctx.moveTo(x(a.t), y(a.fused));
    ctx.lineTo(x(b.t), y(b.fused));
    ctx.lineTo(x(b.t), y(0));
    ctx.lineTo(x(a.t), y(0));
    ctx.closePath();
    ctx.fill();
  }

  // Line on top.
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  for (let i = 1; i < timeline.length; i++) {
    const a = timeline[i - 1], b = timeline[i];
    ctx.strokeStyle = cssColorAt(b.fused, 0.95);
    ctx.beginPath();
    ctx.moveTo(x(a.t), y(a.fused));
    ctx.lineTo(x(b.t), y(b.fused));
    ctx.stroke();
  }

  // Time axis labels (start / end).
  ctx.fillStyle = 'rgba(139,152,165,0.8)';
  ctx.font = '11px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('0:00', pad.l, hgt - 5);
  ctx.textAlign = 'right';
  ctx.fillText(fmtTime(tMax), w - pad.r, hgt - 5);
}

function fmtTime(sec) {
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  for (const c of children) {
    if (c == null || c === '') continue;
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}
