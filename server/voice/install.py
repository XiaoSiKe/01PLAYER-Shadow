"""Run with Python 3.11+ on a host with the pinned wheels available."""
import argparse
import os
import subprocess
import tarfile
import tempfile
import venv
from pathlib import Path
from models import HOME, ARCHIVES, digest, model_name, verify_model


def install(ms):
    name = model_name(ms)
    directory = HOME / name
    if directory.exists():
        verify_model(directory, ms)
        return
    with tempfile.TemporaryDirectory(dir=HOME) as temp:
        temp = Path(temp)
        archive = temp / "archive.tar.bz2"
        url = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{name}.tar.bz2"
        subprocess.run(["curl", "-fL", "--retry", "2", "-o", archive, url], check=True)
        if digest(archive) != ARCHIVES[ms]:
            raise ValueError("Model archive checksum mismatch")
        with tarfile.open(archive) as src:
            # Only unpack regular files below the pinned model directory.
            for entry in src:
                path = Path(entry.name)
                if entry.isfile() and path.parts[0] == name and ".." not in path.parts:
                    src.extract(entry, temp, filter="data")
        verify_model(temp / name, ms)
        os.rename(temp / name, directory)


def save_notices():
    sources = [
        ("X-ASR-model-card.md", "https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/"
         "689ff18c584d29910da37b6fe904db0c1489c9d1/README.md",
         "7acc6f439d3e39e46de4298ccf8a8f6a483fdc5f9f5d08e61422b63760ec37b1"),
        ("sherpa-onnx-LICENSE", "https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/"
         "38016c6e0622e90bf417c35e8b47e0eb805af417/LICENSE",
         "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"),
    ]
    for name, url, expected in sources:
        path = HOME / name
        if path.exists() and digest(path) == expected:
            continue
        with tempfile.TemporaryDirectory(dir=HOME) as temp:
            target = Path(temp) / name
            subprocess.run(["curl", "-fsSL", "--retry", "2", "-o", target, url], check=True)
            if digest(target) != expected:
                raise ValueError(f"Notice checksum mismatch: {name}")
            os.replace(target, path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--compare", action="store_true", help="also install the 160 ms model")
    args = parser.parse_args()
    HOME.mkdir(parents=True, exist_ok=True)
    environment = HOME / "venv"
    python = environment / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if not python.exists():
        venv.EnvBuilder(with_pip=True, symlinks=os.name != "nt").create(environment)
    subprocess.run([python, "-m", "pip", "install", "--only-binary=:all:", "numpy==2.4.6",
                    "sherpa-onnx==2.0.3", "sherpa-onnx-core==2.0.3"], check=True)
    save_notices()
    for ms in (["480", "160"] if args.compare else ["480"]):
        install(ms)
        print(f"Verified {model_name(ms)}", flush=True)
