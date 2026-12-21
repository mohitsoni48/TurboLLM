"""The generation queue of MGEN-C-020 to MGEN-C-022 and MGEN-C-103: FIFO by acceptance, one job runs at a time.

Input: {"ops": [...]} with
  {"op": "submit", "job": name, "credential": identity, "key": request key or absent}
  {"op": "fill", "count": n}         n set-up submissions with generated names, no key and no answer
  {"op": "end", "job": name}         the running job ends (done, failed)
  {"op": "cancel", "job": name}      a queued or running job is cancelled
Output: {"answers": one per submit ({"job", "ahead"} or {"refused": "queue_full"}), "started": names in start
order, "ahead": jobs-ahead count of every job still waiting, "length": queued plus running}.
The running job counts as ahead of every queued job.
"""
from mgen_spec_tables import number


def evaluate(scenario: dict) -> dict:
    queue = GenerationQueue(number("mgen.queue.max_jobs"))
    answers = []
    for op in scenario["ops"]:
        answers += queue.apply(op)
    return {"answers": answers, "started": queue.started, "ahead": queue.ahead_counts(), "length": len(queue.jobs)}


class GenerationQueue:
    def __init__(self, max_jobs: int):
        self.max_jobs = max_jobs
        self.jobs: list[str] = []
        self.started: list[str] = []
        self.keyed: dict[tuple[str, str], str] = {}
        self.filled = 0

    def apply(self, op: dict) -> list[dict]:
        if op["op"] == "submit":
            return [self.submit(op["job"], op["credential"], op.get("key"))]
        if op["op"] == "fill":
            for _ in range(op["count"]):
                self.submit(self.next_fill_name(), "owner", None)
            return []
        self.remove(op["job"])
        return []

    def submit(self, job: str, credential: str, key: str | None) -> dict:
        if key is not None and (credential, key) in self.keyed:
            existing = self.keyed[(credential, key)]
            return {"job": existing, "ahead": self.ahead_of(existing)}
        if len(self.jobs) >= self.max_jobs:
            return {"refused": "queue_full"}
        if key is not None:
            self.keyed[(credential, key)] = job
        self.jobs.append(job)
        self.start_front()
        return {"job": job, "ahead": self.ahead_of(job)}

    def remove(self, job: str) -> None:
        self.jobs.remove(job)
        self.start_front()

    def start_front(self) -> None:
        if self.jobs and self.jobs[0] not in self.started:
            self.started.append(self.jobs[0])

    def ahead_of(self, job: str) -> int:
        return self.jobs.index(job) if job in self.jobs else 0

    def ahead_counts(self) -> dict[str, int]:
        return {job: index for index, job in enumerate(self.jobs) if index > 0}

    def next_fill_name(self) -> str:
        self.filled += 1
        return f"fill-{self.filled}"
