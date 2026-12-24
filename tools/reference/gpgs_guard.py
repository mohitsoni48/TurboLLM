"""The ComfyUI GPU guard as its callers observe it: today's guard (GPGS-C-001 to GPGS-C-009) and the split guard,
which keeps all of it and follows MGEN-C-036 and MGEN-C-116 for the reload outcome (GPGS-C-010).

Input: {
  "build": "today" | "split" | absent,                          absent: both builds give the same effects and reads
  "settings": {"gate": bool, "gate_node_path": bool, "cache": bool, "selected": engine id},
  "engines": {engine id: {"binary": path, "exists": bool}},      the engine registry
  "engine": {"state": "stopped" | "starting" | "running" | "stopping", "opts": opts | null, "unreported": bool},
  "auto_tune": bool,                                            an auto-tune run is in progress at the start
  "lease": {"minutes": number | null, "env": text | null},      construction value, TURBOLLM_COMFY_LEASE_MIN
  "ops": [op, ...]}
opts: {"model", "engine", "engine_name", "binary", "options", "eligible"}; eligible: its prompt cache may be saved.
Ops:
  {"op": "acquire", "holder": "queue" | "gateNode", "unload": "instant" | "held", "save": "ok" | "fail"}
      "held": the unload this acquire starts ends only at the next unload_done
  {"op": "unload_done"}
  {"op": "release", "holder", "user_load_before_spawn": opts, "acquire_before_spawn": holder,
   "stop_before_settle": bool, "release_before_settle": holder, "acquire_before_running": holder,
   "start_rejects": text}
      before the reload spawns, a user load of opts runs and then an acquire by the named holder lands; the guard
      is stopped and that holder releases again before the refused reload settles; or an acquire lands after the
      spawn and before the model runs; start_rejects: the engine's start of the reload rejects with that message
  {"op": "renew", "holder"}  {"op": "advance", "ms"}  {"op": "stop_guard"}
  {"op": "set", "gate" | "selected": value}  {"op": "engine_removed", "engine"}
  {"op": "engine_moved", "engine", "binary", "exists"}
  {"op": "user_load", "opts"}       a load reaches its pre-start check (the engine stops what runs first)
  {"op": "defer_load", "opts"}      a load asks the guard to defer it
  {"op": "routine_restore", "routine_model", "opts"}
  {"op": "read"}  {"op": "read_lease"}
Output: {"effects": [text, ...], "reads": [object, ...]}. The manual clock starts at 1 000 000 ms.
The split reports a reload that cannot run on its engine as the effect "reload failed <model> (<options>): <reason>":
one log line naming the model and the reason, the engine's failed-load state with the reason, and a reload failure
with the model, its load options and the reason (MGEN-C-116). Today's guard only logs it.
"""
import math

PAUSED_TEXT = "ComfyUI is rendering — model loading is paused until its queue finishes."
STOPPING_TEXT = "the daemon is stopping"
DEFAULT_LEASE_MINUTES = 30
CLOCK_START_MS = 1_000_000
ACTIVE_STATES = ("running", "starting", "stopping")


def evaluate(scenario: dict) -> dict:
    guard = GuardModel(scenario)
    for op in scenario["ops"]:
        guard.apply(op)
    return {"effects": guard.effects, "reads": guard.reads}


def not_selected_text(engine_name: str) -> str:
    return f"{engine_name} is no longer the selected engine"


def engine_gone_text(engine_name: str) -> str:
    return (f"{engine_name} was updated or removed while ComfyUI was rendering, so the model was not loaded again. "
            "Load it from Models.")


def lease_length_ms(lease: dict) -> int:
    """The construction value wins; else a positive, finite environment value; else 30 minutes."""
    if lease.get("minutes") is not None:
        return max(1, int(lease["minutes"] * 60_000))
    try:
        minutes = float(lease.get("env") or "")
    except ValueError:
        minutes = 0.0
    is_usable = math.isfinite(minutes) and minutes > 0
    return int((minutes if is_usable else DEFAULT_LEASE_MINUTES) * 60_000)


def cache_key(opts: dict) -> str:
    return f"{opts['model']}|{opts['binary']}|{opts['options']}"


class GuardModel:
    def __init__(self, scenario: dict):
        build = scenario.get("build", "split")
        if build not in ("today", "split"):
            raise ValueError(f"unknown build {build!r}")
        self.follows_reload_outcome_rule = build == "split"
        self.settings = dict(scenario["settings"])
        self.engines = {engine_id: dict(entry) for engine_id, entry in scenario.get("engines", {}).items()}
        engine = scenario["engine"]
        self.state = engine["state"]
        self.running = engine.get("opts")
        self.is_unreported = engine.get("unreported", False)
        self.error = None
        self.restart = None
        self.is_auto_tuning = scenario.get("auto_tune", False)
        self.lease_ms = lease_length_ms(scenario.get("lease", {}))
        self.now = CLOCK_START_MS
        self.holders: list[str] = []
        self.leases: dict[str, int] = {}
        self.is_held = self.is_unloading = self.is_stopped = False
        self.suspended = None
        self.suspended_reports = False
        self.cached = None
        self.pending = None
        self.acquires = 0
        self.last_signal = None
        self.effects: list[str] = []
        self.reads: list[dict] = []

    def apply(self, op: dict) -> None:
        handlers = {
            "acquire": self.acquire, "unload_done": lambda _: self.finish_unload(), "release": self.release,
            "renew": self.renew, "advance": self.advance, "stop_guard": lambda _: self.stop(),
            "set": self.change_settings, "engine_removed": lambda o: self.engines.pop(o["engine"], None),
            "engine_moved": self.move_engine, "user_load": self.user_load, "defer_load": self.defer_load,
            "routine_restore": self.routine_restore, "read": lambda _: self.reads.append(self.read()),
            "read_lease": lambda _: self.reads.append({"lease_ms": self.lease_ms}),
        }
        handlers[op["op"]](op)

    def counts(self) -> bool:
        return "queue" in self.holders or self.settings["gate"]

    def is_claimed(self) -> bool:
        return (self.is_held or self.is_unloading or bool(self.holders)) and self.counts()

    def is_blocked(self) -> bool:
        return self.is_held and self.counts()

    def has_paused_load(self) -> bool:
        return self.state == "error" and self.error == PAUSED_TEXT

    def acquire(self, op: dict) -> None:
        holder = op["holder"]
        if holder == "gateNode" and not self.settings["gate"]:
            return
        self.acquires += 1
        self.last_signal = self.now
        self.leases[holder] = self.now + self.lease_ms
        if holder not in self.holders:
            self.holders.append(holder)
        if self.is_held or self.is_unloading:
            return
        self.unload(op.get("save", "ok"))
        if op.get("unload", "instant") == "held":
            self.is_unloading = True
            return
        self.finish_unload()

    def unload(self, save: str) -> None:
        was_tuning = self.is_auto_tuning
        if was_tuning:
            self.is_auto_tuning = False
            self.effects.append("cancel auto-tune")
        self.cached = None
        if self.state in ACTIVE_STATES:
            keeps = not was_tuning and self.state in ("running", "starting")
            self.stop_primary(self.running if keeps else None, save)
        self.effects.append("stop pool slots")

    def stop_primary(self, opts: dict | None, save: str) -> None:
        is_suspending = opts is not None and self.suspended is None
        if is_suspending:
            self.suspended = opts
            self.suspended_reports = False
        if self.state == "running" and opts and self.settings["cache"] and opts["eligible"]:
            self.effects.append(f"save cache {opts['model']}")
            self.cached = cache_key(opts) if save == "ok" else None
        self.effects.append(f"stop {self.running['model'] if self.running else 'engine'}")
        if is_suspending and self.is_unreported:
            self.suspended_reports = True
        self.state, self.running, self.is_unreported = "stopped", None, False

    def finish_unload(self) -> None:
        self.is_unloading = False
        if self.holders:
            self.is_held = True
            self.effects.append("held")
        elif self.suspended or self.pending or self.has_paused_load():
            self.release_all({})

    def release(self, op: dict) -> None:
        holder = op["holder"]
        self.leases.pop(holder, None)
        self.last_signal = self.now
        if holder in self.holders:
            self.holders.remove(holder)
        if not self.holders and not self.is_unloading and (self.is_held or self.suspended or self.pending):
            self.release_all(op)

    def release_all(self, op: dict) -> None:
        self.is_held = False
        self.effects.append("not held")
        if self.pending:
            deferred, self.pending = self.pending, None
            if self.has_paused_load():
                self.clear_paused_load()
            self.suspended, self.suspended_reports, self.cached = None, False, None
            self.reload(deferred, None, True, op)
            return
        opts, reports, cached = self.suspended, self.suspended_reports, self.cached
        self.suspended, self.suspended_reports, self.cached = None, False, None
        self.reload(opts, cached, reports, op)

    def reload(self, opts: dict | None, cached: str | None, reports: bool, op: dict) -> None:
        render = self.acquires
        if self.has_paused_load():
            self.resume_paused_load(render, op)
            return
        if opts is None or not self.is_reloadable(opts):
            return
        start = self.on_engine_now(opts)
        outcome = self.check_spawn(start, op)
        if outcome == "render":
            self.keep_refused_reload(opts, cached, reports, op)
        if outcome != "spawned":
            return
        self.effects.append(f"start {start['model']} on {start['binary']}{' reported' if reports else ''}")
        self.settle_start(start, cached, reports, render, op)

    def keep_refused_reload(self, opts: dict, cached: str | None, reports: bool, op: dict) -> None:
        """A refused reload stays the one to load, unless the refusing acquire suspended a model loaded since. The
        split starts it again when no holder is left by the time the refusal settles (MGEN-C-116)."""
        if op.get("stop_before_settle"):
            self.stop()
        if op.get("release_before_settle"):
            self.release({"holder": op["release_before_settle"]})
        if not self.suspended:
            self.suspended, self.suspended_reports, self.cached = opts, reports, cached
        if self.follows_reload_outcome_rule and self.may_start_kept_reload():
            kept, kept_reports, kept_cache = self.suspended, self.suspended_reports, self.cached
            self.suspended, self.suspended_reports, self.cached = None, False, None
            self.reload(kept, kept_cache, kept_reports, {})

    def may_start_kept_reload(self) -> bool:
        """No holder is left, nothing is unloading and the guard still runs."""
        return not (self.holders or self.is_held or self.is_unloading or self.is_stopped)

    def settle_start(self, start: dict, cached: str | None, reports: bool, render: int, op: dict) -> None:
        self.state, self.running, self.is_unreported = "starting", start, reports
        if op.get("acquire_before_running"):
            self.acquire({"holder": op["acquire_before_running"]})
        else:
            self.state, self.is_unreported = "running", False
            self.notice_reloaded(start, render)
        if self.acquires != render:
            if cached and self.suspended == start and self.cached is None:
                self.cached = cached
            return
        if cached and cache_key(start) == cached:
            self.effects.append(f"restore cache {start['model']}")

    def resume_paused_load(self, render: int, op: dict) -> None:
        recorded = self.restart
        if not self.is_reloadable(recorded):
            return
        resume = self.on_engine_now(recorded)
        self.restart = resume
        outcome = self.check_spawn(resume, op)
        if outcome == "render":
            self.error = PAUSED_TEXT
        if outcome != "spawned":
            return
        self.effects.append(f"resume {resume['model']} on {resume['binary']}")
        self.state, self.running, self.error = "running", resume, None
        self.notice_reloaded(resume, render)

    def check_spawn(self, start: dict, op: dict) -> str:
        """'spawned', 'render' (refused by a new render) or 'failed' (logged)."""
        if op.get("user_load_before_spawn"):
            self.user_load({"opts": op["user_load_before_spawn"]})
        if op.get("acquire_before_spawn"):
            self.acquire({"holder": op["acquire_before_spawn"]})
        if self.is_stopped:
            return self.fail_reload(STOPPING_TEXT)
        if self.is_claimed():
            return "render"
        registered = self.engines.get(start["engine"])
        if registered is None or registered["binary"] != start["binary"]:
            if self.follows_reload_outcome_rule:
                self.report_reload_failure(start, engine_gone_text(start["engine_name"]))
                return "failed"
            return self.fail_reload(engine_gone_text(start["engine_name"]))
        if op.get("start_rejects"):
            return self.fail_reload(op["start_rejects"])
        return "spawned"

    def fail_reload(self, message: str) -> str:
        if self.has_paused_load():
            self.error = message
        self.effects.append(f"warn reload failed: {message}")
        return "failed"

    def notice_reloaded(self, opts: dict, render: int) -> None:
        if self.acquires == render and self.state == "running":
            self.effects.append(f"notice reloaded {opts['model']} {opts['engine']}")

    def is_reloadable(self, opts: dict) -> bool:
        """Only on the selected engine; a paused load's text is cleared either way when it is not."""
        if self.settings["selected"] == opts["engine"]:
            return True
        if self.follows_reload_outcome_rule:
            self.clear_paused_load_if_any()
            self.report_reload_failure(opts, not_selected_text(opts["engine_name"]))
            return False
        self.effects.append(f"log not reloading {opts['model']}: {opts['engine_name']} not selected")
        self.clear_paused_load_if_any()
        return False

    def report_reload_failure(self, opts: dict, reason: str) -> None:
        self.state, self.running, self.error = "error", None, reason
        self.effects.append(f"reload failed {opts['model']} ({opts['options']}): {reason}")

    def on_engine_now(self, opts: dict) -> dict:
        registered = self.engines.get(opts["engine"])
        if registered is None or registered["binary"] == opts["binary"] or not registered["exists"]:
            return opts
        return {**opts, "binary": registered["binary"]}

    def clear_paused_load_if_any(self) -> None:
        if self.has_paused_load():
            self.clear_paused_load()

    def clear_paused_load(self) -> None:
        self.state, self.error = "stopped", None
        self.effects.append("clear paused text")

    def renew(self, op: dict) -> None:
        if op["holder"] in self.holders:
            self.leases[op["holder"]] = self.now + self.lease_ms

    def advance(self, op: dict) -> None:
        target = self.now + op["ms"]
        while self.leases and min(self.leases.values()) <= target:
            holder = min(self.leases, key=self.leases.get)
            self.now = self.leases[holder]
            self.effects.append(f"warn lease expired {holder}")
            self.release({"holder": holder})
        self.now = target

    def stop(self) -> None:
        self.is_stopped = True
        self.leases.clear()

    def change_settings(self, op: dict) -> None:
        self.settings.update({key: value for key, value in op.items() if key != "op"})

    def move_engine(self, op: dict) -> None:
        self.engines[op["engine"]] = {"binary": op["binary"], "exists": op["exists"]}

    def user_load(self, op: dict) -> None:
        opts = op["opts"]
        if self.state in ACTIVE_STATES:
            self.effects.append(f"stop {self.running['model']} for the load")
        self.restart = opts
        if self.is_claimed():
            self.state, self.running, self.error = "error", None, PAUSED_TEXT
            self.effects.append(f"paused {opts['model']}")
            return
        self.state, self.running, self.error = "running", opts, None
        self.effects.append(f"load {opts['model']}")

    def defer_load(self, op: dict) -> None:
        if not self.is_claimed():
            self.effects.append(f"load at once {op['opts']['model']}")
            return
        self.pending = op["opts"]
        self.effects.append(f"deferred {op['opts']['model']}")

    def routine_restore(self, op: dict) -> None:
        self.effects.append(f"routine restore {str(self.takes_routine_restore(op)).lower()}")

    def takes_routine_restore(self, op: dict) -> bool:
        if not self.is_blocked():
            return False
        if self.has_paused_load():
            if self.restart["model"] != op["routine_model"]:
                return False
            self.clear_paused_load()
        if self.suspended and self.suspended["model"] != op["routine_model"]:
            return False
        self.suspended, self.suspended_reports, self.cached = op["opts"], False, None
        return True

    def read(self) -> dict:
        blocked = self.is_blocked()
        return {
            "enabled": self.settings["gate"],
            "installed": self.settings["gate_node_path"],
            "held": blocked,
            "blocked": blocked,
            "suspended_model_key": self.suspended["model"] if self.suspended else None,
            "last_signal_ago_ms": None if self.last_signal is None else self.now - self.last_signal,
            "holders": list(self.holders),
            "claimed": self.is_claimed(),
            "loads_on_release": self.model_loaded_on_release(),
            "deferred": self.pending["model"] if self.pending else None,
        }

    def model_loaded_on_release(self) -> str | None:
        if not self.is_claimed():
            return None
        loads = self.restart if self.has_paused_load() else self.suspended
        return loads["model"] if loads and self.settings["selected"] == loads["engine"] else None
