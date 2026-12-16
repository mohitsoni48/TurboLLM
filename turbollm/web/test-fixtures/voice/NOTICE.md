# Voice test fixtures: notices

These clips are third-party recordings used only as test data; they are not part of the published npm
package. Every clip was trimmed and resampled to 16 kHz mono (modified): cut to its sound with ~150 ms of padding,
mixed to mono, resampled to 16 kHz, gently peak-normalised and stored as 16-bit PCM WAV. The exact cut
of each clip (source row or file, start and end seconds) is recorded in `manifest.json`, and
`build-fixtures.py` rebuilds this folder from the public sources.

LibriSpeech speakers are identified only by their corpus ids; as its card asks, no attempt is made to
identify any speaker.

## AMI Meeting Corpus

- Source: https://huggingface.co/datasets/edinburghcstr/ami
- Credit: AMI Meeting Corpus, University of Edinburgh and the AMI Consortium (Carletta et al., 2005), via the edinburghcstr/ami Hugging Face mirror (config ihm)
- License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)
- Changes: trimmed and resampled to 16 kHz mono (modified)
- Clips:
  - `interruption-01-hang-on.wav`: utterance AMI_ES2005b_H03_FEE019_0070197_0070270
  - `interruption-02-no-actually.wav`: utterance AMI_ES2002a_H01_FEE005_0072765_0072832
  - `interruption-03-wait-a-minute.wav`: utterance AMI_ES2011d_H01_FEE042_0087594_0087691
  - `interruption-04-wait-wait.wav`: utterance AMI_IB4003_H02_FIE037_0193170_0193234
  - `interruption-05-oh-sorry.wav`: utterance AMI_ES2003b_H01_MEE009_0017620_0017737
  - `backchannel-01-mm-hmm.wav`: utterance AMI_IB4001_H02_FIO093_0160597_0160638
  - `backchannel-02-uh-huh.wav`: utterance AMI_IB4003_H00_MIO036_0108410_0108476
  - `backchannel-03-yeah.wav`: utterance AMI_ES2011a_H00_FEE041_0073965_0074031
  - `backchannel-04-okay.wav`: utterance AMI_ES2011a_H02_FEE043_0017316_0017391
  - `backchannel-05-right.wav`: utterance AMI_ES2011a_H00_FEE041_0014041_0014119

## CSTR VCTK Corpus

- Source: https://huggingface.co/datasets/sanchit-gandhi/vctk
- Credit: CSTR VCTK Corpus (version 0.92), Yamagishi, Veaux and MacDonald, University of Edinburgh, https://doi.org/10.7488/ds/2645, via the sanchit-gandhi/vctk Hugging Face mirror
- License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)
- Changes: trimmed and resampled to 16 kHz mono (modified)
- Clips:
  - `complete-01-why-edinburgh.wav`: clip p225_025_mic1.flac
  - `complete-02-pressure-on-us.wav`: clip p237_176_mic1.flac
  - `complete-03-people-look.wav`: clip p251_010_mic1.flac

## LibriSpeech ASR corpus

- Source: https://huggingface.co/datasets/openslr/librispeech_asr
- Credit: LibriSpeech ASR corpus (Panayotov, Chen, Povey and Khudanpur, 2015), https://www.openslr.org/12, via the openslr/librispeech_asr Hugging Face mirror (config clean, split validation)
- License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)
- Changes: trimmed and resampled to 16 kHz mono (modified)
- Clips:
  - `complete-04-prophetic-phantasies.wav`: clip 777-126732-0001
  - `complete-05-into-the-oven.wav`: clip 7976-110523-0019
  - `complete-06-quarter-to-eleven.wav`: clip 1988-24833-0019
  - `assistant-01-ravine-passage.wav`: utterances 1988-147956-0018 to 0021, joined

## Smart Turn v3 test data

- Source: https://huggingface.co/datasets/pipecat-ai/smart-turn-data-v3-test
- Credit: pipecat-ai/smart-turn-data-v3-test, Daily / Pipecat
- License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)
- Changes: trimmed and resampled to 16 kHz mono (modified)
- Clips:
  - `incomplete-01-human5-00082f3f.wav`: clip 00082f3f-8cc8-4a4b-9184-3230b3227cff
  - `incomplete-02-convcollector-03403dc6.wav`: clip 03403dc6-33e2-4645-8972-08ecb0564d2d
  - `incomplete-03-human5-018a6199.wav`: clip 018a6199-a5b5-469f-90ab-285a7efbc53d
  - `incomplete-04-convcollector-07c2bfe8.wav`: clip 07c2bfe8-53eb-4add-9842-bd3875ee7482
  - `incomplete-05-convcollector-0ab7c475.wav`: clip 0ab7c475-bd76-45ea-a8f6-d951e256a0b9

## ESC-50

- Source: https://github.com/karolpiczak/ESC-50
- Credit: ESC-50 (Piczak, 2015); the individual clips used here are marked CC0 in the dataset's LICENSE file
- License: CC0-1.0 (https://creativecommons.org/publicdomain/zero/1.0/)
- Changes: trimmed and resampled to 16 kHz mono (modified)
- Clips:
  - `nonspeech-01-cough.wav`: ESC-50 clip 2-87795-A-24.wav, from tos2(16.01.2009).ogg by aneolus (https://freesound.org/people/aneolus/sounds/87795/), CC0
  - `nonspeech-02-keyboard.wav`: ESC-50 clip 1-79711-A-32.wav, from typing_soft.wav by beckmen (https://freesound.org/people/beckmen/sounds/79711/), CC0
  - `nonspeech-03-clock-tick.wav`: ESC-50 clip 3-142593-A-38.wav, from Ticking.aif by timgormly (https://freesound.org/people/timgormly/sounds/142593/), CC0

## Wikimedia Commons: Chopin - Barcarole op. 60

- Source: https://commons.wikimedia.org/wiki/File:Chopin_-_Barcarole-op-60.ogg
- Credit: Frederic Chopin, Barcarolle in F sharp major, Op. 60, performed by Veronika Ilinskaya, Musopen (https://musopen.org/music/2741/frederic-chopin/barcarolle-op-60/), via Wikimedia Commons
- License: CC-BY-3.0 (https://creativecommons.org/licenses/by/3.0/)
- Changes: trimmed and resampled to 16 kHz mono (modified)
- Clips:
  - `nonspeech-04-piano-chopin.wav`: excerpt 464-472 s, CC BY 3.0
