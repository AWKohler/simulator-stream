#!/usr/bin/env python3
"""no-widgets IconState.plist: take the widgets off a (stopped) phone's home screen.
Their extensions do not run here, so each would be an empty white box. Prints how many were taken off."""
import plistlib
import sys


def widget(icon):
    return isinstance(icon, dict) and icon.get("elementType") == "widget"


def strip(icons):
    """The icons without widgets, nor stacks that only held widgets."""
    kept, gone = [], 0
    for icon in icons:
        if widget(icon):
            gone += 1
            continue
        if isinstance(icon, dict) and icon.get("elements") and all(map(widget, icon["elements"])):
            gone += len(icon["elements"])
            continue
        kept.append(icon)
    return kept, gone


path = sys.argv[1]
with open(path, "rb") as f:
    raw = f.read()
state = plistlib.loads(raw)
total = 0
for part in (state, state.get("today")):
    if not isinstance(part, dict):  # an iPhone without a Today page has an empty list
        continue
    pages = part.get("iconLists", [])
    for i, page in enumerate(pages):
        pages[i], gone = strip(page)
        total += gone
if total:
    fmt = plistlib.FMT_BINARY if raw.startswith(b"bplist") else plistlib.FMT_XML
    with open(path, "wb") as f:
        plistlib.dump(state, f, fmt=fmt)
print(total)
