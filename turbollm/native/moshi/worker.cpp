#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <future>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#else
#include <unistd.h>
#endif

#include "common_ggml.h"
#include <gguf.h>
#include <moshi/moshi.h>

namespace fs = std::filesystem;

// Turn limits. server.mjs enforces the same numbers before a request reaches the worker; they are checked again here
// because the KV cache is a ring of `context` steps, and anything past it overwrites the voice prompt and persona.
// Mimi runs at 12.5 frames per second, one model step per frame and one per persona token.
constexpr int kPersonaBytes = 200;      // one step per token; a token is at least one byte
constexpr int kRecordingFrames = 375;   // 30 s
constexpr int kReplyFrames = 250;       // 20 s, counted from the end of the recording
constexpr int kSilenceFrames = 25;      // 2 s without a text token after the model has spoken ends the reply
constexpr int kSlack = 55;              // codec and acoustic delay steps
// The system prompts moshi_lmgen_step_system_prompts runs before a turn, beside the voice prompt itself: 6 silence steps,
// the persona wrapped as "<system> " + persona + " <system>" (at most one token per byte), and 6 more silence steps.
constexpr int kSystemSilenceSteps = 2 * 6;
constexpr int kPersonaWrapBytes = sizeof("<system> ") - 1 + sizeof(" <system>") - 1;
constexpr int kPromptSteps = kSystemSilenceSteps + kPersonaWrapBytes + kPersonaBytes;

/** The voice prompt's step count: moshi_lmgen_step_voice_prompt runs one step per row of voice.embeddings (its ne[3]).
 *  Read from the voice file's GGUF header before the model is loaded, so the KV ring is sized from the real voice. */
static int voicePromptSteps(const fs::path& voice) {
    ggml_context* meta = nullptr;
    gguf_init_params params{};
    params.no_alloc = true;
    params.ctx = &meta;
    gguf_context* file = gguf_init_from_file(voice.string().c_str(), params);
    if (!file) throw std::runtime_error("cannot read voice prompt: " + voice.string());
    ggml_tensor* embeddings = ggml_get_tensor(meta, "voice.embeddings");
    if (!embeddings) embeddings = ggml_get_tensor(meta, "embeddings");
    const int steps = embeddings ? int(embeddings->ne[3]) : 0;
    gguf_free(file);
    ggml_free(meta);
    if (steps <= 0) throw std::runtime_error("voice prompt has no embeddings: " + voice.string());
    return steps;
}

struct Turn {
    std::string persona;
    std::vector<int16_t> pcm;
    int limit = kReplyFrames;
};

// Protocol over the worker's pipes; nothing is written to disk. The protocol has stdout to itself: at start the worker keeps
// a private copy of stdout for it and points file descriptor 1 at stderr, so anything moshi.cpp, ggml or a library prints
// goes to the engine log and can never land inside a reply.
//   worker -> stdout  "MOSHI_READY\n" once the model is loaded
//   server -> stdin   "reply <personaBytes> <pcmBytes> <maxFrames>\n" <persona bytes> <pcm bytes>
//   worker -> stdout  "MOSHI_REPLY <pcmBytes> <textBytes>\n" <pcm bytes> <text bytes>, then exits 0
// PCM is mono 24 kHz signed 16-bit little-endian. EOF on stdin at any point (cancel, or the supervisor died) exits.
int main(int argc, char** argv) try {
    std::fflush(stdout);
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    const int protocolFd = _dup(_fileno(stdout));
    _dup2(_fileno(stderr), _fileno(stdout));
    _setmode(protocolFd, _O_BINARY);
    FILE* protocol = protocolFd < 0 ? nullptr : _fdopen(protocolFd, "wb");
#else
    const int protocolFd = dup(STDOUT_FILENO);
    dup2(STDERR_FILENO, STDOUT_FILENO);
    FILE* protocol = protocolFd < 0 ? nullptr : fdopen(protocolFd, "wb");
#endif
    if (!protocol) throw std::runtime_error("cannot keep a protocol stdout");
    if (argc != 3) throw std::runtime_error("expected device and model file");
    const fs::path model = argv[2], dir = model.parent_path();
    std::promise<Turn> pending;
    auto command = pending.get_future();
    // Keep watching the supervisor pipe during model loading as well as during a turn.
    std::thread([pending = std::move(pending)]() mutable {
        std::string line;
        if (!std::getline(std::cin, line)) std::_Exit(0);
        std::istringstream header(line);
        std::string verb;
        size_t personaBytes = 0, pcmBytes = 0;
        Turn turn;
        header >> verb >> personaBytes >> pcmBytes >> turn.limit;
        if (verb != "reply" || header.fail() || personaBytes > size_t(kPersonaBytes) || !pcmBytes || pcmBytes % 2 ||
            pcmBytes > size_t(kRecordingFrames) * 1920 * 2) {
            std::cerr << "invalid turn header\n";
            std::_Exit(1);
        }
        turn.limit = std::clamp(turn.limit, 1, kReplyFrames);
        turn.persona.resize(personaBytes);
        turn.pcm.resize(pcmBytes / 2);
        if (!std::cin.read(turn.persona.data(), std::streamsize(personaBytes)) ||
            !std::cin.read(reinterpret_cast<char*>(turn.pcm.data()), std::streamsize(pcmBytes)))
            std::_Exit(0);
        pending.set_value(std::move(turn));
        while (std::getline(std::cin, line)) {}
        std::_Exit(0);
    }).detach();
    common_ggml_t backend{};
    const int cpuThreads = int(std::max(1u, std::thread::hardware_concurrency() / 2));
    init_ggml(backend, argv[1], std::string(argv[1]) == "CPU" ? cpuThreads : 0);
    moshi_config_t config{};
    if (moshi_get_config(&config, (dir / "personaplex-config.json").string().c_str()))
        throw std::runtime_error("cannot read PersonaPlex config");
    if (config.model_type != "personaplex" || !fs::equivalent(model, dir / config.moshi_name))
        throw std::runtime_error("select the PersonaPlex language-model GGUF named in personaplex-config.json");
    for (const auto& path : {dir / config.mimi_name, dir / config.tokenizer_name, dir / "voices/NATF0.gguf"})
        if (!fs::is_regular_file(path)) throw std::runtime_error("missing PersonaPlex companion: " + path.string());
    const int voiceSteps = voicePromptSteps(dir / "voices/NATF0.gguf");
    config.context = voiceSteps + kPromptSteps + kRecordingFrames + kReplyFrames + kSlack;
    std::cerr << "voice_prompt_steps=" << voiceSteps << " context=" << config.context << '\n';
    unref_ptr<moshi_context_t> ctx = moshi_alloc(backend.backend, backend.backend_cpu);
    unref_ptr<moshi_lm_t> lm = moshi_lm_from_files(ctx, &config, model.string().c_str());
    if (!lm || moshi_lm_load(lm)) throw std::runtime_error("model load failed");
    const int books = 8;
    unref_ptr<mimi_codec_t> codec = mimi_alloc(ctx, (dir / config.mimi_name).string().c_str(), books);
    unref_ptr<tokenizer_t> tokenizer = tokenizer_alloc((dir / config.tokenizer_name).string().c_str(), config.cross_attention);
    if (!codec || !tokenizer) throw std::runtime_error("missing codec or tokenizer");
    const int samples = mimi_frame_size(codec);
    std::fputs("MOSHI_READY\n", protocol);
    std::fflush(protocol);
    Turn turn = command.get();
    using Clock = std::chrono::steady_clock;
    const auto requested = Clock::now();
    unref_ptr<moshi_lm_gen_t> gen = moshi_lm_generator(lm);
    unref_ptr<mimi_encode_context_t> encoder = mimi_encode_alloc_context(codec);
    unref_ptr<mimi_decode_context_t> decoder = mimi_decode_alloc_context(codec);
    if (moshi_lm_personaplex_load_voice(ctx, gen, (dir / "voices/NATF0.gguf").string().c_str()))
        throw std::runtime_error("cannot load preset NATF0");
    moshi_lm_personaplex_system_prompt(ctx, gen, tokenizer, turn.persona.c_str());
    moshi_lm_start(ctx, gen, 0.8f, 0.7f);
    std::vector<int16_t> raw(samples), codes(books), reply;
    std::vector<float> audio(samples);
    std::string text;
    size_t read = 0;
    int replyFrames = 0, quiet = 0, token = 0;
    bool spoke = false;
    // Every step uses one KV slot, so the step count, not only the reply length, must stay inside the budget.
    const int maxSteps = int((turn.pcm.size() + samples - 1) / samples) + turn.limit + kSlack;
    const auto streaming = Clock::now();
    for (int step = 0; step < maxSteps && replyFrames < turn.limit; ++step) {
        const bool listening = read < turn.pcm.size();
        std::fill(raw.begin(), raw.end(), 0);
        const size_t n = std::min<size_t>(size_t(samples), turn.pcm.size() - std::min(read, turn.pcm.size()));
        std::copy_n(turn.pcm.begin() + std::ptrdiff_t(read), n, raw.begin());
        read += n;
        for (int j = 0; j < samples; ++j) audio[j] = raw[j] / 32768.f;
        mimi_encode_send(encoder, audio.data());
        mimi_encode_receive(encoder, codes.data());
        moshi_lm_send2(gen, codes);
        if (!moshi_lm_receive(gen, token, codes)) continue;
        mimi_decode_send(decoder, codes.data());
        mimi_decode_receive(decoder, audio.data());
        // Output produced while the user is still speaking is not part of the answer.
        if (listening) continue;
        if (++replyFrames == 1)
            std::cerr << "first_decoded_frame_s=" << std::chrono::duration<double>(Clock::now() - requested).count() << '\n';
        for (int j = 0; j < samples; ++j)
            reply.push_back(static_cast<int16_t>(std::clamp(audio[j], -1.f, 1.f) * 32767.f));
        if (token != 0 && token != 3) {
            std::string piece = tokenizer_id_to_piece(tokenizer, token);
            if (piece.starts_with("\xE2\x96\x81")) piece.replace(0, 3, " ");
            text += piece;
            spoke = true;
            quiet = 0;
        } else if (spoke && ++quiet >= kSilenceFrames) {
            break;
        }
    }
    if (!replyFrames) throw std::runtime_error("no decoded frames");
    std::cerr << "frames=" << replyFrames << " fps="
              << replyFrames / std::chrono::duration<double>(Clock::now() - streaming).count() << '\n';
    std::fprintf(protocol, "MOSHI_REPLY %zu %zu\n", reply.size() * 2, text.size());
    std::fwrite(reply.data(), 2, reply.size(), protocol);
    std::fwrite(text.data(), 1, text.size(), protocol);
    std::fflush(protocol);
    // The stdin reader is still blocked, so bypass static stream teardown on Linux.
    std::_Exit(0);
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    std::_Exit(1);
}
