"""Which frames of an item are judged and the verdict they give (MGNB-C-008, MGNB-C-104).

Input: {"media": "image" | "video", "frames": per-frame classifier scores of the whole item, in frame order, where
null stands for a frame that cannot be decoded; an image has exactly one frame}.
Output: {"judged": indices of the frames judged, "verdict": "safe" | "flagged" | "unchecked",
"reason": "undecodable" for unchecked, else ""}.

A video of n frames is judged on k = min(n, value:mgnb.video.sample_frames) frames at round(i * (n - 1) / (k - 1)),
i = 0 .. k - 1 (frame 0 alone when k is 1). Halves round up; with the starting value of 8 frames no index is a half.
A frame is flagged at or above value:mgnb.threshold. Any flagged frame gives flagged, else any undecodable frame gives
unchecked, else safe.
"""
from mgnb_spec_tables import number, ratio


def evaluate(item: dict) -> dict:
    frames = item["frames"]
    judged = [0] if item["media"] == "image" else sampled_indices(len(frames), number("mgnb.video.sample_frames"))
    verdict, reason = aggregate([frames[index] for index in judged], ratio("mgnb.threshold"))
    return {"judged": judged, "verdict": verdict, "reason": reason}


def sampled_indices(frame_count: int, sample_frames: int) -> list[int]:
    count = min(frame_count, sample_frames)
    if count == 1:
        return [0]
    return [round_half_up(index * (frame_count - 1), count - 1) for index in range(count)]


def round_half_up(numerator: int, denominator: int) -> int:
    return (2 * numerator + denominator) // (2 * denominator)


def aggregate(scores: list, threshold: float) -> tuple[str, str]:
    if any(score is not None and score >= threshold for score in scores):
        return "flagged", ""
    if any(score is None for score in scores):
        return "unchecked", "undecodable"
    return "safe", ""
