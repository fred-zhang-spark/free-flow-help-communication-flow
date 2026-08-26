// Instant local keyword layer: zero-latency, zero-cost provisional scoring.
// Scans live (interim + final) transcript text for unmistakably hot or warm
// phrases and returns a provisional score the glow can react to immediately;
// the next LLM assessment then confirms or replaces it.

const HOT = [
  [/你(总是|老是|从来|根本|永远)|每次都这样|又来了/, 55],
  [/(闭嘴|滚出去|滚开|去死|废物|没用的|蠢死|白痴|神经病)/, 80],
  [/(就|去)?(离婚|分手)(吧|算了|好了)/, 75],
  [/you (always|never)\b|every single time/i, 55],
  [/\b(shut up|get out|stupid|idiot|pathetic)\b/i, 80],
];

const WARM = [
  [/谢谢你|辛苦了|我爱你|抱一?抱|我理解你|你说得对|对不起，?(我|刚才)/, -45],
  [/\b(thank you|i love you|i appreciate|i'?m sorry|i understand)\b/i, -45],
];

// Returns the strongest matching provisional score, or null if nothing hits.
export function instantScore(text) {
  let best = null;
  for (const [re, score] of [...HOT, ...WARM]) {
    if (re.test(text) && (best === null || Math.abs(score) > Math.abs(best))) {
      best = score;
    }
  }
  return best;
}
