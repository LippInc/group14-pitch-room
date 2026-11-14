"""
Downloads the free Kokoro voice model (about 120 MB) into models/.
Run once:   pip install -r requirements-voice.txt
            python setup_voices.py
Then restart server.py. Without an OpenAI key the investors now speak with Kokoro voices.
"""
import urllib.request
from pathlib import Path

BASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
FILES = {"kokoro-v1.0.int8.onnx": 92_361_271, "voices-v1.0.bin": 28_214_398}
DIR = Path(__file__).parent / "models"
DIR.mkdir(exist_ok=True)

for name, size in FILES.items():
    target = DIR / name
    if target.exists() and target.stat().st_size == size:
        print(f"{name}: already there")
        continue
    print(f"{name}: downloading {size / 1e6:.0f} MB ...")
    tmp = target.with_suffix(".part")
    urllib.request.urlretrieve(BASE + name, tmp)
    if tmp.stat().st_size != size:
        raise SystemExit(f"{name}: download incomplete ({tmp.stat().st_size} of {size} bytes). Run this again.")
    tmp.replace(target)
    print(f"{name}: done")

try:
    import kokoro_onnx  # noqa: F401
    print("\nAll set. Restart server.py and the investors use the Kokoro voices.")
except ImportError:
    print("\nModel files are in place, but the package is missing: pip install -r requirements-voice.txt")
