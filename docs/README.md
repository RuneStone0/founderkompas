# Founderkompas

**Fewer dead ends on the way to your first customer.**

A free, bilingual (English/Danish) checklist and decision tree for launching a startup in
Denmark: the 18 controls that keep you out of the early, expensive mistakes — written as things
you can tick off, not as advice you have to interpret.

![The controls board](screenshot.png)

## What's in it

| | |
|---|---|
| **18 controls** | Grouped *basic / foundation / organisation*, each with what it costs to skip it, how to do it, and the mistake people actually make. Progress is per project, not per browser tab. |
| **Decision tree** | The three forks that kill most young companies — does anyone pay, is ownership written down, can you afford to be wrong — drawn as a map that runs out on purpose. |
| **Compass** | One rose, four readings: the same controls seen as CEO, CTO, COO and CFO. |
| **Vendor directory** | Danish banking, payments, accounting, legal and insurance, with what each really costs at the start. |
| **Entity guide** | I/S, ApS and A/S side by side: capital, cost, liability, when each one is the wrong answer. |
| **English and Danish** | Every string, both languages. |

## Two ways to run it

### 1. Static demo — no server

The build in [`docs/`](docs/), as served by GitHub Pages. Everything works, but there is no
backend: accounts, sessions, projects, invites and progress live in your browser's
`localStorage`, and the UI says so on every screen that matters. Passwords are salted and
SHA-256 hashed before they are stored, but the trust boundary is the browser — anyone with
devtools can read and edit their own data, and clearing site data deletes the account.
**That is fine for a demo and not fine for anything real.**

```bash
python3 tools/build_content.py     # content.json → static/content.js
python3 tools/build_static.py      # → docs/
python3 -m http.server -d docs 8000
```

A seeded account is created on first load: `demo@founderkompas.dk` / `demo1234`.

### 2. Full app — FastAPI + SQLite

Real server-side sessions, one SQLite row per project so progress is shared between members,
invite emails, feedback delivery.

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
SC_SECRET="$(python3 -c 'import secrets;print(secrets.token_urlsafe(32))')" \
SC_SEED_DEMO=1 python3 app.py         # http://localhost:8787
```

Or with Docker:

```bash
docker build -t founderkompas .
docker run -p 8787:8787 -v founderkompas-data:/data \
  -e SC_SECRET="$(openssl rand -base64 32)" founderkompas
```

| Env | Default | What it does |
|---|---|---|
| `SC_SECRET` | `dev-only-change-me` | Signs the session cookie. Must be ≥8 chars; use a real random value. |
| `SC_DB` | `./data.db` | SQLite file. |
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Where it listens. |
| `SC_SEED_DEMO` | off | Seeds `demo` / `demo` on first boot. |
| `SC_FEEDBACK_TO` | `rtk@rtk-cv.dk` | Where the feedback form posts. |
| `SC_SMTP_HOST`, `_PORT`, `_USER`, `_PASSWORD`, `_TLS` | empty / `465` / `ssl` | Leave empty to keep feedback in SQLite instead of mailing it. |

## Content model

All copy lives in `content.json`: the 18 controls, the decision tree (plain rows with `parent`
pointers), vendors, entity rows and every UI string in both languages.
`tools/build_content.py` turns it into `static/content.js`, so one file drives both builds.
Editing the product usually means editing that one file.

The decision tree is drawn with three SVG geometries (wide, mid, phone) from the same node list,
because one drawing cannot stay legible from 390px to 1400px.

## Layout

```
app.py                  FastAPI backend: auth, progress, invites, export, static serving
content.json            all copy, both languages
server/                 settings, db, service, routes, mail
static/                 SPA shell, app.js (routing + i18n + both stores), styles.css
  content.js            generated from content.json — do not edit by hand
tools/build_content.py  content.json → static/content.js
tools/build_static.py   static/ (+content) → docs/ for GitHub Pages
docs/                   the static build, committed so Pages can serve it
tests/                  30 tests: API, service layer, migrations, content parity
```

## Tests

```bash
pip install -r requirements-dev.txt
pytest -q
```

## Status

Beta, built for the Danish market, free and without a paid tier. Not tax advice and not legal
advice.

## Licence

MIT — see [LICENSE](LICENSE). Contributions welcome: keep EN/DA parity in `content.json` and
run the tests.
