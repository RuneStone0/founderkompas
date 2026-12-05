#!/usr/bin/env python3
"""Assemble the static build in docs/ — the same front end, no server.

GitHub Pages serves this folder. The app detects `window.SC_STATIC` (set by
static-config.js) and switches to the localStorage mock in app.js, so accounts,
projects, invites and progress all work without an API — clearly labelled as a
static demo in the UI.

Everything is kept at paths that are relative to the document, because Pages
serves the site from /<repo>/ and absolute paths would 404.

Usage: python3 tools/build_static.py [--base-url https://user.github.io/repo/]
"""
import hashlib
import json
import os
import shutil
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC = os.path.join(BASE, "static")
OUT = os.path.join(BASE, "docs")
SITE = "https://founderkompas.dk/"

args = sys.argv[1:]
if "--base-url" in args:
    SITE = args[args.index("--base-url") + 1].rstrip("/") + "/"


def read(name):
    with open(os.path.join(STATIC, name), encoding="utf-8") as fh:
        return fh.read()


def write(rel, text):
    path = os.path.join(OUT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


if os.path.isdir(OUT):
    shutil.rmtree(OUT)
os.makedirs(OUT)

# ---- the app itself -----------------------------------------------------------
for name in ("styles.css", "app.js", "content.js"):
    write(name, read(name))

html = read("index.html")

# the flag that tells app.js there is no API to call
html = html.replace('<script src="content.js"></script>',
                    '<script src="static-config.js"></script>\n<script src="content.js"></script>')

# share cards live next to the page now, not on the production domain
html = html.replace('content="https://founderkompas.dk/static/og.png"', 'content="static/og.png"')
html = html.replace('<link rel="canonical" href="https://founderkompas.dk/">',
                    f'<link rel="canonical" href="{SITE}">')
html = html.replace('<meta property="og:url" content="https://founderkompas.dk/">',
                    f'<meta property="og:url" content="{SITE}">')
# GitHub Pages serves static assets with a ten minute cache, so app.js must change its URL on
# every build or a visitor keeps running last week's code until their cache expires.
ver = hashlib.sha256((read("app.js") + read("content.js") + read("styles.css")).encode()).hexdigest()[:10]
html = (html
        .replace('href="styles.css"', f'href="styles.css?v={ver}"')
        .replace('src="content.js"', f'src="content.js?v={ver}"')
        .replace('src="app.js"', f'src="app.js?v={ver}"'))
write("index.html", html)
# Pages has no rewrites; every route is in the hash, but a stray path still lands on the app
write("404.html", html)
write(".nojekyll", "")

write("static-config.js", "/* static hosting: no API — app.js uses the localStorage mock backend */\n"
                          "window.SC_STATIC = true;\n")

# ---- assets -------------------------------------------------------------------
os.makedirs(os.path.join(OUT, "static", "icons"), exist_ok=True)
for icon in os.listdir(os.path.join(STATIC, "icons")):
    shutil.copy2(os.path.join(STATIC, "icons", icon), os.path.join(OUT, "static", "icons", icon))
shutil.copy2(os.path.join(STATIC, "og.png"), os.path.join(OUT, "static", "og.png"))

# the manifest must be relative too, or "install" points at the domain root
manifest = json.loads(read("manifest.webmanifest"))
manifest["start_url"] = "./"
manifest["scope"] = "./"
for icon in manifest["icons"]:
    icon["src"] = icon["src"].lstrip("/")
write("manifest.webmanifest", json.dumps(manifest, indent=2) + "\n")

# ---- repo furniture -----------------------------------------------------------
for name in ("LICENSE", "README.md"):
    src = os.path.join(BASE, name)
    if os.path.exists(src):
        shutil.copy2(src, os.path.join(OUT, name))

total = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(OUT) for f in fs)
print(f"wrote {OUT} ({total/1024:.0f} KB, {len(os.listdir(OUT))} entries)")
