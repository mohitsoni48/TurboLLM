# PersonaPlex recorded-turn spike (TurboLLM #369)

This standalone experiment asks whether the pinned moshi.cpp library can process recorded speech twice while keeping the 7B weights resident. It uses the NATF0 preset voice, accepts mono 24 kHz PCM16, and writes decoded PCM16 plus the model's own transcript for each turn. No microphone or sound device is opened.

## Reproduce on Windows x64

1. Extract the Windows x64 archive from [moshi.cpp v0.8.0-beta](https://github.com/Codes4Fun/moshi.cpp/releases/tag/v0.8.0-beta). Keep its DLLs and GGML backends together. Check the archive digest against the release metadata.
2. Check out the three header trees at the revisions below. Use the upstream [model manifest](https://github.com/Codes4Fun/moshi.cpp/blob/f1fabbd14a506076d4d0a9755811598220ee9e13/tools/Codes4Fun_personaplex-7b-v1-q4_k-GGUF.txt) for the weights, config, NATF0 voice embedding, Mimi codec and SentencePiece tokenizer. Preserve the manifest directory layout and verify its checksums. Only the NATF0 voice is needed.
3. From an x64 MSVC developer prompt, build the probe. The build script links the release DLLs to a probe compiled from source. It writes moshi-probe.exe next to the DLLs.

| Header tree | Revision |
|---|---|
| Codes4Fun/moshi.cpp | f1fabbd14a506076d4d0a9755811598220ee9e13 |
| Codes4Fun/ggml | 8cf09e9cd3c227ecb42aefc544c820b6c63a28f3 |
| google/sentencepiece | 17d7580d6407802f85855d2cc9190634e2c95624 |

```bat
python build_windows.py PATH_TO_EXTRACTED_RUNTIME PATH_TO_MOSHI_CPP PATH_TO_GGML PATH_TO_SENTENCEPIECE
ffmpeg -i question.wav -ac 1 -ar 24000 -f s16le question.pcm
PATH_TO_EXTRACTED_RUNTIME\moshi-probe.exe CPU PATH_TO_MODEL_DIRECTORY turns question.pcm question.pcm
ffmpeg -f s16le -ar 24000 -ac 1 -i turns\1.pcm reply.wav
```

The model directory contains personaplex-config.json. The output directory must be new. A run uses four CPU threads and a 512-frame context. Pass short inputs. Each turn starts fresh generator and codec state and receives a four-second silence tail. The fixed tail makes runs comparable and can truncate a long answer.

## Measurement boundaries

- Weights and codec load time includes backend initialization up to tokenizer and codec readiness.
- Time to first decoded frame starts at the turn request and includes preset voice, prompt and generator initialization. The first decoded frame can contain silence. This metric is distinct from time to first audible speech.
- Frame rate divides emitted frames by wall time in the encode/generate/decode loop. Realtime requires 12.5 frames/s.
- The CLI has no transport or user-facing cancellation protocol. Ending its process releases model memory. Its numbered files are diagnostic output, not TurboLLM chat attachments.

## Integration findings

The released personaplex CLI accepts a recorded file, but its ordinary path opens SDL devices and falls back to microphone input after file EOF. Benchmark mode decodes and discards audio. The library API lets a worker supply each frame directly and receive text tokens and decoded samples together.

A production adapter can return a clip and transcript through TurboLLM's existing audio-reply runtime and chat attachment persistence. Library selection must resolve the LM, config, codec, tokenizer, and preset together. An arbitrary GGUF file alone is insufficient.

Before shipping a long-lived worker, verify bounded memory over many turns. In the pinned upstream source, moshi_lm_start allocates generator state and scratch contexts with raw pointers, while unref(moshi_lm_gen_t*) deletes the generator. The PersonaPlex path also bypasses the state machine used by moshi_lm_machine_reset. Neither generator disposal nor that reset call establishes complete reclamation and isolation for independent chat turns. Compare repeated-turn memory on both CPU and GPU and resolve ownership before enabling a catalog install.

## Recorded run

Windows x64, Intel Core i5-12450HX, CPU backend with four threads, Q4_K PersonaPlex 7B, NATF0. A 3.284-second synthesized recording asked “Hello, what is the capital of France?” The same process received the recording twice, with fresh turn state each time and one model load. Hardware enumeration also found CUDA and Vulkan; the timings below are CPU only.

| Measurement | First turn | Second turn |
|---|---:|---:|
| Model and codec load | 23.17 s | Already loaded |
| Turn start to first decoded frame | 31.98 s | 41.51 s |
| Emitted frames | 92 | 92 |
| Frame rate | 1.95 fps | 1.88 fps |
| Saved audio | 7.36 s | 7.36 s |

Both transcripts answered Paris. Both PCM files had 176,640 samples. The second transcript was “Hey, hi, The capital of France is Paris, that's the one, right?” WAV conversion produced a mono 24 kHz PCM16 clip. The measured throughput was about 15% of realtime; the warm second turn still had substantial generator initialization time.

This run used the compiled probe and the upstream release DLLs. It verifies neither a source-only installer nor integration with the TurboLLM Engines screen, switching, chat storage or replay after reload.

A separate run was terminated after its first decoded frame. Windows reported process exit in 0.461 s. No probe remained after termination. This tests a hard stop, which also unloads the weights.

## TurboLLM integration

The experimental moshi.cpp card compiles the pinned worker from source. On Windows x64 install Visual Studio C++ Build Tools with CMake. On Linux x64 install CMake 3.24 or newer and a C++20 toolchain. CUDA requires a compatible toolkit and host compiler. When the CUDA build fails, installation retries with the CPU backend.

PersonaPlex is NVIDIA's model ([nvidia/personaplex-7b-v1](https://huggingface.co/nvidia/personaplex-7b-v1)), released under the [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/) and based on Kyutai's Moshi ([CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/)). The Engines card asks you to accept NVIDIA's licence before it installs moshi.cpp; the GGUF conversion the manifest points at is still under that licence.

Add the model directory from the manifest to the Library. Keep its LM GGUF, personaplex-config.json, NATF0 voice embedding, and the sibling moshi-common directory at their original relative paths. Select PersonaPlex in the Library, load it with moshi.cpp, then record and send a voice message in Chat. The reply is stored as a normal chat audio attachment alongside its transcript.

Each turn uses a separate native process. The supervisor (dist/moshi/server.mjs, run from the app package rather than a copy in the engine folder) preloads a worker with the model and starts the next one as soon as a turn ends, so the model is resident before the next turn while upstream generator allocations are still released between requests. The recording, persona and reply travel over the worker's stdin and stdout, so no turn data is written to disk. Stop terminates the worker, and ejecting the model terminates its supervisor; a worker whose supervisor dies exits on stdin EOF.

The worker gets a short fixed persona (at most 200 bytes), never the chat transcript, and recordings are limited to 30 seconds. The worker reads the voice prompt's length from the NATF0 embedding at start (51 steps for NATF0) and sizes the context ring for it plus the system-prompt silence, the persona, the recording and a reply of at most 20 seconds counted from the end of the recording (context 961 with NATF0). The reply ends after 2 seconds without a text token once the model has spoken, and output produced while the recording is still playing in is dropped.

Windows integration verification used a CPU build after the local CUDA toolkit failed configuration. The Engines card completed installation, a Library model produced a spoken reply in Chrome, and the saved clip played after a reload. Stop cancelled an in-flight reply, eject and switch left zero Moshi processes, and stock llama.cpp generated a text-only reply.

The standalone CUDA probe measured 6.44 s to load the weights and codec on one Kaggle Tesla T4. The first and second turns reached 12.645 and 14.2191 fps, with first decoded frames at 30.92 s and 3.57 s. The integrated worker's per-turn reload latency is separate from that warm probe result.
