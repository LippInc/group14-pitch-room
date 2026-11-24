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
import json
import os
import random
import threading
import time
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
    client = OpenAI()  # reads OPENAI_API_KEY from the environment / .env

CUES = ["nod", "tilt", "frown", "smile"]
INVESTORS = ["cautious", "numbers", "vision"]

PERSONAS = {
    "cautious": "Hale, the cautious investor. Cares about risks, competition and whether the team can pull it off. "
                "Polite but hard to convince.",
    "numbers": "Okafor, the numbers investor. Cares about revenue, costs, growth and unit economics. "
               "Direct and sharp.",
    "vision": "Sam, the vision investor. Cares about the market, the user need and how big this could become. "
              "Curious and enthusiastic, but dislikes vague buzzwords.",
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
    "numbers": "Ask ONLY about money: pricing, revenue, costs, unit economics, or customer acquisition cost.",
    "cautious": "Ask ONLY about risk: competition, what could go wrong, or whether the team can execute.",
    "vision": "Ask ONLY about user need or scale: who really needs this, or how this can grow big.",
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
    name, ct = _audio_filename(audio.filename, audio.content_type)
    stt_prompt = f"Startup pitch and investor Q&A{f' about {hint}' if hint else ''}."
    try:
        r = await asyncio.to_thread(
            client.audio.transcriptions.create,
            model=STT_MODEL, file=(name, data, ct), language="en", prompt=stt_prompt,
        )
        text = r.text.strip()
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
    has_pitch = len(pitch_clean.split()) >= 5
    name = PERSONAS[req.investor].split(",")[0]
    if has_pitch:
        system = (
            f"You are {PERSONAS[req.investor]}\n"
            f"Your angle for this turn: {ROLE_FOCUS[req.investor]}\n"
            "Rules:\n"
            "- Ask ONE short spoken question (max 18 words, ONE question mark; do NOT join two questions with 'and').\n"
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
    else:
        system = (
            f"You are {PERSONAS[req.investor]} The founder moved to Q&A without delivering a pitch yet.\n"
            f"Your angle: {ROLE_FOCUS[req.investor]}\n"
            "Ask ONE short, polite question (max 18 words) inviting them to briefly explain the part of their idea you care about most. "
            "Do NOT pretend they already pitched or mention any specific startup facts. Speak naturally, no preamble."
        )
        user = f"Earlier Q&A:\n{format_history(req.history)}\nQuestions already asked: {req.asked}"
        r = llm_json(system, user, {"type": "object", "properties": {"question": {"type": "string"}},
                                    "required": ["question"], "additionalProperties": False},
                     "question", model=QA_LLM_MODEL, effort="low")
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
            "1. understood (boolean): false ONLY if the founder's answer is garbled speech-to-text, gibberish, cut off, or makes no sense at all. "
            "If it is a real spoken answer (even brief, uncertain, or weak), set understood = true.\n"
            "2. A cue for EACH investor showing how they react to the answer, judged strictly from what the founder actually said and that investor's interests.\n"
            f"3. A short spoken reply (max 16 words) from {req.investor}, the investor who asked. "
            "Write natural spoken English in first person (no name prefix). "
            "Give a real in-character reaction (e.g., whether that reassures you or still leaves a concern) — do NOT just echo or paraphrase the founder's sentence back to them. Do not ask another question."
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
            reply = raw.get("reply", "")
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


@app.post("/api/verdicts")
def verdicts(req: VerdictReq):
    if FAKE:
        picks = {inv: random.choice(["in", "out"]) for inv in INVESTORS}
        return {inv: {"decision": d, "line": FAKE_VERDICTS[inv][d]} for inv, d in picks.items()}
    system = (
        "Three investors give their final spoken verdict on a student startup pitch.\n"
        f"Investors:\n{personas_text()}\n"
        "Each speaks ONE natural sentence (10 to 22 words) in first person: state one concrete reason from the pitch or Q&A, then end with \"I'm in.\" or \"I'm out.\" (say it once, only at the end).\n"
        "Rules:\n"
        "- Speak naturally as the investor (NO name prefix like 'Hale:', NO note-taking fragments, NEVER mention 'smiles', 'frowns', 'cues', or 'faces').\n"
        "- Base your verdict STRICTLY on what the founder actually said in the transcript.\n"
        "- Match the decision to the sentiment of the cues shown (mostly smiles -> 'in'; mostly frowns/tilts or almost nothing pitched -> 'out')."
    )
    user = f"Transcript:\n{req.transcript or '(almost nothing was said)'}\nCues shown per investor: {json.dumps(req.cue_counts)}"
    one = {"type": "object", "properties": {"decision": {"type": "string", "enum": ["in", "out"]},
                                            "line": {"type": "string"}},
           "required": ["decision", "line"], "additionalProperties": False}
    schema = {"type": "object", "properties": {inv: one for inv in INVESTORS}, "required": INVESTORS,
              "additionalProperties": False}
    return llm_json(system, user, schema, "verdicts", model=QA_LLM_MODEL, effort="low")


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
    "cautious": [(TTS_MODEL, "ash", "Speak calmly and a little slowly, like a careful older investor."),
                 ("tts-1", "onyx", None)],
    "numbers": [(TTS_MODEL, "coral", "Speak briskly and confidently, like a sharp finance person."),
                ("tts-1", "nova", None)],
    "vision": [(TTS_MODEL, "verse", "Speak warmly and with curiosity, like an enthusiastic young investor."),
               ("tts-1", "echo", None)],
    "narrator": [(TTS_MODEL, "alloy", "Speak like a student founder giving a pitch, natural and clear."),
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
