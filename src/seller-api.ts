import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { redact, sellerName, stableId, type FiverrReply, type Lead } from "./domain.ts";

const authOrigin = "https://auth.fiverr.com";
const apiOrigin = "https://api.fiverr.com";
const scopes = ["seller_read", "inbox_read", "inbox_write", "order_read"] as const;
type Scope = typeof scopes[number];
const username = z.string().regex(/^[A-Za-z0-9._-]{5,50}$/);
const messageId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const message = z.object({ id: messageId, sender_username: username, recipient_username: username,
  status: z.string(), body: z.string().nullable(), created_at: z.string(), updated_at: z.string().nullish(),
  order_id: messageId.nullish(), moderation: z.object({ visible_to_recipient: z.boolean().optional() }).nullish() });
const contacts = z.object({ data: z.array(z.object({ username, recent_message_sender: username.nullish(),
  recent_message_id: messageId.nullish(), recent_message_date: z.string().nullish(), recent_message_deleted: z.boolean().optional() })) });
const order = z.object({ encrypted_id: messageId, title: z.string().nullish(), status: z.string(), due_date: z.string().nullish(),
  amount: z.object({ amount: z.string(), currency: z.string() }).nullish(), buyer: z.object({ user: z.object({ name: z.string() }).nullish() }).nullish() });
const tokenPayload = z.object({ access_token: z.string().min(1), token_type: z.string().regex(/^bearer$/i),
  expires_in: z.number().int().positive(), refresh_token: z.string().min(1), scope: z.string().optional() });
const savedToken = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1),
  expiresAt: z.number(), scopes: z.array(z.enum(scopes)), clientId: z.string(), account: z.literal(sellerName) });
type Token = z.infer<typeof savedToken>;
type OAuthAttempt = { state: string; verifier: string; expiresAt: number };
type Client = { id: string; secret: string; scope: Scope[]; redirect: string };

export class SellerApiError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

export function sellerApiConfig(origin: string, env = process.env): Client | undefined {
  const id = env.FIVERR_API_CLIENT_ID?.trim();
  const secret = env.FIVERR_API_CLIENT_SECRET?.trim();
  if (!id || !secret) return;
  const requested = env.FIVERR_API_SCOPES?.trim().split(/\s+/) ?? scopes;
  const scope = scopes.filter((value) => value === "seller_read" || requested.includes(value));
  return { id, secret, scope, redirect: `${origin}/api/seller/callback` };
}

function isSame(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class FiverrSellerApi {
  private attempt?: OAuthAttempt;
  private mutation: Promise<unknown> = Promise.resolve();
  private readonly client: Client | undefined;
  private readonly path: string;
  private readonly request: typeof fetch;
  constructor(client: Client | undefined, path = resolve("data/fiverr-connection.json"), request = fetch) {
    this.client = client;
    this.path = path;
    this.request = request;
  }

  private async readToken() {
    if (!this.client) return;
    try {
      const token = savedToken.parse(JSON.parse(await readFile(this.path, "utf8")));
      if (token.clientId === this.client.id) return token;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw new SellerApiError("The local Fiverr connection could not be read. Disconnect and reconnect it.", 503);
      }
    }
  }

  async status() {
    const token = await this.readToken().catch(() => undefined);
    const granted = token?.scopes.filter((scope) => this.client?.scope.includes(scope)) ?? [];
    return { configured: !!this.client, connected: !!token, scopes: granted,
      inboxEnabled: granted.includes("inbox_read"), ordersEnabled: granted.includes("order_read"),
      replyEnabled: granted.includes("inbox_read") && granted.includes("inbox_write") };
  }

  begin() {
    if (!this.client) throw new SellerApiError("Fiverr must approve this app and issue OAuth credentials before you can connect it.", 409);
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    this.attempt = { state, verifier, expiresAt: Date.now() + 10 * 60_000 };
    const url = new URL("/oauth/authorize", authOrigin);
    url.search = new URLSearchParams({ response_type: "code", client_id: this.client.id, redirect_uri: this.client.redirect,
      scope: this.client.scope.join(" "), state, code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
    return { url: url.href, state };
  }

  async finish(code: string, state: string, browserState: string) {
    const attempt = this.attempt;
    if (!this.client || !attempt || attempt.expiresAt < Date.now() || !isSame(attempt.state, state) || !isSame(state, browserState)) {
      throw new SellerApiError("This Fiverr connection request expired or does not match this browser. Start it again.", 400);
    }
    this.attempt = undefined;
    const { verifier } = attempt;
    const { redirect, scope } = this.client;
    await this.exclusive(async () => {
      const token = await this.exchange({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect }, scope);
      if (!token.scopes.includes("seller_read")) throw new SellerApiError("Fiverr did not grant permission to verify your seller account.", 403);
      const raw = await this.call("/v1/sellers/me/profile", token.accessToken);
      const profile = z.union([z.object({ username }), z.object({ data: z.object({ username }) }).transform(({ data }) => data)]).parse(raw);
      if (profile.username.toLowerCase() !== sellerName.toLowerCase()) {
        throw new SellerApiError(`This dashboard is configured for ${sellerName}. Sign in to that Fiverr account.`, 403);
      }
      await this.writeToken(token);
    });
  }

  async disconnect() {
    this.attempt = undefined;
    await this.exclusive(() => rm(this.path, { force: true }));
  }

  private exclusive<T>(work: () => Promise<T>) {
    const task = this.mutation.then(work);
    this.mutation = task.catch(() => undefined);
    return task;
  }

  private async writeToken(token: Token) {
    const temporary = `${this.path}.${randomBytes(8).toString("hex")}`;
    await mkdir(dirname(this.path), { mode: 0o700, recursive: true });
    try {
      await writeFile(temporary, JSON.stringify(token), { mode: 0o600, flag: "wx" });
      await rename(temporary, this.path);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  private async exchange(parameters: Record<string, string>, allowed: Scope[]) {
    const client = this.client!;
    const response = await this.request(`${authOrigin}/oauth/token`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(7000),
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString("base64")}` },
      body: new URLSearchParams(parameters),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SellerApiError(`Fiverr authorization returned HTTP ${response.status}. Check approved scopes or reconnect in Settings.`, 409);
    }
    const payload = tokenPayload.parse(await response.json());
    const granted = payload.scope?.split(/\s+/) ?? allowed;
    return { account: sellerName, clientId: client.id, accessToken: payload.access_token, refreshToken: payload.refresh_token,
      expiresAt: Date.now() + payload.expires_in * 1000, scopes: allowed.filter((scope) => granted.includes(scope)) } satisfies Token;
  }

  private async access(scope: Scope) {
    return this.exclusive(async () => {
      const token = await this.readToken();
      if (!token || !token.scopes.includes(scope) || !this.client?.scope.includes(scope)) {
        throw new SellerApiError(`Connect Fiverr with ${scope} permission in Settings.`, 409);
      }
      if (token.expiresAt > Date.now() + 30_000) return token.accessToken;
      const updated = await this.exchange({ grant_type: "refresh_token", refresh_token: token.refreshToken }, token.scopes);
      await this.writeToken(updated);
      if (!updated.scopes.includes(scope)) throw new SellerApiError(`Fiverr removed ${scope}. Reconnect to grant access.`, 403);
      return updated.accessToken;
    });
  }

  private async call(path: string, token: string, signal?: AbortSignal, body?: object) {
    let response: Response;
    try {
      response = await this.request(`${apiOrigin}${path}`, {
        method: body ? "POST" : "GET", redirect: "error",
        signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]),
        headers: { Accept: "application/json", Authorization: `Bearer ${token}`,
          ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      if (body) throw new SellerApiError("The reply result is unknown. Check the Fiverr inbox before doing anything else.");
      throw new SellerApiError("Could not reach Fiverr’s authorized REST API.");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new SellerApiError(response.status === 429 ? "Fiverr rate limited the request. Wait at least one minute."
        : response.status === 401 || response.status === 403 ? "Fiverr denied access. Check scopes or reconnect in Settings."
          : `Fiverr returned HTTP ${response.status}.`, response.status);
    }
    return response.json() as Promise<unknown>;
  }

  private async conversation(contact: string, token: string, limit: number, signal?: AbortSignal) {
    const safeContact = username.parse(contact);
    const raw = await this.call(`/v1/inbox/contacts/${encodeURIComponent(safeContact)}/conversation?direction=descending&limit=${limit}`, token, signal);
    return z.object({ data: z.array(message) }).parse(raw).data;
  }

  async inquiries(signal?: AbortSignal) {
    const token = await this.access("inbox_read");
    const firstPage = contacts.parse(await this.call("/v1/inbox/contacts?filter=active&limit=8", token, signal));
    const eligible = firstPage.data.filter((entry) => entry.recent_message_sender?.toLowerCase() === entry.username.toLowerCase() &&
      !entry.recent_message_deleted && entry.recent_message_id &&
      Date.now() - Date.parse(entry.recent_message_date ?? "") <= 21 * 86_400_000).slice(0, 4);
    const imported = await Promise.allSettled(eligible.map(async (entry): Promise<Lead | undefined> => {
      const messages = await this.conversation(entry.username, token, 5, signal);
      const latest = messages[0];
      if (!latest || !isBuyerMessage(latest, entry.username) || latest.id !== entry.recent_message_id) return;
      const anchor = { username: entry.username, messageId: latest.id, stamp: latest.updated_at ?? latest.created_at };
      const excerpt = redact([
        latest.body!, ...messages.slice(1).filter((row) => isBuyerMessage(row, entry.username)).reverse().map((row) => row.body!),
      ].join("\n\nEarlier buyer message\n")).trim().slice(0, 2000);
      if (!excerpt) return;
      return { _id: stableId(["fiverr-inbox", entry.username.toLowerCase(), latest.id]), source: "fiverr-inbound",
        title: `Fiverr inquiry from ${entry.username}`, excerpt, url: `https://www.fiverr.com/inbox/${encodeURIComponent(entry.username)}`,
        status: "discovered", eligibility: "reply-allowed", addedAt: new Date().toISOString(), publishedAt: latest.created_at,
        contactMethod: "Review the draft and send it through your connected Fiverr inbox.", fiverrReply: anchor };
    }));
    return { leads: imported.flatMap((item) => item.status === "fulfilled" && item.value ? [item.value] : []),
      checked: firstPage.data.length, failed: imported.filter((item) => item.status === "rejected").length };
  }

  async orders() {
    const token = await this.access("order_read");
    const raw = await this.call("/v1/sellers/me/orders?limit=20&sort_by=-created_at", token);
    return z.object({ data: z.array(order) }).parse(raw).data.map((record) => ({ id: record.encrypted_id,
      title: record.title ?? "Fiverr order", status: record.status, dueAt: record.due_date, amount: record.amount?.amount,
      currency: record.amount?.currency, buyer: record.buyer?.user?.name }));
  }

  async checkReply(anchor: FiverrReply) {
    const token = await this.access("inbox_read");
    const [latest] = await this.conversation(anchor.username, token, 1);
    if (!latest || !isBuyerMessage(latest, anchor.username) || latest.id !== anchor.messageId ||
      (latest.updated_at ?? latest.created_at) !== anchor.stamp) {
      throw new SellerApiError("This Fiverr conversation changed. Refresh the inbox and review a new draft.", 409);
    }
  }

  async sendReply(anchor: FiverrReply, content: string) {
    const token = await this.access("inbox_write");
    const body = z.object({ recipient_username: username, content_type: z.literal("reply_to_message"),
      reply_to_message_id: messageId, text: z.string().trim().min(1).max(2500) }).parse({
        recipient_username: anchor.username, content_type: "reply_to_message", reply_to_message_id: anchor.messageId, text: content,
      });
    const raw = await this.call("/v1/inbox/conversations/messages", token, undefined, body);
    return z.object({ id: messageId }).parse(raw).id;
  }
}

function isBuyerMessage(row: z.infer<typeof message>, contact: string) {
  return row.sender_username.toLowerCase() === contact.toLowerCase() && row.recipient_username.toLowerCase() === sellerName.toLowerCase() &&
    row.status === "active" && row.moderation?.visible_to_recipient !== false && !!row.body?.trim();
}
