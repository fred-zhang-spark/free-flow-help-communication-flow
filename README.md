# FreeFlow · 看见沟通的温度

**A gentle, ambient mirror for how we talk — real-time 非暴力沟通 (Nonviolent Communication) awareness.**

FreeFlow listens to live conversation through the microphone and shows a slowly
breathing color glow that reflects the communication vibe on a −100…+100 scale:

> 🩷 暖心 Heartwarming → 💙 温暖 Warm → 🩵 平和 Calm → 💛 起伏 Stirring → 🧡 紧张 Tense → ❤️ 激烈 Heated

When words drift toward 暴力沟通 — blame, judgment, demands, absolutes ("你总是…",
"you never…") — the glow warms toward amber and red. When someone repairs,
appreciates, or empathizes, it cools toward blue and pink. No interruptions, no
lectures — the room just *sees* its own emotional temperature.

After each session, an AI coach writes a warm NVC reflection: a vibe timeline,
the moments worth revisiting, and reframes using 观察 / 感受 / 需要 / 请求
(observation / feeling / need / request).

## Features

- **Three-layer detection, content-first**
  - *Instant lexicon* — unmistakable hot/warm phrases move the glow with zero latency, fully local
  - *Semantic scoring* — an LLM scores each complete expression (settled ~1.5s after a pause), corrects speech-recognition homophone errors in the same call, and attributes speakers (Beta)
  - *Acoustic cues* — loudness/pitch/pace vs. a per-session baseline only *amplify* confirmed emotion; loud singing won't read as a fight
- **Fully offline speech recognition (optional)** — Whisper (small or large-v3-turbo)
  runs in-browser via transformers.js + WebGPU; raw audio never leaves the device
- **Speaker attribution (Beta)** — dialogue logic + per-sentence pitch hints label
  speakers A/B/C in subtitles and the reflection
- **Reflection report** — vibe timeline in the glow palette, flagged moments with
  NVC reframes, highlights, plus corrected & raw transcripts for accuracy checking

## Quick start

Requirements: Chrome (WebGPU for the local engine), Python 3, an OpenAI API key
(for semantic scoring + reflection; tone-only mode works without one).

```bash
python3 server.py
```

Open **http://127.0.0.1:8742**, grant mic permission, then:

1. **⚙ Settings** — paste your OpenAI API key (stored in localStorage only).
   Pick a recognition engine:
   - **云端 Cloud** (Chrome/Google, zero setup — needs stable network)
   - **本地 Whisper small / large-turbo** (offline, private; models stream from
     HuggingFace on first use, or pre-download with `scripts/download-models.sh`)
2. **开始 Start** — talk normally ~10s while the room baseline calibrates.
3. Talk. Watch the glow.
4. **结束 End** — read the reflection.

Debug/tuning mode: `http://127.0.0.1:8742/?debug=1` (fake-score sliders to preview
the glow, transcript injection to test scoring without speaking).

## Architecture

Plain ES modules, no build step:

| Module | Role |
|---|---|
| `js/main.js` | State machine (idle → calibrate → live → reflect), content-primary score fusion, event-driven scoring scheduler |
| `js/audio.js` | Mic → RMS loudness, autocorrelation pitch, voice activity (~20 fps) |
| `js/acoustic.js` | Baseline calibration → acoustic tension score |
| `js/transcribe.js` | Cloud engine: Web Speech API with auto-restart, stall watchdog, interim salvage |
| `js/asr-local.js` | Local engine: in-browser Whisper (WebGPU), VAD chunking, hallucination sanitizing, shader warm-up |
| `js/lexicon.js` | Zero-latency hot/warm phrase detection |
| `js/llm.js` | LLM prompts: live scoring + correction + speakers; reflection generation |
| `js/glow.js` | Score → color/breathing rendering (asymmetric easing: rises fast, relaxes slowly) |
| `js/reflection.js` | Report + vibe-colored timeline + transcripts |

**Privacy:** no audio is ever recorded or stored. With the local engine, raw audio
never leaves the device; only transcript text is sent to the LLM for scoring.

## Roadmap

- [x] Web prototype (detection + experience tuning)
- [ ] iOS app — on-device SFSpeechRecognizer, same fusion logic and prompts
- [ ] Wearables / AR glasses — an always-present, unobtrusive ambient hint at the
      edge of view (seeking hardware partners — see `docs/FreeFlow-onepager.pdf`)

## License

[MIT](LICENSE) · Contact: [GitHub @fred-zhang-spark](https://github.com/fred-zhang-spark)
