"""One preloaded CPU recognizer, isolated OnlineStream state per recording."""
import base64
import json
import os
import sys

import numpy as np
import sherpa_onnx
from models import HOME, model_name, verify_model


def load_recognizer(ms):
    folder = HOME / model_name(ms)
    verify_model(folder, ms)
    if sherpa_onnx.__version__ != "2.0.3":
        raise RuntimeError("Unexpected sherpa-onnx version")
    return sherpa_onnx.OnlineRecognizer.from_transducer(
        tokens=str(folder / "tokens.txt"), encoder=str(folder / "encoder.int8.onnx"),
        decoder=str(folder / "decoder.onnx"), joiner=str(folder / "joiner.int8.onnx"),
        num_threads=2, provider="cpu", enable_endpoint_detection=True,
    )


class Recording:
    def __init__(self, recognizer):
        self.recognizer = recognizer
        self.stream = recognizer.create_stream()
        self.segment = self.revision = 0
        self.partial = ""

    def accept(self, samples, finishing):
        self.stream.accept_waveform(16000, samples)
        if finishing:
            self.stream.input_finished()
        events = []
        while self.recognizer.is_ready(self.stream):
            self.recognizer.decode_stream(self.stream)
            if self.recognizer.is_endpoint(self.stream):
                self.emit(events, True)
                self.recognizer.reset(self.stream)
        self.emit(events, finishing)
        return events

    def emit(self, events, final):
        text = self.recognizer.get_result(self.stream)
        if (final and (text or self.partial)) or text != self.partial:
            self.revision += 1
            events.append(dict(segment=self.segment, revision=self.revision, text=text, final=final))
        self.partial = text
        if final:
            self.segment += 1
            self.revision = 0
            self.partial = ""


def main():
    ms = os.environ.get("PLAYER_ASR_CHUNK_MS", "480")
    engine = load_recognizer(ms)
    recordings = {}
    for line in sys.stdin:
        msg = json.loads(line)
        sid, action = msg["sessionId"], msg["action"]
        events = []
        try:
            if action == "warmup":
                # Run one real decode to prepare any lazy ONNX kernels.
                Recording(engine).accept(np.zeros(16000, dtype="float32"), True)
            elif action == "start":
                recordings[sid] = Recording(engine)
            elif action == "chunk":
                samples = np.frombuffer(base64.b64decode(msg["pcm"]), dtype="<i2").astype("float32") / 32768
                events = recordings[sid].accept(samples, False)
            elif action == "finish":
                events = recordings.pop(sid).accept(np.zeros(16000, dtype="float32"), True)
            elif action == "cancel":
                recordings.pop(sid, None)
            print(json.dumps(dict(key=msg["key"], events=events), ensure_ascii=False), flush=True)
        except Exception:
            recordings.pop(sid, None)
            print(json.dumps(dict(key=msg["key"], error=True)), flush=True)


if __name__ == "__main__":
    main()
