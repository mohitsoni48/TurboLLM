"""The size and complexity limits the approved quality profile configures (RTMD-C-107), compared with the spec's
`value:rtmd.module_max_lines` and `value:rtmd.function_max_complexity`, for RTMD-C-014.4 and RTMD-C-014.5.

Input: {"rules": the profile's Biome `linter.rules` object for the route modules (after its overrides)}
Output: {"moduleMaxLines": number or null, "countsBlankLines": bool, "functionMaxComplexity": number or null,
         "agreesWithSpec": bool}
A rule set to "off" (or absent), or a lines rule without `maxLines`, gives null. Biome's noExcessiveCognitiveComplexity threshold is 15 when the rule is
on without `maxAllowedComplexity`; noExcessiveLinesPerFile counts blank lines unless `skipBlankLines` is true. The
profile agrees with the spec only when both rules are on, blank lines are skipped and both numbers equal the spec's.
"""
from rtmd_spec_tables import number

BIOME_DEFAULT_COMPLEXITY = 15


def evaluate(profile: dict) -> dict:
    rules = profile["rules"]
    lines_rule = rule_options(rules.get("style", {}).get("noExcessiveLinesPerFile"))
    complexity_rule = rule_options(rules.get("complexity", {}).get("noExcessiveCognitiveComplexity"))
    module_max_lines = lines_rule.get("maxLines") if lines_rule is not None else None
    counts_blank_lines = not (lines_rule or {}).get("skipBlankLines", False)
    function_max_complexity = (complexity_rule.get("maxAllowedComplexity", BIOME_DEFAULT_COMPLEXITY)
                               if complexity_rule is not None else None)
    agrees = (module_max_lines == number("rtmd.module_max_lines") and not counts_blank_lines
              and function_max_complexity == number("rtmd.function_max_complexity"))
    return {"moduleMaxLines": module_max_lines, "countsBlankLines": counts_blank_lines,
            "functionMaxComplexity": function_max_complexity, "agreesWithSpec": agrees}


def rule_options(setting) -> dict | None:
    """The rule's options when it is on, or None when it is off or absent."""
    if setting is None or setting == "off":
        return None
    if isinstance(setting, str):
        return {}
    return None if setting.get("level") == "off" else setting.get("options", {})
