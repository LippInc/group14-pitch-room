# The Pitch Room

Can students tell what a virtual investor is thinking? In this pilot, students watch short clips or pitch a fictional startup to three animated investors. We ask what they thought each reaction meant and how they knew when to speak.

**Group 14 · Embodied Conversational Agents · Leiden University**

![StudyNest pitch card beside Mr. Hale, Ms. Okafor and Sam](docs/screenshots/pitch-prep.png)

## Try it without an API key

Use Chrome or Edge on a laptop. We tested with Python 3.12. Run these commands from the project folder on macOS or Linux.

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
PITCHROOM_FAKE=1 TTS_ENGINE=browser python server.py
```

On Windows, use PowerShell.

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:PITCHROOM_FAKE = "1"
$env:TTS_ENGINE = "browser"
.\.venv\Scripts\python.exe server.py
```

Open [Start](http://127.0.0.1:8000/) and look for **Practice mode**. Try **Face Check** first. For **Full Pitch**, connect a headset and allow microphone access. Practice uses sample transcripts and random reactions, so the investors may respond to something you never said.

Press **Ctrl+C** to stop the server. Use a fresh terminal when switching modes so the practice settings above no longer apply.

## Before the first study session

1. On the study laptop, copy [.env.example](.env.example) to `.env` if you don't already have one. The template includes the course models. If you have an existing file, compare the settings and keep your key private.
2. Enter the key in `OPENAI_API_KEY`, set `PITCHROOM_FAKE=0` and save. Start the server with `.venv/bin/python server.py` or `.\.venv\Scripts\python.exe server.py` on Windows.
3. Refresh [Start](http://127.0.0.1:8000/). **Study mode** means a key is configured. Run a short rehearsal to check that the key works, the headset picks up speech and the investors respond to what you say. Check the transcript and timing in **Results → Sessions & notes**.
4. Use a separate ID for that rehearsal. **Every run in Study mode goes into study data.** Remove the rehearsal with **Delete run** after checking the ID. That action moves every attempt for that ID in the current mode to a backup.

Keep the app on a trusted laptop. The researcher screens have no passwords. Explain what the app saves and how OpenAI processes speech and text. Obtain informed consent before either phase. The **Consent** button records your confirmation.

## Run the pilot

Give each person a unique code, such as `C01` for Face Check or `P01` for Full Pitch. Use different students in the two phases. Keep **Test Faces**, **Results** and the cue meanings below out of participants' view.

![The Start screen with a practice ID and unchecked consent and headset buttons](docs/screenshots/start-session.png)

### 1. Face Check · three students

Choose **Face Check**, confirm consent and start. Each student watches eight clips in shuffled order, two per reaction. After each clip, they describe the reaction in their own words, then choose the closest meaning or say they can't tell.

Code the answers before starting the second phase. Revisit any reaction that at least **three of six** readings classify as ambiguous or misleading. Record what you changed and why.

### 2. Full Pitch · about five new students

Choose **Full Pitch** and confirm consent and headset readiness. Open **Observer notes** in a separate window if you're recording missed turns, misunderstandings or how the participant recovered.

1. **Prepare.** Pick one of four fictional startups, check the mic and optionally start a three-minute prep timer.
2. **Pitch.** The startup card stays visible. The participant gets two minutes, a reminder with 20 seconds left and up to 30 extra seconds to finish.
3. **Answer.** Each investor asks one question. Hold **Space** or the on-screen button while speaking, then release. After two failed speech attempts, the participant can type. The investors then explain their decisions.
4. **Review.** The participant reads their own words and presses **Play reaction** when ready. The app takes the first example of each reaction with a usable quote, including listening nods, then fills up to five places at random from the remaining moments.
5. **Wrap up.** Four optional interview questions come before ratings on turn-taking, investor likeability and intelligence, and the ten questions of the System Usability Scale (SUS).

![A participant can read their quote before playing Mr. Hale's reaction](docs/screenshots/replay.png)

### If something goes wrong

- **A save fails.** Leave the page open, restore the connection and retry. A repeated save keeps one copy of the answer.
- **The tab closes.** Return to **Start**, select the same ID and phase, then resume. Face Check, reaction review and the questionnaire continue from saved progress. Unsubmitted edits are lost. An interrupted live pitch must start again.
- **A session looks missing.** Check the selected dataset in **Results**. Older files from before the mode split appear under **Older data** and are read-only.

## Make sense of the results

Mr. Hale asks about risks, Ms. Okafor about money and Sam about who needs the idea. All three can show the same four reactions.

| Reaction | Intended meaning |
| --- | --- |
| Nod | “I follow you.” |
| Head tilt | “I don’t get that.” |
| Frown | “I doubt that.” |
| Smile | “I like that.” |

In **Results**, select **Study data** or **Practice data**.

- **Code answers.** Researchers A and B independently mark each reading as clear, ambiguous or misleading. Then use **Agree together** to save one final code. For a missed reaction during a pitch, consider whether the face was hard to read or the reaction didn't fit what was said.
- **Overview.** Only agreed codes count toward clarity. The comparison uses the latest completed set for each person and phase. Compare the phases cautiously because watching a clip and pitching live are different tasks.
- **Sessions & notes.** Check earlier attempts, observer notes and reaction timings. Delay runs from the last detected speech or typed answer to the visible reaction. The AI pitch delay excludes automatic listening nods.
- **Survey & interview.** Read comments alongside the ratings and SUS scores.
- **Download CSV.** Export face answers, survey and interview responses, timings, observer notes, breakdowns or the cue comparison. Check the dataset prefix on each file.

## Data handling

The app saves transcripts, answers, timing and researcher notes under participant codes in `logs/practice/` or `logs/study/`. It does not save participant audio or video. Generated speech in `tts_cache/` can contain details from the pitch.

Keep the key, logs and exports out of Git. At the end of the course, delete the study files, including backups in `logs/deleted/`, cached speech and exported copies.

<details>
<summary>Developer notes and checks</summary>

Run the tests from the project folder with the virtual environment active and practice mode enabled.

```bash
PITCHROOM_FAKE=1 TTS_ENGINE=browser python -m unittest -v
```

The [course template](.env.example) sets the language, transcription and voice models. Without those overrides the [server](server.py) uses `gpt-6-luna`, `gpt-4o-mini-transcribe` and `gpt-4o-mini-tts`. `QA_LLM_MODEL` follows `LLM_MODEL` unless set separately. For local Kokoro voices, install [the optional requirements](requirements-voice.txt) and run `python setup_voices.py`. Check animations and voices in [Test Faces](http://127.0.0.1:8000/lab.html).

| Area | Files |
| --- | --- |
| Start and Face Check | [Start](static/test.html), [clips](static/clips.html) |
| Full Pitch | [Room](static/index.html), [session flow](static/session.js), [investors](static/investors.js) |
| Startup cards and dialogue | [Content](static/content.js), [scripted lines](static/dialogue.json), [server](server.py) |
| Shared forms and recovery | [Common controls](static/common.js), [replay](static/replay.html), [survey](static/survey.html) |
| Saving and analysis | [Browser saves](static/records.js), [server records](records.py), [results](static/research.js) |

</details>
