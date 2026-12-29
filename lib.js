// Shared rules with no page or network code. contentHash must match content_hash()
// in scheduler/store.py of the private repository, or approvals will not be recognised.

export const ACTIVE = new Set(["intent", "queued"]);
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function gitBlobSha(bytes) {
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  return hex(await crypto.subtle.digest("SHA-1", all));
}

// shas: {file name: git blob sha}
export async function contentHash(post, shas) {
  const parts = post.parts.map((part) => [
    part.text,
    (part.media || []).map((m) => [m.file, m.kind, m.title || "", shas[m.file] || ""]),
  ]);
  const text = JSON.stringify([post.platform, parts]);
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

// X counts most Latin characters as 1, other characters and emoji as 2, and any link as 23.
export function postLength(platform, text) {
  if (platform !== "x") return [...text].length;
  let total = 0;
  const rest = text.normalize("NFC").replace(/https?:\/\/\S+/g, () => { total += 23; return ""; });
  for (const { segment } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(rest)) {
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(segment)) { total += 2; continue; }
    for (const ch of segment) {
      const c = ch.codePointAt(0);
      total += c <= 4351 || (c >= 8192 && c <= 8205) || (c >= 8208 && c <= 8223) || (c >= 8242 && c <= 8247) ? 1 : 2;
    }
  }
  return total;
}
export const maxLength = (platform) => (platform === "x" ? 280 : 3000);

export function problems(post) {
  const found = [];
  post.parts.forEach((part, i) => {
    const where = post.parts.length > 1 ? `Post ${i + 1}: ` : "";
    const media = part.media || [];
    const count = (kind) => media.filter((m) => m.kind === kind).length;
    if (!part.text.trim() && !media.length) found.push(`${where}add some text or media.`);
    const over = postLength(post.platform, part.text) - maxLength(post.platform);
    if (over > 0) found.push(`${where}${over} characters too long.`);
    if (count("video") + count("document") > 1 || (count("video") + count("document") && count("image")))
      found.push(`${where}use images, one video or one PDF, not a mix.`);
    if (post.platform === "x" && count("image") > 4) found.push(`${where}X takes up to 4 images.`);
    if (post.platform === "x" && count("document")) found.push(`${where}X can't take PDFs.`);
    if (media.some((m) => m.kind === "document" && !(m.title || "").trim())) found.push(`${where}give the PDF a title.`);
  });
  if (post.platform === "linkedin" && post.parts.length > 1) found.push("LinkedIn posts can't be threads.");
  return found;
}

// Text that promises a link. Posts go out without links for now, so the promise would be empty.
export const promisesLink = (post) =>
  post.parts.some((p) => /\blink\b[^.\n]*\b(below|repl(y|ies)|comments?|bio)\b/i.test(p.text));

// A reason to read a post again before approving it, or "".
export const warningFor = (post) => [post.note, promisesLink(post) && "The text points to a link, but links are off for now."].filter(Boolean).join(" ");

// Sorts everything that needs approval: ready to go, worth a second look, and not possible yet.
export function approvable(posts, now = new Date()) {
  const out = { ready: [], warned: [], blocked: [] };
  for (const item of posts) {
    if (item.status.key !== "approve") continue;
    const { post } = item;
    const late = post.publish_at && new Date(post.publish_at) < now;
    const why = [...problems(post), ...(late ? ["Its chosen time has passed."] : [])].join(" ") || warningFor(post);
    const group = late || problems(post).length ? "blocked" : why ? "warned" : "ready";
    out[group].push({ ...item, why });
  }
  return out;
}

// Why a generated post must not go out by itself, or "". Mirrors hold_reason() in scheduler/store.py.
export const holdReason = (post) => problems(post)[0] || warningFor(post);
// Generated posts go out unless rejected. Posts written by hand always wait for approval.
export const isAuto = (post, auto) => auto === true && post.origin === "generated" && !holdReason(post);

// What the person should see for a post, from the post itself and the scheduler's record of it.
export function statusOf(post, hash, entry, now = new Date(), auto = false) {
  if (entry?.status === "sent") return { key: "posted", label: "Posted", due: entry.due_at };
  const queued = entry && ACTIVE.has(entry.status);
  if (post.status === "retired") return { key: "retired", label: "Rejected", due: queued ? entry.due_at : undefined, pulling: queued };
  const approved = post.status === "approved" && post.approval?.hash === hash;
  const cleared = approved || (post.status === "draft" && isAuto(post, auto));
  if (queued && !cleared) return { key: "approve", label: "Needs approval", due: entry.due_at, pulling: true };
  if (queued && entry.hash !== hash) return { key: "waiting", label: "Updating", due: entry.due_at, pulling: true };
  if (queued) return { key: "scheduled", label: "Scheduled", due: entry.due_at };
  if (!cleared) return { key: "approve", label: "Needs approval", changed: post.status === "approved" };
  if (entry && ["failed", "unclear", "missing"].includes(entry.status)
      && !(approved && new Date(post.approval.at) > new Date(entry.noted_at)))
    return { key: "attention", label: "Needs attention", note: entry.note };
  if (post.publish_at && new Date(post.publish_at) < now)
    return { key: "attention", label: "Needs attention", note: "Its chosen time has passed. Pick a new one." };
  return { key: "waiting", label: approved ? "Approved" : "Ready", due: post.publish_at || null };
}

// A wall-clock time in a named zone -> Date.
export function zonedTime(date, clock, zone) {
  const wall = Date.parse(`${date}T${clock}:00Z`);
  let utc = wall;
  for (let i = 0; i < 2; i++) utc = wall - offset(new Date(utc), zone);
  return new Date(utc);
}
function offset(date, zone) {
  return Date.parse(`${localStamp(date, zone)}:00Z`) - Math.floor(date.getTime() / 60000) * 60000;
}
export function localStamp(date, zone) { // "2026-12-29T09:00"
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export function upcomingSlots(rules, zone, now, days) {
  const out = [];
  const today = Date.parse(`${localStamp(now, zone).slice(0, 10)}T00:00:00Z`);
  for (let i = 0; i < days; i++) {
    const day = new Date(today + i * 86400000);
    if (!rules.days.includes(DAY_NAMES[day.getUTCDay()])) continue;
    for (const clock of [...rules.times].sort()) {
      const at = zonedTime(day.toISOString().slice(0, 10), clock, zone);
      if (at > now) out.push(at);
    }
  }
  return out;
}

// Monday of the week a day falls in, both as "2026-12-28".
export function weekStart(day) {
  const date = new Date(`${day}T00:00:00Z`);
  return new Date(date - ((date.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10);
}
// The local day a post was created, or "" when it isn't recorded.
export function createdDay(post, zone) {
  const made = String(post.created || "");
  if (/^\d{4}-\d\d-\d\d$/.test(made)) return made;
  return Number.isNaN(Date.parse(made)) ? "" : localStamp(new Date(made), zone).slice(0, 10);
}
// Posts going out in the next 7 days, soonest first. expected: {post id: time} for posts not in Buffer yet.
export function goingOut(posts, expected, now = new Date()) {
  const end = new Date(now.getTime() + 7 * 86400000);
  return posts.filter((p) => ["scheduled", "waiting"].includes(p.status.key))
    .map((p) => ({ ...p, at: p.status.due || expected[p.post.id] }))
    .filter((p) => p.at && new Date(p.at) >= now && new Date(p.at) < end)
    .sort((a, b) => new Date(a.at) - new Date(b.at));
}

export function slug(text) {
  return text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .split("-").slice(0, 8).join("-").slice(0, 60).replace(/-+$/, "") || "post";
}
export function safeName(name) {
  const dot = name.lastIndexOf(".");
  return `${slug(dot > 0 ? name.slice(0, dot) : name)}${dot > 0 ? name.slice(dot).toLowerCase().replace(/[^.a-z0-9]/g, "") : ""}`;
}
export function kindOf(name) {
  if (/\.(png|jpe?g|webp|gif)$/i.test(name)) return "image";
  if (/\.(mp4|mov|webm|m4v)$/i.test(name)) return "video";
  return /\.pdf$/i.test(name) ? "document" : null;
}
