// LLM calls (OpenAI), direct from the browser.
// - Live NVC scoring of recent transcript: gpt-5-mini with minimal reasoning
//   (fast/cheap, every few seconds)
// - Post-session reflection report: gpt-5
// The user supplies their own key in settings (localStorage only).

const API_URL = 'https://api.openai.com/v1/chat/completions';
const LIVE_MODEL = 'gpt-5-mini';
const REFLECT_MODEL = 'gpt-5';

async function callLLM(apiKey, { model, system, user, maxTokens, reasoningEffort }) {
  const body = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    // Prompts describe the JSON shape; json_object mode enforces valid JSON.
    response_format: { type: 'json_object' },
    max_completion_tokens: maxTokens,
  };
  if (reasoningEffort) body.reasoning_effort = reasoningEffort;

  const res = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.text().catch(() => '');
    throw new Error(`OpenAI API ${res.status}: ${err.slice(0, 300)}`);
  }
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error('Empty response from OpenAI');
  return text;
}

// Pull the outermost JSON object out of a text response.
function extractJSON(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('No JSON in response');
  return JSON.parse(text.slice(start, end + 1));
}

const liveSystem = (diarize) => `你是一个基于非暴力沟通（NVC，马歇尔·卢森堡）理论的实时对话观察者。你会收到一段正在进行的对话的最新文字片段（单麦克风转写，可能中英混合、有转写错误）。

这通常是家庭场景的对话（2-3 人）。你有${diarize ? '三' : '两'}个任务，输出一个 JSON（只输出 JSON，不要其他文字）：
${diarize
  ? '{"lines": [{"speaker": "A", "text": "修正后的句子"}], "speakers": {"A": "简短特征"}, "score": -100 到 100, "flags": [{"quote": "引用", "type": "类型"}]}'
  : '{"lines": [{"text": "修正后的句子"}], "score": -100 到 100, "flags": [{"quote": "引用", "type": "类型"}]}'}

任务一 修正：语音转写常有同音字/断句错误。结合上下文对"新片段"的每一行做最小修正，只改明显的识别错误（例如"倒了8杯的没了"→"倒了八辈子的霉了"，"欠你你这么说"→"谢谢你，你这么说"），不改写语义、不润色、不增删内容；无需修正则原样返回。输出统一使用简体中文（转写偶尔会输出繁体）。score 和 flags 都基于修正后的文本判断。
${diarize ? `
任务二 说话人：为每行标注说话人（A/B/C）。依据：对话逻辑（问答、人称、立场转换）+ 每行括号里的音高线索（【~130Hz】偏低、【~220Hz】偏高，同一个人的音高通常相近）+ 已知说话人档案（保持标签跨片段一致；新说话人才用新字母）。同一行若明显含两人的话，拆成两条 lines。实在无法判断时 speaker 用 "?"。同时在 speakers 里输出/更新每个说话人的简短特征（如 "音高偏低~130Hz，语气平和"）。
` : ''}
任务${diarize ? '三' : '二'} score/flags：

score 标准（负分 = 滋养型沟通，正分 = 暴力沟通）：
- -100 到 -61 暖心：真诚的感激、共情、爱的表达、深度倾听与确认对方感受
- -60 到 -21 温暖：肯定、鼓励、道歉与修复、主动理解对方
- -20 到 25 平和/中性：日常事务性交流；观察、请求
- 26-50 有张力：轻微的不耐烦、否定、防御，但仍在沟通
- 51-75 紧张：明显的评判、指责、翻旧账、贴标签、比较、命令
- 76-100 激烈：人身攻击、威胁、羞辱、绝对化指责（"你从来/你总是"）、辱骂

flags（最多 3 条，quote 取自修正后的新片段）：
- 出现明确的暴力沟通语句时，type 取：评判 / 指责 / 命令 / 比较 / 威胁 / 绝对化
- 出现特别温暖的语句时，type 取：感激 / 共情 / 肯定 / 修复
- 日常中性对话 flags 为空数组

注意：这是帮助家人朋友觉察沟通模式的善意工具。对模糊、无上下文或纯事务性内容给 0 分左右。`;

export async function scoreLive(apiKey, { context, text: newText, speakers, diarize = true }) {
  const profile = speakers && Object.keys(speakers).length
    ? JSON.stringify(speakers) : '（尚未识别）';
  const speakerPart = diarize
    ? `已知说话人档案：${profile}\n\n` : '';
  const pitchNote = diarize ? '（每行开头【~xxxHz】是该句的音高线索）' : '';
  const text = await callLLM(apiKey, {
    model: LIVE_MODEL,
    system: liveSystem(diarize),
    user: `${speakerPart}上文（仅供理解，不需处理）：\n"""\n${context || '（无）'}\n"""\n\n新片段${pitchNote}：\n"""\n${newText}\n"""`,
    maxTokens: 2000,
    reasoningEffort: 'minimal',   // keep live-scoring latency low
  });
  const json = extractJSON(text);
  return {
    score: Math.max(-100, Math.min(100, Number(json.score) || 0)),
    flags: Array.isArray(json.flags) ? json.flags.filter(f => f?.quote && f?.type).slice(0, 3) : [],
    lines: Array.isArray(json.lines)
      ? json.lines.filter(l => typeof l?.text === 'string' && l.text.trim())
          .map(l => ({
            speaker: diarize && typeof l.speaker === 'string' && l.speaker.trim()
              ? l.speaker.trim().slice(0, 2) : undefined,
            text: l.text.trim(),
          }))
      : [],
    speakers: (diarize && json.speakers && typeof json.speakers === 'object') ? json.speakers : {},
  };
}

export const VIOLENT_FLAG_TYPES = new Set(['评判', '指责', '命令', '比较', '威胁', '绝对化']);

const reflectSystem = (diarize) => `你是一位温和的非暴力沟通（NVC）教练。你会收到一段家庭对话的完整转写（单麦克风、可能有转写错误${diarize ? '；每行带有初步的说话人标签 A/B/C，可能有误' : ''}）以及对话过程中的气氛评分时间线。

气氛评分范围为 -100（非常温暖滋养）到 100（激烈冲突），0 为中性。

${diarize ? '先通读全文，对说话人归属做一次全局校正（逐段判断比全局判断容易出错，以你的全局判断为准）。然后生成' : '生成'}一份温暖、不评判的沟通回顾。输出 JSON（只输出 JSON）：
{${diarize ? `
  "speakerCount": 检测到的说话人数量,
  "speakers": "一句话描述各说话人，如 'A：语气平和，多为回应方；B：情绪起伏较大'",` : ''}
  "summary": "2-3 句话概括这段对话的整体气氛与走向（中文为主，温和客观）",
  "moments": [
    {
      "time": "对话进行到的大致时间，如 '3分20秒左右'",${diarize ? `
      "speaker": "这句话的发起者，如 'A'（无法判断则 '?'）",` : ''}
      "quote": "值得回顾的原句",
      "type": "评判/指责/命令/比较/威胁/绝对化 之一",
      "analysis": "一句话：这句话为何容易让对方产生防御",
      "reframe": "用 观察-感受-需要-请求 四要素改写这句话的示范说法"
    }
  ],
  "highlights": ["对话中做得好的地方（有就写，1-3 条，可提及是谁做的）"],
  "suggestions": ["1-2 条给未来沟通的温和建议"]
}

moments 最多 5 条，选最有代表性的。如果整段对话都很平和，moments 可为空，重点写 highlights。语气始终温和、鼓励，不指责任何一方。`;

export async function generateReflection(apiKey, { transcript, timeline, durationSec, diarize = true }) {
  const timelineDesc = timeline
    .map(p => `${Math.round(p.t)}s: ${Math.round(p.fused)}`)
    .join(', ');
  const text = await callLLM(apiKey, {
    model: REFLECT_MODEL,
    system: reflectSystem(diarize),
    user: `对话时长：${Math.round(durationSec / 60)}分${Math.round(durationSec % 60)}秒\n\n气氛评分时间线（秒: 0-100 分）：${timelineDesc || '（无）'}\n\n对话转写：\n"""\n${transcript || '（无有效转写）'}\n"""`,
    maxTokens: 8000,
  });
  return extractJSON(text);
}
