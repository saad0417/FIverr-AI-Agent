import assert from "node:assert/strict";
import { mkdtemp, chmod, rm, stat, symlink } from "node:fs/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp, localOrigin } from "../src/app.ts";
import { dashboardAuthorization, privateKey } from "../src/local-access.ts";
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
  const auth = dashboardAuthorization(browser);
  const store = { client: { db: () => ({ command: async () => ({ ok: 1 }) }) } } as unknown as Store;
  const app = createApp(store, workflow, browser);
  async function request(path: string, headers: Record<string, string> = {}, method = "GET", address = "127.0.0.1") {
    const socket = new Socket();
    socket._write = (_chunk, _encoding, next) => next();
    socket._writev = (_chunks, next) => next();
    Object.defineProperty(socket, "remoteAddress", { value: address });
    const req = new IncomingMessage(socket);
    req.headers = { host: new URL(localOrigin).host, ...headers };
    req.url = path;
    req.method = method;
    const res = new ServerResponse(req);
    res.assignSocket(socket);
    try {
      await new Promise<void>((resolve, reject) => {
        res.once("finish", resolve);
        res.once("error", reject);
        app(req, res);
      });
      return { status: res.statusCode, challenge: res.getHeader("www-authenticate"), cache: res.getHeader("cache-control") };
    } finally { socket.destroy(); }
  }
  for (const path of ["/", "/api/workspace", "/api/assets/internal.png", "/api/seller/orders"]) {
    const denied = await request(path);
    assert.equal(denied.status, 401);
    assert.match(String(denied.challenge), /^Basic /);
  }
  const health = await request("/api/health", { authorization: auth });
  assert.equal(health.status, 200);
  assert.equal(health.cache, "no-store");
  assert.equal((await request("/api/health", { authorization: auth, forwarded: "for=192.0.2.1" })).status, 403);
  assert.equal((await request("/api/health", { authorization: auth, "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await request("/api/health", { authorization: auth }, "GET", "192.0.2.1")).status, 403);
  assert.equal((await request("/api/seller/connect", { authorization: auth, origin: "https://example.com" }, "POST")).status, 403);
  assert.equal((await request("/INTERNAL/health", { authorization: auth }, "POST")).status, 403);
  assert.equal((await request("/internal/health", { "x-fiverr-workflow-key": workflow }, "POST")).status, 200);
});
