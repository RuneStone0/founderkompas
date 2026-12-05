/* Founderkompas — front end.
   Two modes:
     · connected — talks to the FastAPI backend (/api/v1): accounts, SQLite progress, feedback
     · demo      — opened from file:// or with no backend: content embedded, account and
                   progress in localStorage, feedback composed as a mailto. Clearly labelled.

   URL state (standard item 5): language, vendor category, control group and table sort all
   live in the hash query, so any screen can be pasted as a link. */

const app = document.getElementById("app");
const CAT = {
  banking: { en: "Banking", da: "Bank" },
  payments: { en: "Payments", da: "Betalinger" },
  accounting: { en: "Accounting", da: "Bogholderi" },
  legal: { en: "Legal", da: "Jura" },
  insurance: { en: "Insurance", da: "Forsikring" },
};

const state = {
  lang: localStorage.getItem("sc_lang") || ((navigator.language || "en").toLowerCase().startsWith("da") ? "da" : "en"),
  user: null,
  project: null,
  invites: [],
  share: null,
  report: null,
  answers: {},
  reportToken: "",
  reportError: "",
  reportLoading: false,
  pendingInvite: null,
  inviteResult: null,
  copied: false,
  progress: {},
  content: null,
  demo: false,
  cat: "all",
  group: "all",
  sort: "",
  role: 0,
  dir: null,
  seatDirs: {},
  dirPinned: null,
  rolePicked: false,
  dirTouched: false,                       // this visit: has a course been chosen by hand?
  hintHidden: (typeof localStorage !== "undefined" && localStorage.getItem("sc_hint_hidden") === "1"),
  focus: "",
  error: "",
  saved: false,
};

/* ─────────────────────────────── storage layer ─────────────────────────── */

const base = "/api/v1";

const sha = async (s) => {
  if (crypto?.subtle) {
    const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
  }
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return String(h);
};

const api = {
  async content() {
    const r = await fetch(`${base}/content`, { cache: "no-cache" });
    if (!r.ok) throw new Error("no backend");
    return (await r.json()).content;
  },
  async meta() {
    const r = await fetch("/api/v1/meta", { cache: "no-cache" });
    if (!r.ok) throw new Error("no meta");
    return await r.json();
  },
  async me() {
    const r = await fetch(`${base}/me`, { cache: "no-cache" });
    return await r.json();
  },
  async signup(p) {
    const r = await fetch(`${base}/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    return j;
  },
  async login(p) {
    const r = await fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    return j;
  },
  async project(name) {
    const r = await fetch(`${base}/project`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    return j.project;
  },
  async invite(email) {
    const r = await fetch(`${base}/project/invite`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    return j;
  },
  async inviteInfo(token) {
    const r = await fetch(`${base}/invite/${encodeURIComponent(token)}`, { cache: "no-cache" });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    return j;
  },
  async acceptInvite(token) {
    const r = await fetch(`${base}/invite/${encodeURIComponent(token)}/accept`, { method: "POST" });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    return j;
  },
  async share() {
    const r = await fetch(`${base}/share`, { method: "POST" });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    return j;
  },
  async unshare() { await fetch(`${base}/share`, { method: "DELETE" }); },
  async publicReport(token) {
    const r = await fetch(`${base}/public/${encodeURIComponent(token)}`, { cache: "no-cache" });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    return j;
  },
  async logout() { await fetch(`${base}/logout`, { method: "POST" }); },
  async progress() {
    const r = await fetch(`${base}/progress`);
    return (await r.json()).progress || {};
  },
  async setProgress(id, done) {
    await fetch(`${base}/progress/` + encodeURIComponent(id), {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ done }),
    });
  },
  async updateMe(p) {
    const r = await fetch(`${base}/me`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
    return (await r.json()).user;
  },
  async deleteMe() { await fetch(`${base}/me`, { method: "DELETE" }); },
  async feedback(p) {
    const r = await fetch(`${base}/feedback`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p),
    });
    if (r.status === 429) throw new Error("rate_limited");
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || "failed");
    return j;
  },
  exportUrl: () => `${base}/export`,
};

/* ───────────────────── mock backend (static hosting) ─────────────────────
   On GitHub Pages there is no server, so accounts, sessions, projects, members,
   invites and progress live in this browser's localStorage. The call shapes are
   the same as the FastAPI routes above, so nothing else in this file knows which
   one it is talking to. It is a real auth flow — salted SHA-256 passwords, a
   session, per-project progress, invite tokens — but the trust boundary is the
   browser: whoever holds the tab can read and edit their own data, and clearing
   site data loses the account. Nothing secret belongs in here. */
const demo = {
  K: {
    users: "fk.users", session: "fk.session", projects: "fk.projects", members: "fk.members",
    progress: "fk.progress", invites: "fk.invites", feedback: "fk.feedback", seq: "fk.seq",
  },
  read(k, fallback) {
    try { const v = JSON.parse(localStorage.getItem(k)); return v === null || v === undefined ? fallback : v; }
    catch { return fallback; }
  },
  write(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
  nextId() { const n = (Number(this.read(this.K.seq, 0)) || 0) + 1; this.write(this.K.seq, n); return n; },
  users() { return this.read(this.K.users, {}); },
  saveUsers(u) { this.write(this.K.users, u); },
  sessionEmail() { return this.read(this.K.session, null); },
  current() { const e = this.sessionEmail(); return e ? this.users()[e] || null : null; },
  token() {
    const b = new Uint8Array(18);
    (crypto?.getRandomValues ? crypto : { getRandomValues: (x) => x.forEach((_, i) => { x[i] = Math.floor(Math.random() * 256); }) })
      .getRandomValues(b);
    return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  pub(u) { return { id: u.id, email: u.email, lang: u.lang || "en" }; },
  projects() { return this.read(this.K.projects, {}); },
  members() { return this.read(this.K.members, []); },
  projectFor(u) {
    if (!u) return null;
    const mine = this.members().filter((m) => m.user_id === u.id);
    if (!mine.length) return null;
    const p = this.projects()[mine[0].project_id];
    if (!p) return null;
    return { ...p, members: this.members()
      .filter((m) => m.project_id === p.id)
      .map((m) => ({ id: m.user_id, email: m.email, role: m.role, joined_at: m.joined_at })) };
  },
  pendingFor(u) {
    const p = this.projectFor(u);
    if (!p) return [];
    return Object.values(this.read(this.K.invites, {}))
      .filter((i) => i.project_id === p.id && !i.accepted_at)
      .map((i) => ({ token: i.token, email: i.email, created_at: i.created_at }));
  },
  account() {
    const u = this.current();
    if (!u) return { ok: true, user: null, project: null, invites: [] };
    return { ok: true, user: this.pub(u), project: this.projectFor(u), invites: this.pendingFor(u) };
  },

  /* first visit: one seeded account so the sign-in screen has something to try */
  async seed() {
    /* an earlier build called the seeded project "Demo Startup", and the header prints the project
       name — so a returning visitor would keep seeing the old label. */
    const existing = this.projects();
    const stale = Object.values(existing).find((p) => p.name === "Demo Startup");
    if (stale) { stale.name = "Demo Account"; this.write(this.K.projects, existing); }
    if (localStorage.getItem(this.K.users)) return;
    const email = "demo@founderkompas.dk";
    const id = this.nextId();
    this.saveUsers({ [email]: { id, email, pw: await sha(`${email}:demo1234`), lang: "en" } });
    const pid = this.nextId();
    const now = new Date().toISOString();
    this.write(this.K.projects, { [pid]: { id: pid, name: "Demo Account", created_at: now } });
    this.write(this.K.members, [{ project_id: pid, user_id: id, email, role: "admin", joined_at: now }]);
    const t1 = now.slice(0, 19) + "Z";
    this.write(this.K.progress, { [pid]: { "FK-1": t1, "FK-3": t1 } });
  },

  async content() { return window.SC_CONTENT; },
  async meta() {
    return { ok: true, static: true, db: false, version: "static",
      demo: { login: "demo@founderkompas.dk", password: "demo1234" } };
  },
  async me() { return this.account(); },

  async signup({ email, password, lang }) {
    email = String(email || "").trim().toLowerCase();
    if (!EMAIL_OK.test(email)) throw new Error("bad_email");
    if (String(password || "").length < 8) throw new Error("weak_password");
    const users = this.users();
    if (users[email]) throw new Error("email_taken");
    const id = this.nextId();
    users[email] = { id, email, pw: await sha(`${email}:${password}`), lang: lang || "en" };
    this.saveUsers(users);
    this.write(this.K.session, email);
    return this.account();
  },

  async login({ email, password }) {
    email = String(email || "").trim().toLowerCase();
    const u = this.users()[email];
    if (!u || u.pw !== (await sha(`${email}:${password}`))) throw new Error("bad_credentials");
    this.write(this.K.session, email);
    return this.account();
  },

  async share() { throw new Error("no_server"); },
  async unshare() {},
  async publicReport() { throw new Error("no_server"); },

  async logout() { localStorage.removeItem(this.K.session); },

  async project(name) {
    const u = this.current();
    if (!u) throw new Error("not_signed_in");
    const clean = String(name || "").trim().slice(0, 80);
    const projects = this.projects(), members = this.members();
    const mine = members.find((m) => m.user_id === u.id);
    if (mine) {
      projects[mine.project_id] = { ...projects[mine.project_id], name: clean };
      this.write(this.K.projects, projects);
      return this.projectFor(u);
    }
    const pid = this.nextId(), now = new Date().toISOString();
    projects[pid] = { id: pid, name: clean, created_at: now };
    members.push({ project_id: pid, user_id: u.id, email: u.email, role: "admin", joined_at: now });
    this.write(this.K.projects, projects);
    this.write(this.K.members, members);
    return this.projectFor(u);
  },

  /* existing accounts join straight away; a new address gets a token link — which, in a
     browser-only build, can only be opened by this same browser. */
  async invite(email) {
    email = String(email || "").trim().toLowerCase();
    if (!EMAIL_OK.test(email)) throw new Error("bad_email");
    const u = this.current();
    if (!u) throw new Error("not_signed_in");
    if (email === u.email) throw new Error("already_member");
    const p = this.projectFor(u);
    if (!p) throw new Error("not_signed_in");

    const users = this.users(), members = this.members();
    const other = users[email];
    if (other) {
      if (members.some((m) => m.project_id === p.id && m.user_id === other.id)) throw new Error("already_member");
      members.push({ project_id: p.id, user_id: other.id, email, role: "admin", joined_at: new Date().toISOString() });
      this.write(this.K.members, members);
      return { ok: true, added: true, email, emailed: false, project: this.projectFor(u) };
    }
    const token = this.token();
    const invites = this.read(this.K.invites, {});
    invites[token] = { token, project_id: p.id, email, invited_by: u.email,
      created_at: new Date().toISOString(), accepted_at: null };
    this.write(this.K.invites, invites);
    const link = `${location.origin}${location.pathname}#/join/${token}`;
    return { ok: true, added: false, email, token, link, emailed: false, project: p };
  },

  async inviteInfo(token) {
    const inv = this.read(this.K.invites, {})[token];
    if (!inv) throw new Error("invite_not_found");
    const p = this.projects()[inv.project_id];
    return { ok: true, project: p?.name || "", inviter: inv.invited_by, email: inv.email,
      accepted: Boolean(inv.accepted_at),
      members: this.members().filter((m) => m.project_id === inv.project_id).length };
  },

  async acceptInvite(token) {
    const u = this.current();
    if (!u) throw new Error("not_signed_in");
    const invites = this.read(this.K.invites, {});
    const inv = invites[token];
    if (!inv) throw new Error("invite_not_found");
    const members = this.members();
    if (!members.some((m) => m.project_id === inv.project_id && m.user_id === u.id)) {
      members.push({ project_id: inv.project_id, user_id: u.id, email: u.email, role: "admin",
        joined_at: new Date().toISOString() });
      this.write(this.K.members, members);
    }
    invites[token] = { ...inv, accepted_at: new Date().toISOString(), accepted_by: u.email };
    this.write(this.K.invites, invites);
    return { ok: true, project: this.projectFor(u) };
  },

  async progress() {
    const p = this.projectFor(this.current());
    if (!p) return {};
    return this.read(this.K.progress, {})[p.id] || {};
  },

  async setProgress(id, done) {
    const p = this.projectFor(this.current());
    if (!p) return;
    const all = this.read(this.K.progress, {});
    const mine = { ...(all[p.id] || {}) };
    if (done) mine[id] = new Date().toISOString().slice(0, 19) + "Z";
    else delete mine[id];
    all[p.id] = mine;
    this.write(this.K.progress, all);
  },

  async updateMe({ lang }) {
    const u = this.current();
    if (!u) throw new Error("not_signed_in");
    const users = this.users();
    users[u.email] = { ...users[u.email], lang: lang ?? u.lang };
    this.saveUsers(users);
    const next = { ...u, lang: lang ?? u.lang };
    if (next.lang) localStorage.setItem("sc_lang", next.lang);
    return this.pub(next);
  },

  async deleteMe() {
    const u = this.current();
    if (!u) return;
    const users = this.users();
    delete users[u.email];
    this.saveUsers(users);
    const members = this.members().filter((m) => m.user_id !== u.id);
    this.write(this.K.members, members);
    localStorage.removeItem(this.K.session);
    // last one out turns off the lights on that project
    const projects = this.projects();
    for (const pid of Object.keys(projects)) {
      if (!members.some((m) => String(m.project_id) === String(pid))) {
        delete projects[pid];
        const all = this.read(this.K.progress, {});
        delete all[pid];
        this.write(this.K.progress, all);
        const invites = this.read(this.K.invites, {});
        for (const tk of Object.keys(invites)) if (String(invites[tk].project_id) === String(pid)) delete invites[tk];
        this.write(this.K.invites, invites);
      }
    }
    this.write(this.K.projects, projects);
  },

  // no mailer in a static build: keep the note locally and say so
  async feedback(payload) {
    try {
      const q = this.read(this.K.feedback, []);
      q.push({ ...payload, at: new Date().toISOString() });
      this.write(this.K.feedback, q.slice(-50));
    } catch { /* storage full or blocked: the visitor still gets a thank-you */ }
    return { ok: true, demo: true, emailed: false };
  },
  exportUrl: null,
};

let store = api;

/* ─────────────────────────────── URL state ─────────────────────────────── */

function hashParts() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, query = ""] = raw.split("?");
  return { path: path || "home", q: new URLSearchParams(query) };
}

const route = () => hashParts().path;

function setParams(patch, { replace = true } = {}) {
  const { path, q } = hashParts();
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined || v === "" || v === "all") q.delete(k);
    else q.set(k, v);
  }
  const s = q.toString();
  const next = `#/${path}${s ? "?" + s : ""}`;
  if (replace) history.replaceState(null, "", next);
  else location.hash = next;
}

function readUrl() {
  const { q } = hashParts();
  const lang = q.get("lang");
  if (lang === "en" || lang === "da") state.lang = lang;
  state.joinToken = q.get("join") || null;
  state.cat = q.get("cat") || "all";
  state.group = q.get("group") || "all";
  state.sort = q.get("sort") || "";
  state.focus = q.get("focus") || "";
}

/* ─────────────────────────────── helpers ─────────────────────────────── */

const t = (k) => (state.content?.ui?.[state.lang]?.[k]) ?? k;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const controls = () => state.content.controls;
const countAll = () => controls().length;
const doneCount = () => Object.keys(state.progress).filter((k) => state.progress[k]).length;
const nextControl = () => controls().find((c) => !state.progress[c.id]);

function ago(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (s < 90) return t("time_now");
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? t("time_min1") : `${m} ${t("time_min")}`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? t("time_hour1") : `${h} ${t("time_hour")}`;
  const days = Math.round(h / 24);
  if (days < 31) return days === 1 ? t("time_day1") : `${days} ${t("time_day")}`;
  return d.toLocaleDateString(state.lang === "da" ? "da-DK" : "en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function toast(msg) {
  let el = document.querySelector(".toast");
  if (!el) { el = document.createElement("div"); el.className = "toast"; document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add("on");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("on"), 2600);
}

const mark = `<svg viewBox="0 0 40 40" fill="none" aria-hidden="true"><circle cx="20" cy="20" r="17.4" stroke="currentColor" stroke-width="2.4" opacity=".4"/><path d="M20 6.6l4.4 9L33.4 20l-9 4.4L20 33.4l-4.4-9L6.6 20l9-4.4L20 6.6z" fill="currentColor"/><circle cx="20" cy="20" r="2.6" fill="var(--bg)"/></svg>`;

/* ─────────────────────────────── chrome ─────────────────────────────── */

function header() {
  const r = route();
  const link = (href, key, id) => `<a href="#/${href}" class="${r === id ? "on" : ""}">${t(key)}</a>`;
  const authBtn = state.user
    ? `<a class="btn btn-ghost btn-sm" href="#/account">${esc(state.project?.name || state.user.email.split("@")[0])}</a>`
    : `<a class="btn btn-ghost btn-sm" href="#/login">${t("nav_login")}</a><a class="btn btn-primary btn-sm" href="#/signup">${t("nav_signup")}</a>`;
  return `<header class="topbar"><div class="wrap">
    <a class="brand" href="#/">${mark}<span>${t("brand")}</span></a>
    <nav class="main">${link("controls", "nav_controls", "controls")}${link("entity", "nav_entity", "entity")}</nav>
    <div class="spacer"></div>
    <div class="lang" role="group" aria-label="Language">
      <button data-lang="en" class="${state.lang === "en" ? "on" : ""}" aria-pressed="${state.lang === "en"}">EN</button>
      <button data-lang="da" class="${state.lang === "da" ? "on" : ""}" aria-pressed="${state.lang === "da"}">DA</button>
    </div>
    ${authBtn}
  </div></header>`;
}

function footer() {
  const repo = state.content.repo;
  return `<footer><div class="wrap foot-row">
    <span>${t("footer")}</span>
    <span class="foot-links">
      ${repo ? `<a href="${esc(repo)}" target="_blank" rel="noopener">${t("footer_github")}</a>` : ""}
      ${state.user ? "" : `<a class="foot-signin" href="#/login">${t("nav_login")}</a>`}
      <button class="linkish" data-action="feedback">${t("footer_feedback")}</button>
      <span>${t("brand")} · © ${new Date().getFullYear()}</span>
    </span>
  </div></footer>`;
}

/* ─────────────────────────────── pages ─────────────────────────────── */

/* ─────────────── decision tree: layout + drawing ───────────────
   The tree is data (content.journey), laid out here as columns by depth and rows by leaf order,
   so a branch added in content.json appears without touching the drawing code. */

const TREE = { w: 200, h: 50, col: 74, row: 66, pad: 10, perLine: 25 };

function treeIndex(nodes) {
  const kids = new Map(), depth = new Map(), y = new Map();
  nodes.forEach((n) => {
    const k = n.parent || "__root";
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(n);
  });
  const roots = nodes.filter((n) => !n.parent);
  const walk = (list, d) => list.forEach((n) => {
    depth.set(n.id, d);
    walk(kids.get(n.id) || [], d + 1);
  });
  walk(roots, 0);

  let row = 0;
  const place = (list) => list.forEach((n) => {
    const ch = kids.get(n.id) || [];
    if (!ch.length) { y.set(n.id, row++); return; }
    place(ch);
    const ys = ch.map((c) => y.get(c.id));
    y.set(n.id, (Math.min(...ys) + Math.max(...ys)) / 2);
  });
  place(roots);
  return { kids, depth, y, rows: row };
}

function wrapLabel(text, max = TREE.perLine) {
  const words = String(text).split(" ");
  const lines = [""];
  for (const w of words) {
    const i = lines.length - 1;
    if ((lines[i] + " " + w).trim().length <= max) lines[i] = (lines[i] + " " + w).trim();
    else if (lines.length < 2) lines.push(w);
    else lines[1] = lines[1].slice(0, max - 1) + "…";
  }
  return lines;
}

/* The compass is the hero's one interactive thing. Two axes in one dial: the needle points at a
   direction (N on course, E/W drifting, S going south) and the tabs say whose problem it is.
   own until someone touches it, then it stays where they put it — a carousel that keeps moving
   after the visitor has made a choice is just a distraction. */
function compassArt(bearing) {
  const C = 130;
  const ticks = Array.from({ length: 48 }, (_, i) => {
    const a = (i * 7.5 * Math.PI) / 180, major = i % 6 === 0;
    const r1 = major ? 84 : 90, r2 = 96;
    return `<line x1="${(C + Math.sin(a) * r1).toFixed(1)}" y1="${(C - Math.cos(a) * r1).toFixed(1)}"
      x2="${(C + Math.sin(a) * r2).toFixed(1)}" y2="${(C - Math.cos(a) * r2).toFixed(1)}" class="tick${major ? " major" : ""}"/>`;
  }).join("");
  const dirs = state.content.dirs || [];
  /* The letters are not decoration: the needle points at one of them, and each one has a
     meaning of its own. North is where you want to be, south is where it went wrong. */
  /* A 34px dot was a needle to thread. Each direction now owns a 90° band of the outer ring,
     which is both the thing you click and the thing you hover to preview. */
  const pt = (deg, rad) => [(C + Math.sin((deg * Math.PI) / 180) * rad).toFixed(1),
                            (C - Math.cos((deg * Math.PI) / 180) * rad).toFixed(1)];
  /* The whole quadrant is the target now, centre included: the tint is drawn as a pie that fades
     out towards the hub, so hovering one pixel from the middle still reads as that direction. */
  const RO = 129;
  const pie = (bearing) => {
    const [x1, y1] = pt(bearing - 45, RO), [x2, y2] = pt(bearing + 45, RO);
    return `M${C} ${C} L${x1} ${y1} A${RO} ${RO} 0 0 1 ${x2} ${y2} Z`;
  };
  const glows = dirs.map((d) => `<path class="cmp-pie ${d.id}" data-dir="${d.id}" d="${pie(d.bearing)}"/>`).join("");
  const marks = dirs.map((d, k) => {
    const x = d[state.lang] || d.en;
    const a = (d.bearing * Math.PI) / 180, on = k === (state.dir || 0);
    const px = (C + Math.sin(a) * 114).toFixed(1), py = (C - Math.cos(a) * 114).toFixed(1);
    const ly = (Number(py) + 3.9).toFixed(1);
    return `<g class="cmp-mark ${d.id}${on ? " on" : ""}" data-dir="${d.id}" role="button" tabindex="0"
        aria-label="${esc(x.label)}: ${esc(x.sense)}">
      <circle class="cmp-hit" cx="${px}" cy="${py}" r="17"/>
      <circle id="cmp-dot-${d.id}" class="cmp-halo ${d.id}${on ? " on" : ""}" cx="${px}" cy="${py}" r="${on ? 11 : 0}"/>
      <text x="${px}" y="${ly}" class="cmp-letter ${d.id}${on ? " on" : ""}">${esc(x.letter)}</text>
    </g>`;
  }).join("");
  return `<svg viewBox="0 0 260 260" class="compass-art" role="img" aria-label="${esc(t("compass_alt"))}">
    <defs>
      <radialGradient id="cmp-g-n" gradientUnits="userSpaceOnUse" cx="${C}" cy="${C}" r="${RO}">
        <stop offset="0" style="stop-color:var(--teal);stop-opacity:.04"/>
        <stop offset=".55" style="stop-color:var(--teal);stop-opacity:.09"/>
        <stop offset="1" style="stop-color:var(--teal);stop-opacity:.17"/>
      </radialGradient>
      <radialGradient id="cmp-g-ew" gradientUnits="userSpaceOnUse" cx="${C}" cy="${C}" r="${RO}">
        <stop offset="0" style="stop-color:var(--amber);stop-opacity:.04"/>
        <stop offset=".55" style="stop-color:var(--amber);stop-opacity:.09"/>
        <stop offset="1" style="stop-color:var(--amber);stop-opacity:.17"/>
      </radialGradient>
      <radialGradient id="cmp-g-s" gradientUnits="userSpaceOnUse" cx="${C}" cy="${C}" r="${RO}">
        <stop offset="0" style="stop-color:var(--danger);stop-opacity:.04"/>
        <stop offset=".55" style="stop-color:var(--danger);stop-opacity:.09"/>
        <stop offset="1" style="stop-color:var(--danger);stop-opacity:.17"/>
      </radialGradient>
    </defs>
    <circle cx="${C}" cy="${C}" r="104" class="ring outer"/>
    <circle cx="${C}" cy="${C}" r="68" class="ring inner"/>
    ${ticks}
    ${glows}
    ${marks}
    <path class="rose cross" d="M52 130 130 114 208 130 130 146Z"/>
    <path class="rose" d="M130 52 146 130 130 208 114 130Z"/>
    <g id="cmp-needle" class="cmp-needle" data-angle="${bearing}" transform="rotate(${bearing} 130 130)">
      <path class="needle" d="M130 72 139 130 130 188 121 130Z"/>
      <path class="needle bright" d="M130 72 139 130 130 130Z"/>
    </g>
    <circle cx="${C}" cy="${C}" r="4.6" class="hub"/>
    <circle class="cmp-face" cx="${C}" cy="${C}" r="${RO}"/>
  </svg>`;
}

function compassPanel(r) {
  const x = r[state.lang] || r.en;
  const dirs = state.content.dirs || [];
  const d = dirs[state.dir || 0] || dirs[0];
  const dx = d ? (d[state.lang] || d.en) : { letter: "", label: "", sense: "" };
  const line = (x.lines || {})[d ? d.id : ""] || x.line || "";
  const links = (r.controls || []).map((id) => {
    const c = controls().find((k) => k.id === id);
    return `<a class="cmp-link" href="#/controls?focus=${id}" title="${esc(c ? c[state.lang].title : id)}">${id}</a>`;
  }).join("");
  return `<div class="cmp-head">
      <span class="cmp-badge ${d ? d.id : ""}">${esc(dx.letter)}</span>
      <span class="cmp-dirlabel">${esc(dx.label)}</span>
      <span class="cmp-sense ${d ? d.id : ""}">${esc(dx.sense)}</span>
    </div>
    <p class="cmp-line">${esc(line)}</p>
    <div class="cmp-foot"><span class="cmp-links">${links}</span></div>`;
}

function heroCompass() {
  const roles = state.content.roles || [];
  const dirs = state.content.dirs || [];
  if (!roles.length) return "";
  state.role = Math.min(Math.max(state.role || 0, 0), roles.length - 1);
  const r = roles[state.role];
  // before anyone has touched the dial the needle sits on the course that seat would pick
  if (state.dir === null || state.dir === undefined) {
    const dk0 = dirs.findIndex((d) => d.id === r.dir);
    state.dir = dk0 >= 0 ? dk0 : 0;
    if (state.dirPinned === null || state.dirPinned === undefined) state.dirPinned = state.dir;
  }
  state.dir = Math.min(Math.max(state.dir, 0), Math.max(dirs.length - 1, 0));
  const bearing = dirs.length ? dirs[state.dir].bearing : 0;
  return `<div class="cmp invite">
    ${compassArt(bearing)}
    <div class="cmp-sethint${state.hintHidden ? " off" : ""}">${t("compass_set_hint")}</div>
    <div class="cmp-hint">${t("compass_role_hint")}</div>
    <div class="cmp-tabs" role="tablist" aria-label="${esc(t("compass_role_hint"))}">
      ${roles.map((x, k) => `<button class="cmp-tab ${k === state.role ? "on" : ""}" data-role="${x.id}"
        role="tab" aria-selected="${k === state.role}"><b>${esc((x[state.lang] || x.en).label)}</b></button>`).join("")}
    </div>
    <div class="cmp-panel" id="cmp-panel" role="tabpanel">${compassPanel(r)}</div>
  </div>`;
}

let roleTimer = null;
let needleTimer = 0;

/* Chrome ignores a CSS transform on an inner <g>, so the needle is turned with the SVG
   transform attribute. A plain interval rather than requestAnimationFrame: rAF is throttled
   hard in background and headless tabs, and a compass that sticks halfway looks broken. */
function turnNeedle(to) {
  const g = document.getElementById("cmp-needle");
  if (!g) return;
  clearInterval(needleTimer);
  const from = Number(g.dataset.angle || 0);
  const delta = ((to - from + 540) % 360) - 180;   // shortest way round
  const still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const dur = still ? 0 : 1100;
  const draw = (a) => g.setAttribute("transform", `rotate(${a.toFixed(2)} 130 130)`);
  if (!dur) { draw(to); g.dataset.angle = String(((to % 360) + 360) % 360); return; }
  const t0 = Date.now();
  needleTimer = setInterval(() => {
    const p = Math.min(1, (Date.now() - t0) / dur);
    const e = 1 - Math.pow(1 - p, 3);
    draw(from + delta * e);
    if (p === 1) {
      clearInterval(needleTimer);
      needleTimer = 0;
      g.dataset.angle = String(((to % 360) + 360) % 360);
    }
  }, 16);
}

function stopRoles() { if (roleTimer) { clearInterval(roleTimer); roleTimer = null; } }

/* Switching seats has to feel like the dial moved, and coming back to a seat has to feel like a new
   read of it: each seat remembers the courses it has already shown, prefers its own bearing the first
   time, and then refuses to repeat until it has used all four. */
function pickDirFor(role) {
  const dirs = state.content.dirs || [];
  if (!dirs.length) return null;
  const pref = dirs.findIndex((d) => d.id === role.dir);
  const all = dirs.map((_, i) => i);
  let used = (state.seatDirs && state.seatDirs[role.id]) || [];
  if (used.length >= all.length) used = [];
  let cands = all.filter((i) => i !== state.dir && !used.includes(i));
  if (!cands.length) cands = all.filter((i) => i !== state.dir);
  if (!cands.length) return pref;
  return cands.includes(pref) ? pref : cands[0];
}

function setRole(id, fromUser) {
  const roles = state.content.roles || [];
  const k = roles.findIndex((r) => r.id === id);
  if (k < 0) return;
  const changed = k !== state.role;
  state.role = k;
  if (fromUser) { stopRoles(); state.rolePicked = true; }
  const r = roles[k];
  // update in place: re-rendering the page would throw away scroll position and focus
  document.querySelectorAll(".cmp-tab").forEach((b) => {
    const on = b.dataset.role === id;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", String(on));
  });
  const panel = document.getElementById("cmp-panel");
  if (panel) panel.innerHTML = compassPanel(r);
  const dirs = state.content.dirs || [];
  // only a real switch turns the dial — clicking the seat you are already in keeps the course
  if (changed) {
    const dk = pickDirFor(r);
    if (dk !== null && dk !== state.dir) {
      state.seatDirs = state.seatDirs || {};
      const seen = (state.seatDirs[id] || []).filter((x) => x !== dk);
      state.seatDirs[id] = seen.length >= dirs.length ? [dk] : [...seen, dk];
      setDir(dk, false);
    }
  }
}

function setDir(k, fromUser, preview) {
  const dirs = state.content.dirs || [];
  const roles = state.content.roles || [];
  if (!dirs.length) return;
  state.dir = ((k % dirs.length) + dirs.length) % dirs.length;
  // a hover only previews: the pinned course is what the dial falls back to when the pointer leaves
  if (!preview) state.dirPinned = state.dir;
  if (fromUser) {
    stopRoles();
    state.dirTouched = true;                 // stops the carousel for the rest of the visit
    state.hintHidden = true;                 // the hint has done its job, and stays gone
    localStorage.setItem("sc_hint_hidden", "1");
  }
  turnNeedle(dirs[state.dir].bearing);
  dirs.forEach((d, i) => {
    const on = i === state.dir;
    const dot = document.getElementById("cmp-dot-" + d.id);
    const mark = dot ? dot.closest(".cmp-mark") : null;
    if (dot) { dot.classList.toggle("on", on); dot.setAttribute("r", on ? 11 : 0); }
    if (mark) mark.classList.toggle("on", on);
    const letter = mark ? mark.querySelector(".cmp-letter") : null;
    if (letter) letter.classList.toggle("on", on);
  });
  const panel = document.getElementById("cmp-panel");
  if (panel && roles.length) panel.innerHTML = compassPanel(roles[state.role] || roles[0]);
}

/* Hovering a direction turns the needle there without committing it: the dial answers the
   question before you click, which is what makes it read as a control rather than a drawing. */
function previewDir(id) {
  const i = (state.content.dirs || []).findIndex((d) => d.id === id);
  if (i < 0) return;
  state.dirPreview = i;
  setDir(i, false, true);
  document.querySelectorAll("[data-dir]").forEach((m) => m.classList.toggle("hov", m.dataset.dir === id));
}

function clearPreview() {
  if (state.dirPreview === null || state.dirPreview === undefined) return;
  state.dirPreview = null;
  document.querySelectorAll("[data-dir]").forEach((m) => m.classList.remove("hov"));
  setDir(state.dirPinned ?? state.dir, false, true);
  const panel = document.getElementById("cmp-panel");
  if (panel) panel.innerHTML = compassPanel(state.content.roles[state.role] || state.content.roles[0]);
}

function startRoles() {
  stopRoles();
  setTimeout(() => document.querySelectorAll(".cmp").forEach((el) => el.classList.remove("invite")), 4200);
  const dirs = state.content.dirs || [];
  if (dirs.length < 2) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  roleTimer = setInterval(() => {
    if (document.hidden || !document.getElementById("cmp-needle")) return;
    const roles = state.content.roles || [];
    if (!roles.length) return;
    setRole(roles[(state.role + 1) % roles.length].id, false);
  }, 7000);
}

/* The decision tree is a picture, not a form. It is drawn once from content.journey and nothing
   in it is clickable: 15 boxes with a "+" on each read as a settings screen, not as a journey.
   Two geometries, because the whole tree cannot be legible at 390px and at 1020px with one. */
function treeLayout(nodes) {
  const kids = new Map();
  for (const n of nodes) {
    const k = n.parent || "__root";
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(n);
  }
  const depth = new Map(), rows = new Map();
  let slot = 0;
  const place = (id, d) => {
    const ch = kids.get(id) || [];
    if (!ch.length) { rows.set(id, slot); slot += 1; return rows.get(id); }
    const ys = ch.map((c) => { depth.set(c.id, d); return place(c.id, d + 1); });
    const mid = (Math.min(...ys) + Math.max(...ys)) / 2;
    rows.set(id, mid);
    return mid;
  };
  place("__root", 0);
  return { kids, depth, rows, leaves: slot };
}

function wrap2(text, max, maxLines = 2) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= max || !cur) { cur = next; continue; }
    if (lines.length === maxLines - 1) { cur = `${cur.slice(0, max - 1)}…`; lines.push(cur); cur = ""; break; }
    lines.push(cur);
    cur = w;
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

function treeLattice(W, H, seed) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const out = [];
  const grow = (x, y, ang, len, gen) => {
    if (gen > 3 || len < 11) return;
    const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len;
    out.push(`<path d="M${x.toFixed(1)} ${y.toFixed(1)} L${x2.toFixed(1)} ${y2.toFixed(1)}"/>`);
    grow(x2, y2, ang - (0.30 + rnd() * 0.24), len * 0.73, gen + 1);
    grow(x2, y2, ang + (0.28 + rnd() * 0.22), len * 0.71, gen + 1);
  };
  for (let i = 0; i < 6; i += 1) {
    grow(W * 0.56 + rnd() * W * 0.4, H * (0.1 + rnd() * 0.8), Math.PI * (0.12 + rnd() * 0.76),
      32 + rnd() * 24, 0);
  }
  return out.join("");
}

const TREE_GEOM = {
  // The same tree, drawn at three scales. Each is tuned for a width band so the labels stay
  // readable instead of being scaled to 7px on a tablet or to poster size on a phone.
  wide:   { W: 1160, PAD: 20, RH: 106, BH: 62, minW: 118, maxW: 268, font: 14,   per: 6.8,  indent: 0 },
  mid:    { W: 1040, PAD: 16, RH: 98,  BH: 60, minW: 104, maxW: 230, font: 13,   per: 6.2,  indent: 0 },
  narrow: { W: 392,  PAD: 6,  RH: 56,  BH: 44, minW: 0,   maxW: 0,   font: 11.5, per: 5.8,  indent: 24 },
};

function treeFanDown(x, y, len, spread, op, w, gen) {
  let out = "";
  for (const dir of [-1, 1]) {
    const x2 = x + dir * spread, y2 = y + len;
    out += `<path d="M${x} ${y} C${x} ${y + len * 0.5} ${x2} ${y2 - len * 0.42} ${x2} ${y2}" `
      + `stroke-opacity="${op}" stroke-width="${w}"/>`;
    if (gen > 0) out += treeFanDown(x2, y2, len * 0.82, spread * 0.92, op * 0.6, Math.max(0.7, w - 0.2), gen - 1);
  }
  return out;
}

function treeSvg(nodes, mode) {
  const G = TREE_GEOM[mode];
  const { kids, depth, rows } = treeLayout(nodes);
  const phone = G.indent > 0;
  const idx = new Map(nodes.map((n, i) => [n.id, i]));
  const maxD = Math.max(...nodes.map((n) => depth.get(n.id) || 0));
  const slots = Math.max(...[...rows.values()].map((v) => Math.round(v))) + 1;
  const slotW = phone ? 0 : (G.W - G.PAD * 2) / slots;

  // A box is as wide as the ground it covers: a fork with five branches under it gets a wide box,
  // a dead end gets a narrow one. That is what turns free width into readable type.
  const span = new Map();
  const spanOf = (id) => {
    const ch = kids.get(id) || [];
    if (!ch.length) {
      const s = rows.get(id) || 0;
      span.set(id, [s, s]);
      return [s, s];
    }
    let lo = Infinity, hi = -Infinity;
    for (const c of ch) {
      const [a, b] = spanOf(c.id);
      if (a < lo) lo = a;
      if (b > hi) hi = b;
    }
    span.set(id, [lo, hi]);
    return [lo, hi];
  };
  for (const n of nodes) spanOf(n.id);

  const box = (n) => {
    const d = depth.get(n.id) || 0;
    if (phone) {
      const x = G.PAD + d * G.indent;
      const w = G.W - x - 8;
      const y = idx.get(n.id) * G.RH + G.PAD;
      return { x, y, w, h: G.BH, cx: x + w / 2, cy: y + G.BH / 2 };
    }
    const [lo, hi] = span.get(n.id) || [0, 0];
    const w = Math.max(G.minW, Math.min(G.maxW, (hi - lo + 1) * slotW - 14));
    const cx = G.PAD + ((lo + hi) / 2 + 0.5) * slotW;
    const y = G.PAD + d * G.RH;
    return { x: cx - w / 2, y, w, h: G.BH, cx, cy: y + G.BH / 2 };
  };

  const edges = [];
  for (const n of nodes) {
    const p = nodes.find((q) => q.id === n.parent);
    if (!p) continue;
    const a = box(p), b = box(n);
    if (phone) {
      const px = a.x + 13;
      edges.push(`<path class="tn-edge" d="M${px} ${a.y + a.h} V${b.cy} H${b.x}"/>`);
    } else {
      const midY = (a.y + a.h + b.y) / 2;
      edges.push(`<path class="tn-edge" d="M${a.cx} ${a.y + a.h} C${a.cx} ${midY} ${b.cx} ${midY} ${b.cx} ${b.y}"/>`);
    }
  }

  const boxes = nodes.map((n) => {
    const b = box(n);
    const chars = Math.max(11, Math.floor((b.w - 26) / G.per));
    const lines = wrap2(n[state.lang].label, chars, 3);
    const lh = phone ? 13.5 : Math.round(G.font * 1.24);
    const ty = b.cy - ((lines.length - 1) * lh) / 2 + 4;
    const text = lines.map((ln, i) =>
      `<text class="tn-label" x="${b.cx}" y="${ty + i * lh}" text-anchor="middle">${esc(ln)}</text>`).join("");
    return `<g class="tn-node ${n.kind}">
      <rect class="tn-box" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${phone ? 9 : 10}"/>
      ${text}
    </g>`;
  }).join("");

  // Below the last level the map keeps branching: unlabelled forks that thin out and stop.
  const deep = phone ? [nodes[nodes.length - 1]] : nodes.filter((n) => (depth.get(n.id) || 0) === maxD);
  const fade = deep.map((n, i) => {
    const b = box(n);
    if (!phone) {
      const len = 92 + (i % 3) * 10, sway = i % 2 ? 9 : -9;
      return `<path d="M${b.cx} ${b.y + b.h} C${b.cx + sway} ${b.y + b.h + len * 0.45} `
        + `${b.cx - sway} ${b.y + b.h + len * 0.7} ${b.cx} ${b.y + b.h + len}"/>`;
    }
    return treeFanDown(b.cx, b.y + b.h, 46 + i * 8, 34 + i * 12, 0.8, 1.5, 2);
  }).join("");

  const deepBottom = G.PAD + maxD * G.RH + G.BH;
  const H = phone ? nodes.length * G.RH + G.PAD + 58 : deepBottom + 124;

  return `<svg class="tn tn-${mode}" viewBox="0 0 ${G.W} ${Math.round(H)}" role="img"
      aria-label="${esc(t("tree_title"))}" preserveAspectRatio="xMinYMin meet">
    <defs>
      <linearGradient id="tnf-${mode}" gradientUnits="userSpaceOnUse"
        x1="0" y1="${phone ? H - 104 : deepBottom}" x2="0" y2="${phone ? H : deepBottom + 118}">
        <stop offset="0" stop-color="currentColor" stop-opacity="1"/>
        <stop offset=".7" stop-color="currentColor" stop-opacity=".45"/>
        <stop offset="1" stop-color="currentColor" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <g class="tn-edges">${edges.join("")}</g>
    <g class="tn-fade">${fade}</g>
    ${boxes}
  </svg>`;
}

function journeyTree(nodes) {
  return `<div class="tn-wide">${treeSvg(nodes, "wide")}</div>
    <div class="tn-mid">${treeSvg(nodes, "mid")}</div>
    <div class="tn-narrow">${treeSvg(nodes, "narrow")}</div>`;
}


function pageNotFound() {
  return `<main class="wrap">
    <section class="section" style="padding-top:52px;max-width:640px">
      <h1>${t("nf_title")}</h1>
      <p class="lede">${t("nf_sub")}</p>
      <a class="btn btn-primary" href="#/">${t("nf_cta")} →</a>
    </section>
  </main>`;
}

function controlBoard() {
  const cols = state.content.groups.map((g) => {
    const items = state.content.controls.filter((x) => x.group === g.id);
    const rows = items.map((x) => `<li><a href="#/controls?group=${g.id}" title="${esc(x[state.lang].evidence)}">
        <span class="bid">${x.id}</span><span class="btitle">${esc(x[state.lang].title)}</span></a></li>`).join("");
    return `<div class="bcol ${g.id}">
      <div class="bhead"><b>${esc(g.name)}</b><span>${esc(g[state.lang].stage)}</span>
        <em>${esc(g[state.lang].gate)}</em></div>
      <ol>${rows}</ol>
    </div>`;
  }).join("");
  return `<section class="section board">
    <h2>${t("board_title")}</h2>
    <p class="lede">${t("board_sub")}</p>
    <div class="board-grid">${cols}</div>
    <a class="board-cta" href="#/controls">${t("board_cta")} →</a>
  </section>`;
}

function pageHome() {
  const nodes = state.content.journey || [];
  const steps = ["1", "2", "3", "4", "5"]
    .map((n) => `<div class="step"><div class="n">${n}</div><h3>${t("step" + n)}</h3><p>${t("step" + n + "d")}</p></div>`)
    .join("");
  const offers = [
    ["1", "#/controls", "offer1"],
    ["2", "#/controls", "offer2"],
    ["3", "#/entity", "offer3"],
  ].map(([n, href, key]) => `<article class="offer">
      <span class="on">${n}</span>
      <h3>${t(key + "_t")}</h3>
      <p>${t(key + "_d")}</p>
      <a class="olink" href="${href}">${t(key + "_cta")} →</a>
    </article>`).join("");
  const mistakes = [1, 2, 3, 4, 5]
    .map((n) => `<li><span class="mn">${n}</span><p>${t("mistake" + n)}</p></li>`).join("");

  return `<main class="wrap">
    <section class="hero">
     <div class="hero-copy">
      <div class="kicker"><span class="d"></span>${t("hero_kicker")}</div>
      <h1>${t("hero_title")}</h1>
      <p>${t("hero_sub")}</p>
      <div class="ctas">
        <a class="btn btn-primary" href="#/controls">${t("hero_cta")} →</a>
        <button class="btn btn-ghost" data-scroll="tree">${t("hero_cta2")}</button>
        <span class="hero-note">${t("hero_note")}</span>
      </div>
     </div>
     <div class="hero-art">${heroCompass()}</div>
    </section>

    ${controlBoard()}

    <section class="section" id="tree">
      <h2>${t("tree_title")}</h2>
      <p class="lede">${t("tree_sub")}</p>
      <figure class="tree-figure">
        ${journeyTree(nodes)}
        <figcaption class="tree-cap">${t("tree_caption")}</figcaption>
      </figure>
      <ul class="tree-legend">
        <li class="safe"><i></i>${t("tree_safe")}</li>
        <li class="dead"><i></i>${t("tree_dead")}</li>
        <li class="decision"><i></i>${t("tree_decision")}</li>
      </ul>
    </section>

    <section class="section">
      <h2>${t("offer_title")}</h2>
      <p class="lede">${t("offer_sub")}</p>
      <div class="offers">${offers}</div>
    </section>

    <section class="section">
      <h2>${t("mistakes_title")}</h2>
      <p class="lede">${t("mistakes_sub")}</p>
      <ol class="mistakes">${mistakes}</ol>
    </section>

    <section class="section">
      <h2>${t("how_title")}</h2>
      <p class="lede">${t("how_sub")}</p>
      <div class="steps">${steps}</div>
    </section>
  </main>`;
}

function controlCard(c) {
  const on = !!state.progress[c.id];
  const x = c[state.lang];
  return `<article class="control ${on ? "done" : ""}" id="fk-${esc(c.id)}">
    <span class="cid">${c.id}</span>
    <div>
      <h3>${esc(x.title)}</h3>
      <div class="meta">
        <div><b>${t("progress_intent")}</b>${esc(x.intent)}</div>
        <div><b>${t("progress_evidence")}</b>${esc(x.evidence)}</div>
      </div>
      ${x.guide ? `<a class="guide-link" href="#/control/${c.id}">${t("guide_open")} <span aria-hidden="true">→</span></a>` : ""}
    </div>
    <button class="tick ${on ? "on" : ""}" data-toggle="${c.id}" aria-pressed="${on}"
      title="${on ? t("progress_done") : t("progress_mark")}" aria-label="${esc(x.title)}">
      <svg width="11" height="9" viewBox="0 0 11 9" fill="none" aria-hidden="true"><path d="M1 4.4l3 3L10 1.4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
  </article>`;
}

function pageControls() {
  const done = doneCount();
  const pct = Math.round((done / countAll()) * 100);
  const next = nextControl();
  const notice = state.user
    ? ""
    : `<div class="notice">${t("progress_signed_out")} <a href="#/signup">${t("nav_signup")}</a></div>`;
  const nextLine = next
    ? `<div class="pb-label">${t("progress_next")}: <strong>${next.id}</strong> — ${esc(next[state.lang].title)}</div>`
    : `<div class="pb-label">${t("progress_all")}</div>`;

  const chips = [{ id: "all", label: state.lang === "da" ? "Alle" : "All" }]
    .concat(state.content.groups.map((g) => ({ id: g.id, label: g.name })))
    .map((g) => `<button class="chip ${state.group === g.id ? "on" : ""}" data-group="${g.id}" aria-pressed="${state.group === g.id}">${esc(g.label)}</button>`)
    .join("");

  const tiers = state.content.groups
    .filter((g) => state.group === "all" || g.id === state.group)
    .map((g) => {
      const items = controls().filter((c) => c.group === g.id);
      const gDone = items.filter((c) => state.progress[c.id]).length;
      return `<section class="tier ${g.id}">
        <div class="tier-head"><h2><i></i>${g.name}<span class="stage"> · ${esc(g[state.lang].stage)}</span></h2>
          <span class="gate">${gDone}/${items.length} · ${esc(g[state.lang].gate)}</span></div>
        ${items.map(controlCard).join("")}
      </section>`;
    })
    .join("");

  return `<main class="wrap">
    <section class="section" style="padding-top:34px">
      <h1>${t("nav_controls")}</h1>
      <h2>${t("progress_title")}</h2>
      <div class="progress-bar">
        <div class="pb-track"><div class="pb-fill" style="width:${pct}%"></div></div>
        <span class="pb-label"><strong>${done}/${countAll()}</strong> ${t("progress_passed")}</span>
      </div>
      ${nextLine}
      ${notice}
      <div class="chips">${chips}</div>
      ${tiers}
    </section>
  </main>`;
}

function pageVendors() {
  const anyAff = state.content.vendors.some((v) => v.affiliate);
  const cats = ["all", ...new Set(state.content.vendors.map((v) => v.cat))];
  const chips = cats
    .map((c) => `<button class="chip ${state.cat === c ? "on" : ""}" data-cat="${c}" aria-pressed="${state.cat === c}">${c === "all" ? (state.lang === "da" ? "Alle" : "All") : CAT[c][state.lang]}</button>`)
    .join("");

  const cards = state.content.vendors
    .filter((v) => state.cat === "all" || v.cat === state.cat)
    .map((v) => {
      const x = v[state.lang];
      const href = v.affiliate && v.ref ? v.ref : v.url;
      return `<article class="vcard">
        <div class="vtop">
          <span class="vname">${esc(x.name)}</span>
          <span class="vbadges">
            ${v.affiliate ? `<span class="badge-aff">${t("vendors_affiliate")}</span>` : ""}
            <span class="vcat">${CAT[v.cat][state.lang]}</span>
          </span>
        </div>
        <p class="vwhy">${esc(x.why)}</p>
        <p class="vnote">${esc(x.note)}</p>
        <a class="vlink" href="${esc(href)}" target="_blank" rel="${v.affiliate ? "noopener sponsored" : "noopener"}">${t("vendors_visit")} →</a>
      </article>`;
    })
    .join("");

  return `<main class="wrap">
    <section class="section" style="padding-top:34px">
      <h1>${t("vendors_title")}</h1>
      <p class="lede">${t("vendors_sub")}</p>
      <div class="notice">${anyAff ? t("vendors_disclosure") : t("vendors_disclosure_none")}</div>
      <p class="vfeedback">${t("vendors_no_reviews")}
        <button class="linkish" data-action="feedback">${t("footer_feedback")}</button></p>
      <div class="chips">${chips}</div>
      <div class="vgrid">${cards}</div>
    </section>
  </main>`;
}

/* Entity table: sortable headers (aria-sort) on desktop, a card per row on phones.
   Sort state lives in the URL (?sort=2:desc) so a sorted view is a shareable link. */
function sortedRows(e) {
  const [colRaw, dir] = (state.sort || "").split(":");
  const col = Number(colRaw);
  if (!Number.isInteger(col) || col < 1 || !dir) return e.rows.map((r, i) => ({ r, i }));
  const mult = dir === "desc" ? -1 : 1;
  return e.rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const A = a.r[col] ?? "", B = b.r[col] ?? "";
      const na = parseFloat(String(A).replace(/[^\d.-]/g, ""));
      const nb = parseFloat(String(B).replace(/[^\d.-]/g, ""));
      const bothNumeric = Number.isFinite(na) && Number.isFinite(nb) && /\d/.test(String(A)) && /\d/.test(String(B));
      const cmp = bothNumeric ? na - nb : String(A).localeCompare(String(B), state.lang);
      return cmp * mult || a.i - b.i;
    });
}

function pageEntity() {
  const e = state.content.entity[state.lang];
  const [, dir] = (state.sort || "").split(":");
  const activeCol = Number((state.sort || "").split(":")[0]);

  const head = e.cols
    .map((c, i) => {
      const col = i + 1;
      const on = activeCol === col && dir;
      const aria = on ? (dir === "asc" ? "ascending" : "descending") : "none";
      return `<th scope="col" aria-sort="${aria}" data-sortcol="${col}">
        <button class="thbtn" data-sortcol="${col}" title="${t("table_sort")} ${esc(c)}">
          ${esc(c)}<span class="sortmark" aria-hidden="true">${on ? (dir === "asc" ? "▲" : "▼") : "↕"}</span>
        </button></th>`;
    })
    .join("");

  const rows = sortedRows(e)
    .map(({ r }) => `<tr>${r.map((cell, i) => (i === 0 ? `<td class="rowname">${esc(cell)}</td>` : `<td>${esc(cell)}</td>`)).join("")}</tr>`)
    .join("");

  const cards = sortedRows(e)
    .map(({ r }) => `<article class="ecard">
      <h3>${esc(r[0])}</h3>
      <dl>${e.cols.map((c, i) => `<div><dt>${esc(c)}</dt><dd>${esc(r[i + 1] ?? "—")}</dd></div>`).join("")}</dl>
    </article>`)
    .join("");

  const triggers = e.triggers
    .map((tr, i) => `<div class="trigger"><i>${i + 1}</i><span>${esc(tr)}</span></div>`)
    .join("");

  return `<main class="wrap">
    <section class="section" style="padding-top:34px">
      <h1>${esc(e.title)}</h1>
      <p class="lede">${esc(e.intro)}</p>
      <div class="tablewrap"><table class="entity">
        <thead><tr><th scope="col"><span class="sr">${esc("—")}</span></th>${head}</tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      <div class="ecards">${cards}</div>
      <h2 style="margin-top:34px">${t("entity_triggers")}</h2>
      <div class="triggers">${triggers}</div>
      <div class="verdict">${esc(e.verdict)}</div>
    </section>
  </main>`;
}

function pageAuth(mode) {
  return `<main class="wrap">
    <form class="auth" id="authform" data-mode="${mode}" data-token="${esc(state.joinToken || "")}" novalidate>
      <h1>${mode === "signup" ? t("auth_signup") : t("auth_signin")}</h1>
      ${mode === "signup" ? `<p class="auth-sub">${t("auth_signup_sub")}</p>` : ""}
      ${mode === "login" && state.meta?.demo ? `<p class="auth-demo">${t("auth_demo_hint")}
        <code>${state.meta.demo.login} / ${state.meta.demo.password}</code></p>` : ""}
      ${state.demo ? `<p class="hint">${t("static_hint")}</p>` : ""}
      <label for="email">${t("auth_email")}</label>
      <input id="email" name="email" type="${mode === "signup" ? "email" : "text"}" required
             value="${esc(state.authEmail || "")}"
             autocomplete="${mode === "signup" ? "email" : "username"}" autocapitalize="none" spellcheck="false">
      <label for="password">${t("auth_password")}</label>
      <input id="password" name="password" type="password" required ${mode === "signup" ? 'minlength="8"' : ""} autocomplete="${mode === "signup" ? "new-password" : "current-password"}">
      ${state.error ? `<div class="err" role="alert">${esc(state.error)}</div>` : ""}
      <button class="btn btn-primary" type="submit">${mode === "signup" ? t("auth_submit_signup") : t("auth_submit_signin")}</button>
      <div class="switch">
        ${mode === "signup" ? `<a href="#/login">${t("auth_switch_signin")}</a>` : `<a href="#/signup">${t("auth_switch_signup")}</a>`}
      </div>
    </form>
  </main>`;
}

function pageProject() {
  if (!state.user) return pageAuth("login");
  const name = state.project?.name || "";
  return `<main class="wrap">
    <form class="auth" id="projectform">
      <p class="auth-kicker">${t("project_kicker")}</p>
      <h1>${t("project_title")}</h1>
      <p class="auth-sub">${t("project_sub")}</p>
      <label for="pname">${t("project_label")}</label>
      <input id="pname" name="name" value="${esc(name)}" placeholder="${t("project_ph")}"
             maxlength="80" required autocomplete="organization" autofocus>
      ${state.error ? `<div class="err" role="alert">${esc(state.error)}</div>` : ""}
      <button class="btn btn-primary" type="submit">${t("project_cta")}</button>
      <div class="switch"><a href="#/account">${t("account_title")}</a></div>
    </form>
  </main>`;
}

function pageJoin(token) {
  const info = state.joinInfo;
  if (!state.joinKnown) {
    return `<main class="wrap"><section class="section" style="padding-top:52px;max-width:640px">
      <h1>${t("join_title")}</h1><p class="lede">…</p></section></main>`;
  }
  if (!info) {
    return `<main class="wrap"><section class="section" style="padding-top:52px;max-width:640px">
      <h1>${t("join_invalid")}</h1>
      <a class="btn btn-primary" href="#/">${t("nf_cta")} →</a></section></main>`;
  }
  const who = `<strong>${esc(info.project || t("project_label"))}</strong>`;
  if (!state.user) {
    return `<main class="wrap">
      <form class="auth" id="authform" data-mode="login" data-token="${esc(token)}">
        <p class="auth-kicker">${esc(info.inviter)} ${t("join_sub")} ${who}</p>
        <h1>${t("join_title")}</h1>
        <p class="auth-sub">${t("join_rights")}</p>
        <label for="email">${t("auth_email")}</label>
        <input id="email" name="email" type="text" required value="${esc(info.email || "")}"
               autocomplete="username" autocapitalize="none" spellcheck="false">
        <label for="password">${t("auth_password")}</label>
        <input id="password" name="password" type="password" required autocomplete="current-password">
        ${state.error ? `<div class="err" role="alert">${esc(state.error)}</div>` : ""}
        <button class="btn btn-primary" type="submit">${t("join_signin")}</button>
        <div class="switch"><a href="#/signup?join=${esc(token)}">${t("auth_switch_signup")}</a></div>
      </form>
    </main>`;
  }
  return `<main class="wrap"><section class="section" style="padding-top:52px;max-width:640px">
      <h1>${t("join_title")}</h1>
      <p class="lede">${t("join_sub")} ${who}. ${t("join_rights")}</p>
      ${state.error ? `<div class="err" role="alert">${esc(state.error)}</div>` : ""}
      <button class="btn btn-primary" data-action="accept-invite" data-token="${esc(token)}">${t("join_cta")}</button>
    </section></main>`;
}

/* A read-only page for people who are not users: one link, no account, nothing to click but
   the checklist they already know. It shows what is passed and when, and it never shows who or
   what was written — an investor needs movement, not the team's notes. */
function pagePublic() {
  const d = state.report;
  const head = `<div class="kicker"><span class="d"></span>${t("report_kicker")}</div>`;
  if (state.reportError) {
    return `<main class="wrap"><section class="section" style="padding-top:52px;max-width:620px">
      ${head}
      <h1>${t("report_missing")}</h1>
      <p class="lede">${t("report_missing_sub")}</p>
      <div class="row" style="margin-top:18px"><a class="btn btn-primary" href="#/">${t("report_cta")} →</a></div>
    </section></main>`;
  }
  if (!d) {
    return `<main class="wrap"><section class="section" style="padding-top:52px;max-width:620px">
      ${head}<p class="lede">${t("report_loading")}</p></section></main>`;
  }
  const passed = new Set((d.controls || []).map((c) => c.id));
  const at = Object.fromEntries((d.controls || []).map((c) => [c.id, c.at]));
  const done = passed.size;
  const pct = Math.round((done / d.total) * 100);
  const recent = (d.controls || []).filter((c) => Date.now() - new Date(c.at).getTime() < 30 * 864e5).length;

  const groups = state.content.groups.map((g) => {
    const items = controls().filter((c) => c.group === g.id);
    const n = items.filter((c) => passed.has(c.id)).length;
    return `<section class="tier ${g.id}">
      <div class="tier-head"><h2><i></i>${g.name}<span class="stage"> · ${esc(g[state.lang].stage)}</span></h2>
        <span class="gate">${n}/${items.length}</span></div>
      <ul class="report-list">${items.map((c) => `<li class="${passed.has(c.id) ? "on" : ""}">
        <span class="cid">${c.id}</span>
        <span class="rt">${esc(c[state.lang].title)}</span>
        <span class="rs">${passed.has(c.id) ? `<b>✓</b> ${esc(ago(at[c.id]))}` : `<span class="dash">—</span>`}</span>
      </li>`).join("")}</ul>
    </section>`;
  }).join("");

  return `<main class="wrap"><section class="section" style="padding-top:34px">
    ${head}
    <h1>${esc(d.project || t("project_label"))}</h1>
    <p class="lede">${t("report_lede")}</p>
    <div class="progress-bar">
      <div class="pb-track"><div class="pb-fill" style="width:${pct}%"></div></div>
      <span class="pb-label"><strong>${done}/${d.total}</strong> ${t("progress_passed")}</span>
    </div>
    <p class="pb-label">${t("report_updated")} ${esc(ago(d.updated_at))}${recent ? ` · <strong>${recent}</strong> ${t("report_recent")}` : ""}</p>
    ${groups}
    <p class="hint">${t("report_note")}</p>
    <div class="row" style="margin-top:22px"><a class="btn btn-ghost btn-sm" href="#/">${t("report_cta")}</a></div>
  </section></main>`;
}

/* Vendors are context for a control, not a destination. The same shortlist shows up on the
   control where the choice actually has to be made, and the full list is one click away. */
const VENDOR_FOR = {
  banking: ["FK-7"],
  payments: ["FK-9"],
  accounting: ["FK-15"],
  legal: ["FK-1", "FK-4", "FK-6"],
  insurance: ["FK-13"],
};

function vendorSection(controlId) {
  const cats = Object.keys(VENDOR_FOR).filter((k) => VENDOR_FOR[k].includes(controlId));
  const vs = state.content.vendors.filter((v) => cats.includes(v.cat));
  if (!vs.length) return "";
  return `<h2 class="gh">${t("guide_tools")}</h2>
    <div class="vmini">${vs.map((v) => {
      const x = v[state.lang];
      const href = v.affiliate && v.ref ? v.ref : v.url;
      return `<a class="vmini-row" href="${esc(href)}" target="_blank" rel="${v.affiliate ? "noopener sponsored" : "noopener"}">
        <span class="vn">${esc(x.name)}${v.affiliate ? ` <span class="badge-aff">${t("vendors_affiliate")}</span>` : ""}</span>
        <span class="vw">${esc(x.why)}</span></a>`;
    }).join("")}</div>
    <p class="vmore"><a href="#/vendors">${t("vendors_all")} →</a> <span class="hint">${t("vendors_free")}</span></p>`;
}

/* Majority vote across the questions. Ties go to whichever path was named by the earliest
   question — the first question is the one that frames the decision, the later ones qualify it. */
function pathHtml(g, answers) {
  // some forms are decided by a combination, not by one answer: FK-4 only reaches I/S when you are
  // bootstrapping, will carry the liability, and have co-founders. A rule table beats voting there.
  for (const r of g.rules || []) {
    const ks = Object.keys(r.when || {});
    if (ks.length && ks.every((k) => answers[Number(k)] === r.when[k])) {
      return renderPath(g.paths[r.path]);
    }
  }
  const votes = {}, firstSeen = {};
  (g.questions || []).forEach((q, i) => {
    const a = q.a && q.a[answers[i]];
    if (a && a.path) {
      votes[a.path] = (votes[a.path] || 0) + 1;
      if (firstSeen[a.path] === undefined) firstSeen[a.path] = i;
    }
  });
  const best = Object.keys(votes).sort((a, b) => (votes[b] - votes[a]) || (firstSeen[a] - firstSeen[b]))[0];
  return renderPath(best ? g.paths[best] : null);
}

function renderPath(path) {
  if (!path) return `<div id="g-path" class="g-path"><p class="gp-empty">${t("guide_no_path")}</p></div>`;
  return `<div id="g-path" class="g-path on">
    <div class="gp-kicker">${t("guide_path_kicker")}</div>
    <h3>${esc(path.title)}</h3>
    <p>${esc(path.body)}</p>
    ${(path.next || []).length ? `<div class="gp-next">${path.next.map((n) => {
      const nc = controls().find((k) => k.id === n);
      return `<a class="cmp-link" href="#/control/${n}" title="${esc(nc ? nc[state.lang].title : n)}">${n}</a>`;
    }).join("")}</div>` : ""}
  </div>`;
}

/* A control page is a decision, not a checklist row: what it costs you to get wrong, the
   realistic options with prices, three questions, and a path that changes as you answer them. */
function pageControl(id) {
  const c = controls().find((k) => k.id === id);
  if (!c) return pageNotFound();
  const x = c[state.lang] || c.en;
  const g = x.guide;
  const on = !!state.progress[c.id];
  const back = `<a class="back" href="#/controls">← ${t("guide_back")}</a>`;

  if (!g) {
    return `<main class="wrap"><section class="section" style="padding-top:40px;max-width:720px">
      ${back}<h1>${esc(x.title)}</h1><p class="lede">${esc(x.intent)}</p>
      <p class="hint">${t("guide_missing")}</p></section></main>`;
  }
  const answers = state.answers[c.id] || [];

  const opts = (g.options || []).map((o) => `<tr>
      <th scope="row">${esc(o.name)}</th>
      <td data-l="${t("guide_col_for")}">${esc(o.for)}</td>
      <td data-l="${t("guide_col_cost")}">${esc(o.cost)}</td></tr>`).join("");

  const qs = (g.questions || []).map((q, i) => `<div class="q" role="group" aria-labelledby="q-${c.id}-${i}">
      <div class="qh"><span class="qn" aria-hidden="true">${i + 1}</span>
        <span class="qt" id="q-${c.id}-${i}">${esc(q.q)}</span></div>
      <div class="qopts">${q.a.map((a, j) => `<label class="qopt ${answers[i] === j ? "on" : ""}">
        <input type="radio" name="${c.id}-q${i}" value="${j}" data-q="${c.id}:${i}:${j}" ${answers[i] === j ? "checked" : ""}>
        <span>${esc(a.label)}</span></label>`).join("")}</div>
    </div>`).join("");

  const tpl = (g.templates || []).map((tp) => `<div class="tpl">
      <div class="tpl-head"><b>${esc(tp.name)}</b>
        <button class="btn btn-ghost btn-sm" data-copy="${esc(tp.body)}">${t("guide_copy")}</button></div>
      <pre>${esc(tp.body)}</pre></div>`).join("");

  return `<main class="wrap"><section class="section guide" style="padding-top:34px">
    ${back}
    <div class="g-top">
      <div>
        <div class="kicker"><span class="d"></span>${esc(c.id)} · ${esc(x.title)}</div>
        <h1>${esc(x.intent)}</h1>
        <p class="lede">${esc(x.evidence)}</p>
      </div>
      <button class="tick big ${on ? "on" : ""}" data-toggle="${c.id}" aria-pressed="${on}">
        <svg width="13" height="11" viewBox="0 0 11 9" fill="none" aria-hidden="true"><path d="M1 4.4l3 3L10 1.4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span>${on ? t("progress_done") : t("progress_mark")}</span>
      </button>
    </div>

    <h2 class="gh">${t("guide_why")}</h2>
    ${(g.why || []).map((para) => `<p>${esc(para)}</p>`).join("")}

    <h2 class="gh">${t("guide_options")}</h2>
    <table class="opts"><thead><tr><th>${t("guide_col_opt")}</th><th>${t("guide_col_for")}</th><th>${t("guide_col_cost")}</th></tr></thead>
      <tbody>${opts}</tbody></table>

    <h2 class="gh">${t("guide_questions")}</h2>
    ${qs}
    ${pathHtml(g, answers)}

    <h2 class="gh">${t("guide_template")}</h2>
    ${tpl}

    <h2 class="gh">${t("guide_mistakes")}</h2>
    <ul class="pits">${(g.pitfalls || []).map((s) => `<li>${esc(s)}</li>`).join("")}</ul>

    ${vendorSection(c.id)}
  </section></main>`;
}

function pageAccount() {
  if (!state.user) return pageAuth("login");
  const u = state.user;
  return `<main class="wrap">
    <section class="section" style="padding-top:34px">
      <h1>${t("account_title")}</h1>
      <p class="lede">${esc(state.project?.name || t("project_label"))} · ${esc(u.email)} · ${doneCount()}/${countAll()} ${t("progress_passed")}</p>
      <div class="panel">
        <h3>${t("account_project")}</h3>
        <p class="panel-sub">${t("account_project_sub")}</p>
        <form class="row" id="projectform">
          <input id="pname" name="name" value="${esc(state.project?.name || "")}" placeholder="${t("project_ph")}"
                 maxlength="80" style="max-width:320px" required>
          <button class="btn btn-ghost" type="submit">${t("account_save")}</button>
          ${state.saved ? `<span class="saved">${t("account_saved")}</span>` : ""}
        </form>
      </div>

      <div class="panel">
        <h3>${t("account_members")}</h3>
        <p class="panel-sub">${t("account_members_sub")}</p>
        <ul class="members">${(state.project?.members || []).map((m) => `<li>
          <span class="memail">${esc(m.email)}</span>
          <span class="badge">${t("admin_badge")}</span>
          ${m.email === u.email ? `<span class="you">${t("account_you")}</span>` : ""}</li>`).join("")}</ul>
        <form class="row" id="inviteform">
          <input id="invite-email" name="email" type="email" placeholder="${t("account_invite_ph")}"
                 style="max-width:320px" required autocomplete="off">
          <button class="btn btn-ghost" type="submit">${t("account_invite_btn")}</button>
        </form>
        ${state.inviteResult?.added ? `<div class="notice ok">${esc(state.inviteResult.email)} — ${t("account_invite_added")}</div>` : ""}
        ${state.inviteResult?.link ? `<div class="notice">
            <p>${t("account_invite_link")}</p>
            <div class="row"><code class="link">${esc(state.inviteResult.link)}</code>
              <button class="btn btn-ghost btn-sm" data-action="copy-link">${state.copied ? t("account_copied") : t("account_copy")}</button></div>
            ${state.inviteResult.emailed ? `<p class="muted">${t("account_invite_emailed")}</p>` : ""}
            ${state.demo ? `<p class="muted">${t("invite_local_only")}</p>` : ""}
          </div>` : ""}
        ${(state.invites || []).length ? `<div class="pending"><h4>${t("account_pending")}</h4>
          <ul>${state.invites.map((i) => `<li><span class="memail">${esc(i.email)}</span>
            <button class="btn btn-ghost btn-sm" data-action="copy-invite" data-token="${esc(i.token)}">${t("account_copy")}</button></li>`).join("")}</ul></div>` : ""}
      </div>
      <div class="panel">
        <h3>${t("account_lang")}</h3>
        <p>${state.lang === "da" ? "Dansk" : "English"}</p>
        <div class="row">
          <button class="btn btn-ghost btn-sm" data-lang="en">English</button>
          <button class="btn btn-ghost btn-sm" data-lang="da">Dansk</button>
        </div>
      </div>
      <div class="panel">
        <h3>${t("share_title")}</h3>
        <p class="panel-sub">${t("share_sub")}</p>
        ${state.demo ? `<p class="hint">${t("share_needs_server")}</p>`
          : state.share
          ? `<div class="row"><code class="link">${esc(shareUrl())}</code>
              <button class="btn btn-ghost btn-sm" data-action="copy-share">${state.copied ? t("account_copied") : t("share_copy")}</button></div>
            <p class="muted">${t("share_created")} ${esc(ago(state.share.created_at))}</p>
            <div class="row"><button class="btn btn-ghost btn-sm" data-action="create-share">${t("share_rotate")}</button>
              <button class="btn btn-ghost btn-sm danger" data-action="revoke-share">${t("share_revoke")}</button></div>`
          : `<div class="row"><button class="btn btn-ghost" data-action="create-share">${t("share_create")}</button></div>`}
      </div>

      <div class="panel">
        <h3>${t("account_export")}</h3>
        <p>JSON · ${doneCount()}/${countAll()}</p>
        <div class="row"><button class="btn btn-ghost" data-action="export">${t("account_export")}</button></div>
      </div>
      <div class="panel">
        <h3 class="danger-title">${t("account_delete")}</h3>
        <p>${t("account_delete_confirm")}</p>
        <div class="row"><button class="btn btn-ghost danger" data-action="delete">${t("account_delete")}</button>
        <button class="btn btn-ghost" data-action="logout">${t("nav_logout")}</button></div>
      </div>
    </section>
  </main>`;
}

/* ─────────────────────────────── feedback dialog ─────────────────────────────── */

function feedbackDialog() {
  return `<div class="sheet" id="feedback-sheet" role="dialog" aria-modal="true" aria-labelledby="fb-title" hidden>
    <div class="sheet-card">
      <div class="sheet-head">
        <h2 id="fb-title">${t("feedback_title")}</h2>
        <button class="sheet-x" data-action="close-feedback" aria-label="${t("feedback_close")}">✕</button>
      </div>
      <p class="sheet-sub">${t("feedback_sub")}</p>
      <form id="feedbackform">
        <label for="fb-message" class="sr">${t("feedback_placeholder")}</label>
        <textarea id="fb-message" name="message" rows="5" required minlength="3" maxlength="4000"
          placeholder="${t("feedback_placeholder")}"></textarea>
        <label for="fb-email">${t("feedback_email")}</label>
        <input id="fb-email" name="email" type="email" autocomplete="email" maxlength="254">
        <input type="text" name="website" tabindex="-1" autocomplete="off" class="hp" aria-hidden="true">
        <div class="sheet-actions">
          <button class="btn btn-primary" type="submit" data-el="send">${t("feedback_send")}</button>
          <button class="btn btn-ghost" type="button" data-action="close-feedback">${t("feedback_close")}</button>
        </div>
      </form>
    </div>
  </div>`;
}

function openFeedback() {
  let sheet = document.getElementById("feedback-sheet");
  if (!sheet) {
    const host = document.createElement("div");
    host.innerHTML = feedbackDialog();
    sheet = host.firstElementChild;
    document.body.appendChild(sheet);
    /* The sheet lives on <body>, outside #app, so the app's delegated [data-action] handler never
       sees these clicks — the ✕ and the Close button need their own listener. */
    sheet.addEventListener("click", (e) => {
      if (e.target.closest("[data-action='close-feedback']")) { closeFeedback(); return; }
      if (e.target === sheet) closeFeedback();
    });
    sheet.querySelector("#feedbackform").addEventListener("submit", submitFeedback);
  }
  sheet.hidden = false;
  document.body.classList.add("sheet-open");
  setTimeout(() => sheet.querySelector("#fb-message")?.focus(), 30);
}

function closeFeedback() {
  const sheet = document.getElementById("feedback-sheet");
  if (!sheet || sheet.hidden) return;
  sheet.hidden = true;
  document.body.classList.remove("sheet-open");
  document.querySelector(".fab")?.focus();   // back where the user came from
}

async function submitFeedback(ev) {
  ev.preventDefault();
  const form = ev.target;
  const fd = new FormData(form);
  const message = String(fd.get("message") || "").trim();
  if (message.length < 3) { toast(t("feedback_need_text")); return; }
  const btn = form.querySelector('[data-el="send"]');
  btn.disabled = true;
  btn.textContent = t("feedback_sending");
  try {
    const out = await store.feedback({
      message,
      email: String(fd.get("email") || "").trim(),
      page: route(),
      lang: state.lang,
      website: String(fd.get("website") || ""),
    });
    form.reset();
    closeFeedback();
    if (out.emailed) toast(t("feedback_thanks"));
    else if (state.demo) toast(t("feedback_stored_local"));
    else toast(t("feedback_stored"));
  } catch (err) {
    toast(err.message === "rate_limited" ? t("auth_error") : t("feedback_failed"));
  } finally {
    btn.disabled = false;
    btn.textContent = t("feedback_send");
  }
}

/* ─────────────────────────────── render ─────────────────────────────── */

function render() {
  readUrl();
  const r = route();
  const pages = {
    home: pageHome,
    controls: pageControls,
    vendors: pageVendors,
    entity: pageEntity,
    login: () => pageAuth("login"),
    signup: () => pageAuth("signup"),
    account: pageAccount,
    project: pageProject,
  };
  const titles = {
    home: `${t("brand")} — ${t("title_home")}`,
    controls: t("nav_controls"), vendors: t("nav_vendors"), entity: t("nav_entity"),
    login: t("auth_signin"), signup: t("auth_signup"), account: t("account_title"),
    notfound: t("nf_title"),
    project: t("project_title"),
  };
  const controlId = r.startsWith("control/") ? r.slice(8) : null;
  const joinToken = r.startsWith("join/") ? r.slice(5) : null;
  const publicToken = r.startsWith("p/") ? r.slice(2) : null;
  if (publicToken) {
    if (state.reportToken !== publicToken && !state.reportLoading) {
      state.reportLoading = true;
      state.report = null;
      state.reportError = "";
      store.publicReport(publicToken)
        .then((d) => { state.report = d; state.reportToken = publicToken; })
        .catch((e) => { state.reportError = e.message || "error"; })
        .finally(() => { state.reportLoading = false; render(); });
    }
    document.documentElement.lang = state.lang;
    document.title = `${t("report_kicker")} · ${t("brand")}`;
    app.innerHTML = pagePublic();
    return;
  }
  if (joinToken && state.joinInfo?.token !== joinToken && !state.joinLoading) {
    state.joinLoading = true;
    state.joinKnown = false;
    store.inviteInfo(joinToken)
      .then((info) => { state.joinInfo = { ...info, token: joinToken }; })
      .catch(() => { state.joinInfo = null; })
      .finally(() => { state.joinLoading = false; state.joinKnown = true; render(); });
  }
  document.documentElement.lang = state.lang;
  applyHead();
  document.title = controlId
    ? `${controlId} · ${esc((controls().find((k) => k.id === controlId) || { [state.lang]: { title: "" } })[state.lang].title)} · ${t("brand")}`
    : joinToken
    ? `${t("join_title")} · ${t("brand")}`
    : r === "home" ? titles.home : `${titles[r] || t("nf_title")} · ${t("brand")}`;
  const body = joinToken ? pageJoin(joinToken)
    : controlId ? pageControl(controlId)
    : (pages[r] || pageNotFound)();
  app.innerHTML = header() + body + footer() +
    `<button class="fab" data-action="feedback" aria-label="${t("feedback_open")}">${t("feedback_open")}</button>`;
  // the maze is raw SVG in the content file, so its accessible name is applied here, in the
  // visitor's language, rather than baked into the markup
  const mz = app.querySelector(".maze-svg");
  if (mz) mz.setAttribute("aria-label", t("maze_alt"));
  window.scrollTo(0, 0);

  // the compass carousel only exists on the landing page, and stops the moment it is touched
  if (r === "home") startRoles(); else stopRoles();

  // a role's three controls deep-link into the board; flash the one that was asked for
  if (r === "controls" && state.focus) {
    const want = document.getElementById("fk-" + state.focus);
    if (want) {
      requestAnimationFrame(() => {
        want.scrollIntoView({ behavior: "smooth", block: "center" });
        want.classList.add("flash");
        setTimeout(() => want.classList.remove("flash"), 2200);
      });
    }
  }
}

/* ─────────────────────────────── actions ─────────────────────────────── */

async function setLang(lang) {
  state.lang = lang;
  localStorage.setItem("sc_lang", lang);
  setParams({ lang: lang === "en" ? null : lang });
  if (state.user) {
    try { state.user = { ...state.user, lang }; await store.updateMe({ lang }); } catch {}
  }
  render();
}

async function toggle(id) {
  if (!state.user) {
    state.error = "";
    location.hash = "#/signup";
    toast(t("progress_signed_out"));
    return;
  }
  const done = !state.progress[id];
  if (done) state.progress[id] = new Date().toISOString();
  else delete state.progress[id];
  render();
  try { await store.setProgress(id, done); }
  catch { toast(t("offline_not_saved")); }
}

/* the shell is one HTML file: language lives in documentElement.lang, and the crawler/OG tags
   follow the language switch instead of staying English forever */
function applyHead() {
  document.documentElement.lang = state.lang;
  const set = (sel, attr, val) => {
    const el = document.querySelector(sel);
    if (el && val) el.setAttribute(attr, val);
  };
  set('meta[name="description"]', "content", t("meta_desc"));
  set('meta[property="og:title"]', "content", t("og_title"));
  set('meta[property="og:description"]', "content", t("og_desc"));
  set('meta[property="og:locale"]', "content", state.lang === "da" ? "da_DK" : "en_GB");
  set('meta[name="twitter:description"]', "content", t("og_desc"));
}

function applyAccount(res) {
  if (!res) return;
  if (res.user) state.user = res.user;
  state.project = res.project || null;
  state.invites = res.invites || [];
  state.share = res.share || null;
  if (state.user?.lang && state.user.lang !== state.lang) {
    state.lang = state.user.lang;
    localStorage.setItem("sc_lang", state.lang);
  }
}

const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[a-zA-Z]{2,}$/;

async function doAuth(form) {
  const mode = form.dataset.mode;
  const token = form.dataset.token || null;
  const data = Object.fromEntries(new FormData(form).entries());
  const email = String(data.email || "").trim();
  const pw = String(data.password || "");
  state.error = "";

  // The form is novalidate on purpose: a browser bubble saying "8 characters" on a sign-in
  // form is how the demo login got locked out. Every rule is checked here, in words.
  if (!email || !pw) {
    state.authEmail = email;
    state.error = t("auth_error");
    render();
    return;
  }
  if (mode === "signup" && !EMAIL_OK.test(email)) {
    state.authEmail = email;
    state.error = t("bad_email");
    render();
    return;
  }
  if (mode === "signup" && pw.length < 8) {
    state.authEmail = email;
    state.error = t("auth_error_signup");
    render();
    return;
  }
  state.joinLoading = false;
  try {
    applyAccount(mode === "signup"
      ? await store.signup({ ...data, lang: state.lang })
      : await store.login(data));
    if (token) {
      await store.acceptInvite(token);
      applyAccount(await store.me());
      state.progress = await store.progress();
      location.hash = "#/controls";
      return;
    }
    if (!state.user) throw new Error("bad_credentials");
    if (!state.project?.name) { location.hash = "#/project"; return; }
    state.progress = await store.progress();
    location.hash = "#/controls";
  } catch (e) {
    state.authEmail = data.email;
    state.error = e.message === "email_taken"
      ? (state.lang === "da" ? "Der findes allerede en konto med den e-mail." : "An account with that email already exists.")
      : t(mode === "signup" ? "auth_error_signup" : "auth_error");
    render();
  }
}

async function saveProject(name) {
  state.error = "";
  try {
    const p = await store.project(name);
    state.project = { ...(state.project || {}), ...p };
    state.saved = true;
    if (route() === "project") { location.hash = "#/controls"; return; }
    render();
    setTimeout(() => { state.saved = false; }, 1600);
  } catch (e) {
    state.error = e.message === "not_signed_in" ? t("auth_error") : t("auth_error");
    render();
  }
}

async function doInvite(email) {
  state.error = "";
  state.copied = false;
  try {
    const out = await store.invite(email);
    if (out.members) state.project = { ...(state.project || {}), members: out.members };
    state.inviteResult = { email: out.email, added: out.added, link: out.link || "", emailed: out.emailed };
    if (!out.added && out.token) state.invites = [{ token: out.token, email: out.email }, ...(state.invites || [])];
    render();
  } catch (e) {
    state.error = e.message === "already_member" ? t("already_member")
      : e.message === "bad_email" ? t("bad_email") : t("invite_failed");
    toast(state.error);
  }
}

const shareUrl = () => `${location.origin}${location.pathname}#/p/${state.share?.token || ""}`;

async function doShare() {
  try {
    const out = await store.share();
    state.share = { token: out.token, created_at: out.created_at };
    state.copied = false;
    render();
  } catch (e) {
    toast(e.message === "no_server" ? t("share_needs_server") : t("share_failed"));
  }
}

async function doUnshare() {
  try {
    await store.unshare();
    state.share = null;
    render();
    toast(t("share_revoked"));
  } catch { toast(t("share_failed")); }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    state.copied = true;
    render();
    setTimeout(() => { state.copied = false; render(); }, 1400);
  } catch { toast(text); }
}

async function doAcceptInvite(token) {
  state.error = "";
  try {
    await store.acceptInvite(token);
    applyAccount(await store.me());
    state.progress = await store.progress();
    location.hash = "#/controls";
  } catch (e) {
    state.error = e.message === "invite_not_found" ? t("join_invalid") : t("auth_error");
    render();
  }
}

async function doExport() {
  if (store.exportUrl) { window.open(store.exportUrl(), "_blank"); return; }
  const payload = {
    exported_at: new Date().toISOString(),
    framework: "Founderkompas v1.0",
    account: { email: state.user.email, project: state.project?.name || "" },
    passing: Object.keys(state.progress).map((id) => ({ control_id: id, since: state.progress[id] })),
    score: `${doneCount()}/${countAll()}`,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "startup-controls-export.json";
  a.click();
  URL.revokeObjectURL(a.href);
}

async function doDelete() {
  if (!confirm(t("account_delete_confirm"))) return;
  await store.deleteMe();
  state.user = null;
  state.progress = {};
  location.hash = "#/";
}

async function doLogout() {
  await store.logout();
  state.user = null;
  state.progress = {};
  location.hash = "#/";
}

/* ─────────────────────────────── events ─────────────────────────────── */

app.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const hit = e.target.closest && e.target.closest("[data-dir]");
  if (!hit) return;
  e.preventDefault();
  const i = (state.content.dirs || []).findIndex((d) => d.id === hit.dataset.dir);
  if (i >= 0) setDir(i, true);
});
/* Hovering pauses the carousel rather than killing it: exploring the dial should not be the same
   decision as picking a course. Once anything has actually been chosen, it stays stopped. */
app.addEventListener("mouseover", (e) => { if (e.target.closest(".cmp")) stopRoles(); });
app.addEventListener("mouseout", (e) => {
  if (!e.target.closest(".cmp")) return;
  const to = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest(".cmp") : null;
  if (to) return;
  if (!state.dirTouched && !state.rolePicked && route() === "home") startRoles();
});
/* One angle for the whole dial. The four quadrants meet at the hub, so a pointer two pixels off
   centre still has a direction and there is no seam between the rings to fall into. */
function dirAtPoint(e) {
  const svg = e.target.closest && e.target.closest(".compass-art");
  if (!svg) return null;
  const r = svg.getBoundingClientRect();
  const x = e.clientX - (r.left + r.width / 2);
  const y = e.clientY - (r.top + r.height / 2);
  if (Math.hypot(x, y) > (r.width / 2) * 1.02) return null;
  const deg = (Math.atan2(x, -y) * 180) / Math.PI + 360;
  let best = null, bestDiff = 361;
  (state.content.dirs || []).forEach((d) => {
    let diff = Math.abs((deg % 360) - d.bearing) % 360;
    if (diff > 180) diff = 360 - diff;
    if (diff < bestDiff) { bestDiff = diff; best = d; }
  });
  return best ? best.id : null;
}
app.addEventListener("pointermove", (e) => {
  if (!e.target.closest || !e.target.closest(".compass-art")) return;
  const id = dirAtPoint(e);
  if (!id) return;
  const cur = state.dirPreview === null || state.dirPreview === undefined ? null : (state.content.dirs[state.dirPreview] || {}).id;
  if (cur === id) return;
  previewDir(id);
});
app.addEventListener("pointerout", (e) => {
  if (!e.target.closest || !e.target.closest(".compass-art")) return;
  const to = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest(".compass-art") : null;
  if (to) return;
  clearPreview();
});
app.addEventListener("focusin", (e) => {
  const hit = e.target.closest && e.target.closest("[data-dir]");
  if (hit) previewDir(hit.dataset.dir);
});
app.addEventListener("focusout", (e) => {
  if (e.target.closest && e.target.closest("[data-dir]")) clearPreview();
});
app.addEventListener("focusin", (e) => { if (e.target.closest(".cmp")) stopRoles(); });

app.addEventListener("click", (e) => {
  const langBtn = e.target.closest("[data-lang]");
  if (langBtn) { setLang(langBtn.dataset.lang); return; }

  const tick = e.target.closest("[data-toggle]");
  if (tick) { toggle(tick.dataset.toggle); return; }

  const chip = e.target.closest("[data-cat]");
  if (chip) { state.cat = chip.dataset.cat; setParams({ cat: chip.dataset.cat }); render(); return; }

  const gchip = e.target.closest("[data-group]");
  if (gchip) { state.group = gchip.dataset.group; setParams({ group: gchip.dataset.group }); render(); return; }

  const sortBtn = e.target.closest("[data-sortcol]");
  if (sortBtn) {
    const col = sortBtn.dataset.sortcol;
    const [curCol, curDir] = (state.sort || "").split(":");
    const dir = curCol === col && curDir === "asc" ? "desc" : "asc";
    state.sort = `${col}:${dir}`;
    setParams({ sort: state.sort });
    render();
    return;
  }

  const qHit = e.target.closest("[data-q]");
  if (qHit) {
    const [cid, qi, oi] = qHit.dataset.q.split(":");
    const arr = state.answers[cid] || [];
    arr[Number(qi)] = Number(oi);
    state.answers[cid] = arr;
    const label = qHit.closest(".qopts");
    if (label) label.querySelectorAll(".qopt").forEach((l) => l.classList.toggle("on", !!l.querySelector("input:checked")));
    const c = controls().find((k) => k.id === cid);
    const g = c && (c[state.lang] || c.en).guide;
    const box = document.getElementById("g-path");
    if (g && box) box.outerHTML = pathHtml(g, arr);
    return;
  }
  const copyBtn = e.target.closest("[data-copy]");
  if (copyBtn) { copyText(copyBtn.dataset.copy); return; }
  const dirHit = e.target.closest("[data-dir]");
  const overDial = dirHit || (e.target.closest(".compass-art") ? { dataset: { dir: dirAtPoint(e) } } : null);
  if (overDial) {
    const i = (state.content.dirs || []).findIndex((d) => d.id === overDial.dataset.dir);
    state.dirPreview = null;
    document.querySelectorAll("[data-dir]").forEach((m) => m.classList.remove("hov"));
    if (i >= 0) setDir(i, true);
    const hint = document.querySelector(".cmp-sethint");
    if (hint) hint.classList.add("off");
    return;
  }
  const roleTab = e.target.closest("[data-role]");
  if (roleTab) { setRole(roleTab.dataset.role, true); return; }

  const scroller = e.target.closest("[data-scroll]");
  if (scroller) {
    document.getElementById(scroller.dataset.scroll)?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }

  const act = e.target.closest("[data-action]");
  if (!act) return;
  const a = act.dataset.action;
  if (a === "copy-link") copyText(state.inviteResult?.link || "");
  if (a === "copy-share") copyText(shareUrl());
  if (a === "create-share") doShare();
  if (a === "revoke-share") doUnshare();
  if (a === "copy-invite") copyText(`${location.origin}/#/join/${act.dataset.token}`);
  if (a === "accept-invite") doAcceptInvite(act.dataset.token);
  if (a === "export") doExport();
  if (a === "delete") doDelete();
  if (a === "logout") doLogout();
  if (a === "feedback") openFeedback();
  if (a === "close-feedback") closeFeedback();
});

app.addEventListener("submit", (e) => {
  const id = e.target.id;
  if (id === "authform") { e.preventDefault(); doAuth(e.target); return; }
  if (id === "projectform") { e.preventDefault(); saveProject(new FormData(e.target).get("name") || ""); return; }
  if (id === "inviteform") {
    e.preventDefault();
    const email = String(new FormData(e.target).get("email") || "").trim();
    if (email) doInvite(email);
  }
});

document.addEventListener("keydown", (e) => {
  if ((e.key === "Escape" || e.key === "Esc") && document.getElementById("feedback-sheet")?.hidden === false) {
    e.preventDefault();
    closeFeedback();
  }
  if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".jcard")) {
    e.preventDefault();
    e.target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
});

let lastSync = 0;

/* A project is shared, so opening a page should show what the other person just did.
   Cheap: two GETs, throttled, and only while signed in. */
async function syncNow(force = false) {
  if (!state.user || state.demo) return;
  if (!force && Date.now() - lastSync < 4000) return;
  lastSync = Date.now();
  try {
    const before = JSON.stringify([state.project, state.progress, state.invites]);
    applyAccount(await store.me());
    state.progress = await store.progress();
    if (JSON.stringify([state.project, state.progress, state.invites]) !== before) render();
  } catch { /* offline: keep what is on screen */ }
}

window.addEventListener("hashchange", async () => { await syncNow(true); render(); });

/* ─────────────────────────────── boot ─────────────────────────────── */

async function useMock() {
  store = demo;
  state.demo = true;
  await demo.seed();
  state.meta = await demo.meta();
  state.content = window.SC_CONTENT || (await demo.content());
}

(async function boot() {
  readUrl();
  // A static build (window.SC_STATIC from static-config.js) or file:// has no API to talk to.
  if (window.SC_STATIC || location.protocol === "file:") {
    await useMock();
  } else {
    try {
      state.meta = await api.meta().catch(() => null);
      state.content = await api.content();
      applyAccount(await api.me());
      state.progress = await api.progress();
    } catch {
      await useMock();
    }
  }
  if (state.user?.lang && !hashParts().q.get("lang") && state.user.lang !== state.lang) state.lang = state.user.lang;
  if (state.demo) { applyAccount(await demo.me()); state.progress = await demo.progress(); }
  if (!location.hash) location.hash = "#/";
  render();
})();
