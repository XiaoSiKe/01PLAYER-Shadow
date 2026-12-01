"""Pinned upstream X-ASR archives; production verifies individual derived files."""
import hashlib
import os
from pathlib import Path

HOME = Path(os.environ.get("PLAYER_ASR_HOME", Path.home() / ".cache/01player-shadow/asr"))
ARCHIVES = {
    "480": "fa5f63d618e5a01526e275a358bb7772e403f84808a4769fba52cffd8160bf74",
    "160": "8a6fca056e1a342546edd78be4d50274e2c01898e7b8ae8fc336f6410319c399",
}
ENCODERS = {
    "480": "908596dcc137a73b95be908ca55e88caa1b3dbbe8027c171615f4b0609c5eb1e",
    "160": "68633dced8b8891be5b9309496cd939bbeba9188f1c1774957196f11a491aa25",
}
COMMON = {
    "decoder.onnx": "a1cbc9eac2d5e3fb6617a218c67ad6daaa7f4e0fd225f08b2c22ab0413c8c257",
    "joiner.int8.onnx": "aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3",
    "tokens.txt": "b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c",
}


def model_name(ms):
    return f"sherpa-onnx-x-asr-{ms}ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05"


def digest(path):
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest()


def verify_model(directory, ms):
    for name, expected in {**COMMON, "encoder.int8.onnx": ENCODERS[ms]}.items():
        if digest(directory / name) != expected:
            raise ValueError(f"Model checksum mismatch: {name}")
