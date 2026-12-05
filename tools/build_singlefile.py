#!/usr/bin/env python3
"""Inline CSS + JS into one portable HTML file (works from file://, email, USB stick).

Output: preview.html in the site root.
"""
import os

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC = os.path.join(BASE, "static")
OUT = os.path.join(BASE, "preview.html")


def read(name):
    with open(os.path.join(STATIC, name), encoding="utf-8") as fh:
        return fh.read()


html = read("index.html")
html = html.replace('<link rel="stylesheet" href="styles.css">', "<style>\n" + read("styles.css") + "\n</style>")
html = html.replace('<script src="content.js"></script>\n<script src="app.js"></script>',
                    "<script>\n" + read("content.js") + "\n</script>\n<script>\n" + read("app.js") + "\n</script>")

with open(OUT, "w", encoding="utf-8") as fh:
    fh.write(html)

print("wrote", OUT, os.path.getsize(OUT), "bytes")
