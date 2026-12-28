// Reads and writes the private repository through GitHub's API. Nothing goes anywhere else.
import { gitBlobSha } from "./lib.js";

export class GitHubError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
export class Conflict extends Error {}

export class Repo {
  constructor(name, token) {
    this.name = name;
    this.token = token;
    this.files = new Map(); // path -> blob sha
    this.head = null;
    this.blobs = new Map(); // sha -> Promise<Blob>; a sha never changes meaning
  }

  async call(path, { method = "GET", body, raw } = {}) {
    let response;
    try {
      response = await fetch(`https://api.github.com/repos/${this.name}${path}`, {
        method,
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new GitHubError("Can't reach GitHub. Check your connection.", 0);
    }
    if (!response.ok) {
      const reason = {
        401: "GitHub didn't accept the token. It may have expired.",
        403: "The token doesn't have permission for this. It needs Contents: read and write.",
        404: "The token can't see that repository.",
      }[response.status];
      throw new GitHubError(reason || `GitHub answered with an error (${response.status}).`, response.status);
    }
    return raw ? response.blob() : response.json();
  }

  async open() {
    const info = await this.call("");
    if (!info.private) throw new GitHubError("That repository is public. Use a private one, so drafts stay private.", 0);
    this.branch = info.default_branch;
  }

  latest() {
    return this.call(`/git/ref/heads/${this.branch}`).then((ref) => ref.object.sha);
  }

  async snapshot(sha) {
    const commit = await this.call(`/git/commits/${sha}`);
    const tree = await this.call(`/git/trees/${commit.tree.sha}?recursive=1`);
    if (tree.truncated) throw new GitHubError("The repository is too large to list.", 0);
    return { tree: commit.tree.sha, files: new Map(tree.tree.filter((t) => t.type === "blob").map((t) => [t.path, t.sha])) };
  }

  async refresh() {
    const head = await this.latest();
    if (head === this.head) return false;
    this.files = (await this.snapshot(head)).files;
    this.head = head;
    return true;
  }

  blob(sha) {
    if (!this.blobs.has(sha)) {
      const loading = this.call(`/git/blobs/${sha}`, { raw: true });
      loading.catch(() => this.blobs.delete(sha));
      this.blobs.set(sha, loading);
    }
    return this.blobs.get(sha);
  }

  async json(path, fallback) {
    const sha = this.files.get(path);
    return sha ? JSON.parse(await (await this.blob(sha)).text()) : fallback;
  }

  // changes: {path: string | Uint8Array | null}. One commit, or none at all.
  // guards: paths that must still be as this page last saw them, so no one's edit is overwritten.
  async commit(message, changes, guards) {
    const expected = guards.map((path) => [path, this.files.get(path)]);
    const tree = [], texts = new Map();
    for (const [path, content] of Object.entries(changes)) {
      const entry = { path, mode: "100644", type: "blob" };
      if (typeof content === "string") { // text travels inside the tree, so many posts still take one request
        const bytes = new TextEncoder().encode(content);
        texts.set(path, await gitBlobSha(bytes));
        this.blobs.set(texts.get(path), Promise.resolve(new Blob([bytes])));
        tree.push({ ...entry, content });
      } else {
        const sha = content && (await this.call("/git/blobs", { method: "POST", body: { content: await base64(content), encoding: "base64" } })).sha;
        tree.push({ ...entry, sha });
      }
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const head = await this.latest();
      const now = await this.snapshot(head);
      if (expected.some(([path, sha]) => now.files.get(path) !== sha)) throw new Conflict("This was changed somewhere else.");
      const usable = tree.filter((t) => t.sha !== null || now.files.has(t.path));
      const made = await this.call("/git/trees", { method: "POST", body: { base_tree: now.tree, tree: usable } });
      const commit = await this.call("/git/commits", { method: "POST", body: { message, tree: made.sha, parents: [head] } });
      try {
        await this.call(`/git/refs/heads/${this.branch}`, { method: "PATCH", body: { sha: commit.sha, force: false } });
      } catch (error) {
        if (error.status === 422 || error.status === 409) continue; // someone else saved first
        throw error;
      }
      for (const t of usable) {
        const sha = t.sha || texts.get(t.path);
        if (sha) now.files.set(t.path, sha);
        else now.files.delete(t.path);
      }
      this.files = now.files;
      this.head = commit.sha;
      return;
    }
    throw new GitHubError("The repository is busy. Try again in a moment.", 0);
  }
}

function base64(bytes) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes]));
  });
}
