"""The workspace mode control's rows (MGGL-W-001, MGGL-A-008, MGGL-C-111): Chat, Code (not on Android), Routines when
on, and Media share one row of equal segments; the text classification entry, when the user has such a model, is a
full-width row below; while a text classification model has taken the workspace over, only that row is left. When the
row cannot show every label whole, every segment shows its icon only, with its label as accessible name and tooltip.

Input: {"inner_width": the control's inner width, "segments": work modes in order, for example ["chat", "code"],
        "text_classification": "none" | "present" | "takeover", "label_needs": {mode: width a segment needs to show
        its icon and whole label}}, in CSS pixels.
Output: {"rows": [[{"mode", "width", "label_shown"}]]}, widths rounded to 0.01.
"""


def evaluate(control: dict) -> dict:
    full_width = [{"mode": "text_classification", "width": round(control["inner_width"], 2), "label_shown": True}]
    if control["text_classification"] == "takeover":
        return {"rows": [full_width]}
    rows = [work_row(control)]
    if control["text_classification"] == "present":
        rows.append(full_width)
    return {"rows": rows}


def work_row(control: dict) -> list:
    modes = control["segments"] + ["media"]
    width = control["inner_width"] / len(modes)
    labels_fit = all(control["label_needs"][mode] <= width for mode in modes)
    return [{"mode": mode, "width": round(width, 2), "label_shown": labels_fit} for mode in modes]
