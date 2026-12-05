#!/usr/bin/env python3
"""Regenerate static/content.js from content.json (the file:// demo bundle)."""
import io, json, os

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = os.path.join(BASE, "content.json")
dst = os.path.join(BASE, "static", "content.js")

with io.open(src, encoding="utf-8") as fh:
    data = json.load(fh)

with io.open(dst, "w", encoding="utf-8") as fh:
    fh.write("/* generated from content.json - run tools/build_content.py after editing */\n")
    fh.write("window.SC_CONTENT = ")
    json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
    fh.write(";\n")

print("wrote", dst, os.path.getsize(dst), "bytes")
