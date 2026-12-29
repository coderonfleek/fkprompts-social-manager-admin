import { approvable, contentHash, createdDay, gitBlobSha, goingOut, isAuto, kindOf, localStamp, maxLength, postLength, problems, promisesLink, safeName, slug, statusOf, upcomingSlots, weekStart, zonedTime, ACTIVE } from "./lib.js";
import { Conflict, Repo } from "./github.js";

const app = document.getElementById("app");
const NAMES = { x: "X", linkedin: "LinkedIn" };
const DAYS = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const FILTERS = [["all", "All posts"], ["week", "Going out this week"], ["approve", "Needs approval"], ["waiting", "Ready"], ["scheduled", "Scheduled"],
  ["posted", "Posted"], ["attention", "Needs attention"], ["retired", "Rejected"]];
const MAX_FILE = 35 * 1024 * 1024;
const STORE = "social-manager";

let repo, config, posts = [], entries = {}, expected = {}, checkedAt = null, broken = [];
let tab = "posts", platform = "all", filter = "all", query = "", current = null, editor = null, busy = false;

// ---------- small helpers

// Text always goes in as text, so nothing in a post can run as code.
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && !key.startsWith("aria")) node[key] = value;
    else if (value !== null && value !== undefined) node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
const btn = (label, onclick, cls = "", props = {}) => h("button", { type: "button", className: `btn ${cls}`, onclick, ...props }, label);

let toastTimer;
function toast(message) {
  const node = document.getElementById("toast");
  node.textContent = message;
  node.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("on"), 4000);
}
const when = (value) => new Intl.DateTimeFormat("en-GB", {
  timeZone: config.timezone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
}).format(new Date(value));
const titleOf = (post) => post.title || post.parts[0].text.split("\n").find((l) => l.trim()) || post.id;
const clone = (value) => JSON.parse(JSON.stringify(value));
const store = {
  read() {
    for (const area of ["sessionStorage", "localStorage"]) {
      try { const v = window[area].getItem(STORE); if (v) return JSON.parse(v); } catch { /* storage blocked */ }
    }
    return null;
  },
  write(value, remember) {
    try { window[remember ? "localStorage" : "sessionStorage"].setItem(STORE, JSON.stringify(value)); } catch { /* storage blocked */ }
  },
  clear() {
    for (const area of ["sessionStorage", "localStorage"]) try { window[area].removeItem(STORE); } catch { /* storage blocked */ }
  },
};

// ---------- sign in

function signIn(message = "") {
  const linked = new URLSearchParams(location.hash.slice(1)).get("repo") || "";
  const name = h("input", { value: repo?.name || linked, placeholder: "owner/repository", required: true, autocapitalize: "off", spellcheck: false });
  const token = h("input", { type: "password", required: true, autocomplete: "off" });
  const remember = h("input", { type: "checkbox" });
  const error = h("p", { className: "error", role: "alert" }, message);
  const submit = h("button", { className: "btn main", type: "submit" }, "Sign in");
  app.replaceChildren(h("form", {
    className: "signin",
    onsubmit: async (event) => {
      event.preventDefault();
      submit.disabled = true;
      error.textContent = "";
      const details = { repo: name.value.trim().replace(/^https:\/\/github\.com\//, "").replace(/(\.git)?\/?$/, ""), token: token.value.trim() };
      try {
        if (!/^[\w.-]+\/[\w.-]+$/.test(details.repo)) throw new Error("Write the repository as owner/repository.");
        await start(details);
        store.write(details, remember.checked);
      } catch (problem) {
        error.textContent = problem.message;
        submit.disabled = false;
      }
    },
  },
  h("h1", {}, "Social manager"),
  h("p", {}, "Sign in with a GitHub token that can open only your private posts repository."),
  h("label", { className: "field" }, "Private repository", name),
  h("label", { className: "field" }, "GitHub token", token),
  h("label", { className: "check" }, remember, "Keep me signed in on this device"),
  h("p", { className: "hint" }, "The token stays in this browser and is sent only to GitHub. Stay signed in only on a device that's yours."),
  error, submit,
  h("a", { href: "https://github.com/settings/personal-access-tokens/new", target: "_blank", rel: "noopener noreferrer" }, "Create a token on GitHub"),
  h("p", { className: "hint" }, "Choose Only select repositories, pick the private one, and give Contents read and write access.")));
}
function signOut(message) {
  store.clear();
  repo = null; posts = []; current = editor = null;
  signIn(typeof message === "string" ? message : "");
}

// ---------- loading

async function start(details) {
  const next = new Repo(details.repo, details.token);
  await next.open();
  await next.refresh();
  if (!next.files.has("config.json")) throw new Error("That repository has no config.json, so it isn't the posts repository.");
  repo = next;
  await load();
  render();
}

async function load() {
  const paths = [...repo.files.keys()].filter((p) => /^posts\/[^/]+\/post\.json$/.test(p));
  const [nextConfig, state, loaded] = await Promise.all([
    repo.json("config.json"),
    repo.json("state/buffer.json", { entries: {} }),
    Promise.all(paths.map(async (path) => {
      const id = path.split("/")[1];
      try {
        const post = await repo.json(path);
        if (post.id !== id || !NAMES[post.platform] || !post.parts?.length || post.parts.some((p) => typeof p.text !== "string")) throw new Error();
        return { post, hash: await contentHash(post, shasFor(id)) };
      } catch (error) {
        if (error.status !== undefined) throw error; // GitHub trouble, not a bad file
        return { id };
      }
    })),
  ]);
  config = nextConfig;
  entries = state.entries;
  expected = state.expected || {};
  checkedAt = state.checked_at;
  broken = loaded.filter((l) => !l.post).map((l) => l.id);
  posts = loaded.filter((l) => l.post).map(({ post, hash }) => ({ post, hash, status: statusOf(post, hash, entries[post.id], new Date(), config.auto_post) }));
  const rank = { attention: 0, approve: 1, scheduled: 2, waiting: 3, posted: 4, retired: 5 };
  posts.sort((a, b) => rank[a.status.key] - rank[b.status.key]
    || (a.status.key === "posted" ? -1 : 1) * String(a.status.due || "").localeCompare(String(b.status.due || ""))
    || titleOf(a.post).localeCompare(titleOf(b.post)));
}
function shasFor(id) {
  const prefix = `posts/${id}/`, out = {};
  for (const [path, sha] of repo.files) if (path.startsWith(prefix)) out[path.slice(prefix.length)] = sha;
  return out;
}

async function sync(force) {
  if (!repo || busy || editor?.dirty || (!force && (document.hidden || document.querySelector("dialog[open]") || tab === "schedule"))) return;
  try {
    if (await repo.refresh()) { await load(); editor = null; render(); if (force) toast("Updated"); }
    else if (force) toast("Already up to date");
  } catch (error) {
    if (error.status === 401) signOut(error.message);
    else if (force) toast(error.message);
  }
}

async function save(message, changes, guards, done) {
  if (busy) return false;
  busy = true;
  render();
  let ok = false;
  try {
    await repo.commit(message, changes, guards);
    ok = true;
    await load();
    editor = null;
    toast(done);
  } catch (error) {
    if (error.status === 401) { busy = false; signOut(error.message); return false; }
    if (ok) toast("Saved, but the page couldn't refresh. Press Refresh.");
    else if (error instanceof Conflict) toast("Not saved: this was changed somewhere else. Copy your text, then discard to load the new version.");
    else toast(`Not saved: ${error.message}`);
  }
  busy = false;
  render();
  return ok;
}

// ---------- layout

// Why newly approved posts would not go out, or "" when they would.
function hold() {
  if (config.live !== true) return "Posting is off. You can review and schedule posts, but nothing goes to Buffer yet.";
  if (config.only_posts) return `Posting is on only for ${config.only_posts.length} posts you chose. Other posts you approve will wait.`;
  return "";
}

function render() {
  const scroll = Object.fromEntries(["list", "detail", "page"].map((c) => [c, app.querySelector(`.${c}`)?.scrollTop || 0]));
  const choose = (next) => () => { if (leave()) { tab = next; render(); } };
  app.replaceChildren(
    h("header", {},
      h("h1", {}, "Social manager"),
      h("div", { className: "seg" }, [["posts", "Posts"], ["schedule", "Schedule"]].map(([key, label]) =>
        h("button", { type: "button", "aria-pressed": String(tab === key), onclick: choose(key) }, label))),
      h("span", { className: "grow" }),
      btn("Write a post", newPost, "main", { disabled: busy }),
      btn("Refresh", () => (editor?.dirty ? toast("Save or discard your changes first.") : sync(true)), "", { disabled: busy }),
      btn("Sign out", () => leave() && signOut(), "plain")),
    h("div", { className: "view" },
      h("div", { className: "notice", hidden: !hold() }, hold()),
      tab === "posts" ? postsView() : scheduleView()));
  for (const [name, top] of Object.entries(scroll)) { const node = app.querySelector(`.${name}`); if (node) node.scrollTop = top; }
}
function leave() {
  if (busy) return false;
  if (editor?.dirty && !confirm("Leave without saving your changes?")) return false;
  editor = null;
  return true;
}
function open(id) {
  if (!leave()) return;
  tab = "posts"; current = id;
  render();
  app.querySelector(".detail").scrollTop = 0;
}

function visible() {
  const q = query.toLowerCase();
  return (filter === "week" ? goingOut(posts, expected) : posts).filter(({ post, status }) => (platform === "all" || post.platform === platform)
    && (filter === "week" || (filter === "all" ? status.key !== "retired" : status.key === filter))
    && (!q || `${titleOf(post)} ${post.parts.map((p) => p.text).join(" ")} ${post.source?.session_title || ""}`.toLowerCase().includes(q)));
}

const dayName = (day, options) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(new Date(`${day}T00:00:00Z`));

// [[heading, posts]]: by the day they go out, or by the week they were created, newest week first.
function groups(shown) {
  const by = new Map();
  for (const p of shown) {
    const made = createdDay(p.post, config.timezone);
    const key = filter === "week" ? localStamp(new Date(p.at), config.timezone).slice(0, 10) : made && weekStart(made);
    by.set(key, [...(by.get(key) || []), p]);
  }
  if (filter === "week") return [...by].map(([day, list]) => [dayName(day, { weekday: "long", day: "numeric", month: "long" }), list]);
  const today = weekStart(localStamp(new Date(), config.timezone).slice(0, 10));
  const year = { day: "numeric", month: "short", year: "numeric" };
  return [...by].sort((a, b) => b[0].localeCompare(a[0])).map(([week, list]) => [
    !week ? "Creation date not recorded" : week === today ? "Created this week" : `Created in the week of ${dayName(week, year)}`, list]);
}

function postsView() {
  const items = h("div");
  const fill = () => {
    const shown = visible();
    const row = (p) => h("button", { type: "button", className: "item", "aria-current": String(p.post.id === current), onclick: () => open(p.post.id) },
      h("b", {}, titleOf(p.post)),
      h("div", { className: "meta" }, pill(p.post.platform, NAMES[p.post.platform]), pill(p.status.key, p.status.label),
        p.status.due && !p.status.pulling ? h("span", {}, when(p.status.due)) : p.at && h("span", {}, `Expected ${when(p.at)}`),
        p.post.parts.length > 1 && h("span", {}, `Thread of ${p.post.parts.length}`)));
    items.replaceChildren(...(filter === "week" && shown.length ? [h("p", { className: "hint range" }, "The next 7 days. Expected times can still change until a post is in Buffer.")] : []),
      ...groups(shown).map(([title, list]) => h("section", {}, h("h2", { className: "group" }, title, h("span", {}, String(list.length))), list.map(row))));
    if (!shown.length) items.append(h("p", { className: "empty" }, posts.length ? "No posts match these filters." : "No posts yet. Write one, or wait for the next generated batch."));
    if (broken.length) items.append(h("p", { className: "empty error" }, `Couldn't read: ${broken.join(", ")}`));
  };
  const count = (key) => (key === "week" ? goingOut(posts, expected) : posts.filter((p) => p.status.key === key)).length;
  const view = h("div", { className: `posts ${current ? "reading" : ""}` },
    h("nav", { className: "list", "aria-label": "Posts" },
      h("div", { className: "filters" },
        h("div", { className: "seg" }, [["all", "All"], ["x", "X"], ["linkedin", "LinkedIn"]].map(([key, label]) =>
          h("button", { type: "button", "aria-pressed": String(platform === key), onclick: () => { platform = key; render(); } }, label))),
        h("select", { "aria-label": "Status", onchange: (e) => { filter = e.target.value; fill(); } },
          FILTERS.map(([key, label]) => h("option", { value: key, selected: key === filter }, key === "all" ? label : `${label} (${count(key)})`))),
        h("input", { type: "search", "aria-label": "Search posts", placeholder: "Search posts", value: query, oninput: (e) => { query = e.target.value; fill(); } }),
        count("approve") > 0 && btn(`Approve all (${count("approve")})`, approveAll, "", { disabled: busy })),
      items),
    h("section", { className: "detail" }, detail()));
  // Keep unsaved text when only the filters change.
  fill();
  return view;
}
const pill = (cls, label) => h("span", { className: `pill ${cls}` }, label);

// ---------- one post

function edit(post, isNew = false) {
  return { id: post.id, post: clone(post), files: new Map(), dirty: isNew, isNew };
}

function detail() {
  if (!editor || editor.id !== current) {
    const found = posts.find((p) => p.post.id === current);
    if (!found) return h("p", { className: "empty" }, "Choose a post to preview, edit and approve it.");
    editor = edit(found.post);
  }
  const saved = posts.find((p) => p.post.id === current);
  const { post } = editor;
  const status = saved?.status || { key: "approve", label: "New" };
  const locked = ["posted", "retired"].includes(status.key) || busy;
  const preview = h("div", { className: "feed" });
  const issues = h("div");
  const actions = h("div", { className: "row" });
  const update = () => {
    const found = problems(post);
    issues.replaceChildren(...found.map((p) => h("p", { className: "error" }, p)),
      ...(promisesLink(post) && !locked ? [h("p", { className: "warn" }, "The text points to a link, but links are off for now. Reword it before you approve.")] : []));
    actions.replaceChildren(...actionButtons(status, found.length > 0));
  };
  const touch = () => { editor.dirty = true; update(); drawPreview(preview, post); };
  drawPreview(preview, post);
  update();

  return h("div", {},
    btn("Back to posts", () => { if (leave()) { current = null; render(); } }, "back"),
    h("h2", {}, titleOf(post)),
    h("div", { className: "meta" }, pill(post.platform, NAMES[post.platform]), pill(status.key, status.label),
      status.due && !status.pulling && h("span", {}, when(status.due)), h("span", {}, post.origin === "manual" ? "Written by you" : "Generated")),
    h("div", { className: "cols" },
      h("div", {},
        h("div", { className: "panel" },
          h("h3", {}, status.key === "posted" ? "Posted" : "Approve and schedule"),
          h("p", {}, explain(status)),
          status.key !== "posted" && status.key !== "retired" && timeField(post, touch, locked),
          post.note && status.key !== "posted" && h("p", { className: "warn" }, post.note),
          issues, actions),
        h("div", { className: "panel" }, h("h3", {}, "Text and media"), partsEditor(post, touch, locked)),
        h("div", { className: "panel" }, h("h3", {}, "Where it came from"), source(post))),
      h("div", {}, preview)));
}

function explain(status) {
  if (status.pulling) return `${status.key === "retired" ? "Rejected" : "Changed"} after it was queued for ${when(status.due)}. ${status.key === "waiting" ? "The new version replaces it in Buffer" : "It comes out of Buffer"} in a few minutes. If it's due sooner than that, remove it in Buffer yourself.`;
  if (status.changed) return "This changed after you approved it, so it needs your approval again.";
  return {
    approve: "This won't go out until you approve it.",
    waiting: status.due ? `Set for ${when(status.due)}. It goes to Buffer within two weeks of that time.` : "This goes out when its turn comes, unless you reject it.",
    scheduled: `In Buffer, going out ${when(status.due || Date.now())}. To stop it, reject it.`,
    posted: `This went out ${when(status.due || Date.now())}, so it can't be changed here.`,
    attention: `${status.note || "Something went wrong."} Approve it to try again.`,
    retired: "Rejected posts are kept but never go out.",
  }[status.key];
}

function actionButtons(status, invalid) {
  const { dirty, isNew } = editor;
  const list = [];
  if (status.key === "retired") return [btn("Restore", () => write("draft", "Restore", "Restored"), "", { disabled: busy })];
  if (status.key === "posted") return [];
  const reject = btn("Reject", () => write("retired", "Reject", "Rejected"), "danger", { disabled: busy });
  if (isAuto(editor.post, config.auto_post) && status.key !== "attention")
    return dirty ? [btn("Save", () => write("draft", "Edit", "Saved"), "main", { disabled: busy }),
      btn("Discard changes", () => { editor = null; render(); }, "plain", { disabled: busy })] : [reject];
  const approvedNow = ["waiting", "scheduled"].includes(status.key) && !dirty;
  if (!approvedNow) list.push(btn(dirty ? "Save and approve" : "Approve", () => write("approved", "Approve", "Approved"), "main", { disabled: busy || invalid }));
  if (dirty) list.push(btn("Save as draft", () => write("draft", "Edit", "Saved as a draft"), "", { disabled: busy }),
    btn("Discard changes", () => { editor = null; if (isNew) current = null; render(); }, "plain", { disabled: busy }));
  else {
    if (approvedNow) list.push(btn("Remove approval", () => write("draft", "Unapprove", "Approval removed"), "", { disabled: busy }));
    list.push(btn("Reject", () => write("retired", "Reject", "Rejected"), "danger", { disabled: busy }));
  }
  return list;
}

async function write(next, verb, done) {
  const { post, files, id, isNew } = editor;
  const clean = clone(post);
  const shas = shasFor(id);
  for (const [name, file] of files) shas[name] = file.sha;
  clean.status = next;
  if (next === "approved") clean.approval = { hash: await contentHash(clean, shas), at: new Date().toISOString() };
  else delete clean.approval;
  const used = new Set(clean.parts.flatMap((p) => (p.media || []).map((m) => m.file)));
  const before = new Set((posts.find((p) => p.post.id === id)?.post.parts || []).flatMap((p) => (p.media || []).map((m) => m.file)));
  const changes = { [`posts/${id}/post.json`]: `${JSON.stringify(clean, null, 2)}\n` };
  for (const name of used) if (files.has(name)) changes[`posts/${id}/${name}`] = files.get(name).bytes;
  for (const name of before) if (!used.has(name)) changes[`posts/${id}/${name}`] = null;
  if (await save(`${isNew ? "Add" : verb} ${id}`, changes, [`posts/${id}/post.json`], done)) current = id;
}

function approveAll() {
  if (editor?.dirty) { toast("Save or discard your changes first."); return; }
  const { ready, warned, blocked } = approvable(posts);
  const many = (n) => `${n} ${n === 1 ? "post" : "posts"}`;
  const split = (list) => Object.keys(NAMES).map((k) => [list.filter((p) => p.post.platform === k).length, NAMES[k]]).filter(([n]) => n).map(([n, name]) => `${n} for ${name}`).join(" and ");
  const all = [...ready, ...warned];
  const approve = async (list) => {
    dialog.close();
    const at = new Date().toISOString();
    const changes = {};
    // The hash is of the version on this page, so a post edited elsewhere is never approved unseen.
    for (const { post, hash } of list) changes[`posts/${post.id}/post.json`] = `${JSON.stringify({ ...post, status: "approved", approval: { hash, at } }, null, 2)}\n`;
    await save(`Approve ${many(list.length)}`, changes, Object.keys(changes), `${many(list.length)} approved`);
  };
  const listing = (title, list) => list.length > 0 && h("div", {}, h("h3", {}, title),
    h("ul", { className: "review" }, list.map(({ post, why }) => h("li", {}, h("button", { type: "button", onclick: () => { dialog.close(); open(post.id); } }, titleOf(post)), h("span", {}, why)))));
  const dialog = h("dialog", { "aria-labelledby": "all-title", onclose: () => dialog.remove() }, h("div", { className: "stack" },
    h("h2", { id: "all-title" }, all.length ? `Approve ${many(all.length)}?` : "Nothing can be approved yet"),
    all.length > 0 && h("p", {}, `${split(all)}. This covers every post that needs approval, whatever filters you've set.`),
    all.length > 0 && h("p", {}, hold() ? "They won't go out yet. Once posting is on for every post, they take the next free slots on your schedule." : "They go out in the next free slots on your schedule."),
    listing(`${many(warned.length)} with a warning`, warned),
    listing(`${many(blocked.length)} left out until fixed`, blocked),
    h("div", { className: "row" },
      warned.length > 0 && ready.length > 0 && btn(`Approve ${ready.length} without a warning`, () => approve(ready), "main"),
      all.length > 0 && btn(`Approve all ${all.length}`, () => approve(all), warned.length && ready.length ? "" : "main"),
      btn("Cancel", () => dialog.close(), "plain"))));
  document.body.append(dialog);
  dialog.showModal();
}

function timeField(post, touch, locked) {
  const input = h("input", {
    type: "datetime-local", disabled: locked, value: post.publish_at ? localStamp(new Date(post.publish_at), config.timezone) : "",
    onchange: (e) => {
      const [date, clock] = e.target.value.split("T");
      post.publish_at = clock ? zonedTime(date, clock.slice(0, 5), config.timezone).toISOString() : null;
      touch();
    },
  });
  return h("label", { className: "field" }, `Exact time, if you want one (${config.timezone.split("/").pop().replace("_", " ")})`, input,
    h("span", { className: "hint" }, "Leave it empty to use the next free slot."));
}

function partsEditor(post, touch, locked) {
  const box = h("div", { className: "part-list" });
  const redraw = () => { touch(); draw(); };
  const draw = () => box.replaceChildren(...post.parts.map((part, i) => {
    const length = h("span", { className: "length" });
    const measure = () => {
      const n = postLength(post.platform, part.text), max = maxLength(post.platform);
      length.textContent = `${n} / ${max}`;
      length.classList.toggle("over", n > max);
    };
    measure();
    return h("div", { className: "part" },
      h("label", { className: "field" }, post.parts.length > 1 ? `Post ${i + 1} of ${post.parts.length}` : "Text",
        h("textarea", { value: part.text, disabled: locked, rows: post.platform === "x" ? 6 : 14, oninput: (e) => { part.text = e.target.value; measure(); touch(); } })),
      length,
      (part.media || []).map((m) => h("div", { className: "file" }, h("span", {}, m.file),
        !locked && btn("Remove", () => { part.media.splice(part.media.indexOf(m), 1); redraw(); }, "plain", { "aria-label": `Remove ${m.file}` }),
        m.kind === "document" && h("input", { value: m.title || "", disabled: locked, "aria-label": "PDF title", placeholder: "PDF title, shown on LinkedIn", oninput: (e) => { m.title = e.target.value; touch(); } }))),
      !locked && h("div", { className: "row" },
        h("label", { className: "btn pick" }, "Add media", h("input", {
          type: "file", multiple: true, "aria-label": "Add media", accept: `image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm${post.platform === "linkedin" ? ",application/pdf" : ""}`,
          onchange: async (e) => { if (await addFiles(part, [...e.target.files])) redraw(); },
        })),
        post.platform === "x" && i === post.parts.length - 1 && btn("Add to thread", () => { post.parts.push({ text: "", media: [] }); redraw(); }),
        post.parts.length > 1 && btn("Remove this post", () => { post.parts.splice(i, 1); redraw(); }, "plain")));
  }));
  draw();
  return box;
}

async function addFiles(part, files) {
  const target = editor;
  const taken = new Set([...Object.keys(shasFor(target.id)), ...target.files.keys()]);
  let added = false;
  for (const file of files) {
    const kind = kindOf(file.name);
    if (!kind) { toast(`${file.name} isn't an image, video or PDF.`); continue; }
    if (file.size > MAX_FILE) { toast(`${file.name} is over 35 MB.`); continue; }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const base = safeName(file.name), dot = base.lastIndexOf(".");
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base.slice(0, dot)}-${n}${base.slice(dot)}`;
    taken.add(name);
    target.files.set(name, { bytes, sha: await gitBlobSha(bytes), blob: new Blob([bytes], { type: file.type }) });
    (part.media ||= []).push({ file: name, kind, ...(kind === "document" ? { title: "" } : {}) });
    added = true;
  }
  return added && editor === target;
}

const TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", pdf: "application/pdf" };
const urls = new Map(); // git sha -> object URL
async function mediaUrl(id, name) {
  const local = editor?.id === id && editor.files.get(name);
  const sha = local ? local.sha : repo.files.get(`posts/${id}/${name}`);
  if (!sha) throw new Error("missing");
  if (!urls.has(sha)) {
    // An explicit type keeps an unexpected file from being opened as a web page.
    const type = TYPES[name.split(".").pop().toLowerCase()] || "application/octet-stream";
    urls.set(sha, URL.createObjectURL(new Blob([local ? local.blob : await repo.blob(sha)], { type })));
  }
  return urls.get(sha);
}

function drawPreview(box, post) {
  const signature = JSON.stringify(post.parts.map((p) => p.media || []));
  if (box.dataset.media === signature) { // typing: leave videos and images alone
    box.querySelectorAll(".txt").forEach((node, i) => { node.textContent = post.parts[i].text; });
    return;
  }
  box.dataset.media = signature;
  box.replaceChildren(...post.parts.map((part) => {
    const media = part.media || [];
    return h("article", {}, h("div", { className: "txt" }, part.text),
      media.length > 0 && h("div", { className: `media ${media.length > 1 ? "many" : ""}` }, media.map((m) => {
        const slot = h("div", { className: "loading" }, "Loading…");
        mediaUrl(post.id, m.file).then((url) => {
          if (m.kind === "image") slot.replaceWith(h("img", { src: url, alt: m.alt || m.file }));
          else if (m.kind === "video") slot.replaceWith(h("video", { src: url, controls: true, preload: "metadata" }));
          else slot.replaceChildren(h("a", { href: url, target: "_blank", rel: "noopener" }, `Open ${m.title || m.file} (PDF)`));
        }, () => { slot.textContent = `Couldn't load ${m.file}`; });
        return slot;
      })));
  }));
}

function source(post) {
  const s = post.source;
  if (!s && !post.reply) return h("p", { className: "hint" }, post.origin === "manual" ? "You wrote this one here." : "No session was recorded for this post.");
  const rows = [["Session", s?.session_title || (s && "Not recorded")], ["Session id", s?.session_id], ["Automation", s?.automation],
    ["About", s?.about], ["Based on", s?.evidence && `“${s.evidence}”`],
    ["Type", post.type?.replaceAll("-", " ")], ["Link reply", post.reply && `${post.reply}\n(saved, not sent)`]].filter(([, v]) => v);
  return h("dl", {}, rows.map(([k, v]) => [h("dt", {}, k), h("dd", {}, String(v))]).flat());
}

function newPost() {
  if (!leave()) return;
  const title = h("input", { required: true, maxLength: 120 });
  const radio = (value) => h("label", { className: "check" }, h("input", { type: "radio", name: "platform", value, checked: value === "x" }), NAMES[value]);
  const dialog = h("dialog", { "aria-labelledby": "new-title", onclose: () => dialog.remove() }, h("form", {
    onsubmit: (event) => {
      event.preventDefault();
      const chosen = dialog.querySelector("input[name=platform]:checked").value;
      const tail = [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const post = { id: `${slug(title.value)}-${tail}`, platform: chosen, origin: "manual", title: title.value.trim(), created: new Date().toISOString(), status: "draft", publish_at: null, parts: [{ text: "", media: [] }] };
      dialog.close();
      tab = "posts"; current = post.id; editor = edit(post, true);
      render();
      app.querySelector("textarea").focus();
    },
  },
  h("h2", { id: "new-title" }, "Write a post"),
  h("label", { className: "field" }, "Title, only for you", title),
  h("fieldset", {}, h("legend", {}, "Platform"), radio("x"), radio("linkedin")),
  h("div", { className: "row" }, h("button", { className: "btn main", type: "submit" }, "Start writing"), btn("Cancel", () => dialog.close()))));
  document.body.append(dialog);
  dialog.showModal();
}

// ---------- schedule

function scheduleView() {
  return h("div", { className: "page" },
    h("h2", {}, "Schedule"),
    h("p", { className: "hint" }, `Times are in ${config.timezone}. ${checkedAt ? `The scheduler last checked Buffer ${when(checkedAt)}.` : "The scheduler hasn't checked Buffer yet."}`),
    h("div", { className: "pair" }, Object.keys(config.platforms).map(platformSchedule)));
}

function platformSchedule(key) {
  const rules = clone(config.platforms[key]);
  const mine = posts.filter((p) => p.post.platform === key);
  const queued = mine.filter((p) => ACTIVE.has(entries[p.post.id]?.status));
  const waiting = mine.filter((p) => p.status.key === "waiting");
  const slots = upcomingSlots(config.platforms[key], config.timezone, new Date(), 7);
  const at = new Map(slots.map((s) => [s.getTime(), []]));
  for (const p of queued) {
    const time = Date.parse(entries[p.post.id].due_at);
    at.set(time, [...(at.get(time) || []), p]);
  }
  const error = h("p", { className: "error", role: "alert" });
  const times = h("input", { value: rules.times.join(", "), inputMode: "text" });
  const link = (p) => h("button", { type: "button", onclick: () => open(p.post.id) }, titleOf(p.post));
  return h("div", {},
    h("form", {
      className: "panel",
      onsubmit: async (event) => {
        event.preventDefault();
        const list = [...new Set(times.value.split(/[\s,]+/).filter(Boolean))].sort();
        if (!rules.days.length) { error.textContent = "Choose at least one day."; return; }
        if (!list.length || list.some((t) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) { error.textContent = "Write times like 09:00, 18:00."; return; }
        const next = clone(config);
        next.platforms[key].days = rules.days;
        next.platforms[key].times = list;
        await save(`Change ${NAMES[key]} schedule`, { "config.json": `${JSON.stringify(next, null, 2)}\n` }, ["config.json"], `${NAMES[key]} schedule saved`);
      },
    },
    h("h3", {}, NAMES[key]),
    h("fieldset", {}, h("legend", {}, "Days"), h("div", { className: "days" }, Object.entries(DAYS).map(([day, label]) => h("label", { className: "check" },
      h("input", { type: "checkbox", checked: rules.days.includes(day), onchange: (e) => { rules.days = Object.keys(DAYS).filter((d) => (d === day ? e.target.checked : rules.days.includes(d))); } }), label)))),
    h("label", { className: "field" }, "Times", times),
    h("p", { className: "hint" }, "Changes apply to new posts. Posts already in Buffer keep their time."),
    error, h("div", {}, h("button", { className: "btn", type: "submit", disabled: busy }, `Save ${NAMES[key]} schedule`))),
    waiting.length > 0 && h("div", { className: "panel" }, h("h3", {}, `${waiting.length} waiting for a slot`),
      h("ul", { className: "slots" }, waiting.map((p) => h("li", {}, h("span", {}, p.post.publish_at ? when(p.post.publish_at) : "Next turn"), link(p))))),
    h("div", { className: "panel" }, h("h3", {}, "Coming up"),
      h("ul", { className: "slots" }, [...at].sort((a, b) => a[0] - b[0]).map(([time, list]) => h("li", {},
        h("time", { dateTime: new Date(time).toISOString() }, when(time)),
        list.length ? h("div", {}, list.map(link)) : h("span", { className: "open" }, "Open"))))));
}

// ---------- start

window.addEventListener("beforeunload", (event) => { if (editor?.dirty || busy) event.preventDefault(); });
document.addEventListener("visibilitychange", () => sync(false));
setInterval(() => sync(false), 60000);
const remembered = store.read();
if (remembered) start(remembered).catch((error) => (error.status === 401 ? signOut(error.message) : (repo = { name: remembered.repo }, signIn(error.message))));
else signIn();
