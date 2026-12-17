"""Check or serve one library model with the pinned Strata release, and own its foreground server.

check: ask Strata's own import planner whether this install can run the file, and exit with its reason when it cannot.
serve: write Strata's run config for the file (setup.py, the same path the Strata app takes for files a person already has), then
       exec `strata serve` on 127.0.0.1 with the per-launch key TurboLLM passes in STRATA_API_KEY.
"""
import hashlib
import os
from pathlib import Path
import subprocess
import sys


def plan(control: Path, model: Path) -> dict:
    # Never import code from a model folder. All modules below come from the verified control archive.
    sys.path.insert(0, str(control))
    from strata_control import models

    result = models.plan_import(str(model))
    candidate = result.get("candidate_selection") or {}
    if result.get("file_set_status") != "plausible" or not candidate.get("setup_args_hint"):
        reasons = []
        for reason in result.get("plain_issues") or result.get("messages") or []:
            # Strata names an issue once per file ("<file>: <reason>") and once for the set: say each reason once.
            text = str(reason).removeprefix(model.name + ": ").strip()
            if text and text not in reasons:
                reasons.append(text)
        raise ValueError(" ".join(["Strata cannot run this file."] + [r[0].upper() + r[1:] + ("" if r.endswith(".") else ".") for r in reasons]))
    if candidate.get("launch_only"):
        messages = [str(m) for m in result.get("messages") or []]
        raise ValueError("This Strata release starts this model from its own terminal only. " + " ".join(messages))
    return result


def run_configs(state: Path) -> list:
    return [p for p in state.glob("strata-*.json")
            if not p.name.endswith(".shared-settings.json") and not p.name.endswith(".bak")]


def main():
    mode, root, selected, port, context = sys.argv[1:]
    control = Path(root).resolve()
    model = Path(selected).resolve()
    version = control.parent
    components = version / "components"
    # Strata reads its engines from here (installed by TurboLLM through `strata components install-file`), never the per-user folder.
    os.environ["STRATA_COMPONENTS_DIR"] = str(components)
    result = plan(control, model)
    if mode == "check":
        return
    # One folder per library file for what Strata prepares (run config, logs, any packed files). The config can start executables, so
    # only ever read our own.
    identity = hashlib.sha256(os.fsencode(model)).hexdigest()
    state = version.parent / "models" / identity
    state.mkdir(parents=True, exist_ok=True)
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("STRATA_", "PYTHON"))}
    # Setup reads a feed and installs any newer engine it lists. The install keeps the release's own signed feed, so setup finds the
    # pinned engines current and downloads none; if that feed cannot be read (expired, older than one seen), setup keeps the
    # installed engine.
    env.update(STRATA_CONTROL_INSTALL="1", STRATA_INSTALL_DIR=str(state), STRATA_COMPONENTS_DIR=str(components),
               STRATA_UPDATE_FEED=str(version / "feed"), PYTHONUTF8="1", PYTHONNOUSERSITE="1")
    before = {p: p.stat().st_mtime_ns for p in run_configs(state)}
    hint = [str(a) for a in result["candidate_selection"]["setup_args_hint"]]
    subprocess.run([sys.executable, str(control / "setup.py"), "--setup", "--yes", "--no-start", *hint,
                    "--data-dir", str(state), "--vision", "no", "--context", context, "--no-browser"],
                   env=env, cwd=control, check=True)
    configs = sorted(run_configs(state), key=lambda p: p.stat().st_mtime_ns, reverse=True)
    written = [p for p in configs if before.get(p) != p.stat().st_mtime_ns] or configs
    if not written:
        raise ValueError("Strata's setup finished without writing a run config for this model.")
    env["STRATA_API_KEY"] = os.environ["STRATA_API_KEY"]
    serve = [sys.executable, str(control / "strata.py"), "serve", "--profile", str(written[0]),
             "--host", "127.0.0.1", "--port", port, "--offline", "--shutdown-timeout", "2"]
    if os.name == "posix":
        os.chdir(control)
        os.execve(sys.executable, serve, env)
    sys.exit(subprocess.run(serve, env=env, cwd=control).returncode)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(f"Strata's setup failed (exit {error.returncode}). See the engine log above.")
    except Exception as error:  # noqa: BLE001 - the one line TurboLLM shows as the refusal
        sys.exit(str(error) or type(error).__name__)
