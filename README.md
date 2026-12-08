# The Pitch Room (Group 14)

A browser-based pitch room for studying how users read facial cues and head movements from a panel of three cartoon AI investors. Built for Embodied Conversational Agents (Leiden University, Group 14).

![The Pitch Room studio stage and startup prep screen](docs/screenshots/studio.png)

## The panel and cues

While the founder pitches out loud, the investors listen with rule-based nods at pauses and react to what was said using four fixed animations chosen by an LLM.

| Investor | Role | Focus |
|---|---|---|
| **Mr. Hale** | Cautious investor | Risks, competition, and whether a small team can pull it off |
| **Ms. Okafor** | Numbers investor | Pricing, costs, and how the business makes money |
| **Sam** | Vision investor | Who needs the product and how it can grow |

| Cue | Intended meaning | Trigger |
|---|---|---|
| `nod` | "I follow you" | Browser pause detection (immediate) or LLM |
| `tilt` | "I don't get that" | LLM (`gpt-5-nano`) |
| `frown` | "I doubt that" | LLM (`gpt-5-nano`) |
| `smile` | "I like that" | LLM (`gpt-5-nano`) |

## Session flow

Participants run straight through one room from launch to wrap-up without switching pages.

```mermaid
flowchart LR
    A["Study hub<br/>ID, consent, headset"] --> B["Pick & prepare<br/>4 cards, no time limit + mic check"]
    B --> C["Pitch<br/>Pinned facts + live cues"]
    C --> D["Q&A<br/>3 plain questions, hold Space"]
    D --> E["Verdicts<br/>I'm in / I'm out"]
    E --> F["Inline replay<br/>5 moments, 1-tap choices"]
    F --> G["Wrap-up<br/>Turns, Godspeed, SUS"]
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

Start the server and open `http://localhost:8000/test.html`:

```bash
python server.py
```

> **Practice mode (no key):** set `PITCHROOM_FAKE=1` or leave `OPENAI_API_KEY` empty to test the interface with placeholder transcripts and random cues. Optional offline voices use Kokoro (`pip install -r requirements-voice.txt && python setup_voices.py`).

## Study tools

### Study hub (`test.html`)
Backstage launcher with an editable participant slate, clickable session roster from `logs/`, keyboard-accessible phase tabs (`Full pilot` or `Cue check`), live step status, and researcher readiness checks for consent and headset (these start unticked for every participant). A recorded run, such as a test run, can be deleted from the roster after a confirmation popup; the file moves to `logs/deleted/`, so it can be restored, and the ID becomes free again. Pages opened from the hub hide the top navigation bar and lock the finish screen so participants hand the laptop back.

![Study hub](docs/screenshots/study-hub.png)

### Cue check (`clips.html`)
Phase 1 test with 8 short clips (about 90 seconds). A founder says one line, one investor reacts, and the participant picks what the investor was thinking in one tap. Button order is shuffled once per participant, the next clip's audio pre-fetches during playback, and an optional spoken or typed note sits directly below the choices.

![Phase 1 cue check](docs/screenshots/cue-check.png)

### Cue lab (`lab.html`)
Trigger any cue, gaze shift, lean, thinking pose, or investor voice on demand while tuning animations in `static/investors.js`.

![Cue lab](docs/screenshots/lab.png)

## Pages and code map

| Page / File | What it does |
|---|---|
| `static/test.html` | Study hub with participant slate, session roster (with delete run), readiness checks, and phase launcher |
| `static/index.html`, `static/session.js` | Split-screen studio session: welcome, merged pick and prepare, pitch with pinned facts, Q&A with pinned question and voice meter, verdicts, inline 5-moment replay, and inline wrap-up |
| `static/clips.html` | Phase 1 cue check (8 clips) with audio prefetching and unified 1-tap answer card |
| `static/replay.html`, `static/survey.html` | Standalone backups for Phase 2 moment replay and the 4-step wrap-up questionnaire (turn-taking, Godspeed Likeability and Perceived Intelligence, and 10-item SUS) |
| `static/common.js` | Shared API helpers, 16 kHz PCM WAV capture, unified answer card, replay moment picker, and wrap-up wizard |
| `static/investors.js` | SVG studio stage, investor looks, and cue animations (`CUE_KEYFRAMES`) |
| `static/results.html` | Live confusion matrix (filter by source: all answers, Phase 1 cue check, or after-pitch replay, each with its answer count), cue latency median, Godspeed and SUS summary, and CSV exports |
| `static/lab.html` | Interactive cue and voice tester |
| `server.py` | FastAPI backend, OpenAI STT/LLM/TTS endpoints, TTS caching, JSONL logging, and run deletion (`DELETE /api/log/{participant}`, moves the file to `logs/deleted/`) |

<details>
<summary><b>Technical details and privacy</b></summary>

- **Audio capture and fallback:** The browser captures uncompressed 16 kHz mono PCM WAV with a 350 ms pre-roll so opening syllables are not clipped. Pitch pause detection updates the noise floor only on quiet frames (`1050 ms` pause after `1200 ms` speech) and continuously buffers the full pitch as a fallback, so soft headset mics still transcribe when the user finishes pitching. If the local server becomes unreachable, the room shows a connection banner instead of treating failed requests as silence.
- **Models:** Live pitch cues use `gpt-5-nano` (`reasoning_effort="minimal"`, strict JSON schema) to stay under the 3-second latency target. Q&A questions, Q&A replies (with an `understood` check for garbled speech), and verdicts use `reasoning_effort="low"` with multi-turn conversation history, per-investor angles, and plain everyday language with no finance acronyms. Speech-to-text uses `gpt-4o-mini-transcribe` via `asyncio.to_thread`; speech output uses `gpt-4o-mini-tts` with automatic fallback to `tts-1`, Kokoro, or browser voices.
- **Environment overrides:** `LLM_MODEL`, `QA_LLM_MODEL`, `STT_MODEL`, `TTS_MODEL`, and `TTS_ENGINE` (`auto`, `openai`, `kokoro`, `browser`).
- **Turn signals vs. cues:** Gaze, leaning in, thinking pose, and pause nods are scripted. Only the four reaction cues and spoken dialogue come from the LLM.
- **Privacy:** No participant audio or video is saved. `logs/<participant>.jsonl` stores transcripts, cue labels, timings, and survey answers under participant IDs. Delete `logs/` (including `logs/deleted/`) at the end of the course.

</details>
