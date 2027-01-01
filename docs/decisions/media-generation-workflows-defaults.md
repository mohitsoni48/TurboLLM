# Media generation workflows: default models

**Status: draft, not signed off.** The default graphs were accepted by ComfyUI 0.50.0 validation on CPU. None has
been rendered, and none has been tried on a 12 GiB GPU (MGWF-C-004.4).

## Choices

- Text to image: Z-Image Turbo
- Image to image: FLUX.2 klein 4B (distilled)
- Text to video and image to video: Wan 2.2 TI2V 5B

## Allowed licences

- apache-2.0

## Model files

- `z_image_turbo_bf16.safetensors`: apache-2.0
- `qwen_3_4b.safetensors`: apache-2.0
- `ae.safetensors`: apache-2.0
- `wan2.2_ti2v_5B_fp16.safetensors`: apache-2.0
- `umt5_xxl_fp8_e4m3fn_scaled.safetensors`: apache-2.0
- `wan2.2_vae.safetensors`: apache-2.0
- `flux-2-klein-4b-fp8.safetensors`: apache-2.0
- `flux2-vae.safetensors`: apache-2.0

ComfyUI version: 0.50.0

## Sign-off

The owner signs by replacing this paragraph with one line of the form `Signed off by: <name>, <YYYY-MM-DD>`,
after rendering each default on real hardware. MGWF-C-004.5 fails until then.
