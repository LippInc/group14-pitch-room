# The Pitch Room — Group 14

A browser app: a founder pitches to three cartoon AI investors who react with nods, head tilts, frowns and smiles.

## Run it (5 minutes)

1. Install Python 3.10+ and use **Chrome**.
2. In this folder:
   ```
   pip install -r requirements.txt
   cp .env.example .env        # Windows: copy .env.example .env
   python server.py
   ```
3. Open **http://localhost:8000**

Without a key it runs in **fake mode**: random cues, placeholder transcripts and the browser's own voice.
That's enough to work on the characters and the flow without spending anything.
When the course key arrives, paste it into `.env` as `OPENAI_API_KEY=...` and set `PITCHROOM_FAKE=0`.
**Never commit `.env`** — it's in `.gitignore`. Leaked keys get disabled.

## Pages

| Page | What it's for |
|---|---|
| `lab.html` | **Cue lab.** Buttons for every cue and turn signal on each investor. Use it while designing the cues. |
| `clips.html` | **Phase 1.** 8 clips (4 cues × 2 pitch lines). Type each answer, then download the coding sheet (CSV). |
| `index.html` | **Phase 2 session.** Startup card → 3 min prep → pitch (open mic) → Q&A (push-to-talk, Space) → verdicts. |
| `replay.html` | **Phase 2 replay.** Picks 4–6 cue moments from the log (first of each cue type + random) and shows them again. |

## Where to change things

| What | File |
|---|---|
| How a cue looks (timing, brows, mouth…) | `static/investors.js` → `CUE_KEYFRAMES` |
| How the investors look | `static/investors.js` → `LOOKS` |
| Startup cards, phase 1 pitch lines | `static/content.js` |
| Pause length, timers, Q&A order | `static/session.js` → `SETTINGS` |
| Personas, LLM prompts, voices | `server.py` (`PERSONAS`, the prompts in each endpoint, `VOICES`) |

## How it works

- **Pitch:** the mic stays open. When the user pauses (700 ms of silence after at least 1.2 s of speech), one
  investor nods straight away; the investors take turns. That stretch of speech goes to
  gpt-4o-mini-transcribe, then gpt-5-nano picks a cue per investor (or `none`). If a nod is still playing, the
  LLM cue waits for it to finish.
- **Q&A:** the investor who is asking leans in while the others look at them. A thinking pose shows while the
  LLM works. The user holds Space to answer. Empty or unclear speech → "say it again" → after a second failure,
  a typed answer. All three investors react with a cue, then the asker replies.
- **Verdicts:** one call gets the transcript and the cues each investor showed, so in/out fits the faces the
  user saw.
- **Speech:** gpt-4o-mini-tts with a different voice per investor. The mouth follows the loudness of the audio.
  The audio is cached in `tts_cache/`, so phase 1 clips are only generated once.
- **Log:** `logs/<participant>.jsonl`. Each line is one event: transcript, cue labels, fallbacks to neutral,
  STT and LLM times, and `delay_ms` from the pause to the cue appearing (your 3-second target). Delete `logs/`
  at the end of the course.

## Design choices to mention in the paper

- During the pitch the LLM may answer `none`, so not every investor reacts to every line. Glémarec et al.
  advise alternating cues with a face at rest. In the Q&A all three always react, as in the proposal.
- Turn signals (lean, gaze, thinking pose) are scripted. Only the four cues come from the LLM.
- gpt-5-nano runs with `reasoning_effort="minimal"` and a strict JSON schema, to keep cue delays low.
