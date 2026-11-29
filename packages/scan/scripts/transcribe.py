# /// script
# requires-python = ">=3.10,<3.15"
# dependencies = ["onnx-asr[cpu,hub]", "numpy"]
# ///
"""Transcription d'un fichier audio par Parakeet TDT 0.6B v3 (NVIDIA, multilingue, CC-BY 4.0),
sur le processeur et hors ligne une fois le modèle téléchargé : le son des pages auditées ne
part chez aucun service.

    uv run packages/scan/scripts/transcribe.py <audio.wav> [--threads 4]

Entrée : WAV mono 16 kHz (auditr le prépare avec ffmpeg). Sortie (stdout, JSON) :
    {"model": "...", "duration": s, "segments": [{"start": s, "end": s, "text": "..."}]}

Le son est découpé sur les silences par Silero VAD ; chaque segment est transcrit d'un bloc.
Modèle : AUDITR_ASR_MODEL_DIR, sinon une copie déjà présente (~/.cache/pi-voice/models/…),
sinon téléchargé dans ~/.cache/auditr/models/.
"""
import argparse
import json
import os
import sys
import wave
from pathlib import Path

import numpy as np

MODEL = "nemo-parakeet-tdt-0.6b-v3"
REPO = "istupakov/parakeet-tdt-0.6b-v3-onnx"
FILES = ["config.json", "vocab.txt", "nemo128.onnx", "encoder-model.onnx", "encoder-model.onnx.data", "decoder_joint-model.onnx"]
RATE = 16000


def model_dir() -> Path:
    env = os.environ.get("AUDITR_ASR_MODEL_DIR")
    if env:
        return Path(env)
    for d in (Path.home() / ".cache" / "auditr" / "models" / "parakeet-tdt-0.6b-v3-onnx",
              Path.home() / ".cache" / "pi-voice" / "models" / "parakeet-tdt-0.6b-v3-onnx"):
        if all((d / f).exists() for f in FILES):
            return d
    d = Path.home() / ".cache" / "auditr" / "models" / "parakeet-tdt-0.6b-v3-onnx"
    from huggingface_hub import snapshot_download
    # Copie locale : le cache Hugging Face, fait de liens symboliques, est refusé par onnxruntime.
    snapshot_download(REPO, local_dir=d, allow_patterns=FILES)
    return d


def read_wav(path: str) -> np.ndarray:
    with wave.open(path, "rb") as w:
        if w.getframerate() != RATE or w.getnchannels() != 1 or w.getsampwidth() != 2:
            raise SystemExit("WAV mono 16 kHz 16 bits attendu")
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("audio")
    p.add_argument("--threads", type=int, default=4)
    a = p.parse_args()

    import onnx_asr
    import onnxruntime as ort

    so = ort.SessionOptions()
    so.intra_op_num_threads = a.threads
    asr = onnx_asr.load_model(MODEL, model_dir(), sess_options=so)
    vad = onnx_asr.load_vad("silero")
    audio = read_wav(a.audio)
    segments = []
    for seg in asr.with_vad(vad).recognize(audio, sample_rate=RATE):
        text = seg.text.strip()
        if text:
            segments.append({"start": round(seg.start, 2), "end": round(seg.end, 2), "text": text})
    json.dump({"model": f"{MODEL} (onnx-asr, Silero VAD)", "duration": round(len(audio) / RATE, 2), "segments": segments},
              sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
