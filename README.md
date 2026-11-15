# The Pitch Room (Group 14)

A founder pitches a made-up startup to three cartoon investors. While the founder talks, the investors react
with four cues (nod, head tilt, frown, smile). After the pitch each investor asks one question, and at the end
each says "I'm in" or "I'm out".

Also in this repo: our proposal in `docs/`, and the voice samples in `voice-samples/`. The first version of
the app, as it came from the zip, is the first commit; everything after it is the reworked version.

| Investor | Cares about | Look |
|---|---|---|
| Mr. Hale, cautious | risks, competition, the team | older, glasses, suit and tie, pen and notepad |
| Ms. Okafor, numbers | revenue, costs, growth | blazer, gold earrings, laptop |
| Sam, vision | the market, the user need, how big it can get | younger, curly red hair, sweater, takeaway coffee |

## Run it

1. Install Python 3.10 or newer. Use Chrome or Edge.
2. In this folder:
   ```
   pip install -r requirements.txt
   copy .env.example .env          (Mac/Linux: cp .env.example .env)
   python server.py
   ```
3. Open http://localhost:8000

With no key in `.env` the app runs in **practice mode**: nothing costs money, the speech-to-text returns
placeholder sentences and the cues are random. The pill at the top right says which mode is on and which
voice is used. Practice mode is enough to try the characters, the flow and the whole test procedure.

When the course key arrives, put it in `.env` as `OPENAI_API_KEY=...` and set `PITCHROOM_FAKE=0`.
Never commit `.env` (it is in `.gitignore`); leaked keys get disabled.

## Better voices

The investors speak with the first of these that works:

1. **OpenAI** (course key, `PITCHROOM_FAKE=0`): gpt-4o-mini-tts with a speaking style per investor. If the
   key doesn't allow that model, it switches to tts-1 by itself.
2. **Kokoro** (free, offline, runs on the laptop): much better than the browser voices. Set it up once:
   ```
   pip install -r requirements-voice.txt
   python setup_voices.py          (downloads about 120 MB into models/)
   ```
   then restart `server.py`. Voices: Hale `bm_george` (British), Okafor `af_bella`, Sam `am_puck`.
   Samples of other voices are in `voice-samples/kokoro/`; change them in `server.py` → `KOKORO_VOICES`.
3. **Browser**: the last resort. The page picks the best voice the browser has, with the right gender per
   investor. Edge has much better built-in voices than Chrome.

To force one, set `TTS_ENGINE=openai`, `kokoro` or `browser` in `.env`. Spoken lines are cached in
`tts_cache/`, so the cue-check clips are generated only once.

## Running a test

Open **Test runner** in the top bar. It is one page per participant:

1. Type the participant number: `P01`, `P02` ... for pilot sessions, `C01` ... for a cue check. The number
   picks the mode; you can also pick it by hand:
   - **Pilot session**: pitch session (about 8 min), replay of 5 moments from their own session (about
     3 min), questionnaire (about 4 min).
   - **Cue check only**: 8 short clips (4 cues × 2 pitch lines), about 4 min.
2. Press the button for each step. The last screen of each step leads back here, and the next step lights
   up (the page reads the participant's log to see what is done). Pages opened from the test runner hide
   the top menu, so the participant can't wander off to the results.

**How the participant answers.** After each clip or replayed moment they click what they think the investor
was thinking: *I follow you*, *I don't get that*, *I doubt that*, *I like that*, two distractors (*I'm bored*,
*I'm annoyed*), all shuffled, then *I'm not sure* or *Something else* (with a text box). Each answer is scored
automatically with the proposal's codes: clear (the intended meaning), ambiguous (not sure), misleading
(another meaning), or still to code (something else). By default they first write it in their own words and
then click, which keeps the open question of the proposal. Untick "Ask for their own words before showing the answer
options" on the test runner for a faster run with only the click.

The **questionnaire** has three turn-taking items, two open questions, Godspeed likeability and perceived
intelligence (10 items), and the SUS. It refuses to send until every rating is filled in.

## Results

**Results** in the top bar reads every log in `logs/` and shows:

- how many participants and finished sessions there are;
- how often each face was read as intended, as a table (face shown × answer picked), for all answers, the
  cue check only or the replay only;
- the median delay from a pause to the investor's reaction (the 3-second target);
- how often the LLM fell back to a neutral face, how often "say it again" was needed, how many answers were
  typed;
- questionnaire scores (SUS 0-100, likeability, intelligence, turn-taking) per participant and averaged;
- every "in their own words" answer, for the thematic analysis.

Three buttons download CSVs: cue answers, the questionnaire, and the timing per reaction.

## Pages

| Page | What it's for |
|---|---|
| Session (`index.html`) | Startup card → 3 min to prepare → pitch (open mic) → Q&A (hold Space to answer) → verdicts |
| Test runner (`test.html`) | Runs one participant through the steps above |
| Cue check (`clips.html`) | 8 clips, one cue each |
| Replay (`replay.html`) | Shows moments from the participant's own session again: the first time each cue appeared, then random others |
| Questionnaire (`survey.html`) | Turn-taking, Godspeed, SUS |
| Results (`results.html`) | Everything above, computed from the logs |
| Cue lab (`lab.html`) | Buttons for every cue and turn signal on each investor, for designing the cues |

## Where to change things

| What | File |
|---|---|
| How a cue looks (timing, brows, mouth, head) | `static/investors.js` → `CUE_KEYFRAMES` |
| How the investors look | `static/investors.js` → `LOOKS` |
| Startup cards, cue-check pitch lines | `static/content.js` |
| Pause length, timers, Q&A order | `static/session.js` → `SETTINGS` |
| Answer options | `static/common.js` → `MEANINGS` |
| Personas and LLM prompts | `server.py` → `PERSONAS` and the prompt in each endpoint |
| Voices | `server.py` → `OPENAI_VOICES`, `KOKORO_VOICES`; `static/voices.js` for browser voices |

## How it works

- **Pitch:** the microphone stays open. When the founder pauses (700 ms of silence after at least 1.2 s of
  speech), one investor nods straight away; the investors take turns. That stretch of speech goes to
  gpt-4o-mini-transcribe, then gpt-5-nano picks a cue for each investor, or none. If a nod is still playing,
  the LLM cue waits for it to finish.
- **Q&A:** the investor who asks leans in, their name plate lights up and the others look at them. A
  thinking pose shows while the LLM works. The founder holds Space (or the button) to answer. Unclear speech → "could you say it again?" → after
  a second miss, a typed answer. All three investors react with a cue, then the asker replies.
- **Verdicts:** one call gets the transcript and the cues each investor showed, so in or out fits the faces
  the founder saw.
- **Speech:** see "Better voices". The mouth follows the loudness of the audio.
- **Log:** `logs/<participant>.jsonl`, one event per line: transcript, cue labels, fallbacks to neutral, STT
  and LLM times, the delay from a pause to the cue appearing, the answers and the questionnaire. Delete
  `logs/` at the end of the course.

## Design choices to mention in the paper

- During the pitch the LLM may answer `none`, so not every investor reacts to every line. Glémarec et al.
  advise alternating cues with a face at rest. In the Q&A all three always react, as in the proposal.
- Turn signals (lean, gaze, thinking pose) are scripted. Only the four cues come from the LLM.
- gpt-5-nano runs with `reasoning_effort="minimal"` and a strict JSON schema, to keep cue delays low.
- Answers are a click on one of four meanings, two distractors, "not sure" or "something else", optionally
  after an open answer. Clicks can be scored straight away; the open answers still need coding by two people.
