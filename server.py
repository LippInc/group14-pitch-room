"""
The Pitch Room - backend server (Group 14, Embodied Conversational Agents).

Holds the OpenAI key, calls the three course models and writes the event log.
Run:   python server.py      then open http://localhost:8000 in Chrome.

Fake mode (no key, no cost): set PITCHROOM_FAKE=1 in .env. Speech-to-text then
returns placeholder text, cues are random and the browser's own voice is used.
"""
import hashlib
import json
import os
import random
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


@app.post("/api/question")
def question(req: QuestionReq):
    if FAKE:
        q = {"cautious": "What happens if a bigger company copies your idea next year?",
             "numbers": "How much does it cost you to get one paying customer?",
             "vision": "Who exactly has this problem, and how often do they have it?"}[req.investor]
        return {"question": q}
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
        reply = "Okay, thank you, that is clear."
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
        return {inv: {"decision": random.choice(["in", "out"]),
                      "line": "I liked parts of it, but I need to think about the numbers."} for inv in INVESTORS}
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
VOICES = {"cautious": ("ash", "Speak calmly and a little slowly, like a careful older investor."),
          "numbers": ("coral", "Speak briskly and confidently, like a sharp finance person."),
          "vision": ("verse", "Speak warmly and with curiosity, like an enthusiastic young investor."),
          "narrator": ("alloy", "Speak like a student founder giving a pitch, natural and clear.")}


class TTSReq(BaseModel):
    text: str
    speaker: str = "narrator"


@app.post("/api/tts")
def tts(req: TTSReq):
    if FAKE:
        return Response(status_code=204)  # browser falls back to its own voice
    voice, instructions = VOICES.get(req.speaker, VOICES["narrator"])
    key = hashlib.sha1(f"{TTS_MODEL}|{voice}|{instructions}|{req.text}".encode()).hexdigest()
    path = TTS_CACHE / f"{key}.mp3"  # cache: phase 1 clips are only generated once
    if not path.exists():
        r = client.audio.speech.create(model=TTS_MODEL, voice=voice, input=req.text,
                                       instructions=instructions, response_format="mp3")
        path.write_bytes(r.content)
    return FileResponse(path, media_type="audio/mpeg")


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


@app.get("/api/status")
def status():
    return {"fake": FAKE, "llm": LLM_MODEL, "stt": STT_MODEL, "tts": TTS_MODEL}


app.mount("/", StaticFiles(directory=ROOT / "static", html=True), name="static")

if __name__ == "__main__":
    import uvicorn
    print(f"\n  The Pitch Room  ->  http://localhost:8000   ({'FAKE mode' if FAKE else 'OpenAI mode'})\n")
    uvicorn.run(app, host="127.0.0.1", port=8000)
