# Spike S1b's Python reference (plan P2-11). Not shipped. For each window in <dir>/inputs.json (written by
# `s1-bench.mjs inputs <dir>`), computes Smart Turn v3's input features and probability exactly as Smart Turn's own
# inference.py does (pipecat-ai/smart-turn: truncate_audio_to_last_n_seconds, then transformers'
# WhisperFeatureExtractor(chunk_length=8) with do_normalize, then onnxruntime on the CPU). Writes
# <dir>/reference.json and <dir>/features.f32 (float32, little-endian, one 80 x 800 block per window).
#
# Needs numpy, soundfile, onnxruntime and transformers. Run with -I:  python -I scripts/spikes/s1b-reference.py <dir>
import json
import os
import sys

import numpy as np
import onnxruntime as ort
import soundfile as sf
import transformers
from transformers import WhisperFeatureExtractor

RATE = 16000
SECONDS = 8
MODEL = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".voice-models", "smart-turn-v3.onnx")


def truncate_audio_to_last_n_seconds(audio, n_seconds=SECONDS, sample_rate=RATE):
    """Smart Turn's audio_utils.py: keep the last n seconds, or pad with zeros at the beginning."""
    max_samples = n_seconds * sample_rate
    if len(audio) > max_samples:
        return audio[-max_samples:]
    if len(audio) < max_samples:
        return np.pad(audio, (max_samples - len(audio), 0), mode="constant", constant_values=0)
    return audio


def session():
    options = ort.SessionOptions()
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.inter_op_num_threads = 1
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(MODEL, sess_options=options, providers=["CPUExecutionProvider"])


def main(folder):
    with open(os.path.join(folder, "inputs.json"), encoding="utf-8") as f:
        inputs = json.load(f)
    extractor = WhisperFeatureExtractor(chunk_length=SECONDS)
    model = session()
    blocks, results = [], []
    for window in inputs:
        audio, rate = sf.read(window["file"], dtype="float32")
        assert rate == RATE and audio.ndim == 1, window["file"]
        audio = truncate_audio_to_last_n_seconds(audio[: window["endSample"]])
        features = extractor(audio, sampling_rate=RATE, return_tensors="np", padding="max_length",
                             max_length=SECONDS * RATE, truncation=True, do_normalize=True)
        block = features.input_features.squeeze(0).astype(np.float32)
        probability = model.run(None, {"input_features": block[np.newaxis]})[0][0].item()
        blocks.append(block)
        results.append({"name": window["name"], "probability": probability})
    np.stack(blocks).astype("<f4").tofile(os.path.join(folder, "features.f32"))
    summary = {"transformers": transformers.__version__, "onnxruntime": ort.__version__, "results": results}
    with open(os.path.join(folder, "reference.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)
    print(f"wrote {len(results)} reference windows to {folder}")


if __name__ == "__main__":
    main(sys.argv[1])
