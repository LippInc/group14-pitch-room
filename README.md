# The Pitch Room (Group 14)

A browser-based pitch room for studying how users read facial cues and head movements from a panel of three cartoon AI investors. Built for Embodied Conversational Agents (Leiden University, Group 14).

![The Pitch Room studio stage and session check-in](docs/screenshots/checkin.png)

## The panel and cues

While the founder pitches out loud, the investors listen with rule-based nods at pauses and react to what was said using four fixed animations selected by an LLM.

| Investor | Role | Focus |
|---|---|---|
| **Mr. Hale** | Cautious investor | Risks, competition, and team execution |
| **Ms. Okafor** | Numbers investor | Revenue, costs, unit economics, and growth |
| **Sam** | Vision investor | Market size, user need, and long-term scale |

| Cue | Intended meaning | Trigger |
|---|---|---|
| `nod` | "I follow you" | Browser pause detection (immediate) or LLM |
| `tilt` | "I don't get that" | LLM (`gpt-5-nano`) |
| `frown` | "I doubt that" | LLM (`gpt-5-nano`) |
| `smile` | "I like that" | LLM (`gpt-5-nano`) |

## Session flow

```mermaid
flowchart LR
    A["Check-in gate<br/>ID, consent, headset"] --> B["Choose startup<br/>4 fictional cards"]
    B --> C["Prepare<br/>3 min + mic check"]
    C --> D["Pitch<br/>Open mic + live cues"]
    D --> E["Q&A<br/>1 question each, push-to-talk"]
    E --> F["Verdicts<br/>I'm in / I'm out"]
    F --> G["Replay + SUS<br/>Phase 2 evaluation"]
```

## Quick start

Requirements: Python 3.10+ and Chrome or Edge.

```bash
pip install -r requirements.txt
```

Create `.env` in the project root (ignored by git, never commit it):

```env
OPENAI_API_KEY=sk-...
PITCHROOM_FAKE=0
```

Start the server and open `http://localhost:8000`:

```bash
python server.py
```

> **Practice mode (no key):** set `PITCHROOM_FAKE=1` or leave `OPENAI_API_KEY` empty to test the interface with placeholder transcripts and random cues. Optional offline voices use Kokoro (`pip install -r requirements-voice.txt && python setup_voices.py`).

## Study tools

### Test runner (`test.html`)
Launches each participant through Phase 1 (8 cue-check clips) or Phase 2 (pitch session, replay of 5 moments from their latest session, and the Proposal v2 questionnaire: turn-taking ratings, open questions, and SUS). Pages opened from the test runner hide the top navigation bar.

![Test runner](docs/screenshots/test-runner.png)

### Cue lab (`lab.html`)
Trigger any cue, gaze shift, lean, thinking pose, or investor voice on demand while tuning animations in `static/investors.js`.

![Cue lab](docs/screenshots/lab.png)

## Pages and code map

| Page / File | What it does |
|---|---|
| `static/index.html`, `static/session.js` | Split-screen studio session: check-in gate, startup picker, prepare, pitch, Q&A, verdicts |
| `static/investors.js` | SVG studio stage, investor looks, and cue animations (`CUE_KEYFRAMES`) |
| `static/test.html`, `static/clips.html` | Per-participant launcher and Phase 1 cue check (8 clips) |
| `static/replay.html`, `static/survey.html` | Phase 2 moment replay (latest session) and turn-taking + SUS questionnaire |
| `static/results.html` | Live confusion matrix, cue latency median, SUS summary, and CSV exports |
| `static/lab.html` | Interactive cue and voice tester |
| `server.py` | FastAPI backend, OpenAI STT/LLM/TTS endpoints, TTS caching, and JSONL logging |

<details>
<summary><b>Technical details and privacy</b></summary>

- **Audio capture:** The browser captures uncompressed 16 kHz mono PCM WAV with a 350 ms pre-roll so opening syllables are not clipped. Pitch pause detection updates the room noise floor only on quiet frames with hysteresis (`1050 ms` pause after `1200 ms` speech). Multi-chunk pitches are transcribed once in full at `pitch_end` so Q&A and verdicts receive an unbroken transcript.
- **Models:** Live pitch cues use `gpt-5-nano` (`reasoning_effort="minimal"`, strict JSON schema) to stay under the 3-second latency target. Q&A questions, Q&A replies (with an `understood` check for garbled speech), and verdicts use `reasoning_effort="low"` with multi-turn conversation history and per-investor role angles. Speech-to-text uses `gpt-4o-mini-transcribe` via `asyncio.to_thread`; speech output uses `gpt-4o-mini-tts` with automatic fallback to `tts-1`, Kokoro, or browser voices.
- **Environment overrides:** `LLM_MODEL`, `QA_LLM_MODEL`, `STT_MODEL`, `TTS_MODEL`, and `TTS_ENGINE` (`auto`, `openai`, `kokoro`, `browser`).
- **Turn signals vs. cues:** Gaze, leaning in, thinking pose, and pause nods are scripted. Only the four reaction cues and spoken dialogue come from the LLM.
- **Privacy:** No participant audio or video is saved. `logs/<participant>.jsonl` stores transcripts, cue labels, timings, and survey answers under participant IDs. Delete `logs/` at the end of the course.

</details>
