"""Replay the same Mandarin utterances before and after adding seeded noise.

Run with the ASR venv's Python (NumPy), Node from .nvmrc, built Shadow and both
X-ASR models. macOS say/afconvert generate four reproducible test commands.
The two human recordings are from the FLEURS files used by voice-benchmark.mjs.
"""

import argparse
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import platform
import struct
import subprocess
import tempfile
import unicodedata
import wave

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
FLEURS = Path(os.environ.get("PLAYER_ASR_HOME", Path.home() / ".cache/01player-shadow/asr")) / "fleurs/dev"
# The FLEURS offsets come from the project's prior independent speech annotations.
SAMPLES = [
    ("plan", "看看我明天的课表，找段时间画动线图，帮我拟一条明天到期的待办。", {"date": ["明天"], "taskWord": ["待办"]}, None),
    ("negative", "明天也许去跑步，先别给我建待办。", {"date": ["明天"], "negation": ["先别"], "taskWord": ["待办"]}, None),
    ("legitimate", "明天请同学代办一张学生证。", {"date": ["明天"], "taskWord": ["代办"]}, None),
    ("date", "帮我新建一条周四到期的待办，不要安排在周三。", {"date": ["周四", "周三"], "negation": ["不要"], "taskWord": ["待办"]}, None),
    ("8462371175358088591", "按照原计划，它将在周二被砍倒，但在法庭紧急裁决后幸免遇难。", {"date": ["周二"]}, (1470, "b320f3d558317f92df286d6cd9a76840a408034451b6cca1af735a4cda896acf")),
    ("14938177512279672265", "当地政府警告核电站附近的居民，要待在室内，关掉空调，不要喝自来水。", {"negation": ["不要"]}, (1278, "10b176a4f7c952b187468172fc2dd825de3268da11d943a780abe2baaaf9854c")),
]


def wav_signal(path):
    data = path.read_bytes()
    assert data[:4] == b"RIFF" and data[8:12] == b"WAVE"
    pos = 12
    while pos + 8 <= len(data):
        name, size = struct.unpack_from("<4sI", data, pos)
        chunk = data[pos+8:pos+8+size]
        if name == b"fmt ":
            fmt, chans, hz, _, _, bits = struct.unpack_from("<HHIIHH", chunk)
            assert chans == 1 and hz == 16000
        if name == b"data":
            if fmt == 3:
                assert bits == 32
                return np.frombuffer(chunk, dtype="<f4").astype("float64")
            assert fmt == 1 and bits == 16
            return np.frombuffer(chunk, dtype="<i2").astype("float64") / 32768
        pos += 8 + size + (size % 2)
    raise ValueError("Missing WAVE data")


def make_pair(work, index, name, text, human):
    if human:
        source = FLEURS / (name + ".wav")
        assert sha256(source.read_bytes()).hexdigest() == human[1]
    else:
        aiff, source = work / (name+".aiff"), work / (name+".wav")
        subprocess.run(["say", "-v", "Tingting", "-r", "185", "-o", aiff, text], check=True)
        subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, source], check=True)
    signal = wav_signal(source)
    signal = signal * (0.8 / np.max(np.abs(signal)))
    # Set SNR against the clean signal over 20ms frames whose RMS exceeds -40 dBFS.
    frames = signal[:len(signal)//320*320].reshape(-1,320)
    active = np.mean(frames**2, axis=1) > 1e-4
    rms = np.sqrt(np.mean(frames[active]**2))
    onset = human[0] if human else int(np.flatnonzero(active)[0]) * 20
    white = np.random.default_rng(20261130 + index).normal(size=len(signal))
    noise = np.convolve(white, np.full(9, 1/9), mode="same")
    noise *= rms / (10 * np.sqrt(np.mean(noise**2)))
    pair = []
    for condition, audio in [("original", signal), ("addedNoise20dB", signal + noise)]:
        assert np.max(np.abs(audio)) < 1
        path = work / (name+"-"+condition+".wav")
        with wave.open(str(path), "wb") as f:
            f.setparams((1,2,16000,0,"NONE",""))
            f.writeframes(np.round(audio*32767).astype("<i2").tobytes())
        pair.append((condition, path, sha256(path.read_bytes()).hexdigest()))
    return pair, onset


def norm(s):
    return "".join(c for c in unicodedata.normalize("NFKC", s).lower() if c.isalnum())


def errors(reference, actual):
    row = list(range(len(actual)+1))
    for i, a in enumerate(reference):
        nxt = [i+1]
        for j, b in enumerate(actual):
            nxt.append(min(nxt[-1]+1, row[j+1]+1, row[j]+(a!=b)))
        row = nxt
    return row[-1]


def field_hits(sample, text, fields):
    hits = {group: [word in text for word in words] for group, words in fields.items()}
    if sample == "date":
        # The forbidden day and the due day have distinct roles in the same utterance.
        hits["date"] = ["周四到期" in text, "安排在周三" in text]
    return hits


def summarize(rows):
    counts = {}
    for row in rows:
        for group, matches in row["fieldMatches"].items():
            hit, total = counts.get(group, (0, 0))
            counts[group] = [hit + sum(matches), total + len(matches)]

    def p95(key):
        values = sorted(r[key] for r in rows)
        return values[math.ceil(len(values) * .95) - 1]

    return {
        "recordings": len(rows),
        "referenceChars": sum(r["chars"] for r in rows),
        "asrCharErrors": sum(r["charErrors"] for r in rows),
        "errorsAfterChoosingOfferedWord": sum(errors(norm(r["reference"]), norm(r.get("corrected", r["transcript"]))) for r in rows),
        "fieldMatches": counts,
        "lastTwoCharactersCorrect": sum(r["exactTail"] for r in rows),
        "suggestionsOffered": sum(bool(r["correction"]) for r in rows),
        "firstSubtitleP95FromSpeechMs": p95("fromSpeechMs"),
        "finishP95Ms": p95("finalMs"),
        "maxLoopbackProbeP95Ms": max(r["loopbackHttpP95Ms"] for r in rows),
    }


def finish_report(report):
    report["conditions"] = []
    for condition in ["original", "addedNoise20dB"]:
        for ms in ["480", "160"]:
            rows = [r for r in report["samples"] if r["condition"] == condition and r["ms"] == ms]
            if rows:
                report["conditions"].append({"condition": condition, "ms": ms, **summarize(rows)})
    return report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("results", type=Path)
    parser.add_argument("--sample", action="append", choices=[s[0] for s in SAMPLES], help="only rerun a named reference (repeatable)")
    args = parser.parse_args()
    report = {
        "method": (
            "One unmeasured warm-up then one measured homepage replay per file and model. "
            "Original and +20dB-SNR seeded low-pass noise use identical speech. TTS offsets use "
            "clean 20ms RMS threshold -40dBFS; human offsets are prior Silero VAD annotations."
        ),
        "os": platform.platform(),
        "macOS": platform.mac_ver()[0],
        "node": subprocess.check_output(["node", "-v"], text=True).strip(),
        "samples": [],
    }
    with tempfile.TemporaryDirectory() as tmp:
        for idx, (name, ref, fields, human) in enumerate(SAMPLES):
            if args.sample and name not in args.sample:
                continue
            pair, onset = make_pair(Path(tmp), idx, name, ref, human)
            for n, (condition, wav, digest) in enumerate(pair):
                order = ("480", "160") if (idx + n) % 2 == 0 else ("160", "480")
                for ms in order:
                    cmd = ["node", "scripts/voice-browser-latency.mjs", str(wav), "1"]
                    output = subprocess.check_output(
                        cmd, cwd=ROOT, text=True,
                        env={**os.environ, "PLAYER_ASR_CHUNK_MS": ms, "PLAYER_ASR_TEST_CORRECTION": "1"},
                    )
                    warm, actual, summary = [json.loads(line) for line in output.splitlines()]
                    assert warm["trial"] == "warmup" and actual["trial"] == 1 and actual["transcript"]
                    text = norm(actual["transcript"])
                    entry = {
                        "sample": name,
                        "source": "FLEURS" if human else "macOS Tingting TTS",
                        "condition": condition,
                        "wavSHA256": digest,
                        "ms": ms,
                        "reference": ref,
                        "onsetMs": onset,
                        "fromSpeechMs": actual["firstFromPlayMs"] - onset,
                        "fieldMatches": field_hits(name, text, fields),
                        "words": fields,
                        "exactTail": text.endswith(norm(ref)[-2:]),
                        "charErrors": errors(norm(ref), text),
                        "chars": len(norm(ref)),
                        "browser": summary["browser"],
                        "loopbackHttpP95Ms": summary["loopbackHttpP95Ms"],
                        **actual,
                    }
                    report["samples"].append(entry)
                    print(name,condition,ms,entry["charErrors"],actual["transcript"], flush=True)
                    args.results.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    args.results.write_text(json.dumps(finish_report(report), ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
