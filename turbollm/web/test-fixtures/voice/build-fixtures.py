"""Rebuild the open-licensed English speech fixtures in this folder.

Every clip is fetched from a public, account-free source, identified by a stable row index or file name (never a
signed URL: the Hugging Face datasets-server signs its asset links per request, so they are looked up at run time).
Each clip is mixed down to mono, resampled to 16 kHz, trimmed to its sound with ~150 ms of padding either side, gently
peak-normalised and written as PCM16 WAV. manifest.json and NOTICE.md are regenerated from the CLIPS table below.

Run it with the downloads kept in a scratch folder of their own, outside the repo, and Python in isolated mode:

    uv run --with numpy --with soundfile --with scipy python -I build-fixtures.py --downloads <scratch folder>

Label semantics in manifest.json:
    speech       the clip contains human speech
    endOfTurn    true: the speaker has finished their turn when the clip ends; false: they paused mid-turn;
                 null: not a turn decision (interruptions, backchannels, the assistant passage, non-speech)
    backchannel  the clip is listener feedback ("mm-hmm"), not a bid for the turn
"""

from __future__ import annotations

import argparse
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

SAMPLE_RATE = 16000
PADDING_SECONDS = 0.15
JOIN_GAP_SECONDS = 0.25
FRAME_SECONDS = 0.02
SOUND_FLOOR_DB = -35.0
PEAK_TARGET = 10 ** (-3.0 / 20)
MAX_GAIN = 8.0
ROWS_API = "https://datasets-server.huggingface.co/rows"
ESC50_AUDIO = "https://raw.githubusercontent.com/karolpiczak/ESC-50/master/audio/"
CHOPIN_URL = "https://upload.wikimedia.org/wikipedia/commons/7/7e/Chopin_-_Barcarole-op-60.ogg"
MODIFIED = "trimmed and resampled to 16 kHz mono (modified)"


@dataclass(frozen=True)
class Source:
    """Where a clip's audio comes from and under which terms."""

    dataset: str
    url: str
    license: str
    license_url: str
    credit: str


AMI = Source(
    "AMI Meeting Corpus",
    "https://huggingface.co/datasets/edinburghcstr/ami",
    "CC-BY-4.0",
    "https://creativecommons.org/licenses/by/4.0/",
    "AMI Meeting Corpus, University of Edinburgh and the AMI Consortium (Carletta et al., 2005), "
    "via the edinburghcstr/ami Hugging Face mirror (config ihm)",
)
VCTK = Source(
    "CSTR VCTK Corpus",
    "https://huggingface.co/datasets/sanchit-gandhi/vctk",
    "CC-BY-4.0",
    "https://creativecommons.org/licenses/by/4.0/",
    "CSTR VCTK Corpus (version 0.92), Yamagishi, Veaux and MacDonald, University of Edinburgh, "
    "https://doi.org/10.7488/ds/2645, via the sanchit-gandhi/vctk Hugging Face mirror",
)
LIBRISPEECH = Source(
    "LibriSpeech ASR corpus",
    "https://huggingface.co/datasets/openslr/librispeech_asr",
    "CC-BY-4.0",
    "https://creativecommons.org/licenses/by/4.0/",
    "LibriSpeech ASR corpus (Panayotov, Chen, Povey and Khudanpur, 2015), https://www.openslr.org/12, "
    "via the openslr/librispeech_asr Hugging Face mirror (config clean, split validation)",
)
SMART_TURN = Source(
    "Smart Turn v3 test data",
    "https://huggingface.co/datasets/pipecat-ai/smart-turn-data-v3-test",
    "CC-BY-4.0",
    "https://creativecommons.org/licenses/by/4.0/",
    "pipecat-ai/smart-turn-data-v3-test, Daily / Pipecat",
)
ESC50 = Source(
    "ESC-50",
    "https://github.com/karolpiczak/ESC-50",
    "CC0-1.0",
    "https://creativecommons.org/publicdomain/zero/1.0/",
    "ESC-50 (Piczak, 2015); the individual clips used here are marked CC0 in the dataset's LICENSE file",
)
CHOPIN = Source(
    "Wikimedia Commons: Chopin - Barcarole op. 60",
    "https://commons.wikimedia.org/wiki/File:Chopin_-_Barcarole-op-60.ogg",
    "CC-BY-3.0",
    "https://creativecommons.org/licenses/by/3.0/",
    "Frederic Chopin, Barcarolle in F sharp major, Op. 60, performed by Veronika Ilinskaya, "
    "Musopen (https://musopen.org/music/2741/frederic-chopin/barcarolle-op-60/), via Wikimedia Commons",
)


@dataclass(frozen=True)
class HfRow:
    """One row of a Hugging Face dataset, pinned by index and checked against its own id column."""

    dataset: str
    config: str
    split: str
    row: int
    id_column: str
    expected_id: str

    @property
    def source_id(self) -> str:
        return f"{self.dataset}/{self.config}/{self.split} row {self.row} ({self.expected_id})"


@dataclass(frozen=True)
class RemoteFile:
    """A file at a stable public URL, optionally cut to a window of seconds."""

    url: str
    source_id: str
    window: tuple[float, float] | None = None


Piece = HfRow | RemoteFile


@dataclass(frozen=True)
class Clip:
    file: str
    category: str
    transcript: str | None
    end_of_turn: bool | None
    source: Source
    pieces: tuple[Piece, ...]
    detail: str

    @property
    def attribution(self) -> str:
        return f"{self.source.credit}; {self.detail}"

    def label_set(self) -> dict:
        return {
            "speech": self.category != "nonspeech",
            "endOfTurn": self.end_of_turn,
            "backchannel": self.category == "backchannel",
        }


def ami(row: int, split: str, audio_id: str) -> tuple[HfRow, ...]:
    return (HfRow("edinburghcstr/ami", "ihm", split, row, "audio_id", audio_id),)


def vctk(row: int, file_name: str) -> tuple[HfRow, ...]:
    return (HfRow("sanchit-gandhi/vctk", "default", "train", row, "file", file_name),)


def librispeech(*rows: tuple[int, str]) -> tuple[HfRow, ...]:
    return tuple(HfRow("openslr/librispeech_asr", "clean", "validation", row, "id", uid) for row, uid in rows)


def smart_turn(row: int, uid: str) -> tuple[HfRow, ...]:
    return (HfRow("pipecat-ai/smart-turn-data-v3-test", "default", "train", row, "id", uid),)


def esc50(name: str) -> tuple[RemoteFile, ...]:
    return (RemoteFile(ESC50_AUDIO + name, f"ESC-50 audio/{name}"),)


def ami_clip(file: str, category: str, text: str, pieces: tuple[HfRow, ...]) -> Clip:
    return Clip(file, category, text, None, AMI, pieces, f"utterance {pieces[0].expected_id}")


def turn_clip(file: str, text: str | None, end_of_turn: bool, source: Source, pieces: tuple[HfRow, ...]) -> Clip:
    category = "complete" if end_of_turn else "incomplete"
    return Clip(file, category, text, end_of_turn, source, pieces, f"clip {pieces[0].expected_id}")


def freesound_clip(file: str, name: str, credit: str) -> Clip:
    return Clip(file, "nonspeech", None, None, ESC50, esc50(name), f"ESC-50 clip {name}, from {credit}, CC0")


CLIPS = (
    ami_clip("interruption-01-hang-on.wav", "interruption", "HANG ON",
             ami(22648, "train", "AMI_ES2005b_H03_FEE019_0070197_0070270")),
    ami_clip("interruption-02-no-actually.wav", "interruption", "NO ACTUALLY",
             ami(16786, "train", "AMI_ES2002a_H01_FEE005_0072765_0072832")),
    ami_clip("interruption-03-wait-a-minute.wav", "interruption", "WAIT A MINUTE",
             ami(7102, "validation", "AMI_ES2011d_H01_FEE042_0087594_0087691")),
    ami_clip("interruption-04-wait-wait.wav", "interruption", "WAIT WAIT",
             ami(1713, "validation", "AMI_IB4003_H02_FIE037_0193170_0193234")),
    ami_clip("interruption-05-oh-sorry.wav", "interruption", "OH SORRY",
             ami(20005, "train", "AMI_ES2003b_H01_MEE009_0017620_0017737")),
    ami_clip("backchannel-01-mm-hmm.wav", "backchannel", "MM-HMM",
             ami(1078, "validation", "AMI_IB4001_H02_FIO093_0160597_0160638")),
    ami_clip("backchannel-02-uh-huh.wav", "backchannel", "UH-HUH",
             ami(1762, "validation", "AMI_IB4003_H00_MIO036_0108410_0108476")),
    ami_clip("backchannel-03-yeah.wav", "backchannel", "YEAH",
             ami(12, "validation", "AMI_ES2011a_H00_FEE041_0073965_0074031")),
    ami_clip("backchannel-04-okay.wav", "backchannel", "OKAY",
             ami(289, "validation", "AMI_ES2011a_H02_FEE043_0017316_0017391")),
    ami_clip("backchannel-05-right.wav", "backchannel", "RIGHT",
             ami(109, "validation", "AMI_ES2011a_H00_FEE041_0014041_0014119")),
    turn_clip("complete-01-why-edinburgh.wav", "Why do you want to come to Edinburgh?", True, VCTK,
              vctk(46, "p225_025_mic1.flac")),
    turn_clip("complete-02-pressure-on-us.wav", "Does that put pressure on us?", True, VCTK,
              vctk(8752, "p237_176_mic1.flac")),
    turn_clip("complete-03-people-look.wav", "People look, but no one ever finds it.", True, VCTK,
              vctk(18864, "p251_010_mic1.flac")),
    turn_clip("complete-04-prophetic-phantasies.wav", "THEN WHY INDULGE IN PROPHETIC PHANTASIES", True,
              LIBRISPEECH, librispeech((381, "777-126732-0001"))),
    turn_clip("complete-05-into-the-oven.wav", "AND SHE GOT UP AND PUT HER HEAD INTO THE OVEN", True,
              LIBRISPEECH, librispeech((302, "7976-110523-0019"))),
    turn_clip("complete-06-quarter-to-eleven.wav", "I LOOK AT MY WATCH IT'S A QUARTER TO ELEVEN", True,
              LIBRISPEECH, librispeech((370, "1988-24833-0019"))),
    turn_clip("incomplete-01-human5-00082f3f.wav", None, False, SMART_TURN,
              smart_turn(2, "00082f3f-8cc8-4a4b-9184-3230b3227cff")),
    turn_clip("incomplete-02-convcollector-03403dc6.wav", None, False, SMART_TURN,
              smart_turn(344, "03403dc6-33e2-4645-8972-08ecb0564d2d")),
    turn_clip("incomplete-03-human5-018a6199.wav", None, False, SMART_TURN,
              smart_turn(150, "018a6199-a5b5-469f-90ab-285a7efbc53d")),
    turn_clip("incomplete-04-convcollector-07c2bfe8.wav", None, False, SMART_TURN,
              smart_turn(839, "07c2bfe8-53eb-4add-9842-bd3875ee7482")),
    turn_clip("incomplete-05-convcollector-0ab7c475.wav", None, False, SMART_TURN,
              smart_turn(1163, "0ab7c475-bd76-45ea-a8f6-d951e256a0b9")),
    Clip(
        "assistant-01-ravine-passage.wav",
        "assistant",
        "I NOTICED HOW WHITE AND WELL SHAPED HIS OWN HANDS WERE "
        "WE STOOD PANTING ON THE EDGE OF THE RAVINE LOOKING DOWN AT THE TREES AND BUSHES THAT GREW BELOW US "
        "THE WIND WAS SO STRONG THAT I HAD TO HOLD MY HAT ON AND THE GIRLS SKIRTS WERE BLOWN OUT BEFORE THEM "
        "SHE LOOKED AT ME HER EYES FAIRLY BLAZING WITH THINGS SHE COULD NOT SAY",
        None,
        LIBRISPEECH,
        librispeech(
            (323, "1988-147956-0018"), (324, "1988-147956-0019"), (325, "1988-147956-0020"), (326, "1988-147956-0021")
        ),
        "utterances 1988-147956-0018 to 0021, joined",
    ),
    freesound_clip("nonspeech-01-cough.wav", "2-87795-A-24.wav",
                   "tos2(16.01.2009).ogg by aneolus (https://freesound.org/people/aneolus/sounds/87795/)"),
    freesound_clip("nonspeech-02-keyboard.wav", "1-79711-A-32.wav",
                   "typing_soft.wav by beckmen (https://freesound.org/people/beckmen/sounds/79711/)"),
    freesound_clip("nonspeech-03-clock-tick.wav", "3-142593-A-38.wav",
                   "Ticking.aif by timgormly (https://freesound.org/people/timgormly/sounds/142593/)"),
    Clip(
        "nonspeech-04-piano-chopin.wav",
        "nonspeech",
        None,
        None,
        CHOPIN,
        (RemoteFile(CHOPIN_URL, "Chopin_-_Barcarole-op-60.ogg", window=(464.0, 472.0)),),
        "excerpt 464-472 s, CC BY 3.0",
    ),
)


def main() -> None:
    args = parse_arguments()
    out_dir = Path(args.out).resolve()
    downloads = Path(args.downloads).resolve()
    downloads.mkdir(parents=True, exist_ok=True)
    entries = [build_clip(clip, downloads, out_dir) for clip in CLIPS]
    (out_dir / "manifest.json").write_text(json.dumps(entries, indent=2) + "\n", encoding="utf-8", newline="\n")
    (out_dir / "NOTICE.md").write_text(notice_text(), encoding="utf-8", newline="\n")
    total = sum(entry["durationMs"] for entry in entries) / 1000
    print(f"wrote {len(entries)} clips, {total:.1f} s of audio, to {out_dir}")


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--downloads", required=True, help="scratch folder for the source audio (outside the repo)")
    parser.add_argument("--out", default=str(Path(__file__).parent), help="fixture folder (default: this folder)")
    return parser.parse_args()


def build_clip(clip: Clip, downloads: Path, out_dir: Path) -> dict:
    cuts = [cut_piece(piece, downloads) for piece in clip.pieces]
    gap = np.zeros(int(JOIN_GAP_SECONDS * SAMPLE_RATE), dtype=np.float32)
    audio = np.concatenate([part for cut in cuts for part in (cut["audio"], gap)][:-1])
    audio = normalise_peak(audio)
    sf.write(out_dir / clip.file, audio, SAMPLE_RATE, subtype="PCM_16")
    return manifest_entry(clip, cuts, len(audio))


def cut_piece(piece: Piece, downloads: Path) -> dict:
    audio, offset = load_piece(piece, downloads)
    start, end = sound_bounds(audio)
    return {
        "audio": audio[start:end],
        "segment": {
            "id": piece.source_id,
            "startSec": round(offset + start / SAMPLE_RATE, 3),
            "endSec": round(offset + end / SAMPLE_RATE, 3),
        },
    }


def load_piece(piece: Piece, downloads: Path) -> tuple[np.ndarray, float]:
    if isinstance(piece, HfRow):
        return to_mono_16k(*sf.read(fetch_hf_row(piece, downloads))), 0.0
    path = download(piece.url, downloads / Path(urllib.parse.urlparse(piece.url).path).name)
    if piece.window is None:
        return to_mono_16k(*sf.read(path)), 0.0
    return read_window(path, piece.window), piece.window[0]


def read_window(path: Path, window: tuple[float, float]) -> np.ndarray:
    native_rate = sf.info(path).samplerate
    start, stop = (int(seconds * native_rate) for seconds in window)
    samples, rate = sf.read(path, start=start, stop=stop)
    return to_mono_16k(samples, rate)


def fetch_hf_row(piece: HfRow, downloads: Path) -> Path:
    cached = downloads / f"{piece.dataset.replace('/', '__')}__{piece.split}__{piece.row}.audio"
    return cached if cached.exists() else download(hf_audio_url(piece), cached)


def hf_audio_url(piece: HfRow) -> str:
    query = urllib.parse.urlencode(
        {"dataset": piece.dataset, "config": piece.config, "split": piece.split, "offset": piece.row, "length": 1}
    )
    row = json.loads(read_url(f"{ROWS_API}?{query}"))["rows"][0]["row"]
    if not str(row[piece.id_column]).endswith(piece.expected_id):
        raise ValueError(f"{piece.source_id}: the row's {piece.id_column} is {row[piece.id_column]!r}")
    return row["audio"][0]["src"]


def download(url: str, target: Path) -> Path:
    if not target.exists():
        target.write_bytes(read_url(url))
    return target


def read_url(url: str, attempts: int = 5) -> bytes:
    """GET a URL, backing off when the datasets-server rate-limits (HTTP 429) a burst of row lookups."""
    request = urllib.request.Request(url, headers={"User-Agent": "voice-fixture-builder/1.0"})
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(request) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            if error.code != 429 or attempt == attempts - 1:
                raise
            time.sleep(10 * (attempt + 1))
    raise AssertionError("unreachable")


def to_mono_16k(samples: np.ndarray, rate: int) -> np.ndarray:
    mono = samples.mean(axis=1) if samples.ndim == 2 else samples
    divisor = np.gcd(int(rate), SAMPLE_RATE)
    return resample_poly(mono, SAMPLE_RATE // divisor, int(rate) // divisor).astype(np.float32)


def sound_bounds(audio: np.ndarray) -> tuple[int, int]:
    """The span from the first to the last frame within 35 dB of the loudest, padded by 150 ms either side."""
    frame = int(FRAME_SECONDS * SAMPLE_RATE)
    frames = len(audio) // frame
    rms = np.sqrt(np.mean(audio[: frames * frame].reshape(frames, frame) ** 2, axis=1) + 1e-12)
    loud = np.flatnonzero(20 * np.log10(rms / rms.max()) > SOUND_FLOOR_DB)
    padding = int(PADDING_SECONDS * SAMPLE_RATE)
    return max(0, loud[0] * frame - padding), min(len(audio), (loud[-1] + 1) * frame + padding)


def normalise_peak(audio: np.ndarray) -> np.ndarray:
    gain = min(MAX_GAIN, PEAK_TARGET / np.abs(audio).max())
    return np.clip(audio * gain, -1.0, 1.0)


def manifest_entry(clip: Clip, cuts: list[dict], sample_count: int) -> dict:
    return {
        "file": clip.file,
        "category": clip.category,
        "transcript": clip.transcript,
        "labels": clip.label_set(),
        "durationMs": round(sample_count * 1000 / SAMPLE_RATE),
        "source": {"dataset": clip.source.dataset, "url": clip.source.url, "segments": [c["segment"] for c in cuts]},
        "license": clip.source.license,
        "attribution": clip.attribution,
    }


def notice_text() -> str:
    sources = list(dict.fromkeys(clip.source for clip in CLIPS))
    lines = [
        "# Voice test fixtures: notices",
        "",
        "These clips are third-party recordings used only as test data; they are not part of the published npm",
        f"package. Every clip was {MODIFIED}: cut to its sound with ~150 ms of padding,",
        "mixed to mono, resampled to 16 kHz, gently peak-normalised and stored as 16-bit PCM WAV. The exact cut",
        "of each clip (source row or file, start and end seconds) is recorded in `manifest.json`, and",
        "`build-fixtures.py` rebuilds this folder from the public sources.",
        "",
        "LibriSpeech speakers are identified only by their corpus ids; as its card asks, no attempt is made to",
        "identify any speaker.",
        "",
    ]
    for source in sources:
        clips = [clip for clip in CLIPS if clip.source == source]
        lines += [
            f"## {source.dataset}",
            "",
            f"- Source: {source.url}",
            f"- Credit: {source.credit}",
            f"- License: {source.license} ({source.license_url})",
            f"- Changes: {MODIFIED}",
            "- Clips:",
            *(f"  - `{clip.file}`: {clip.detail}" for clip in clips),
            "",
        ]
    return "\n".join(lines)


if __name__ == "__main__":
    main()
