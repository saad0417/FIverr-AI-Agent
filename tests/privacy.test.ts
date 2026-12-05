import assert from "node:assert/strict";
import { mkdtemp, chmod, rm, stat, symlink } from "node:fs/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp, localOrigin } from "../src/app.ts";
import { privateKey } from "../src/local-access.ts";
import type { Store } from "../src/store.ts";

test("project keys are separate, owner-only and cannot be read through a symlink", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fiverr-privacy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "dashboard");
  const key = await privateKey(path);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.notEqual(key, await privateKey(join(root, "workflow")));
  await chmod(path, 0o644);
  assert.equal(await privateKey(path), key);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const link = join(root, "linked-key");
  await symlink(path, link);
  await assert.rejects(privateKey(link), { code: "ELOOP" });
});

test("the Express access gate protects workspace data, assets and workflows", async () => {
  const browser = "b".repeat(64);
  const workflow = "a".repeat(64);
  const store = { client: { db: () => ({ command: async () => ({ ok: 1 }) }) } } as unknown as Store;
  const app = createApp(store, workflow, browser);
  async function request(path: string, headers: Record<string, string> = {}, method = "GET", address = "127.0.0.1", body?: URLSearchParams) {
    const output: string[] = [];
    const socket = new Socket();
    socket._write = (chunk, _encoding, next) => { output.push(String(chunk)); next(); };
    socket._writev = (chunks, next) => { output.push(...chunks.map(({ chunk }) => String(chunk))); next(); };
    Object.defineProperty(socket, "remoteAddress", { value: address });
    const req = new IncomingMessage(socket);
    req.headers = { host: new URL(localOrigin).host, ...headers };
    req.url = path;
    req.method = method;
    if (body) {
      req.headers["content-type"] = "application/x-www-form-urlencoded";
      req.headers["content-length"] = String(Buffer.byteLength(body.toString()));
      queueMicrotask(() => { req.push(Buffer.from(body.toString())); req.push(null); });
    }
    const res = new ServerResponse(req);
    res.assignSocket(socket);
    try {
      await new Promise<void>((resolve, reject) => {
        res.once("finish", resolve);
        res.once("error", reject);
        app(req, res);
      });
      return { status: res.statusCode, challenge: res.getHeader("www-authenticate"), cache: res.getHeader("cache-control"),
        location: res.getHeader("location"), cookie: res.getHeader("set-cookie"), output: output.join("") };
    } finally { socket.destroy(); }
  }
  assert.equal((await request("/")).location, "/login");
  const page = await request("/login");
  assert.equal(page.status, 200);
  assert.match(page.output, /<h1>Sign in<\/h1>/);
  assert(!page.output.includes(browser));
  for (const path of ["/api/workspace", "/api/assets/internal.png", "/api/seller/orders"]) {
    const denied = await request(path);
    assert.equal(denied.status, 401);
    assert.equal(denied.challenge, undefined);
  }
  const loginBody = new URLSearchParams({ username: "fiverr", password: browser });
  const wrong = await request("/login", { origin: localOrigin }, "POST", "127.0.0.1",
    new URLSearchParams({ username: "fiverr", password: "incorrect" }));
  assert.equal(wrong.status, 401);
  assert.equal(wrong.cookie, undefined);
  assert.match(wrong.output, /username or password is incorrect/);
  assert.equal((await request("/login", { origin: "https://example.com" }, "POST", "127.0.0.1", loginBody)).status, 403);
  const signedIn = await request("/login", { origin: localOrigin }, "POST", "127.0.0.1", loginBody);
  assert.equal(signedIn.location, "/");
  const responseCookie = String(signedIn.cookie);
  assert.match(responseCookie, /HttpOnly/);
  assert.match(responseCookie, /SameSite=Lax/);
  assert(!responseCookie.includes(browser));
  const cookie = responseCookie.split(";", 1)[0];
  const health = await request("/api/health", { cookie });
  assert.equal(health.status, 200);
  assert.equal(health.cache, "no-store");
  assert.equal((await request("/api/health", { cookie, forwarded: "for=192.0.2.1" })).status, 403);
  assert.equal((await request("/api/health", { cookie, "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await request("/api/health", { cookie }, "GET", "192.0.2.1")).status, 403);
  assert.equal((await request("/api/seller/connect", { cookie, origin: "https://example.com" }, "POST")).status, 403);
  assert.equal((await request("/INTERNAL/health", { cookie }, "POST")).status, 403);
  assert.equal((await request("/api/health", { "x-fiverr-workflow-key": workflow })).status, 200);
  assert.equal((await request("/api/workspace", { "x-fiverr-workflow-key": workflow })).status, 401);
  assert.equal((await request("/internal/health", { "x-fiverr-workflow-key": workflow }, "POST")).status, 200);
  assert.equal((await request("/logout", { cookie, origin: localOrigin }, "POST")).location, "/login");
  assert.equal((await request("/api/health", { cookie })).status, 401);
});
