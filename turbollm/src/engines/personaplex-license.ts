// PersonaPlex's terms (#391). The web's copy (web/src/lib/personaplex-license.ts), shown in the dialog before moshi.cpp
// is installed, is checked against this one by its test.
/** PersonaPlex's terms, shown and accepted before moshi.cpp is installed (#391). TurboLLM never downloads the model:
 *  the user fetches the files, often from an ungated GGUF conversion that has no click-through, so the app shows
 *  NVIDIA's licence itself and credits the Kyutai model it derives from (CC-BY-4.0 asks for attribution). */
export const PERSONAPLEX_LICENSE = {
  model: { name: 'NVIDIA PersonaPlex 7B', url: 'https://huggingface.co/nvidia/personaplex-7b-v1' },
  license: { name: 'NVIDIA Open Model License', url: 'https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/' },
  basedOn: { name: 'Kyutai Moshi (moshiko)', url: 'https://huggingface.co/kyutai/moshiko-pytorch-bf16', license: 'CC-BY-4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' },
} as const
