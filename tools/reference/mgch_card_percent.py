"""The percent a progress card shows as progress arrives (MGCH-C-031, MGCH-C-104, MGCH-C-109).

The card shows the maximum percent seen, through the parent's percent display rule (MGEN-C-085: a whole number from
0 to 100, rounded down); the progress bar's value is the same number.
Input: {"percents": the job's percent in each event or status read, in arrival order}.
Output: {"shown": the card's number after each arrival, "bar": the progress bar's value after each arrival}.
"""
from mgen_percent_display import shown_percent


def evaluate(progress: dict) -> dict:
    shown, highest = [], 0.0
    for percent in progress["percents"]:
        highest = max(highest, percent)
        shown.append(shown_percent(highest))
    return {"shown": shown, "bar": list(shown)}
