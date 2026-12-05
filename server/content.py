"""The bilingual content file, loaded once and served to both the UI and the API.

`content.json` is the single source: the browser gets it from /api/v1/content (connected mode)
or from the generated static/content.js (file:// demo mode). tools/build_content.py compiles
one into the other, so there is no second copy to drift.
"""

import json
import os

from .settings import BASE

_PATH = os.path.join(BASE, "content.json")

with open(_PATH, encoding="utf-8") as fh:
    CONTENT = json.load(fh)

CONTROL_IDS = {c["id"] for c in CONTENT["controls"]}
GROUPS = {g["id"]: g for g in CONTENT["groups"]}


def version() -> str:
    """Content revision for cache-busting and for the e2e baseline."""
    return f"{len(CONTROL_IDS)}c-{len(CONTENT.get('vendors', []))}v-{CONTENT.get('version', '1.0')}"
