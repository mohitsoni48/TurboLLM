#!/usr/bin/env python3
"""Writes the media generation workflows fixtures deterministically: ComfyUI API-format graphs, a node definition
listing, test manifests in the shape of MGWF-C-102, and the model files those manifests name.

Usage:
    python3 -B tools/reference/mgwf_fixtures.py                write the committed fixtures
    python3 -B tools/reference/mgwf_fixtures.py --check        fail if a committed fixture differs from what this writes
    python3 -B tools/reference/mgwf_fixtures.py --models DIR   write the manifests' model files into DIR (test time)
    python3 -B tools/reference/mgwf_fixtures.py --large DIR    write the import boundary files into DIR (test time)

Committed (specs/media-generation/workflows/validation/fixtures/):
  graphs/*.json           API-format graphs named in checks.md and the mgwf_ vectors
  editor-format.json      a graph as ComfyUI's editor saves it, nodes and links lists (MGWF-C-041.1)
  truncated.json          the first bytes of t2i-basic.json, not valid JSON (MGWF-C-042.1)
  object-info.json        node definition listing of the node types the graphs use, in ComfyUI's format
  manifest-v1.json        test manifest: four defaults at version 1; each entry states its model's native size and
                          presets, the image modes at the SD 1.5 native 512 x 512 with their graphs holding it (MGWF-C-066)
  manifest-v2-same-models.json   text to image raised to version 2, steps changed, no new model file (MGWF-C-002.1)
  manifest-v2-new-model.json     text to image version 2 adds a LoRA file (MGWF-C-002.3, MGWF-C-005)
  manifest-v3-new-model.json     text to image version 3 with the LoRA, for an update that skips version 2 (MGWF-C-005.4)
  cards-all-ready.json    section state for the layout goldens: four defaults, active and ready (MGWF-C-074.1, .3)
  cards-mixed.json        section state for the layout goldens: an imported active workflow beside a ready default and a
                          models_missing import, a models_missing default, a nodes_missing import with long node names,
                          and a default whose previous version is in effect while version 2 waits (MGWF-C-074.2 to .7)
  index.json              sha256 of every committed fixture

Generated at test time, never committed:
  --models: each model file is `size` bytes of the repeating pattern sha256(name) and matches the manifest's sha256;
            `<name>.v2` is the same size with the pattern of sha256(name + ".v2"), the changed source of MGWF-C-025.3;
            `<name>.bad` has the right size and a wrong checksum (MGWF-C-026.1).
  --large:  at-limit.json (exactly value:mgwf.import.max_bytes, a valid graph padded with spaces), over-limit.json
            (one byte more), nodes-at-limit.json (value:mgwf.import.max_nodes nodes), nodes-over-limit.json (one more),
            deep-nesting.json (lists nested to the size cap) and long-string.json (one string of the size cap).
"""
import argparse
import copy
import hashlib
import json
import sys
from pathlib import Path

from mgwf_presets import native_presets
from mgwf_spec_tables import VIDEO_MODES, default_preset_name, number, side_range, size, standard_presets

FIXTURES = Path(__file__).resolve().parents[2] / "specs" / "media-generation" / "workflows" / "validation" / "fixtures"
MODEL_HOST = "http://models.mgwf.test"
MARKER = "MGWF-MARKER-4c1e"
IMAGE_NATIVE = size("mgwf.native.sd15")
VIDEO_NATIVE = [832, 480]


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Write or check the media generation workflows fixtures")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--models", metavar="DIR", type=Path)
    parser.add_argument("--large", metavar="DIR", type=Path)
    args = parser.parse_args(argv)
    if args.models:
        return write_files(args.models, model_files())
    if args.large:
        return write_files(args.large, large_files())
    wanted = committed_files()
    if args.check:
        return report_drift(wanted)
    return write_files(FIXTURES, wanted)


def committed_files() -> dict[str, bytes]:
    files = {f"graphs/{name}": as_json(graph) for name, graph in graphs().items()}
    files["editor-format.json"] = as_json(EDITOR_FORMAT)
    files["truncated.json"] = files["graphs/t2i-basic.json"][:200]
    files["object-info.json"] = as_json(OBJECT_INFO)
    for name, manifest in manifests().items():
        files[name] = as_json(manifest)
    for name, section in card_states().items():
        files[name] = as_json(section)
    files["index.json"] = as_json({"generator": "tools/reference/mgwf_fixtures.py",
                                   "sha256": {name: sha256(content) for name, content in sorted(files.items())}})
    return files


def write_files(folder: Path, files: dict[str, bytes]) -> int:
    for name, content in files.items():
        path = folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    print(f"wrote {len(files)} files to {folder}")
    return 0


def report_drift(wanted: dict[str, bytes]) -> int:
    drifted = [name for name, content in wanted.items()
               if not (FIXTURES / name).exists() or (FIXTURES / name).read_bytes() != content]
    for name in drifted:
        print(f"fixture differs from its generator: {name}", file=sys.stderr)
    return 1 if drifted else 0


def as_json(tree) -> bytes:
    return (json.dumps(tree, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def sha256(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def link(node: str, output: int = 0) -> list:
    return [node, output]


def graphs() -> dict[str, dict]:
    t2i = text_to_image_graph()
    return {
        "t2i-basic.json": t2i,
        "t2i-two-samplers.json": two_sampler_graph(),
        "t2i-lora.json": lora_graph(),
        "i2i-edit.json": image_to_image_graph(),
        "i2i-scaled.json": scaled_image_to_image_graph(),
        "t2v-basic.json": text_to_video_graph(),
        "i2v-wan.json": image_to_video_graph(),
        "t2i-no-output.json": without(t2i, "9"),
        "t2i-custom-node.json": with_custom_node(t2i),
        "t2i-replaced.json": replaced_graph(t2i),
        "t2i-broken-link.json": with_input(t2i, "3", "positive", link("99")),
        "t2i-addresses-and-marker.json": with_addresses_and_marker(t2i),
        "t2i-markup-title.json": with_title(t2i, "6", '<img src=x onerror="window.__mgwfInjected=1"><b>Prompt</b>'),
        "not-a-graph.json": {"3": {"inputs": {"seed": 1}}, "4": {"inputs": {}}},
    }


def text_to_image_graph() -> dict:
    return {
        "3": node("KSampler", seed=42, steps=25, cfg=7.0, sampler_name="euler", scheduler="normal", denoise=1.0,
                  model=link("4"), positive=link("6"), negative=link("7"), latent_image=link("5")),
        "4": node("CheckpointLoaderSimple", ckpt_name="mgwf_base_xl.safetensors"),
        "5": node("EmptyLatentImage", width=1024, height=1024, batch_size=1),
        "6": node("CLIPTextEncode", text="a red fox in snow", clip=link("4", 1)),
        "7": node("CLIPTextEncode", text="blurry, low quality", clip=link("4", 1)),
        "8": node("VAEDecode", samples=link("3"), vae=link("4", 2)),
        "9": node("SaveImage", filename_prefix="TurboLLM", images=link("8")),
    }


def two_sampler_graph() -> dict:
    graph = without(text_to_image_graph(), "3")
    common = dict(cfg=7.0, sampler_name="euler", scheduler="normal", positive=link("6"), negative=link("7"),
                  model=link("4"))
    graph["10"] = node("KSamplerAdvanced", add_noise="enable", noise_seed=7, steps=30, start_at_step=0,
                       end_at_step=20, return_with_leftover_noise="enable", latent_image=link("5"), **common)
    graph["11"] = node("KSamplerAdvanced", add_noise="disable", noise_seed=7, steps=30, start_at_step=20,
                       end_at_step=10000, return_with_leftover_noise="disable", latent_image=link("10"), **common)
    graph["8"]["inputs"]["samples"] = link("11")
    return dict(sorted(graph.items(), key=lambda item: int(item[0])))


def lora_graph() -> dict:
    graph = text_to_image_graph()
    graph["10"] = node("LoraLoader", lora_name="mgwf_detail_lora.safetensors", strength_model=0.8,
                       strength_clip=0.8, model=link("4"), clip=link("4", 1))
    graph["3"]["inputs"]["model"] = link("10")
    graph["6"]["inputs"]["clip"] = link("10", 1)
    graph["7"]["inputs"]["clip"] = link("10", 1)
    return graph


def image_to_image_graph() -> dict:
    graph = without(text_to_image_graph(), "5")
    graph["4"]["inputs"]["ckpt_name"] = "mgwf_edit_xl.safetensors"
    graph["3"]["inputs"].update(denoise=0.6, latent_image=link("13"))
    graph["12"] = node("LoadImage", image="example.png")
    graph["13"] = node("VAEEncode", pixels=link("12"), vae=link("4", 2))
    return graph


def scaled_image_to_image_graph() -> dict:
    """An image to image graph that maps size: the input is scaled before encoding (MGWF-C-062.3)."""
    graph = image_to_image_graph()
    graph["14"] = node("ImageScale", upscale_method="lanczos", width=1024, height=1024, crop="disabled",
                       image=link("12"))
    graph["13"]["inputs"]["pixels"] = link("14")
    return graph


def text_to_video_graph() -> dict:
    return {
        "3": node("KSampler", seed=1234, steps=20, cfg=6.0, sampler_name="uni_pc", scheduler="simple", denoise=1.0,
                  model=link("37"), positive=link("6"), negative=link("7"), latent_image=link("40")),
        "6": node("CLIPTextEncode", text="a red fox runs through snow", clip=link("38")),
        "7": node("CLIPTextEncode", text="static, blurry", clip=link("38")),
        "8": node("VAEDecode", samples=link("3"), vae=link("39")),
        "28": node("SaveWEBM", images=link("8"), filename_prefix="TurboLLM", codec="vp9", fps=16.0, crf=32.0),
        "37": node("UNETLoader", unet_name="mgwf_t2v_1b.safetensors", weight_dtype="default"),
        "38": node("CLIPLoader", clip_name="mgwf_umt5_text.safetensors", type="wan"),
        "39": node("VAELoader", vae_name="mgwf_video_vae.safetensors"),
        "40": node("EmptyHunyuanLatentVideo", width=832, height=480, length=49, batch_size=1),
    }


def image_to_video_graph() -> dict:
    return {
        "3": node("KSampler", seed=1234, steps=20, cfg=6.0, sampler_name="uni_pc", scheduler="simple", denoise=1.0,
                  model=link("37"), positive=link("50"), negative=link("50", 1), latent_image=link("50", 2)),
        "6": node("CLIPTextEncode", text="the fox turns its head", clip=link("38")),
        "7": node("CLIPTextEncode", text="static, blurry", clip=link("38")),
        "8": node("VAEDecode", samples=link("3"), vae=link("39")),
        "28": node("SaveWEBM", images=link("8"), filename_prefix="TurboLLM", codec="vp9", fps=16.0, crf=32.0),
        "37": node("UNETLoader", unet_name="mgwf_i2v_14b.safetensors", weight_dtype="default"),
        "38": node("CLIPLoader", clip_name="mgwf_umt5_text.safetensors", type="wan"),
        "39": node("VAELoader", vae_name="mgwf_video_vae.safetensors"),
        "49": node("CLIPVisionLoader", clip_name="mgwf_clip_vision.safetensors"),
        "50": node("WanImageToVideo", positive=link("6"), negative=link("7"), vae=link("39"),
                   clip_vision_output=link("51"), start_image=link("52"), width=832, height=480, length=49,
                   batch_size=1),
        "51": node("CLIPVisionEncode", clip_vision=link("49"), image=link("52"), crop="none"),
        "52": node("LoadImage", image="start.png"),
    }


def node(class_type: str, **inputs) -> dict:
    return {"class_type": class_type, "inputs": inputs, "_meta": {"title": class_type}}


def without(graph: dict, node_id: str) -> dict:
    trimmed = copy.deepcopy(graph)
    del trimmed[node_id]
    return trimmed


def with_input(graph: dict, node_id: str, name: str, value) -> dict:
    changed = copy.deepcopy(graph)
    changed[node_id]["inputs"][name] = value
    return changed


def with_title(graph: dict, node_id: str, title: str) -> dict:
    changed = copy.deepcopy(graph)
    changed[node_id]["_meta"]["title"] = title
    return changed


def with_custom_node(graph: dict) -> dict:
    changed = copy.deepcopy(graph)
    changed["20"] = node("MgwfUltraSharpen", strength=0.5, image=link("8"))
    changed["9"]["inputs"]["images"] = link("20")
    return changed


def replaced_graph(graph: dict) -> dict:
    """t2i-basic re-exported without node 7, the negative prompt encoder (MGWF-C-047.2)."""
    changed = without(graph, "7")
    changed["3"]["inputs"]["negative"] = link("6")
    changed["3"]["inputs"]["steps"] = 28
    return changed


def with_addresses_and_marker(graph: dict) -> dict:
    """Addresses and a key-like marker inside an imported file, never requested or logged (MGWF-C-030.2, MGWF-C-071.1)."""
    changed = with_title(graph, "4", f"weights from {MODEL_HOST.replace('models', 'elsewhere')}/never-fetch.safetensors")
    changed["9"]["_meta"]["title"] = f"api_key=sk-{MARKER} https://tracker.mgwf.test/ping?k={MARKER}"
    return changed


EDITOR_FORMAT = {
    "last_node_id": 9, "last_link_id": 9,
    "nodes": [{"id": 3, "type": "KSampler", "inputs": [{"name": "model", "type": "MODEL", "link": 1}],
               "widgets_values": [42, "fixed", 25, 7, "euler", "normal", 1]},
              {"id": 4, "type": "CheckpointLoaderSimple", "outputs": [{"name": "MODEL", "type": "MODEL", "links": [1]}],
               "widgets_values": ["mgwf_base_xl.safetensors"]}],
    "links": [[1, 4, 0, 3, 0, "MODEL"]],
    "groups": [], "config": {}, "extra": {}, "version": 0.4,
}


def combo(options: list[str], **extra) -> list:
    return [options, extra] if extra else [options]


def integer(minimum: int, maximum: int, default: int) -> list:
    return ["INT", {"default": default, "min": minimum, "max": maximum}]


def floating(default: float) -> list:
    return ["FLOAT", {"default": default}]


def text(multiline: bool) -> list:
    return ["STRING", {"multiline": multiline}]


def definition(required: dict, outputs: list[str], is_output: bool = False) -> dict:
    return {"input": {"required": required}, "output": outputs, "output_node": is_output}


SEED = integer(0, 18446744073709551615, 0)
OBJECT_INFO = {
    "KSampler": definition({"model": ["MODEL"], "seed": SEED, "steps": integer(1, 10000, 20), "cfg": floating(8.0),
                            "sampler_name": combo(["euler", "uni_pc"]), "scheduler": combo(["normal", "simple"]),
                            "positive": ["CONDITIONING"], "negative": ["CONDITIONING"], "latent_image": ["LATENT"],
                            "denoise": floating(1.0)}, ["LATENT"]),
    "KSamplerAdvanced": definition({"model": ["MODEL"], "add_noise": combo(["enable", "disable"]), "noise_seed": SEED,
                                    "steps": integer(1, 10000, 20), "cfg": floating(8.0),
                                    "sampler_name": combo(["euler", "uni_pc"]), "scheduler": combo(["normal", "simple"]),
                                    "positive": ["CONDITIONING"], "negative": ["CONDITIONING"],
                                    "latent_image": ["LATENT"], "start_at_step": integer(0, 10000, 0),
                                    "end_at_step": integer(0, 10000, 10000),
                                    "return_with_leftover_noise": combo(["disable", "enable"])}, ["LATENT"]),
    "CheckpointLoaderSimple": definition({"ckpt_name": combo([])}, ["MODEL", "CLIP", "VAE"]),
    "LoraLoader": definition({"model": ["MODEL"], "clip": ["CLIP"], "lora_name": combo([]),
                              "strength_model": floating(1.0), "strength_clip": floating(1.0)}, ["MODEL", "CLIP"]),
    "UNETLoader": definition({"unet_name": combo([]), "weight_dtype": combo(["default"])}, ["MODEL"]),
    "CLIPLoader": definition({"clip_name": combo([]), "type": combo(["wan"])}, ["CLIP"]),
    "VAELoader": definition({"vae_name": combo([])}, ["VAE"]),
    "CLIPVisionLoader": definition({"clip_name": combo([])}, ["CLIP_VISION"]),
    "CLIPVisionEncode": definition({"clip_vision": ["CLIP_VISION"], "image": ["IMAGE"],
                                    "crop": combo(["center", "none"])}, ["CLIP_VISION_OUTPUT"]),
    "CLIPTextEncode": definition({"text": text(True), "clip": ["CLIP"]}, ["CONDITIONING"]),
    "EmptyLatentImage": definition({"width": integer(16, 16384, 512), "height": integer(16, 16384, 512),
                                    "batch_size": integer(1, 4096, 1)}, ["LATENT"]),
    "EmptyHunyuanLatentVideo": definition({"width": integer(16, 16384, 848), "height": integer(16, 16384, 480),
                                           "length": integer(1, 16384, 25), "batch_size": integer(1, 4096, 1)},
                                          ["LATENT"]),
    "WanImageToVideo": definition({"positive": ["CONDITIONING"], "negative": ["CONDITIONING"], "vae": ["VAE"],
                                   "width": integer(16, 16384, 832), "height": integer(16, 16384, 480),
                                   "length": integer(1, 16384, 81), "batch_size": integer(1, 4096, 1),
                                   "clip_vision_output": ["CLIP_VISION_OUTPUT"], "start_image": ["IMAGE"]},
                                  ["CONDITIONING", "CONDITIONING", "LATENT"]),
    "ImageScale": definition({"image": ["IMAGE"], "upscale_method": combo(["nearest-exact", "lanczos"]),
                              "width": integer(0, 16384, 512), "height": integer(0, 16384, 512),
                              "crop": combo(["disabled", "center"])}, ["IMAGE"]),
    "VAEDecode": definition({"samples": ["LATENT"], "vae": ["VAE"]}, ["IMAGE"]),
    "VAEEncode": definition({"pixels": ["IMAGE"], "vae": ["VAE"]}, ["LATENT"]),
    "LoadImage": definition({"image": combo([], image_upload=True)}, ["IMAGE", "MASK"]),
    "SaveImage": definition({"images": ["IMAGE"], "filename_prefix": text(False)}, [], is_output=True),
    "SaveWEBM": definition({"images": ["IMAGE"], "filename_prefix": text(False), "codec": combo(["vp9", "av1"]),
                            "fps": floating(24.0), "crf": floating(32.0)}, [], is_output=True),
}

MODELS = {
    "mgwf_base_xl.safetensors": ("checkpoints", 3 * 1048576, "Apache-2.0"),
    "mgwf_edit_xl.safetensors": ("checkpoints", 3 * 1048576, "Apache-2.0"),
    "mgwf_detail_lora.safetensors": ("loras", 1048576, "MIT"),
    "mgwf_t2v_1b.safetensors": ("diffusion_models", 4 * 1048576, "Apache-2.0"),
    "mgwf_i2v_14b.safetensors": ("diffusion_models", 5 * 1048576, "Apache-2.0"),
    "mgwf_umt5_text.safetensors": ("text_encoders", 2 * 1048576, "Apache-2.0"),
    "mgwf_video_vae.safetensors": ("vae", 1048576, "Apache-2.0"),
    "mgwf_clip_vision.safetensors": ("clip_vision", 1048576, "MIT"),
}


def model_bytes(name: str, size: int, variant: str = "") -> bytes:
    pattern = hashlib.sha256((name + variant).encode("utf-8")).digest()
    return (pattern * (size // len(pattern) + 1))[:size]


def model_entry(name: str) -> dict:
    folder, size, licence = MODELS[name]
    return {"name": name, "folder_kind": folder, "bytes": size, "sha256": sha256(model_bytes(name, size)),
            "address": f"{MODEL_HOST}/{name}", "licence": licence}


def default_entry(mode: str, version: int, graph: dict, mapping: dict, models: list[str]) -> dict:
    """A manifest entry in the shape of MGWF-C-102: an image mode at its native size, so its graph holds its default."""
    video = mode in VIDEO_MODES
    native = VIDEO_NATIVE if video else IMAGE_NATIVE
    if not video:
        graph = with_size(graph, mapping, native)
    entry = {"id": f"default.{mode}", "version": version, "name": f"TurboLLM {mode.replace('_', ' ')}",
             "graph": graph, "mapping": mapping, "native": {"width": native[0], "height": native[1]},
             "presets": entry_presets(mode, native), "models": [model_entry(name) for name in models]}
    if video:
        entry.update(frames_per_second=16, frame_rule={"multiple": 4, "offset": 1})
    return entry


def with_size(graph: dict, mapping: dict, side_sizes: list[int]) -> dict:
    """The graph with every width and height target holding the given size."""
    sized = copy.deepcopy(graph)
    for field, value in zip(("width", "height"), side_sizes):
        for node_id, name in mapping[field]:
            sized[node_id]["inputs"][name] = value
    return sized


def entry_presets(mode: str, native: list[int]) -> list[dict]:
    if mode in VIDEO_MODES:
        offered, default = standard_presets(mode), default_preset_name(mode)
    else:
        bounds = side_range(mode)
        offered = native_presets(native, {"width": list(bounds), "height": list(bounds),
                                          "multiple": number("mgwf.size.multiple")})
        default = "square"
    return [{"name": preset["name"], "width": preset["size"][0], "height": preset["size"][1],
             "default": preset["name"] == default} for preset in offered]


def manifests() -> dict[str, dict]:
    sampler = {"seed": [["3", "seed"]], "steps": [["3", "steps"]]}
    prompts = {"prompt": [["6", "text"]], "negative_prompt": [["7", "text"]]}
    image = {**prompts, **sampler, "width": [["5", "width"]], "height": [["5", "height"]]}
    entries = {
        "text_to_image": default_entry("text_to_image", 1, text_to_image_graph(), image,
                                       ["mgwf_base_xl.safetensors"]),
        "image_to_image": default_entry("image_to_image", 1, scaled_image_to_image_graph(),
                                        {**prompts, **sampler, "input_image": [["12", "image"]],
                                         "width": [["14", "width"]], "height": [["14", "height"]]},
                                        ["mgwf_edit_xl.safetensors"]),
        "text_to_video": default_entry("text_to_video", 1, text_to_video_graph(),
                                       {**prompts, **sampler, "width": [["40", "width"]], "height": [["40", "height"]],
                                        "length": [["40", "length"]]},
                                       ["mgwf_t2v_1b.safetensors", "mgwf_umt5_text.safetensors",
                                        "mgwf_video_vae.safetensors"]),
        "image_to_video": default_entry("image_to_video", 1, image_to_video_graph(),
                                        {**prompts, **sampler, "input_image": [["52", "image"]],
                                         "width": [["50", "width"]], "height": [["50", "height"]],
                                         "length": [["50", "length"]]},
                                        ["mgwf_i2v_14b.safetensors", "mgwf_umt5_text.safetensors",
                                         "mgwf_video_vae.safetensors", "mgwf_clip_vision.safetensors"]),
    }
    lora_models = ["mgwf_base_xl.safetensors", "mgwf_detail_lora.safetensors"]
    same_models = default_entry("text_to_image", 2, graphs_with_steps(30), image, ["mgwf_base_xl.safetensors"])
    return {
        "manifest-v1.json": manifest(entries),
        "manifest-v2-same-models.json": manifest({**entries, "text_to_image": same_models}),
        "manifest-v2-new-model.json": manifest({**entries, "text_to_image": default_entry(
            "text_to_image", 2, lora_graph(), image, lora_models)}),
        "manifest-v3-new-model.json": manifest({**entries, "text_to_image": default_entry(
            "text_to_image", 3, lora_graph(), image, lora_models)}),
    }


def graphs_with_steps(steps: int) -> dict:
    return with_input(text_to_image_graph(), "3", "steps", steps)


def manifest(entries: dict) -> dict:
    return {"comfyui_version": "target", "built_in_listing": "object-info.json",
            "defaults": [entries[mode] for mode in ("text_to_image", "text_to_video", "image_to_image",
                                                    "image_to_video")]}


def card_states() -> dict[str, dict]:
    """The Workflows section states the layout goldens render and the app's test hook loads by name (MGWF-C-074)."""
    defaults = {mode: card_workflow(f"default.{mode}", "default", f"TurboLLM {mode.replace('_', ' ')}", 1, ready())
                for mode in ("text_to_image", "text_to_video", "image_to_image", "image_to_video")}
    all_ready = {mode: {"active": workflow["id"], "workflows": [workflow]} for mode, workflow in defaults.items()}
    waiting_default = {**defaults["image_to_video"], "waiting": {"version": 2, "readiness": missing(
        [("mgwf_i2v_motion_lora.safetensors", "loras")])}}
    mixed = {
        "text_to_image": {"active": "imported.portraits", "workflows": [
            defaults["text_to_image"],
            card_workflow("imported.portraits", "imported", "My portraits", 3, ready()),
            card_workflow("imported.lora", "imported", "Detail LoRA test", 1,
                          missing([("mgwf_detail_lora.safetensors", "loras")]))]},
        "text_to_video": {"active": "default.text_to_video", "workflows": [{**defaults["text_to_video"], "readiness": missing(
            [("mgwf_t2v_1b.safetensors", "diffusion_models"), ("mgwf_video_vae.safetensors", "vae")])}]},
        "image_to_image": {"active": "imported.inpaint", "workflows": [
            defaults["image_to_image"],
            card_workflow("imported.inpaint", "imported", "Inpaint with custom nodes", 2,
                          {**ready(), "state": "nodes_missing",
                           "missing_nodes": ["MgwfUltraSharpenAdvanced", "MgwfFaceRestoreWithCodeFormer"]})]},
        "image_to_video": {"active": "default.image_to_video", "workflows": [waiting_default]},
    }
    return {"cards-all-ready.json": {"may_write": True, "modes": all_ready},
            "cards-mixed.json": {"may_write": True, "modes": mixed}}


def card_workflow(workflow_id: str, kind: str, name: str, version: int, readiness: dict) -> dict:
    return {"id": workflow_id, "kind": kind, "name": name, "version": version, "readiness": readiness, "waiting": None}


def ready() -> dict:
    return {"state": "ready", "missing_models": [], "missing_nodes": [], "reason": None}


def missing(files: list[tuple[str, str]]) -> dict:
    return {**ready(), "state": "models_missing",
            "missing_models": [{"name": name, "folder_kind": folder} for name, folder in files]}


def model_files() -> dict[str, bytes]:
    files = {}
    for name, (_, size, _) in MODELS.items():
        files[name] = model_bytes(name, size)
        files[f"{name}.v2"] = model_bytes(name, size, ".v2")
        files[f"{name}.bad"] = model_bytes(name, size, ".bad")
    return files


def large_files() -> dict[str, bytes]:
    limit = number("mgwf.import.max_bytes")
    graph = as_json(text_to_image_graph()).rstrip(b"\n")
    long_string_overhead = len(b'{"1":{"class_type":"Note","inputs":{"text":""}}}')
    depth = (limit - len(b"{\"a\":}")) // 2
    return {
        "at-limit.json": graph + b" " * (limit - len(graph)),
        "over-limit.json": graph + b" " * (limit + 1 - len(graph)),
        "nodes-at-limit.json": as_json(chain_graph(number("mgwf.import.max_nodes"))),
        "nodes-over-limit.json": as_json(chain_graph(number("mgwf.import.max_nodes") + 1)),
        "deep-nesting.json": b"{" + b'"a":' + b"[" * depth + b"]" * depth + b"}",
        "long-string.json": (b'{"1":{"class_type":"Note","inputs":{"text":"'
                             + b"x" * (limit - long_string_overhead) + b'"}}}'),
    }


def chain_graph(count: int) -> dict:
    """A valid API graph of `count` nodes: a save node fed by a chain of image passes."""
    graph = {"1": node("LoadImage", image="example.png")}
    for index in range(2, count):
        graph[str(index)] = node("ImageInvert", image=link(str(index - 1)))
    graph[str(count)] = node("SaveImage", filename_prefix="TurboLLM", images=link(str(count - 1)))
    return graph


if __name__ == "__main__":
    sys.exit(main())
