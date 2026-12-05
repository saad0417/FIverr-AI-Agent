import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sellerName, stableId, type Approval, type Draft, type Lead } from "../src/domain.ts";
import { FiverrSellerApi, SellerApiError, sellerApiConfig } from "../src/seller-api.ts";
import { approvedReply, deliverSellerReply } from "../src/seller-work.ts";
import type { FiverrDelivery, Store } from "../src/store.ts";

const created = new Date(Date.now() - 8000).toISOString();
const incoming = { id: "buyer-01", sender_username: "genuinebuyer", recipient_username: sellerName,
  status: "active", body: "Can you build a MERN dashboard with CSV export?", created_at: created };
const anchor = { username: incoming.sender_username, messageId: incoming.id, stamp: created };
const draft = { action: "message", title: "Project clarification", leadId: "lead-1", target: "https://www.fiverr.com/inbox/genuinebuyer",
  content: "Which report fields should we include in the CSV?", fiverrReply: anchor } satisfies Draft;
const approval = { _id: "campaign:sales:0", state: "approved", digest: stableId(draft), decidedAt: created } satisfies Approval;
const lead = { _id: "lead-1", title: "MERN dashboard", excerpt: incoming.body, source: "fiverr-inbound", url: draft.target,
  eligibility: "reply-allowed", addedAt: created, status: "approved", fiverrReply: anchor } satisfies Lead;

test("Fiverr OAuth verifies PKCE, account ownership and configured scopes before inbox and seller order access", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fiverr-oauth-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = sellerApiConfig("http://127.0.0.1:4317", { FIVERR_API_CLIENT_ID: "test-id", FIVERR_API_CLIENT_SECRET: "fixture-only" });
  const tokenPath = join(directory, "connection.json");
  let browserUrl: URL;
  let exchangeCount = 0;
  let writeCount = 0;
  let account = "differentuser";
  let latest = incoming;
  const api = new FiverrSellerApi(config, tokenPath, async (input, init) => {
    const url = new URL(String(input));
    assert.equal(init?.redirect, "error");
    if (url.origin === "https://auth.fiverr.com") {
      assert.equal(url.pathname, "/oauth/token");
      assert.equal(init?.method, "POST");
      const body = init?.body as URLSearchParams;
      if (body.get("grant_type") === "authorization_code") {
        const verifier = body.get("code_verifier")!;
        assert.equal(createHash("sha256").update(verifier).digest("base64url"), browserUrl.searchParams.get("code_challenge"));
        assert.equal(body.get("redirect_uri"), "http://127.0.0.1:4317/api/seller/callback");
      } else assert.equal(body.get("refresh_token"), "rotating-2");
      exchangeCount++;
      return Response.json({ token_type: "Bearer", access_token: `access-${exchangeCount}`, refresh_token: `rotating-${exchangeCount}`,
        expires_in: exchangeCount === 2 ? 1 : 3600, scope: "seller_read inbox_read inbox_write order_read" });
    }
    assert.equal(url.origin, "https://api.fiverr.com");
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer access-${exchangeCount}`);
    switch (url.pathname) {
      case "/v1/sellers/me/profile": return Response.json({ username: account });
      case "/v1/inbox/contacts": return Response.json({ data: [
        { username: incoming.sender_username, recent_message_sender: incoming.sender_username, recent_message_id: incoming.id, recent_message_date: created },
        { username: "outboundonly", recent_message_sender: sellerName, recent_message_id: "sent-01", recent_message_date: created },
      ] });
      case "/v1/inbox/contacts/genuinebuyer/conversation": return Response.json({ data: [latest] });
      case "/v1/sellers/me/orders": return Response.json({ data: [{ encrypted_id: "FO123", status: "IN_PROGRESS", title: "A real order shape" }] });
      case "/v1/inbox/conversations/messages":
        writeCount++;
        assert.deepEqual(JSON.parse(String(init?.body)), { recipient_username: anchor.username, content_type: "reply_to_message",
          reply_to_message_id: anchor.messageId, text: draft.content });
        return Response.json({ id: "approved-message" });
      default: throw new Error(`Unexpected path ${url.pathname}`);
    }
  });
  let start = api.begin();
  browserUrl = new URL(start.url);
  assert.equal(browserUrl.origin, "https://auth.fiverr.com");
  await assert.rejects(api.finish("oauth-code", start.state, "wrong-browser"), /does not match/);
  await assert.rejects(api.finish("oauth-code", start.state, start.state), /Sign in to that Fiverr account/);
  assert.equal((await api.status()).connected, false);
  account = sellerName;
  start = api.begin();
  browserUrl = new URL(start.url);
  await api.finish("oauth-code", start.state, start.state);
  assert.equal((await stat(tokenPath)).mode & 0o777, 0o600);
  assert((await api.status()).replyEnabled);
  const [inbox, orders] = await Promise.all([api.inquiries(), api.orders()]);
  assert.equal(exchangeCount, 3);
  assert.deepEqual(inbox.leads.map((item) => item.fiverrReply), [anchor]);
  assert.equal(orders[0].id, "FO123");
  await api.checkReply(anchor);
  latest = { ...incoming, id: "unreviewed-newer-message" };
  await assert.rejects(api.checkReply(anchor), /conversation changed/);
  latest = incoming;
  assert.equal(await api.sendReply(anchor, draft.content), "approved-message");
  assert.equal(writeCount, 1);
  await api.disconnect();
  await assert.rejects(api.orders(), /Connect Fiverr/);
});

test("reply delivery requires the exact approval and reserves the buyer message to prevent duplicate or ambiguous sends", async () => {
  const rows = new Map<string, FiverrDelivery>();
  const ledger = {
    async findOne({ _id }: { _id: string }) { return rows.get(_id) ?? null; },
    async insertOne(row: FiverrDelivery) { assert(!rows.has(row._id)); rows.set(row._id, row); },
    async updateOne({ _id }: { _id: string }, { $set }: { $set: Partial<FiverrDelivery> }) { Object.assign(rows.get(_id)!, $set); },
    async deleteOne({ _id }: { _id: string }) { rows.delete(_id); },
  } as unknown as Store["fiverrDeliveries"];
  let writes = 0;
  const seller = { async checkReply() {}, async sendReply() { writes++; return "provider-id"; } };
  assert.throws(() => approvedReply({ ...draft, content: "Modified" }, approval, lead), /exact reply/);
  assert.throws(() => approvedReply(draft, approval, { ...lead, status: "superseded" }), /current, imported/);
  await assert.rejects(deliverSellerReply(ledger, { ...seller, async sendReply() {
    throw new SellerApiError("Fiverr rate limited the request", 429);
  } }, draft, approval, lead), /rate limited/);
  assert.equal(rows.size, 0);
  assert.equal(await deliverSellerReply(ledger, seller, draft, approval, lead), "provider-id");
  assert.equal(await deliverSellerReply(ledger, seller, draft, approval, lead), "provider-id");
  await assert.rejects(deliverSellerReply(ledger, seller, draft, { ...approval, _id: "another-draft" }, lead), /already sent/);
  assert.equal(writes, 1);
  rows.clear();
  await assert.rejects(deliverSellerReply(ledger, { ...seller, async sendReply() { throw new Error("network dropped"); } }, draft, approval, lead), /could not be confirmed/);
  await assert.rejects(deliverSellerReply(ledger, seller, draft, approval, lead), /previous send may still be pending/);
  assert.equal(writes, 1);
});
