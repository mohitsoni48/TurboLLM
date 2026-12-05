#include <algorithm>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

#include "common_ggml.h"
#include <moshi/moshi.h>

namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;
double seconds(Clock::time_point start) {
    return std::chrono::duration<double>(Clock::now() - start).count();
}

// Inputs are mono 24 kHz signed 16-bit little-endian PCM. The fixed four-second
// tail bounds this experiment; it is not production end-of-turn detection.
int main(int argc, char** argv) try {
    if (argc < 5) {
        std::cerr << "usage: moshi-probe DEVICE MODEL_DIRECTORY NEW_OUTPUT_DIRECTORY INPUT.pcm [INPUT.pcm ...]\n";
        return 2;
    }
    const fs::path dir = argv[2], output = argv[3];
    if (!fs::create_directory(output)) throw std::runtime_error("output directory already exists");
    const auto started = Clock::now();
    common_ggml_t backend{};
    init_ggml(backend, argv[1], std::string(argv[1]) == "CPU" ? 4 : 0);
    moshi_config_t config{};
    if (moshi_get_config(&config, (dir / "personaplex-config.json").string().c_str()))
        throw std::runtime_error("cannot read PersonaPlex config");
    config.context = 512;
    unref_ptr<moshi_context_t> ctx = moshi_alloc(backend.backend, backend.backend_cpu);
    unref_ptr<moshi_lm_t> lm = moshi_lm_from_files(ctx, &config, (dir / config.moshi_name).string().c_str());
    if (!lm || moshi_lm_load(lm)) throw std::runtime_error("model load failed");
    const int books = 8;
    unref_ptr<mimi_codec_t> codec = mimi_alloc(ctx, (dir / config.mimi_name).string().c_str(), books);
    unref_ptr<tokenizer_t> tokenizer = tokenizer_alloc((dir / config.tokenizer_name).string().c_str(), config.cross_attention);
    if (!codec || !tokenizer) throw std::runtime_error("missing codec or tokenizer");
    const int samples = mimi_frame_size(codec);
    std::cout << "weights_and_codec_s=" << seconds(started) << std::endl;
    for (int i = 4; i < argc; ++i) {
        const auto turn = Clock::now();
        std::ifstream input(argv[i], std::ios::binary);
        if (!input || fs::file_size(argv[i]) == 0 || fs::file_size(argv[i]) % 2)
            throw std::runtime_error("expected nonempty 16-bit PCM");
        const auto prefix = output / std::to_string(i - 3);
        std::ofstream pcm(prefix.string() + ".pcm", std::ios::binary), transcript(prefix.string() + ".txt");
        pcm.exceptions(std::ios::badbit | std::ios::failbit);
        transcript.exceptions(std::ios::badbit | std::ios::failbit);
        unref_ptr<moshi_lm_gen_t> gen = moshi_lm_generator(lm);
        unref_ptr<mimi_encode_context_t> encoder = mimi_encode_alloc_context(codec);
        unref_ptr<mimi_decode_context_t> decoder = mimi_decode_alloc_context(codec);
        if (moshi_lm_personaplex_load_voice(ctx, gen, (dir / "voices/NATF0.gguf").string().c_str()))
            throw std::runtime_error("cannot load preset NATF0");
        moshi_lm_personaplex_system_prompt(ctx, gen, tokenizer, "You are a helpful assistant. Answer the question briefly.");
        moshi_lm_start(ctx, gen, 0.8f, 0.7f);
        std::vector<int16_t> raw(samples), codes(books);
        std::vector<float> audio(samples);
        int tail = 50, frames = 0, token = 0;
        const auto stream = Clock::now();
        while (tail > 0) {
            std::fill(raw.begin(), raw.end(), 0);
            input.read(reinterpret_cast<char*>(raw.data()), samples * sizeof(int16_t));
            if (input.bad()) throw std::runtime_error("input read failed");
            if (!input.gcount()) --tail;
            for (int j = 0; j < samples; ++j) audio[j] = raw[j] / 32768.f;
            mimi_encode_send(encoder, audio.data());
            mimi_encode_receive(encoder, codes.data());
            moshi_lm_send2(gen, codes);
            if (!moshi_lm_receive(gen, token, codes)) continue;
            mimi_decode_send(decoder, codes.data());
            mimi_decode_receive(decoder, audio.data());
            if (frames++ == 0) std::cout << "turn=" << i-3 << " first_decoded_frame_s=" << seconds(turn) << std::endl;
            for (int j = 0; j < samples; ++j)
                raw[j] = static_cast<int16_t>(std::clamp(audio[j], -1.f, 1.f) * 32767.f);
            pcm.write(reinterpret_cast<char*>(raw.data()), samples * sizeof(int16_t));
            if (token != 0 && token != 3) {
                std::string piece = tokenizer_id_to_piece(tokenizer, token);
                if (piece.starts_with("\xE2\x96\x81")) piece.replace(0, 3, " ");
                transcript << piece;
            }
        }
        pcm.close();
        transcript.close();
        if (!frames) throw std::runtime_error("no decoded frames");
        std::cout << "turn=" << i-3 << " frames=" << frames << " fps=" << frames/seconds(stream) << std::endl;
    }
    return 0;
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
}
