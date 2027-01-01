"""Judge of one event channel connection's recorded timeline (ERRS-C-014, ERRS-C-015, ERRS-C-110), used on the
channel-ending flows.

Input: {"timeline": entries in the order the channel driver recorded them, each one of:
          "bus_subscribe", "bus_release"            the invalidation bus subscription
          "relay_subscribe", "relay_release"        the media relay's subscription to media events
          "keepalive_start", "keepalive_stop"       the keep-alive timer
          "write:connected", "write:snapshot", "write:event", "write:key", "write:keepalive"   writes attempted
          "page_left", "relay_closed", "stream_ended"   what can end the connection}
The connection ends at the first of page_left, relay_closed and stream_ended.
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  not_released     the connection ended and some subscription or timer has fewer releases than starts
  released_twice   some subscription or timer has more releases than starts
  not_ended        the relay closed with the page still there and the stream did not end after it
  write_after_end  a keep-alive or change key write was attempted after the connection ended (the writes ERRS-C-014.1
                   and ERRS-C-015.3 name; a snapshot write racing the end is not judged here)
  out_of_order     the snapshot was written before the connected line, or an event before the snapshot
"""
ENDINGS = ("page_left", "relay_closed", "stream_ended")
HELD = (("bus_subscribe", "bus_release"), ("relay_subscribe", "relay_release"), ("keepalive_start", "keepalive_stop"))
WRITE = "write:"
AFTER_END_WRITES = ("write:keepalive", "write:key")


def evaluate(case: dict) -> dict:
    timeline = case["timeline"]
    end = next((index for index, entry in enumerate(timeline) if entry in ENDINGS), None)
    violations = set()
    for start, release in HELD:
        started, released = timeline.count(start), timeline.count(release)
        if end is not None and released < started:
            violations.add("not_released")
        if released > started:
            violations.add("released_twice")
    if is_relay_close_unended(timeline):
        violations.add("not_ended")
    if end is not None and any(entry in AFTER_END_WRITES for entry in timeline[end + 1:]):
        violations.add("write_after_end")
    if is_out_of_order(timeline):
        violations.add("out_of_order")
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}


def is_relay_close_unended(timeline: list[str]) -> bool:
    if "relay_closed" not in timeline:
        return False
    closed_at = timeline.index("relay_closed")
    page_gone = "page_left" in timeline[:closed_at]
    return not page_gone and "stream_ended" not in timeline[closed_at:]


def is_out_of_order(timeline: list[str]) -> bool:
    writes = [entry for entry in timeline if entry.startswith(WRITE)]
    return (precedes(writes, "write:snapshot", "write:connected")
            or precedes(writes, "write:event", "write:snapshot"))


def precedes(writes: list[str], later: str, earlier: str) -> bool:
    """Whether `later` is written while `earlier` has not been written yet."""
    return later in writes and (earlier not in writes or writes.index(later) < writes.index(earlier))
