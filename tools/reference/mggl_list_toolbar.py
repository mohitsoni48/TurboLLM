"""The list toolbar beside the chat list in Chat and in Media (MGGL-W-005, MGGL-A-008, MGGL-C-111): the same controls
in the same order in both modes (collapse, search, new chat, new folder, import); the search field keeps its minimum
width, and buttons that do not fit beside it move, last first, into one `string:mggl.sidebar.more` menu, whose button
then follows the buttons left. The field's place and width depend only on the toolbar's width, never on the mode.

Input: {"mode": "chat" | "media", "inner_width", "gap", "button_width", "search_min_width"}, in CSS pixels.
Output: {"shown": buttons beside the field in order, "more": buttons in the menu in order, "search": {"left",
         "width"}} relative to the toolbar's inner left edge.
"""
BUTTONS = ["collapse", "new_chat", "new_folder", "import"]


def evaluate(toolbar: dict) -> dict:
    kept = next((count for count in range(len(BUTTONS), 0, -1)
                 if search_width(toolbar, count) >= toolbar["search_min_width"]), 0)
    shown = BUTTONS[:kept]
    left = toolbar["button_width"] + toolbar["gap"] if "collapse" in shown else 0
    return {"shown": shown, "more": BUTTONS[kept:],
            "search": {"left": round(left, 2), "width": round(search_width(toolbar, kept), 2)}}


def search_width(toolbar: dict, kept: int) -> float:
    slots = kept + (1 if kept < len(BUTTONS) else 0)
    return toolbar["inner_width"] - slots * (toolbar["button_width"] + toolbar["gap"])
