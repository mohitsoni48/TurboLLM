"""Contrast of the tile menu button's icon against the colour behind it (MGGL-C-065.4): the relative-luminance ratio
of the two sRGB colours, which must be at least 3 to 1.

Input: {"icon": "#rrggbb", "behind": "#rrggbb"}, each sampled from the capture (the icon's stroke colour, and the
        caption strip beside the icon).
Output: {"ratio": rounded to 0.01, "passes": ratio at least 3}.
"""
MINIMUM_RATIO = 3.0


def evaluate(colours: dict) -> dict:
    lighter, darker = sorted((luminance(colours["icon"]), luminance(colours["behind"])), reverse=True)
    ratio = (lighter + 0.05) / (darker + 0.05)
    return {"ratio": round(ratio, 2), "passes": ratio >= MINIMUM_RATIO}


def luminance(hex_colour: str) -> float:
    red, green, blue = (int(hex_colour[index:index + 2], 16) / 255 for index in (1, 3, 5))
    return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)


def linear(channel: float) -> float:
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4
