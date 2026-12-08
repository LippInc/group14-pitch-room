"""
The Pitch Room - backend server (Group 14, Embodied Conversational Agents).

Holds the OpenAI key, calls the three course models and writes the event log.
Run:   python server.py      then open http://localhost:8000 in Chrome.

Practice mode (no key, no cost): set PITCHROOM_FAKE=1 in .env. Speech-to-text then
returns placeholder text and cues are random. Voices come from Kokoro (free, offline)
if it is installed, else from the browser. See the "speech out" section.
"""
import asyncio
from contextlib import asynccontextmanager
import hashlib
import io
import json
import os
import random
import re
import struct
import threading
import time
import wave
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

load_dotenv()

ROOT = Path(__file__).parent
LOG_DIR = ROOT / "logs"
TTS_CACHE = ROOT / "tts_cache"
LOG_DIR.mkdir(exist_ok=True)
TTS_CACHE.mkdir(exist_ok=True)

FAKE = os.getenv("PITCHROOM_FAKE", "0") == "1" or not os.getenv("OPENAI_API_KEY")
LLM_MODEL = os.getenv("LLM_MODEL", "gpt-5-nano")
QA_LLM_MODEL = os.getenv("QA_LLM_MODEL", LLM_MODEL)
STT_MODEL = os.getenv("STT_MODEL", "gpt-4o-mini-transcribe")
TTS_MODEL = os.getenv("TTS_MODEL", "gpt-4o-mini-tts")

client = None
if not FAKE:
    from openai import OpenAI
    # reads OPENAI_API_KEY from the environment / .env.
    # No Brotli: an old `brotli` package (Anaconda ships 1.0.9) crashes the decoder,
    # which silently turns every transcript and LLM reply into an empty result.
    client = OpenAI(default_headers={"Accept-Encoding": "gzip, deflate"})

CUES = ["nod", "tilt", "frown", "smile"]
INVESTORS = ["cautious", "numbers", "vision"]

PERSONAS = {
    "cautious": "Hale, the cautious investor. Cares about risks, competition, and whether a small team can pull it off. "
                "Polite but skeptical.",
    "numbers": "Okafor, the numbers investor. Cares about pricing, costs, and how the business actually makes money. "
               "Direct, practical, and plain-spoken.",
    "vision": "Sam, the vision investor. Cares about who really needs this and how it could grow to more people. "
              "Curious and enthusiastic, but dislikes buzzwords.",
}

CUE_MEANINGS = (
    "nod = 'I follow you' (neutral, understood); "
    "tilt = 'I don't get that' (confusing, vague or jargon); "
    "frown = 'I doubt that' (unconvincing, unrealistic, risky, or a weak point for this investor); "
    "smile = 'I like that' (a strong, convincing point for this investor)"
)

@asynccontextmanager
async def lifespan(_app: FastAPI):
    threading.Thread(target=warm_up_voices, daemon=True).start()
    yield


app = FastAPI(lifespan=lifespan)


# --------------------------------------------------------------------------- helpers
ROLE_FOCUS = {
    "numbers": "Ask ONLY a simple, everyday money question: pricing, costs, why people will pay, or how you make money (e.g. 'Why would students pay for this if free options exist?').",
    "cautious": "Ask ONLY a simple, everyday risk question: what could go wrong, what if a bigger competitor copies it, or how a small team can handle it.",
    "vision": "Ask ONLY a simple, everyday user or growth question: who needs this most, why they would keep using it, or how it grows beyond one city.",
}


def llm_json(
    system: str,
    user: str | None,
    schema: dict,
    name: str,
    model: str | None = None,
    effort: str = "minimal",
    messages: list[dict] | None = None,
) -> dict:
    """One structured JSON LLM call matching `schema`."""
    msgs = [{"role": "system", "content": system}] + (messages if messages is not None else [{"role": "user", "content": user or ""}])
    resp = client.chat.completions.create(
        model=model or LLM_MODEL,
        reasoning_effort=effort,
        messages=msgs,
        response_format={"type": "json_schema", "json_schema": {"name": name, "strict": True, "schema": schema}},
    )
    return json.loads(resp.choices[0].message.content)


def cue_schema(allow_none: bool) -> dict:
    labels = CUES + (["none"] if allow_none else [])
    return {
        "type": "object",
        "properties": {inv: {"type": "string", "enum": labels} for inv in INVESTORS},
        "required": INVESTORS,
        "additionalProperties": False,
    }


def clean_cues(raw: dict, allow_none: bool) -> tuple[dict, list]:
    """Anything that is not a valid label becomes 'neutral' (proposal: investor stays neutral)."""
    valid = set(CUES + (["none"] if allow_none else []))
    out, fallbacks = {}, []
    for inv in INVESTORS:
        label = (raw or {}).get(inv)
        if label in valid:
            out[inv] = label
        else:
            out[inv] = "neutral"
            fallbacks.append(inv)
    return out, fallbacks


def personas_text() -> str:
    return "\n".join(f"- {k}: {v}" for k, v in PERSONAS.items())


# --------------------------------------------------------------------------- speech in
def _audio_filename(filename: str | None, content_type: str | None) -> tuple[str, str]:
    ct = (content_type or "audio/webm").split(";")[0].strip().lower()
    ext_map = {"audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "mp4", "audio/mpeg": "mp3", "audio/wav": "wav"}
    ext = ext_map.get(ct, "webm")
    name = filename if filename and "." in filename else f"speech.{ext}"
    return name, ct


_STT_HALLUCINATIONS = {
    "thank you", "thank you.", "thanks", "thanks.",
    "thank you for watching", "thank you for watching.",
    "thanks for watching", "thanks for watching.",
    "please subscribe", "please subscribe.",
    "you", "you.", "bye", "bye.",
}


def _norm_text(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def _wav_peak_window_rms(data: bytes, window_ms: int = 50) -> float | None:
    """Return max normalized RMS (0..1) across short windows of a 16-bit PCM WAV, or None if unreadable."""
    if not data.startswith(b"RIFF") or len(data) < 44:
        return None
    try:
        with wave.open(io.BytesIO(data), "rb") as wf:
            if wf.getsampwidth() != 2 or wf.getnframes() == 0:
                return None
            rate = wf.getframerate() or 16000
            raw = wf.readframes(wf.getnframes())
    except Exception:
        return None
    n = len(raw) // 2
    if n == 0:
        return None
    samples = struct.unpack(f"<{n}h", raw[: n * 2])
    step = max(1, int(rate * window_ms / 1000))
    peak = 0.0
    for i in range(0, n, step):
        seg = samples[i : i + step]
        rms = ((sum(s * s for s in seg) / len(seg)) ** 0.5) / 32768.0
        if rms > peak:
            peak = rms
    return peak


def _is_stt_hallucination(text: str, prompt: str, hint: str) -> bool:
    norm = _norm_text(text)
    if not norm:
        return True
    if text.strip().lower() in _STT_HALLUCINATIONS or norm in _STT_HALLUCINATIONS:
        return True
    for ref in (prompt, hint):
        ref_norm = _norm_text(ref)
        if ref_norm and norm == ref_norm:
            return True
    if norm.startswith("startup pitch and investor q a"):
        return True
    return False


def _clean_qa_reply(reply: str) -> str:
    text = (reply or "").strip()
    if "?" not in text:
        return text
    # Drop trailing follow-up questions so the participant is never left with an unanswerable prompt.
    parts = [p.strip() for p in re.split(r"(?<=[.!;])\s+", text) if p.strip()]
    kept = [p for p in parts if "?" not in p]
    if kept:
        out = " ".join(kept).rstrip(";, ")
        if out and out[-1] not in ".!":
            out += "."
        return out
    return "Got it, thanks for clarifying."


def _clean_verdict_line(line: str, decision: str) -> str:
    text = (line or "").strip()
    if not text:
        return f"I'm {decision}."
    tag = f"I'm {decision}."
    # Strip a duplicate leading "I'm in/out because..." when the verdict is also stated later.
    pattern = re.compile(r"\bi['’]m\s+(?:in|out)\b", re.IGNORECASE)
    if len(pattern.findall(text)) > 1:
        text = re.sub(
            r"^\s*i['’]m\s+(?:in|out)\s*(?:because\s+|[,;:.—-]\s*)",
            "",
            text,
            count=1,
            flags=re.IGNORECASE,
        ).strip()
        # If there are still multiple occurrences, strip all and append cleanly once at the end.
        if len(pattern.findall(text)) > 1:
            text = re.sub(
                r"(?:[,;:\s—-]+(?:so\s+)?|\bso\s+)\bi['’]m\s+(?:in|out)\b[.!]?",
                "",
                text,
                flags=re.IGNORECASE,
            )
            text = re.sub(r"\bi['’]m\s+(?:in|out)\b[.!]?", "", text, flags=re.IGNORECASE)
            text = re.sub(r"\s+([,.;])", r"\1", text).strip(" ,;—-")
            text = f"{text}. {tag}" if text else tag
        if text:
            text = text[0].upper() + text[1:]
    # Clean comma-splice right before final "I'm in/out."
    text = re.sub(r",\s*(i['’]m\s+(?:in|out)[.!]?)\s*$", r". \1", text, flags=re.IGNORECASE)
    if not re.search(r"i['’]m\s+(?:in|out)[.!]?\s*$", text, flags=re.IGNORECASE):
        text = text.rstrip(".!?,; ") + f". {tag}"
    return text


@app.post("/api/transcribe")
async def transcribe(audio: UploadFile = File(...), hint: str = Form("")):
    data = await audio.read()
    t0 = time.time()
    if FAKE:
        text = random.choice([
            "We already have two hundred paying customers in Leiden.",
            "Our team has two developers and one designer.",
            "We make money with a small monthly subscription.",
            "Students waste hours looking for a quiet place to study.",
            "",
        ]) if len(data) > 2000 else ""
        return {"text": text, "ms": int((time.time() - t0) * 1000)}
    # Very small blobs (e.g. accidental quick push-to-talk tap) are header-only and rejected by OpenAI
    if len(data) < 1200:
        return {"text": "", "ms": int((time.time() - t0) * 1000), "skipped": "too_short"}
    # Pure silence / room static causes Whisper/transcribe to echo the prompt verbatim.
    # Use peak 50 ms window RMS so long recordings with pauses and soft speech still pass.
    peak_rms = _wav_peak_window_rms(data)
    if peak_rms is not None and peak_rms < 0.0025:
        return {"text": "", "ms": int((time.time() - t0) * 1000), "skipped": "silence"}
    name, ct = _audio_filename(audio.filename, audio.content_type)
    # Keyword-only hint avoids sentence-style prompt echoing on quiet audio.
    stt_prompt = hint.strip()
    try:
        kw = {"model": STT_MODEL, "file": (name, data, ct), "language": "en"}
        if stt_prompt:
            kw["prompt"] = stt_prompt
        r = await asyncio.to_thread(client.audio.transcriptions.create, **kw)
        text = r.text.strip()
        if _is_stt_hallucination(text, stt_prompt, hint):
            return {"text": "", "ms": int((time.time() - t0) * 1000), "skipped": "hallucination"}
    except Exception as e:
        print("transcribe error:", e)
        return {"text": "", "ms": int((time.time() - t0) * 1000), "error": "audio_rejected"}
    return {"text": text, "ms": int((time.time() - t0) * 1000)}


# --------------------------------------------------------------------------- cues during the pitch
class PitchChunk(BaseModel):
    text: str
    context: list[str] = []
    startup: str = ""


@app.post("/api/cues")
def pitch_cues(req: PitchChunk):
    t0 = time.time()
    if FAKE:
        raw = {inv: random.choice(CUES + ["none", "none"]) for inv in INVESTORS}
    else:
        system = (
            "You control the facial reactions of three investors listening to a live student startup pitch.\n"
            f"Investors:\n{personas_text()}\n"
            f"Cues: {CUE_MEANINGS}; none = keep a neutral resting face.\n"
            "Rules:\n"
            "- Judge ONLY what the founder actually said in the latest line (with earlier lines as context).\n"
            "- The startup card is background reference only; never react as if the founder said facts from the card that are not in their speech.\n"
            "- If the line is not actually part of a pitch (e.g., a greeting, mic check, filler, or hesitation), keep investors neutral ('none') or at most one 'tilt'.\n"
            "- Pick one cue per investor from that investor's own interests. Different investors should react differently when a line matters to one but not another.\n"
            "- Use 'none' for investors who would not react strongly to this line (usually 1 or 2 investors react, not all 3 unless it is a major claim)."
        )
        user = (
            f"Background startup card (reference only, do not assume the founder mentioned all of it): {req.startup}\n"
            f"Earlier in the pitch: {' '.join(req.context[-4:]) or '(start of pitch)'}\n"
            f"Latest spoken line: \"{req.text}\""
        )
        try:
            raw = llm_json(system, user, cue_schema(True), "pitch_cues", model=LLM_MODEL)
        except Exception as e:  # network / API error -> everyone stays neutral
            print("cue error:", e)
            raw = {}
    cues, fallbacks = clean_cues(raw, allow_none=True)
    return {"cues": cues, "fallbacks": fallbacks, "ms": int((time.time() - t0) * 1000)}


# --------------------------------------------------------------------------- pitch readiness check
class PitchCheckReq(BaseModel):
    pitch: str = ""
    startup: str = ""
    attempt: int = 1
    reason: str = "button"  # "button" | "time" | "silence_nudge"
    history: list[dict] = []


FAKE_NO_PITCH_VERDICTS = {
    "cautious": "Since nothing was pitched today, we're skipping questions — I can't back an idea I haven't heard, so I'm out.",
    "numbers": "Without a pitch or any numbers on the table, there's nothing for me to invest in — I'm out.",
    "vision": "Come back whenever you're ready to share what you're building with us — for now, I'm out.",
}

_FAKE_REPROMPTS = {
    "silence_nudge": [
        ("vision", {"cautious": "none", "numbers": "none", "vision": "tilt"},
         "Take your time — whenever you're ready, jump in and tell us what you're building."),
        ("numbers", {"cautious": "none", "numbers": "tilt", "vision": "none"},
         "Just checking in — we haven't heard anything yet, so make sure your mic is picking you up."),
    ],
    "empty": [
        ("vision", {"cautious": "none", "numbers": "tilt", "vision": "tilt"},
         "Hold on, we didn't hear your pitch yet — walk us through your idea whenever you're ready."),
        ("cautious", {"cautious": "tilt", "numbers": "none", "vision": "none"},
         "Nothing came through on our end. Check your mic and give us a quick pitch when you're set."),
    ],
    "offtopic": [
        ("cautious", {"cautious": "tilt", "numbers": "none", "vision": "none"},
         "We heard you, just not the startup idea yet — tell us what you're building and who it helps."),
        ("numbers", {"cautious": "none", "numbers": "tilt", "vision": "none"},
         "Before we ask questions, give us the pitch — what's the product and why does it matter?"),
    ],
}

_DECLINE_PHRASES = (
    "no pitch", "don't have a pitch", "dont have a pitch", "nothing to pitch",
    "skip", "i give up", "never mind", "nevermind", "not pitching", "don't want to pitch",
)


def _format_pitch_history(history: list[dict]) -> str:
    if not history:
        return "(none — Ms. Okafor just welcomed the founder to start pitching)"
    return "\n".join(
        f"- Founder: \"{h.get('founder', '(silence)')}\" -> {h.get('speaker', 'Investor')}: \"{h.get('line', '')}\""
        for h in history
    )


@app.post("/api/pitch_check")
def pitch_check(req: PitchCheckReq):
    """Dynamically decide whether the founder actually presented a pitch, need an in-character
    re-prompt, or ended without presenting one."""
    t0 = time.time()
    pitch_clean = req.pitch.strip()
    is_nudge = req.reason == "silence_nudge"

    if FAKE:
        if is_nudge:
            sp, raw_cues, line = random.choice(_FAKE_REPROMPTS["silence_nudge"])
            cues, _ = clean_cues(raw_cues, allow_none=True)
            return {"status": "needs_pitch", "speaker": sp, "cues": cues, "line": line, "ms": int((time.time() - t0) * 1000)}
        low = pitch_clean.lower()
        words = pitch_clean.split()
        if any(p in low for p in _DECLINE_PHRASES):
            status = "declined"
            sp, raw_cues, line = "cautious", {"cautious": "frown", "numbers": "none", "vision": "none"}, ""
        elif len(words) >= 6:
            status = "pitched"
            sp, raw_cues, line = "numbers", {inv: "none" for inv in INVESTORS}, ""
        elif req.attempt >= 2:
            status = "declined"
            sp, raw_cues, line = "cautious", {"cautious": "frown", "numbers": "tilt", "vision": "none"}, ""
        else:
            status = "needs_pitch"
            bucket = "empty" if not words else "offtopic"
            sp, raw_cues, line = random.choice(_FAKE_REPROMPTS[bucket])
        cues, _ = clean_cues(raw_cues, allow_none=True)
        return {"status": status, "speaker": sp, "cues": cues, "line": line, "ms": int((time.time() - t0) * 1000)}

    last_speaker = req.history[-1].get("speaker_id") if req.history else "numbers"
    if is_nudge:
        system = (
            "Three investors are waiting in a live pitch room. The founder has stayed completely silent since being invited to start.\n"
            f"Investors:\n{personas_text()}\n"
            f"Cues: {CUE_MEANINGS}; none = neutral resting face.\n"
            "Rules:\n"
            "- Set status = 'needs_pitch'.\n"
            f"- Pick ONE investor to speak (prefer someone other than '{last_speaker}').\n"
            "- Write ONE brief, warm spoken check-in (max 18 words, first person, no name prefix, no em-dashes or semicolons) "
            "letting them know the floor is theirs and to check their own mic if they already began speaking.\n"
            "- Show a natural cue on 1 or 2 investors (e.g. a gentle 'tilt' or welcoming 'smile').\n"
            "- NEVER assume who their users are or mention facts about their startup."
        )
        user = (
            f"Attempt: {req.attempt}\n"
            f"Earlier room exchanges:\n{_format_pitch_history(req.history)}\n"
            "Situation: 20 seconds of silence after the floor opened."
        )
    else:
        system = (
            "You run the panel of three investors in a live student startup pitch room. The founder just ended the pitch phase.\n"
            f"Investors:\n{personas_text()}\n"
            f"Cues: {CUE_MEANINGS}; none = neutral resting face.\n"
            "Decide `status` based ONLY on what the founder actually said:\n"
            "1. 'pitched': The founder actually described a product, service, problem, or startup idea — EVEN IF it is short (1-2 sentences), "
            "nervous, informal, incomplete, or about a different idea. Be generous toward any genuine attempt to explain an idea, "
            "but NEVER mark 'pitched' if they only tested/fixed their mic, greeted, apologized, hesitated, or asked if you can hear them.\n"
            "2. 'needs_pitch': No real pitch was presented yet — e.g. silence, mic check or mic fix ('hello? can you hear me?', 'sorry my mic was muted, can you hear me now?'), "
            "greeting/small talk only, hesitation ('um wait let me think'), confusion about how the room works, off-topic chatter, speech-to-text noise ('thank you for watching'), "
            "or ONLY naming the startup without explaining what it does or what problem it solves.\n"
            "3. 'declined': The founder explicitly said they have no pitch / don't want to pitch / want to skip or stop; "
            "OR attempt >= 2 and they STILL stayed silent or made no effort to pitch.\n"
            "Rules for `speaker`, `cues`, and `line`:\n"
            "- If status == 'pitched': set line to '' and all cues to 'none'.\n"
            f"- If status == 'needs_pitch': pick ONE investor (prefer someone other than '{last_speaker}') whose personality fits the moment.\n"
            "  Write ONE natural, in-character spoken reply (max 22 words, first person, no name prefix, no em-dashes or semicolons).\n"
            "  Tailor the wording directly to what happened: if silence, say nothing came through and invite them to check their mic and pitch; "
            "  if a mic check, confirm loud and clear and invite the pitch; if name-only, ask what the product actually does; "
            "  if off-topic or hesitant, gently steer them back to presenting their idea.\n"
            "  Show a natural cue on 1 or 2 investors (usually 'tilt' on confused/waiting investors; 'nod' or 'smile' if welcoming).\n"
            "- If status == 'declined': set line to '' and pick fitting closing cues (e.g. a brief 'tilt' or 'frown' on 1-2 investors).\n"
            "- NEVER assume who their users are or mention facts the founder did not say."
        )
        user = (
            f"Attempt number: {req.attempt} (ended by: {'time limit' if req.reason == 'time' else 'button click'})\n"
            f"Earlier room exchanges:\n{_format_pitch_history(req.history)}\n"
            f"What the founder said in this attempt: \"{pitch_clean or '(complete silence — nothing captured)'}\""
        )

    schema = {
        "type": "object",
        "properties": {
            "status": {"type": "string", "enum": ["pitched", "needs_pitch", "declined"]},
            "speaker": {"type": "string", "enum": INVESTORS},
            "cues": cue_schema(True),
            "line": {"type": "string"},
        },
        "required": ["status", "speaker", "cues", "line"],
        "additionalProperties": False,
    }
    try:
        raw = llm_json(system, user, schema, "pitch_check", model=QA_LLM_MODEL, effort="low")
    except Exception as e:
        print("pitch_check error:", e)
        words = pitch_clean.split()
        if is_nudge:
            raw = {"status": "needs_pitch", "speaker": "vision",
                   "cues": {"cautious": "none", "numbers": "none", "vision": "tilt"},
                   "line": "Take your time, or check your mic if you already started. Ready when you are."}
        elif len(words) >= 5:
            raw = {"status": "pitched", "speaker": "numbers", "cues": {inv: "none" for inv in INVESTORS}, "line": ""}
        elif req.attempt >= 2:
            raw = {"status": "declined", "speaker": "cautious",
                   "cues": {"cautious": "frown", "numbers": "none", "vision": "none"}, "line": ""}
        else:
            raw = {"status": "needs_pitch", "speaker": "vision",
                   "cues": {"cautious": "none", "numbers": "tilt", "vision": "tilt"},
                   "line": "We didn't catch a pitch yet. Whenever you're ready, tell us about your idea."}

    status = raw.get("status", "needs_pitch")
    if is_nudge:
        status = "needs_pitch"
    elif (not pitch_clean and req.attempt >= 2) or (req.attempt >= 3 and status == "needs_pitch"):
        status = "declined"

    speaker = raw.get("speaker") if raw.get("speaker") in INVESTORS else "vision"
    cues, _ = clean_cues(raw.get("cues"), allow_none=True)
    line = "" if status in ("pitched", "declined") else (raw.get("line") or "").strip()
    if status == "needs_pitch" and not line:
        line = "We haven't heard your pitch yet — go ahead and tell us about your idea whenever you're ready."
    return {"status": status, "speaker": speaker, "cues": cues, "line": line, "ms": int((time.time() - t0) * 1000)}


# --------------------------------------------------------------------------- Q&A
class QuestionReq(BaseModel):
    investor: str
    pitch: str
    startup: str = ""
    asked: list[str] = []
    history: list[dict] = []


# Practice-mode lines (no key). The voice warm-up below speaks them once at startup, so they play at once.
FAKE_QUESTIONS = {"cautious": "What happens if a bigger company copies your idea next year?",
                  "numbers": "How much does it cost you to get one paying customer?",
                  "vision": "Who exactly has this problem, and how often do they have it?"}
FAKE_REPLY = "Okay, thank you, that is clear."
FAKE_VERDICTS = {
    "cautious": {"in": "You know your risks and have a plan for them. I'm in.",
                 "out": "There are too many risks I can't see answers to yet. I'm out."},
    "numbers": {"in": "The numbers can work if you keep costs this low. I'm in.",
                "out": "I need clearer numbers on costs and revenue first. I'm out."},
    "vision": {"in": "Students really need this, and it could grow far beyond Leiden. I'm in.",
               "out": "I don't see yet how this gets big. I'm out for now."},
}


def format_history(history: list[dict]) -> str:
    if not history:
        return "(none yet)"
    return "\n".join(
        f"- {h.get('investor', '')} asked: \"{h.get('question', '')}\" | Founder answered: \"{h.get('answer', '')}\""
        for h in history
    )


@app.post("/api/question")
def question(req: QuestionReq):
    if FAKE:
        return {"question": FAKE_QUESTIONS[req.investor]}
    pitch_clean = req.pitch.strip()
    if not pitch_clean:
        raise HTTPException(400, "cannot generate a Q&A question without a pitch")
    name = PERSONAS[req.investor].split(",")[0]
    system = (
        f"You are {PERSONAS[req.investor]}\n"
        f"Your angle for this turn: {ROLE_FOCUS[req.investor]}\n"
        "Rules:\n"
        "- The founder is a university student pitching a simple fictional startup in a 2-minute demo, NOT a finance expert.\n"
        "- Ask ONE short, easy-to-understand spoken question (max 15 words, ONE question mark; do NOT join two questions with 'and').\n"
        "- Use plain, everyday English. NEVER use finance/VC jargon or acronyms (no CAC, LTV, payback period, unit economics, burn rate, churn, TAM, ARR, ROI, or break-even).\n"
        "- Stay strictly inside YOUR angle (do not ask another investor's topic).\n"
        "- Build on what the founder actually said in the pitch and earlier Q&A. NEVER repeat a question already asked.\n"
        "- NEVER invent facts or cities from outside the conversation. Speak directly to the founder, no preamble."
    )
    msgs = [{"role": "user", "content": f"Founder's pitch: {pitch_clean}"}]
    for h in req.history:
        msgs.append({"role": "assistant", "content": f"{h.get('investor', '')}: {h.get('question', '')}"})
        msgs.append({"role": "user", "content": h.get("answer", "")})
    if req.asked:
        msgs.append({"role": "user", "content": f"(Already asked — do NOT repeat: {req.asked}. Now it is {name}'s turn to ask ONE short question from their own angle.)"})
    else:
        msgs.append({"role": "user", "content": f"(Now it is {name}'s turn to ask ONE short question from their own angle.)"})
    r = llm_json(system, None, {"type": "object", "properties": {"question": {"type": "string"}},
                                "required": ["question"], "additionalProperties": False},
                 "question", model=QA_LLM_MODEL, effort="low", messages=msgs)
    return {"question": r["question"]}


class AnswerReq(BaseModel):
    investor: str
    question: str
    answer: str
    pitch: str = ""
    startup: str = ""
    history: list[dict] = []
    typed: bool = False


@app.post("/api/answer")
def answer(req: AnswerReq):
    t0 = time.time()
    if FAKE:
        raw = {inv: random.choice(CUES) for inv in INVESTORS}
        reply = FAKE_REPLY
        understood = True
    else:
        system = (
            "Three investors are in a Q&A after a startup pitch. One investor asked a question and the founder answered.\n"
            f"Investors:\n{personas_text()}\n"
            f"Cues: {CUE_MEANINGS}.\n"
            "Return:\n"
            "1. understood (boolean): false if the founder's answer is garbled speech-to-text, gibberish, cuts off mid-sentence (e.g. ends with '...' or an unfinished clause), or makes no sense at all. "
            "If it is a complete spoken answer (even brief, uncertain, or weak), set understood = true.\n"
            "2. A cue for EACH investor showing how they react to the answer, judged strictly from what the founder actually said and that investor's interests.\n"
            f"3. A short spoken closing reply (max 15 words) from {req.investor}, the investor who asked. "
            "Write plain, natural spoken English in first person (no name prefix, no finance/VC jargon like CAC, LTV, unit economics, or ROI). "
            "Give a real in-character reaction (whether that reassures you or still leaves a concern) without echoing the founder's words. "
            "This ends your turn: NEVER ask a follow-up question and NEVER include a question mark."
        )
        user = (
            f"Pitch transcript: \"{req.pitch.strip() or '(no pitch spoken)'}\"\n"
            f"Earlier Q&A:\n{format_history(req.history)}\n"
            f"{req.investor} asked: \"{req.question}\"\n"
            f"Founder answered: \"{req.answer}\""
        )
        schema = cue_schema(False)
        schema = {
            **schema,
            "properties": {
                **schema["properties"],
                "understood": {"type": "boolean"},
                "reply": {"type": "string"},
            },
            "required": INVESTORS + ["understood", "reply"],
        }
        try:
            raw = llm_json(system, user, schema, "answer", model=QA_LLM_MODEL, effort="low")
            reply = _clean_qa_reply(raw.get("reply", ""))
            understood = True if req.typed else bool(raw.get("understood", True))
        except Exception as e:
            print("answer error:", e)
            raw, reply, understood = {}, "Thank you.", True
    cues, fallbacks = clean_cues(raw, allow_none=False)
    return {"understood": understood, "reply": reply, "cues": cues, "fallbacks": fallbacks, "ms": int((time.time() - t0) * 1000)}


class VerdictReq(BaseModel):
    transcript: str
    cue_counts: dict
    startup: str = ""
    no_pitch: bool = False


@app.post("/api/verdicts")
def verdicts(req: VerdictReq):
    if FAKE:
        if req.no_pitch:
            return {inv: {"decision": "out", "line": FAKE_NO_PITCH_VERDICTS[inv]} for inv in INVESTORS}
        picks = {inv: random.choice(["in", "out"]) for inv in INVESTORS}
        return {inv: {"decision": d, "line": FAKE_VERDICTS[inv][d]} for inv, d in picks.items()}
    if req.no_pitch:
        system = (
            "Three investors are closing a pitch session where the founder did NOT present a pitch, so Q&A was skipped.\n"
            f"Investors:\n{personas_text()}\n"
            "Each investor MUST set decision to 'out' and speak ONE short, natural sentence (10 to 18 words) in first person, ending with \"I'm out.\"\n"
            "Rules:\n"
            "- 'cautious' (Mr. Hale) speaks first: clearly note that nothing was pitched so you're skipping questions and passing.\n"
            "- 'numbers' (Ms. Okafor) and 'vision' (Sam) each respond in their own distinct voice without repeating Hale verbatim.\n"
            "- Use plain, warm, natural spoken English (no em-dashes, no semicolons, no robotic phrasing).\n"
            "- React to what actually happened in the transcript (silence, mic trouble, off-topic chat, or choosing not to pitch).\n"
            "- Do NOT claim anything about the market, product, or users — you have heard no pitch at all.\n"
            "- NO name prefix like 'Hale:', NEVER mention 'cues' or 'faces', and NEVER invent or mention facts from any startup card."
        )
        user = f"Room transcript:\n{req.transcript or '(complete silence — nothing was presented)'}"
    else:
        system = (
            "Three investors give their final spoken verdict on a student startup pitch.\n"
            f"Investors:\n{personas_text()}\n"
            "Each speaks ONE natural sentence (10 to 22 words) in first person: state one concrete reason from the pitch or Q&A, then end with \"I'm in.\" or \"I'm out.\".\n"
            "Rules:\n"
            "- NEVER start the sentence with \"I'm in\" or \"I'm out\" — say it ONCE, only at the very end.\n"
            "- Speak naturally in plain everyday English as the investor (NO name prefix like 'Hale:', NO finance/VC jargon like CAC, LTV, unit economics, or go-to-market, NEVER mention 'smiles', 'frowns', 'cues', or 'faces').\n"
            "- Base your verdict STRICTLY on what the founder actually said in the transcript.\n"
            "- Match the decision to the sentiment of the cues shown (mostly smiles -> 'in'; mostly frowns/tilts or almost nothing pitched -> 'out')."
        )
        user = f"Transcript:\n{req.transcript or '(almost nothing was said)'}\nCues shown per investor: {json.dumps(req.cue_counts)}"
    one = {"type": "object", "properties": {"decision": {"type": "string", "enum": ["in", "out"]},
                                            "line": {"type": "string"}},
           "required": ["decision", "line"], "additionalProperties": False}
    schema = {"type": "object", "properties": {inv: one for inv in INVESTORS}, "required": INVESTORS,
              "additionalProperties": False}
    res = llm_json(system, user, schema, "verdicts", model=QA_LLM_MODEL, effort="low")
    for inv in INVESTORS:
        if req.no_pitch:
            res[inv]["decision"] = "out"
        res[inv]["line"] = _clean_verdict_line(res[inv].get("line", ""), res[inv]["decision"])
    return res


# --------------------------------------------------------------------------- speech out
# Three voice engines, tried in this order (TTS_ENGINE=auto):
#   openai  - with a key and PITCHROOM_FAKE=0. gpt-4o-mini-tts with a speaking style per investor;
#             if the course key doesn't allow that model, it falls back to tts-1 by itself.
#   kokoro  - free, offline, runs on this laptop. Needs `pip install kokoro-onnx soundfile`
#             and `python setup_voices.py` (downloads two model files, about 120 MB, into models/).
#   browser - the browser's own voice (the page picks the best one it has). Last resort.
# Force one with TTS_ENGINE=openai | kokoro | browser in .env.
TTS_ENGINE = os.getenv("TTS_ENGINE", "auto").lower()

# (model, voice, speaking style). The first that works is remembered per speaker.
OPENAI_VOICES = {
    "cautious": [(TTS_MODEL, "onyx", "Natural conversational tone. Calm, experienced older investor speaking smoothly and clearly in an everyday rhythm."),
                 ("tts-1", "onyx", None)],
    "numbers": [(TTS_MODEL, "marin", "Natural conversational tone. Confident, sharp, practical female investor speaking smoothly and clearly at a normal everyday pace."),
                ("tts-1", "nova", None)],
    "vision": [(TTS_MODEL, "cedar", "Natural conversational tone. Friendly, curious, upbeat young investor speaking smoothly and naturally at an everyday pace."),
               ("tts-1", "echo", None)],
    "narrator": [(TTS_MODEL, "nova", "Natural conversational tone. Clear, relaxed university student presenting a startup idea smoothly at an everyday pace."),
                 ("tts-1", "alloy", None)],
}
_openai_ok = {}  # speaker -> index into OPENAI_VOICES that worked

# Kokoro voices: (voice, speed, language). Listen to the samples in voice-samples/kokoro/ and change these.
KOKORO_VOICES = {
    "cautious": ("bm_george", 0.95, "en-gb"),
    "numbers": ("af_bella", 1.05, "en-us"),
    "vision": ("am_puck", 1.06, "en-us"),
    "narrator": ("af_heart", 1.0, "en-us"),
}
KOKORO_DIR = ROOT / "models"
_kokoro = None
_kokoro_lock = threading.Lock()
_kokoro_load_lock = threading.Lock()


def load_kokoro():
    """Load Kokoro once if the package and the model files are there. Returns None otherwise."""
    global _kokoro
    with _kokoro_load_lock:
        return _load_kokoro_locked()


def _load_kokoro_locked():
    global _kokoro
    if _kokoro is not None:
        return _kokoro or None
    model, voices = KOKORO_DIR / "kokoro-v1.0.int8.onnx", KOKORO_DIR / "voices-v1.0.bin"
    try:
        if not (model.exists() and voices.exists()):
            raise FileNotFoundError("model files missing: run python setup_voices.py")
        from kokoro_onnx import Kokoro
        _kokoro = Kokoro(str(model), str(voices))
        print("  Kokoro voices loaded.")
    except Exception as e:  # not installed or no model files -> other engines
        print(f"  Kokoro voices not available ({e.__class__.__name__}: {e})")
        _kokoro = False
    return _kokoro or None


def pick_tts_engine() -> str:
    if TTS_ENGINE in ("openai", "kokoro", "browser"):
        return TTS_ENGINE
    if not FAKE:
        return "openai"
    return "kokoro" if load_kokoro() else "browser"


def tts_openai(text: str, speaker: str) -> bytes:
    """Speaks with the first voice in the chain that works; _openai_ok then says which one it was."""
    chain = OPENAI_VOICES.get(speaker, OPENAI_VOICES["narrator"])
    first = _openai_ok.get(speaker, 0)
    last_err = None
    for i in range(first, len(chain)):
        model, voice, style = chain[i]
        try:
            kwargs = {"model": model, "voice": voice, "input": text, "response_format": "mp3"}
            if style and "tts-1" not in model:
                kwargs["instructions"] = style
            r = client.audio.speech.create(**kwargs)
            _openai_ok[speaker] = i
            return r.content
        except Exception as e:  # e.g. the course key does not include this model
            print(f"tts {model}/{voice} failed: {e}")
            last_err = e
    raise last_err


def tts_kokoro(text: str, speaker: str) -> bytes:
    import io
    import soundfile as sf
    k = load_kokoro()
    if not k:
        raise RuntimeError("Kokoro is not available")
    voice, speed, lang = KOKORO_VOICES.get(speaker, KOKORO_VOICES["narrator"])
    with _kokoro_lock:
        samples, sr = k.create(text, voice=voice, speed=speed, lang=lang)
    buf = io.BytesIO()
    sf.write(buf, samples, sr, format="WAV")
    return buf.getvalue()


class TTSReq(BaseModel):
    text: str
    speaker: str = "narrator"


@app.post("/api/tts")
def tts(req: TTSReq):
    engine = pick_tts_engine()
    if engine == "browser":
        return Response(status_code=204)  # the page uses the browser's own voice
    if engine == "openai":
        voice_key = "|".join(str(x) for x in OPENAI_VOICES.get(req.speaker, OPENAI_VOICES["narrator"])[_openai_ok.get(req.speaker, 0)])
    else:
        voice_key = "|".join(str(x) for x in KOKORO_VOICES.get(req.speaker, KOKORO_VOICES["narrator"]))
    key = hashlib.sha1(f"{engine}|{voice_key}|{req.text}".encode()).hexdigest()
    ext, media = ("mp3", "audio/mpeg") if engine == "openai" else ("wav", "audio/wav")
    path = TTS_CACHE / f"{key}.{ext}"  # cache: clips and fixed lines are only generated once
    # A second request for a line that is still being made waits for that one instead of making it again
    # (each Kokoro line takes 5-15 s on a laptop, and the requests would queue up behind each other).
    with _line_locks_guard:
        line_lock = _line_locks.setdefault(key, threading.Lock())
    with line_lock:
        if not path.exists():
            try:
                data = tts_openai(req.text, req.speaker) if engine == "openai" else tts_kokoro(req.text, req.speaker)
                if engine == "openai":  # it may have switched to the fallback voice: file it under that voice
                    used = "|".join(str(x) for x in OPENAI_VOICES.get(req.speaker, OPENAI_VOICES["narrator"])[_openai_ok.get(req.speaker, 0)])
                    if used != voice_key:
                        path = TTS_CACHE / f"{hashlib.sha1(f'{engine}|{used}|{req.text}'.encode()).hexdigest()}.{ext}"
            except Exception as e:
                print(f"tts error ({engine}):", e)
                if engine == "openai" and load_kokoro():  # OpenAI down -> local voice
                    data, ext, media = tts_kokoro(req.text, req.speaker), "wav", "audio/wav"
                    path = path.with_suffix(".wav")
                else:
                    return Response(status_code=204)
            path.write_bytes(data)
    return FileResponse(path, media_type=media)


_line_locks: dict = {}
_line_locks_guard = threading.Lock()


# --------------------------------------------------------------------------- log
def log_path(participant: str) -> Path:
    safe = "".join(c for c in participant if c.isalnum() or c in "-_") or "unknown"
    return LOG_DIR / f"{safe}.jsonl"


class LogEvent(BaseModel):
    participant: str
    event: dict


_log_lock = threading.Lock()


@app.post("/api/log")
def write_log(ev: LogEvent):
    line = json.dumps({"server_time": time.time(), **ev.event}, ensure_ascii=False) + "\n"
    with _log_lock:
        with log_path(ev.participant).open("a", encoding="utf-8") as f:
            f.write(line)
    return {"ok": True}


@app.get("/api/log/{participant}")
def read_log(participant: str):
    p = log_path(participant)
    if not p.exists():
        raise HTTPException(404, "no log for this participant")
    return [json.loads(line) for line in p.read_text(encoding="utf-8").splitlines() if line.strip()]


@app.delete("/api/log/{participant}")
def delete_log(participant: str):
    """Remove a participant's run (e.g. a test run) from the roster and the results.
    The file is moved to logs/deleted/ rather than erased, so a wrong click can be undone by moving it back."""
    p = log_path(participant)
    if not p.exists():
        raise HTTPException(404, "no log for this participant")
    trash = LOG_DIR / "deleted"
    trash.mkdir(exist_ok=True)
    dest = trash / f"{p.stem}-{time.strftime('%Y%m%d-%H%M%S')}.jsonl"
    with _log_lock:
        p.replace(dest)
    return {"ok": True, "moved_to": f"logs/deleted/{dest.name}"}


@app.get("/api/logs")
def list_logs():
    """Participant numbers that have a log, for the results page."""
    return sorted(p.stem for p in LOG_DIR.glob("*.jsonl"))


@app.get("/api/status")
def status():
    return {"fake": FAKE, "llm": LLM_MODEL, "qa_llm": QA_LLM_MODEL, "stt": STT_MODEL, "tts": pick_tts_engine(), "tts_model": TTS_MODEL}


FIXED_LINES = ["Sorry, I didn't catch that. Could you say it again?",
               "I still didn't catch that. Could you type your answer instead?"]


def warm_up_voices():
    """Runs once in the background: the first Kokoro call is slow, and the fixed lines are cached."""
    if pick_tts_engine() != "kokoro":
        return
    try:
        for sp in ("cautious", "numbers", "vision"):
            lines = FIXED_LINES + ([FAKE_QUESTIONS[sp], FAKE_REPLY, *FAKE_VERDICTS[sp].values()] if FAKE else [])
            for line in lines:
                tts(TTSReq(text=line, speaker=sp))
        print("  Voices warmed up.")
    except Exception as e:
        print("  voice warm-up failed:", e)


class FreshStaticFiles(StaticFiles):
    """Static files the browser must re-check every time, so an edited page or script is never
    served from a stale cache in the middle of a test day (ETag keeps it cheap: 304 when unchanged)."""

    async def get_response(self, path, scope):
        resp = await super().get_response(path, scope)
        resp.headers["Cache-Control"] = "no-cache"
        return resp


app.mount("/", FreshStaticFiles(directory=ROOT / "static", html=True), name="static")

if __name__ == "__main__":
    import uvicorn
    print(f"\n  The Pitch Room  ->  http://localhost:8000   ({'FAKE mode' if FAKE else 'OpenAI mode'})\n")
    uvicorn.run(app, host="127.0.0.1", port=8000)
