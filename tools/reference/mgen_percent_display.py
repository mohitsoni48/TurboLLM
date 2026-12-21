"""The percent display rule of MGEN-C-085 and MGEN-C-114: a shown percent is a whole number from 0 to 100, rounded
down, so 100 appears only once rendering has finished. Locale formatting is applied to this number.

Input: {"percent": the percent carried by the event stream or status read, possibly fractional}.
Output: {"shown": whole number}.
"""
import math


def evaluate(job: dict) -> dict:
    return {"shown": shown_percent(job["percent"])}


def shown_percent(percent: float) -> int:
    return min(100, max(0, math.floor(percent)))
