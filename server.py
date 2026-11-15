"""
The Pitch Room - backend server (Group 14, Embodied Conversational Agents).

Holds the OpenAI key, calls the three course models and writes the event log.
Run:   python server.py      then open http://localhost:8000 in Chrome.

Practice mode (no key, no cost): set PITCHROOM_FAKE=1 in .env. Speech-to-text then
returns placeholder text and cues are random. Voices come from Kokoro (free, offline)
if it is installed, else from the browser. See the "speech out" section.
"""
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

app = FastAPI()


# --------------------------------------------------------------------------- helpers
def llm_json(system: str, user: str, schema: dict, name: str) -> dict:
    """One gpt-5-nano call that must return JSON matching `schema`."""
    resp = client.chat.completions.create(
        model=LLM_MODEL,
        reasoning_effort="minimal",  # keeps latency low; the cue must appear within ~3 s
        messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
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
@app.post("/api/transcribe")
async def transcribe(audio: UploadFile = File(...)):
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
    else:
        r = client.audio.transcriptions.create(
            model=STT_MODEL, file=(audio.filename or "speech.webm", data, audio.content_type or "audio/webm"),
            language="en",
        )
        text = r.text.strip()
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
            "You control the facial reactions of three investors listening to a startup pitch.\n"
            f"Investors:\n{personas_text()}\n"
            f"Cues: {CUE_MEANINGS}; none = keep a neutral resting face.\n"
            "For the latest line of the pitch, pick one cue per investor, judged from that investor's own interests. "
            "Use 'none' for investors who would not react strongly. Usually at most one or two investors react. "
            "Different investors may react differently to the same line."
        )
        user = (
            f"Startup card: {req.startup}\n"
            f"Earlier in the pitch: {' '.join(req.context[-3:]) or '(start of pitch)'}\n"
            f"Latest line: \"{req.text}\""
        )
        try:
            raw = llm_json(system, user, cue_schema(True), "pitch_cues")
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


@app.post("/api/question")
def question(req: QuestionReq):
    if FAKE:
        return {"question": FAKE_QUESTIONS[req.investor]}
    system = (
        f"You are {PERSONAS[req.investor]} You just heard a short student pitch for a fictional startup. "
        "Ask exactly one short, concrete question (max 25 words) that fits your role and refers to something in "
        "the pitch or something important that was missing. Speak naturally, no preamble."
    )
    user = f"Startup card: {req.startup}\nPitch transcript: {req.pitch}\nQuestions already asked: {req.asked}"
    r = llm_json(system, user, {"type": "object", "properties": {"question": {"type": "string"}},
                                "required": ["question"], "additionalProperties": False}, "question")
    return {"question": r["question"]}


class AnswerReq(BaseModel):
    investor: str
    question: str
    answer: str
    pitch: str = ""
    startup: str = ""


@app.post("/api/answer")
def answer(req: AnswerReq):
    t0 = time.time()
    if FAKE:
        raw = {inv: random.choice(CUES) for inv in INVESTORS}
        reply = FAKE_REPLY
    else:
        system = (
            "Three investors heard a startup pitch. One of them asked a question and the founder answered.\n"
            f"Investors:\n{personas_text()}\n"
            f"Cues: {CUE_MEANINGS}.\n"
            f"Return (1) a cue for EACH investor showing how they react to the answer, from their own interests, and "
            f"(2) a short spoken reply (max 20 words) from {req.investor}, the investor who asked. The reply "
            "acknowledges the answer and fits that investor's cue. Do not ask another question."
        )
        user = (f"Startup card: {req.startup}\nPitch: {req.pitch}\n"
                f"{req.investor} asked: \"{req.question}\"\nFounder answered: \"{req.answer}\"")
        schema = cue_schema(False)
        schema = {**schema, "properties": {**schema["properties"], "reply": {"type": "string"}},
                  "required": INVESTORS + ["reply"]}
        try:
            raw = llm_json(system, user, schema, "answer")
            reply = raw.get("reply", "")
        except Exception as e:
            print("answer error:", e)
            raw, reply = {}, "Thank you."
    cues, fallbacks = clean_cues(raw, allow_none=False)
    return {"reply": reply, "cues": cues, "fallbacks": fallbacks, "ms": int((time.time() - t0) * 1000)}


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
        "Three investors give their final verdict on a student startup pitch.\n"
        f"Investors:\n{personas_text()}\n"
        "Each says in ONE sentence (max 22 words) whether they are in or out and why. The verdict must fit the "
        "facial cues that investor showed during the session (many smiles -> likely in; many frowns or tilts -> "
        "likely out), because the founder saw those faces."
    )
    user = f"Startup card: {req.startup}\nTranscript:\n{req.transcript}\nCues shown per investor: {json.dumps(req.cue_counts)}"
    one = {"type": "object", "properties": {"decision": {"type": "string", "enum": ["in", "out"]},
                                            "line": {"type": "string"}},
           "required": ["decision", "line"], "additionalProperties": False}
    schema = {"type": "object", "properties": {inv: one for inv in INVESTORS}, "required": INVESTORS,
              "additionalProperties": False}
    return llm_json(system, user, schema, "verdicts")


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


@app.post("/api/log")
def write_log(ev: LogEvent):
    with log_path(ev.participant).open("a", encoding="utf-8") as f:
        f.write(json.dumps({"server_time": time.time(), **ev.event}, ensure_ascii=False) + "\n")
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
    return {"fake": FAKE, "llm": LLM_MODEL, "stt": STT_MODEL, "tts": pick_tts_engine(), "tts_model": TTS_MODEL}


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


@app.on_event("startup")
def _start_warm_up():
    threading.Thread(target=warm_up_voices, daemon=True).start()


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
