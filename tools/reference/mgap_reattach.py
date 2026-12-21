"""Open-request counting, the disconnect grace period and reattaching of image requests (MGAP-C-031, MGAP-C-050,
MGAP-C-104, MGAP-C-109).

Input: {"events": [...]} in time order, each with "at" (seconds):
  {"op": "request", "req", "caller", "fields": what reaches the job, as one comparable value, "key": optional}
  {"op": "disconnect", "req"}                 the client closes the connection
  {"op": "end", "job_of": req, "state": done | failed | cancelled}   the job ends by itself or by someone else
Output: {"requests": {req: {"job", "new_job", "answer": "images", "error:<state>" or null}},
         "jobs": {job: {"end": end state or null, "cancelled_by_grace": bool}}}.

A key is looked up among every job of the same caller; a request without a key is matched only against jobs whose
grace timer is running (awaiting reattach, or ended within their grace period). An attach stops the timer and drops
the fingerprint; the next drop of the open count to zero starts a fresh timer. Jobs are named j1, j2, ... in creation
order.
"""
from dataclasses import dataclass, field

from mgap_spec_tables import number


@dataclass
class ImageJob:
    name: str
    caller: str
    fields: object
    key: str | None
    open_requests: set = field(default_factory=set)
    end: str | None = None
    grace_deadline: float | None = None
    is_cancelled_by_grace: bool = False


class ReattachModel:
    def __init__(self, grace_s: int):
        self.grace_s = grace_s
        self.jobs: list[ImageJob] = []
        self.job_of: dict[str, ImageJob] = {}
        self.requests: dict[str, dict] = {}

    def apply(self, event: dict) -> None:
        self.fire_timers(event["at"])
        getattr(self, f"on_{event['op']}")(event)

    def fire_timers(self, now: float) -> None:
        for job in self.jobs:
            if job.grace_deadline is not None and job.grace_deadline <= now:
                job.grace_deadline = None
                if job.end is None and not job.open_requests:
                    job.end, job.is_cancelled_by_grace = "cancelled", True

    def on_request(self, event: dict) -> None:
        job = self.keyed_job(event) if event.get("key") is not None else self.awaiting_job(event)
        is_new = job is None
        if is_new:
            job = ImageJob(f"j{len(self.jobs) + 1}", event["caller"], event["fields"], event.get("key"))
            self.jobs.append(job)
        self.job_of[event["req"]] = job
        self.requests[event["req"]] = {"job": job.name, "new_job": is_new, "answer": None}
        if job.end is not None:
            self.requests[event["req"]]["answer"] = answer_of(job.end)
            return
        job.open_requests.add(event["req"])
        job.grace_deadline = None

    def keyed_job(self, event: dict) -> ImageJob | None:
        return next((j for j in self.jobs if j.caller == event["caller"] and j.key == event["key"]), None)

    def awaiting_job(self, event: dict) -> ImageJob | None:
        return next((j for j in self.jobs if j.grace_deadline is not None and j.caller == event["caller"]
                     and j.fields == event["fields"]), None)

    def on_disconnect(self, event: dict) -> None:
        job = self.job_of[event["req"]]
        if event["req"] not in job.open_requests:
            return
        job.open_requests.discard(event["req"])
        if not job.open_requests and job.end is None:
            job.grace_deadline = event["at"] + self.grace_s

    def on_end(self, event: dict) -> None:
        job = self.job_of[event["job_of"]]
        if job.end is not None:
            return
        job.end = event["state"]
        for request in job.open_requests:
            self.requests[request]["answer"] = answer_of(job.end)
        job.open_requests.clear()


def answer_of(end: str) -> str:
    return "images" if end == "done" else f"error:{end}"


def evaluate(scenario: dict) -> dict:
    model = ReattachModel(number("mgap.disconnect_grace_s"))
    for event in scenario["events"]:
        model.apply(event)
    model.fire_timers(float("inf"))
    return {"requests": model.requests,
            "jobs": {job.name: {"end": job.end, "cancelled_by_grace": job.is_cancelled_by_grace} for job in model.jobs}}
