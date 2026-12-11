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

from records import register_records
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
LLM_MODEL = os.getenv("LLM_MODEL", "gpt-6-luna")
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
DIALOGUE = json.loads((ROOT / "static" / "dialogue.json").read_text(encoding="utf-8"))

# Keep dialogue instructions separate from the study's cue definitions.
SPOKEN_STYLE = """
You're a guest investor at a university pitch event. Talk directly to a student playing a founder.
Use everyday spoken English, contractions and short sentences. Be curious and professional.
Hale calmly tests one risk. Okafor is direct about what people pay and what it costs.
Sam is curious about the people using the idea and where it could grow.
Stick to what the founder actually said. Never invent details, lecture, grade the student,
use business jargon or acronyms, or explain a facial expression. No speaker labels.
"""

ROLE_FOCUS = {
    "numbers": "Ask about price, costs or why people would pay. If they named a price, explore what it covers.",
    "cautious": "Test one practical risk, such as a rival copying the idea or a small team getting too busy.",
    "vision": "Ask who needs this most, why they would return, or where the idea could work next.",
}

_JARGON = re.compile(
    r"\b(?:CAC|LTV|CLV|TAM|ARR|MRR|ROI|KPIs?|unit economics|payback period|burn rate|"
    r"churn|break[- ]even|go[- ]to[- ]market|moat|at scale|market fit|scalability|"
    r"blockchain|synerg(?:y|ies|istic)|moneti[sz](?:e[ds]?|ing|ation)|freemium|reverse[- ]subscription)\b",
    re.IGNORECASE,
)


def spoken_line(text: str, fallback: str, limit: int, *, question: bool = False) -> str:
    """Catch unusable speech locally, without delaying a turn for a second model call."""
    text = " ".join((text or "").split())
    if not text or len(text.split()) > limit or _JARGON.search(text):
        return fallback
    if question and (text.count("?") != 1 or not text.endswith("?")
                     or re.search(r"\band (?:how|who|when|where|why|what|can|will|do|would)\b", text, re.I)):
        return fallback
    return text


def llm_json(
    system: str,
    user: str | None,
    schema: dict,
    name: str,
    model: str | None = None,
    effort: str = "none",
    messages: list[dict] | None = None,
) -> dict:
    """One structured JSON LLM call matching `schema`."""
    use_model = model or LLM_MODEL
    # The course model uses "minimal" for quick reactions. Keep Q&A at "low".
    use_effort = "minimal" if use_model.startswith("gpt-5-nano") and effort == "none" else effort
    msgs = [{"role": "system", "content": system}] + (messages if messages is not None else [{"role": "user", "content": user or ""}])
    resp = client.chat.completions.create(
        model=use_model,
        reasoning_effort=use_effort,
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


def _clean_qa_reply(reply: str, fallback: str) -> str:
    # The next turn belongs to a different investor. Don't leave a follow-up hanging.
    statements = [s for s in re.split(r"(?<=[.!?])\s+", reply.strip()) if "?" not in s]
    return spoken_line(" ".join(statements), fallback, 15)


def _clean_verdict_line(line: str, decision: str, fallback: str) -> str:
    # Keep one decision, matching the desk stamp, even if the model repeats it.
    reason = re.sub(r"(?i)\bi['’]m (?:in|out)\b(?:\s+because\b)?", "", line).strip(" .!,;:—-")
    reason = re.sub(r"(?i)[,; ]+so$", "", reason).strip(" .!,;:—-")
    if not reason or "?" in reason:
        return fallback
    return spoken_line(f"{reason[0].upper()}{reason[1:]}. I'm {decision}.", fallback, 22)


@app.post("/api/transcribe")
async def transcribe(audio: UploadFile = File(...), hint: str = Form("")):
    data = await audio.read()
    t0 = time.time()
    if FAKE:
        text = random.choice([
            "We already have two hundred paying customers in Leiden.",
            "Our team has two developers and one designer.",
            "Our customers pay a small fee each month.",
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
    return {"cues": cues, "fallbacks": fallbacks, "service_error": not raw, "ms": int((time.time() - t0) * 1000)}


# --------------------------------------------------------------------------- pitch readiness check
class PitchCheckReq(BaseModel):
    pitch: str = ""
    startup: str = ""
    attempt: int = 1
    reason: str = "button"  # "button" | "time" | "silence_nudge"
    history: list[dict] = []


_FAKE_REPROMPTS = {
    "silence_nudge": [
        ("vision", {"cautious": "none", "numbers": "none", "vision": "tilt"}, DIALOGUE["hesitation"]),
        ("numbers", {"cautious": "none", "numbers": "tilt", "vision": "none"}, DIALOGUE["silence"]),
    ],
    "empty": [
        ("cautious", {"cautious": "tilt", "numbers": "none", "vision": "none"}, DIALOGUE["silence"]),
    ],
    "offtopic": [
        ("vision", {"cautious": "none", "numbers": "none", "vision": "tilt"}, DIALOGUE["hesitation"]),
        ("numbers", {"cautious": "none", "numbers": "tilt", "vision": "none"},
         "Tell us what you're building and who it's for."),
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
        elif req.attempt < 3 and re.fullmatch(r"(?:hello |hi )?(?:can you hear me|mic check|testing)", _norm_text(low)):
            status, sp, line = "needs_pitch", "numbers", DIALOGUE["micCheck"]
            raw_cues = {"numbers": "nod", "cautious": "none", "vision": "none"}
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
    system += SPOKEN_STYLE
    if not is_nudge:
        system += f"For an audible mic check, say exactly: {DIALOGUE['micCheck']}"
    service_error = False
    try:
        raw = llm_json(system, user, schema, "pitch_check", model=QA_LLM_MODEL, effort="low")
    except Exception as e:
        service_error = True
        print("pitch_check error:", e)
        words = pitch_clean.split()
        if is_nudge:
            raw = {"status": "needs_pitch", "speaker": "vision",
                   "cues": {"cautious": "none", "numbers": "none", "vision": "tilt"},
                   "line": DIALOGUE["silence"]}
        elif len(words) >= 5:
            raw = {"status": "pitched", "speaker": "numbers", "cues": {inv: "none" for inv in INVESTORS}, "line": ""}
        elif req.attempt >= 2:
            raw = {"status": "declined", "speaker": "cautious",
                   "cues": {"cautious": "frown", "numbers": "none", "vision": "none"}, "line": ""}
        else:
            raw = {"status": "needs_pitch", "speaker": "vision",
                   "cues": {"cautious": "none", "numbers": "tilt", "vision": "tilt"},
                   "line": DIALOGUE["hesitation"]}

    status = raw.get("status", "needs_pitch")
    if is_nudge:
        status = "needs_pitch"
    elif (not pitch_clean and req.attempt >= 2) or (req.attempt >= 3 and status == "needs_pitch"):
        status = "declined"

    speaker = raw.get("speaker") if raw.get("speaker") in INVESTORS else "vision"
    cues, _ = clean_cues(raw.get("cues"), allow_none=True)
    line = "" if status in ("pitched", "declined") else (raw.get("line") or "").strip()
    if status == "needs_pitch":
        fallback = DIALOGUE["hesitation" if pitch_clean else "silence"]
        line = spoken_line(line, fallback, 18 if is_nudge else 22)
    return {"status": status, "speaker": speaker, "cues": cues, "line": line, "service_error": service_error, "ms": int((time.time() - t0) * 1000)}


# --------------------------------------------------------------------------- Q&A
class QuestionReq(BaseModel):
    investor: str
    pitch: str
    startup: str = ""
    asked: list[str] = []
    history: list[dict] = []


# Practice mode and network recovery share the same lines as the browser.
FAKE_QUESTIONS = DIALOGUE["questions"]
FAKE_VERDICTS = DIALOGUE["verdicts"]
FAKE_NO_PITCH_VERDICTS = DIALOGUE["noPitch"]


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
        f"{SPOKEN_STYLE}You are {PERSONAS[req.investor]}\n"
        f"Your angle for this turn: {ROLE_FOCUS[req.investor]}\n"
        "Rules:\n"
        "- Ask something the founder can reason through. Never require missing figures or specialist knowledge.\n"
        "- Prefer a concrete detail from their pitch. Ask about only one thing.\n"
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
    try:
        r = llm_json(system, None, {"type": "object", "properties": {"question": {"type": "string"}},
                                    "required": ["question"], "additionalProperties": False},
                     "question", model=QA_LLM_MODEL, effort="low", messages=msgs)
        line = spoken_line(r["question"], FAKE_QUESTIONS[req.investor], 15, question=True)
        if any(_norm_text(line) == _norm_text(q) for q in req.asked):
            line = FAKE_QUESTIONS[req.investor]
        return {"question": line, "fallback": line != r["question"]}
    except Exception as e:
        print("question error:", e)
        return {"question": FAKE_QUESTIONS.get(req.investor, "What is the biggest risk for your startup?"), "fallback": True}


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
        reply = DIALOGUE["replies"][req.investor]
        understood = True
    else:
        system = (
            SPOKEN_STYLE + "Three investors are in a Q&A after a startup pitch. One investor asked a question and the founder answered.\n"
            f"Investors:\n{personas_text()}\n"
            f"Cues: {CUE_MEANINGS}.\n"
            "Return:\n"
            "1. understood (boolean): false if the founder's answer is garbled speech-to-text, gibberish, cuts off mid-sentence (e.g. ends with '...' or an unfinished clause), or makes no sense at all. "
            "Accept a complete answer even if uncertain or just one word, like Leiden or Students. Only ask again for unintelligible or incomplete speech.\n"
            "2. A cue for EACH investor showing how they react to the answer, judged strictly from what the founder actually said and that investor's interests.\n"
            f"3. A short spoken closing reply (max 15 words) from {req.investor}, the investor who asked. "
            "Write plain, natural spoken English in first person (no name prefix, no finance/VC jargon like CAC, LTV, unit economics, or ROI). "
            "React to one specific detail of the answer in your own words. Say what it changes for you. Avoid stock praise, demands and unsolicited advice. "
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
            reply = _clean_qa_reply(raw.get("reply", ""), DIALOGUE["replies"][req.investor])
            understood = True if req.typed else bool(raw.get("understood", True))
        except Exception as e:
            print("answer error:", e)
            raw, reply, understood = {}, DIALOGUE["replies"][req.investor], True
    cues, fallbacks = clean_cues(raw, allow_none=False)
    return {"understood": understood, "reply": reply, "cues": cues, "fallbacks": fallbacks,
            "service_error": not raw, "spoken_fallback": not FAKE and reply != raw.get("reply"), "ms": int((time.time() - t0) * 1000)}


class VerdictReq(BaseModel):
    transcript: str
    cue_counts: dict
    founder_lines: list[str] = []
    startup: str = ""
    no_pitch: bool = False


def _verdict_fallback(req: VerdictReq, inv: str, decision: str = "") -> dict:
    """Keep practice and service failures consistent with the panel the user saw."""
    if req.no_pitch:
        return {"decision": "out", "line": FAKE_NO_PITCH_VERDICTS[inv], "fallback": True}
    counts = req.cue_counts.get(inv, {})
    if not decision:
        positive = counts.get("smile", 0) > counts.get("tilt", 0) + counts.get("frown", 0)
        decision = "in" if positive else "out"
    return {"decision": decision, "line": FAKE_VERDICTS[inv][decision], "fallback": True}


@app.post("/api/verdicts")
def verdicts(req: VerdictReq):
    if FAKE:
        return {inv: _verdict_fallback(req, inv) for inv in INVESTORS}
    if req.no_pitch:
        system = (
            "Three investors are closing a pitch session where the founder did NOT present a pitch, so Q&A was skipped.\n"
            f"Investors:\n{personas_text()}\n"
            "Each investor MUST set decision to 'out' and give one short reason in first person, ending with \"I'm out.\"\n"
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
            "Each gives one short reason in their own voice from the pitch or Q&A, then a separate decision (max 22 words total). End with \"I'm in.\" or \"I'm out.\".\n"
            "Rules:\n"
            "- NEVER start the sentence with \"I'm in\" or \"I'm out\" — say it ONCE, only at the very end.\n"
            "- Speak naturally in plain everyday English as the investor (NO name prefix like 'Hale:', NO finance/VC jargon like CAC, LTV, unit economics, or go-to-market, NEVER mention 'smiles', 'frowns', 'cues', or 'faces').\n"
            "- Each reason must mention a different concrete detail from the founder's own words. "
            "Use a price, customer group, product feature or team detail. Show why it influenced your decision. "
            "Copy a short, specific phrase from the founder verbatim into both 'detail' and your natural spoken line. "
            "Do not quote a whole answer. Never use facts mentioned only by an investor.\n"
            "- Match the decision to the sentiment of the cues shown (mostly smiles -> 'in'; mostly frowns/tilts or almost nothing pitched -> 'out')."
        )
        user = (f"Transcript:\n{req.transcript}\nFounder statements to draw from: {json.dumps(req.founder_lines)}"
                f"\nCues shown per investor: {json.dumps(req.cue_counts)}")
    system += SPOKEN_STYLE
    one = {"type": "object", "properties": {"decision": {"type": "string", "enum": ["in", "out"]},
                                            "line": {"type": "string"}},
           "required": ["decision", "line"], "additionalProperties": False}
    if not req.no_pitch:
        one["properties"]["detail"] = {"type": "string"}
        one["required"].append("detail")
    schema = {"type": "object", "properties": {inv: one for inv in INVESTORS}, "required": INVESTORS,
              "additionalProperties": False}
    try:
        res = llm_json(system, user, schema, "verdicts", model=QA_LLM_MODEL, effort="low")
    except Exception as e:
        print("verdicts error:", e)
        return {inv: _verdict_fallback(req, inv) for inv in INVESTORS}
    founder = [f" {_norm_text(line)} " for line in req.founder_lines]
    for inv in INVESTORS:
        if req.no_pitch:
            res[inv]["decision"] = "out"
        decision = res[inv]["decision"]
        line = _clean_verdict_line(res[inv].get("line", ""), decision, "")
        detail = _norm_text(res[inv].get("detail", ""))
        phrase = f" {detail} "
        grounded = detail and phrase in f" {_norm_text(line)} " and any(phrase in text for text in founder)
        if not line or (not req.no_pitch and not grounded):
            res[inv] = _verdict_fallback(req, inv, decision)
        else:
            res[inv]["line"] = line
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
if TTS_MODEL == "tts-1":
    # Start with the compatible voice for each speaker on the course account.
    OPENAI_VOICES = {speaker: [voices[-1]] for speaker, voices in OPENAI_VOICES.items()}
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
register_records(app, LOG_DIR, "practice" if FAKE else "study")


@app.get("/api/status")
def status():
    return {"records_version": 2, "fake": FAKE, "llm": LLM_MODEL, "qa_llm": QA_LLM_MODEL, "stt": STT_MODEL, "tts": pick_tts_engine(), "tts_model": TTS_MODEL}


FIXED_LINES = [DIALOGUE["repeat"], DIALOGUE["type"]]


def warm_up_voices():
    """Runs once in the background: the first Kokoro call is slow, and the fixed lines are cached."""
    if pick_tts_engine() != "kokoro":
        return
    try:
        for sp in ("cautious", "numbers", "vision"):
            lines = FIXED_LINES.copy()
            if sp == "numbers":
                lines.append(DIALOGUE["questionsIntro"])
            if FAKE:
                lines.extend([FAKE_QUESTIONS[sp], DIALOGUE["replies"][sp], *FAKE_VERDICTS[sp].values()])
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


@app.get("/")
def home():
    """Open the Start Hub directly at http://localhost:8000 (index.html remains the Pitch Room)."""
    return FileResponse(ROOT / "static" / "test.html", headers={"Cache-Control": "no-cache"})


app.mount("/", FreshStaticFiles(directory=ROOT / "static", html=True), name="static")

if __name__ == "__main__":
    import uvicorn
    print(f"\n  The Pitch Room  ->  http://localhost:8000   ({'FAKE mode' if FAKE else 'OpenAI mode'})\n")
    uvicorn.run(app, host="127.0.0.1", port=8000)
