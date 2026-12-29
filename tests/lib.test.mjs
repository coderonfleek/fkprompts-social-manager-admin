import test from "node:test";
import assert from "node:assert/strict";
import { approvable, contentHash, createdDay, gitBlobSha, goingOut, postLength, problems, promisesLink, safeName, slug, statusOf, upcomingSlots, weekStart, zonedTime } from "../lib.js";

test("approval hash matches the scheduler's", async () => {
  // tests/test_scheduler.py in the private repository checks the same value.
  const post = { platform: "linkedin", parts: [{ text: 'Café "q" 🚀\n\u2028\t/é', media: [{ file: "a.pdf", kind: "document", title: "Déck" }] }] };
  const sha = await gitBlobSha(new TextEncoder().encode("media"));
  assert.equal(await contentHash(post, { "a.pdf": sha }), "e23098fca558e8968ed3f8d2b73064a7e7adb9373fcceac9b6fefe0a1d1c290e");
});

test("X length counts links as 23 and emoji as 2", () => {
  assert.equal(postLength("x", "hello"), 5);
  assert.equal(postLength("x", "a https://example.com/a/very/long/path/that/goes/on"), 25);
  assert.equal(postLength("x", "👨‍👩‍👧 日"), 5);
  assert.equal(postLength("linkedin", "🚀a"), 2);
});

test("time zones and slots", () => {
  assert.equal(zonedTime("2026-12-29", "09:00", "Africa/Lagos").toISOString(), "2026-12-29T08:00:00.000Z");
  assert.equal(zonedTime("2026-07-01", "09:00", "America/New_York").toISOString(), "2026-07-01T13:00:00.000Z");
  const slots = upcomingSlots({ days: ["tue", "thu"], times: ["09:00"] }, "Africa/Lagos", new Date("2026-12-28T21:00:00Z"), 7);
  assert.deepEqual(slots.map((s) => s.toISOString()), ["2026-12-29T08:00:00.000Z", "2026-12-31T08:00:00.000Z"]);
});

test("status follows the approval and the scheduler", () => {
  const now = new Date("2026-12-28T21:00:00Z");
  const post = { status: "approved", approval: { hash: "h", at: "2026-12-28T20:00:00Z" } };
  const key = (p, hash, entry) => statusOf(p, hash, entry, now).key;
  assert.equal(key(post, "h"), "waiting");
  assert.equal(key(post, "changed"), "approve");
  assert.equal(key(post, "h", { status: "queued", hash: "h" }), "scheduled");
  assert.equal(statusOf(post, "changed", { status: "queued", hash: "h" }, now).pulling, true);
  assert.equal(key(post, "h", { status: "failed", noted_at: "2026-12-28T20:30:00Z" }), "attention");
  assert.equal(key(post, "h", { status: "failed", noted_at: "2026-12-28T19:30:00Z" }), "waiting");
  assert.equal(key({ ...post, publish_at: "2026-12-28T10:00:00Z" }, "h"), "attention");
  assert.equal(key({ status: "draft" }, "h", { status: "sent" }), "posted");
});

test("problems and file names", () => {
  assert.deepEqual(problems({ platform: "x", parts: [{ text: "ok" }] }), []);
  assert.equal(problems({ platform: "x", parts: [{ text: "a".repeat(281) }, { text: "" }] }).length, 2);
  assert.equal(problems({ platform: "linkedin", parts: [{ text: "a", media: [{ kind: "document" }, { kind: "image" }] }] }).length, 2);
  assert.equal(slug("My Post: 3 tips & tricks!"), "my-post-3-tips-tricks");
  assert.equal(safeName("Screen Shot 1.PNG"), "screen-shot-1.png");
});

test("spots a promised link", () => {
  const says = (text) => promisesLink({ parts: [{ text }] });
  assert.ok(says("I wrote it all up. Link below."));
  assert.ok(says("the link is in the first comment"));
  assert.ok(!says("It copies a view-only link. Code below."));
});

test("approve all sets aside warnings and broken posts", () => {
  const now = new Date("2026-12-28T21:00:00Z");
  const item = (id, key, text, more) => ({ post: { id, platform: "x", parts: [{ text }], ...more }, status: { key } });
  const found = approvable([
    item("a", "approve", "Fine"), item("b", "approve", "Link below"), item("c", "approve", "x".repeat(281)),
    item("d", "approve", "Fine", { note: "Read me again" }), item("e", "waiting", "Fine"), item("f", "retired", "Fine"),
    item("g", "approve", "Fine", { publish_at: "2026-12-28T20:00:00Z" }),
  ], now);
  const ids = (list) => list.map((p) => p.post.id).join("");
  assert.deepEqual([ids(found.ready), ids(found.warned), ids(found.blocked)], ["a", "bd", "cg"]);
});

test("generated posts go out unless rejected or doubtful", () => {
  const now = new Date("2026-12-28T21:00:00Z");
  const post = { platform: "x", origin: "generated", status: "draft", parts: [{ text: "Fine" }] };
  const see = (more, entry, auto = true) => { const s = statusOf({ ...post, ...more }, "h", entry, now, auto); return `${s.key} ${s.label}${s.pulling ? " pulling" : ""}`; };
  const queued = { status: "queued", hash: "h" };
  assert.equal(see({}), "waiting Ready");
  assert.equal(see({}, undefined, false), "approve Needs approval");
  assert.equal(see({ origin: "manual" }), "approve Needs approval");
  assert.equal(see({ note: "Check" }), "approve Needs approval");
  assert.equal(see({ parts: [{ text: "Link below" }] }), "approve Needs approval");
  assert.equal(see({}, queued), "scheduled Scheduled");
  assert.equal(see({}, { status: "queued", hash: "old" }), "waiting Updating pulling");
  assert.equal(see({ status: "retired" }, queued), "retired Rejected pulling");
  assert.equal(see({}, { status: "failed", note: "no" }), "attention Needs attention");
});

test("weeks start on Monday, in the schedule's time zone", () => {
  assert.equal(weekStart("2026-12-28"), "2026-12-28");
  assert.equal(weekStart("2027-01-03"), "2026-12-28");
  assert.equal(createdDay({ created: "2026-12-04" }, "Africa/Lagos"), "2026-12-04");
  assert.equal(createdDay({ created: "2026-12-27T23:30:00Z" }, "Africa/Lagos"), "2026-12-28");
  assert.equal(createdDay({}, "Africa/Lagos"), "");
});

test("going out covers queued and expected posts in the next 7 days, soonest first", () => {
  const now = new Date("2026-12-29T12:00:00Z");
  const p = (id, key, due) => ({ post: { id }, status: { key, due } });
  const posts = [p("late", "scheduled", "2027-01-08T09:00:00Z"), p("b", "waiting"), p("a", "scheduled", "2026-12-30T09:00:00Z"),
    p("sent", "posted", "2026-12-29T09:00:00Z"), p("no", "retired"), p("unknown", "waiting")];
  assert.deepEqual(goingOut(posts, { b: "2027-01-02T14:00:00Z", no: "2026-12-31T09:00:00Z" }, now).map((x) => x.post.id), ["a", "b"]);
});
