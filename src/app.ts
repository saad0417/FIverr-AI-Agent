import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import { CampaignService, HttpError } from "./campaign.ts";
import { agentOrder, campaignInput, defaultProfile, defaultSettings, gigInput, leadId, leadInput, leadStages, redact, sellerName, settingsInput, skillInput, stableId, type Agent, type AiUse, type Campaign, type Draft, type Lead, type Step, type ToolRun } from "./domain.ts";
import { ManualSellerExecution, sellerCapabilities } from "./execution.ts";
import { assetDirectory, assetIdPattern, importArtwork } from "./media.ts";
import { analyzeMetrics, readMetricCsv } from "./metrics.ts";
import { dashboardPort, defaultMongoPort, defaultN8nPort, readN8nPort } from "./local-ports.ts";
import { codexSetupMessage, creditReloadOff, runCodexDetailed } from "./codex.ts";
import { marketSnapshot } from "./marketplace.ts";
import { leadSourceRegistry, permitsDraft } from "./leads.ts";
import { serializeInference } from "./reasoning.ts";
import { FiverrSellerApi, SellerApiError, sellerApiConfig } from "./seller-api.ts";
import { deliverSellerReply, syncSellerInquiries } from "./seller-work.ts";
import { isDirectLoopback, keyPattern, verifiesKey } from "./local-access.ts";
import { loginPage } from "./login-page.ts";
import type { Store } from "./store.ts";

export const appPort = dashboardPort;
export const localOrigin = `http://127.0.0.1:${appPort}`;
export const keyHeader = "x-fiverr-workflow-key";
const manual = new ManualSellerExecution();
const controls = z.enum(["pause", "resume", "stop"]);
const identity = z.string().uuid();
const sellerCookie = "fiverr_oauth_state";
const sellerCookieOptions = { httpOnly: true, sameSite: "lax" as const, path: "/api/seller/callback" };
const sessionCookie = "fiverr_dashboard_session";
const sessionOptions = { httpOnly: true, sameSite: "lax" as const, path: "/" };
const sessionTime = 12 * 60 * 60_000;
const sessionToken = (cookie?: string) => cookie?.match(/(?:^|;\s*)fiverr_dashboard_session=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];

export function workflowDispatcher(secret: string, n8nPort: number) {
  const n8nOrigin = `http://127.0.0.1:${n8nPort}`;
  return async (campaign: Campaign) => {
    const response = await fetch(`${n8nOrigin}/webhook/fiverr-campaign-v1`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(9_000),
      headers: { "content-type": "application/json", [keyHeader]: secret },
      body: JSON.stringify({ campaignId: campaign._id, runId: campaign.runId }),
    });
    if (!response.ok) throw new Error(`n8n webhook returned HTTP ${response.status}.`);
    await response.body?.cancel();
  };
}

function findDraft(campaign: Campaign | null, agent: string, index: number): Draft {
  const draft = campaign?.steps.find((step) => step.agent === agent)?.result?.drafts[index];
  if (!draft) throw new HttpError(404, "Draft not found.");
  return draft;
}

function refreshDraftStatus(campaign: Campaign, agent: Agent) {
  const step = campaign.steps.find((entry) => entry.agent === agent);
  if (step?.result?.outcome !== "awaiting-approval") return;
  const pending = step.result.drafts.some((draft, index) => !campaign.approvals?.some((approval) =>
    approval._id === `${campaign._id}:${agent}:${index}` && approval.digest === stableId(draft) &&
    (approval.state === "approved" || approval.state === "applied")));
  step.status = pending ? "awaiting-approval" : "completed-with-results";
}

async function refreshLeadApproval(store: Store, id: string) {
  const lead = await store.leads.findOne({ _id: id });
  if (!lead || !["qualified", "proposal-prepared", "approved"].includes(lead.status)) return;
  const campaigns = await store.campaigns.find({ "steps.result.drafts.leadId": id })
    .project<Pick<Campaign, "_id" | "steps" | "approvals">>({ steps: 1, approvals: 1 }).toArray();
  const approved = permitsDraft(lead) && campaigns.some((campaign) => campaign.steps.some((step) =>
    step.result?.drafts.some((draft, index) => draft.leadId === id && campaign.approvals?.some((approval) =>
      approval._id === `${campaign._id}:${step.agent}:${index}` && approval.digest === stableId(draft) &&
      (approval.state === "approved" || approval.state === "applied")))));
  await store.leads.updateOne({ _id: id, status: { $in: ["qualified", "proposal-prepared", "approved"] } }, {
    $set: { status: approved ? "approved" : campaigns.length ? "proposal-prepared" : "qualified" },
  });
}

export function createApp(store: Store, secret: string, dashboardKey: string) {
  if (!keyPattern.test(secret) || !keyPattern.test(dashboardKey) || secret === dashboardKey) {
    throw new Error("Both distinct local access keys must be initialized by the launcher.");
  }
  const sessions = new Map<string, number>();
  function activeSession(cookie?: string) {
    const token = sessionToken(cookie);
    if (!token) return false;
    const expires = sessions.get(token);
    if (expires && expires > Date.now()) return true;
    sessions.delete(token);
    return false;
  }
  const n8nPort = readN8nPort(process.env.FIVERR_N8N_PORT) ?? defaultN8nPort;
  const brokerPort = readN8nPort(process.env.N8N_RUNNERS_BROKER_PORT, "N8N_RUNNERS_BROKER_PORT");
  const mongoPort = process.env.FIVERR_MONGODB_URI
    ? Number(new URL(process.env.FIVERR_MONGODB_URI).port || 27017)
    : defaultMongoPort;
  const app = express();
  const seller = new FiverrSellerApi(sellerApiConfig(localOrigin));
  const service = new CampaignService(store, workflowDispatcher(secret, n8nPort), seller);
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      "Cache-Control": "no-store",
    });
    if (!isDirectLoopback(req.socket.remoteAddress, req.headers, `127.0.0.1:${appPort}`)) {
      return next(new HttpError(403, "Open the application at its direct loopback address."));
    }
    if (/^\/internal(?:\/|$)/i.test(req.path)) {
      if (!verifiesKey(req.get(keyHeader), secret)) return next(new HttpError(403, "Workflow authentication failed."));
    } else {
      const localPage = req.method === "GET" && ["/", "/login", "/api/seller/callback"].includes(req.path) && req.get("sec-fetch-mode") === "navigate";
      if ((req.get("sec-fetch-site") === "cross-site" && !localPage) ||
        (!["GET", "HEAD"].includes(req.method) && req.get("origin") !== localOrigin)) {
        return next(new HttpError(403, "Local application origin required."));
      }
      const publicLogin = req.path === "/login" || (req.path === "/login.css" && ["GET", "HEAD"].includes(req.method));
      const readiness = req.path === "/api/health" && req.method === "GET" && verifiesKey(req.get(keyHeader), secret);
      if (!publicLogin && !readiness && !activeSession(req.get("cookie"))) {
        if (req.method === "GET" && (req.path === "/" || req.path === "/api/seller/callback")) return res.redirect(303, "/login");
        res.set("X-Dashboard-Login", "required");
        return next(new HttpError(401, "Sign in to the local dashboard."));
      }
    }
    next();
  });
  app.get("/login", (req, res) => {
    if (activeSession(req.get("cookie"))) return res.redirect(303, "/");
    return res.type("html").send(loginPage());
  });
  app.get("/login.css", (_, res) => res.sendFile(resolve("client/login.css"), { cacheControl: false }));
  app.post("/login", express.urlencoded({ extended: false, limit: "4kb", parameterLimit: 2 }), (req, res) => {
    const login = z.object({ username: z.literal("fiverr"), password: z.string().trim().max(128) }).safeParse(req.body);
    if (!login.success || !verifiesKey(login.data.password, dashboardKey)) {
      return res.status(401).type("html").send(loginPage(true));
    }
    const previous = sessionToken(req.get("cookie"));
    if (previous) sessions.delete(previous);
    const now = Date.now();
    for (const [token, expires] of sessions) if (expires <= now) sessions.delete(token);
    if (sessions.size >= 12) sessions.delete(sessions.keys().next().value!);
    const token = randomBytes(32).toString("base64url");
    sessions.set(token, now + sessionTime);
    res.cookie(sessionCookie, token, { ...sessionOptions, maxAge: sessionTime });
    return res.redirect(303, "/");
  });
  app.post("/logout", (req, res) => {
    const token = sessionToken(req.get("cookie"));
    if (token) sessions.delete(token);
    res.clearCookie(sessionCookie, sessionOptions);
    res.redirect(303, "/login");
  });
  app.use(express.json({ limit: "300kb" }));

  app.get("/api/health", async (_, res) => {
    await store.client.db("admin").command({ ping: 1 });
    res.json({ mongo: "ok", n8nPort, brokerPort, mongoPort });
  });
  app.post("/internal/health", (_, res) => res.json({ app: "ready" }));
  app.post("/internal/campaigns/:id/steps/:agent", async (req, res) => {
    const status = await service.step(identity.parse(req.params.id), identity.parse(req.body?.runId), z.enum(agentOrder).parse(req.params.agent));
    res.status(["retry", "busy"].includes(status) ? 503 : 200).json({ status });
  });
  app.post("/internal/campaigns/:id/finish", async (req, res) => {
    const status = await service.finish(identity.parse(req.params.id), identity.parse(req.body?.runId));
    res.json({ status });
  });

  app.post("/api/seller/connect", (_, res) => {
    const { url, state } = seller.begin();
    res.cookie(sellerCookie, state, { ...sellerCookieOptions, maxAge: 10 * 60_000 });
    res.json({ url });
  });
  app.get("/api/seller/callback", async (req, res) => {
    res.set("Referrer-Policy", "no-referrer");
    res.clearCookie(sellerCookie, sellerCookieOptions);
    if (req.query.error) return res.redirect(303, "/?fiverr=denied");
    const valid = z.object({ code: z.string().min(1).max(2048), state: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).safeParse(req.query);
    const cookie = req.get("cookie")?.match(/(?:^|;\s*)fiverr_oauth_state=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1] ?? "";
    if (!valid.success || !cookie) return res.redirect(303, "/?fiverr=failed");
    try {
      await seller.finish(valid.data.code, valid.data.state, cookie);
      return res.redirect(303, "/?fiverr=connected");
    } catch (error) {
      const status = error instanceof SellerApiError && error.status === 403 ? "mismatch" : "failed";
      return res.redirect(303, `/?fiverr=${status}`);
    }
  });
  app.post("/api/seller/disconnect", async (_, res) => {
    await seller.disconnect();
    res.json(await seller.status());
  });
  app.post("/api/seller/sync", async (_, res) => res.json(await syncSellerInquiries(store, seller, AbortSignal.timeout(20000))));
  app.get("/api/seller/orders", async (_, res) => res.json({ orders: await seller.orders() }));

  app.get("/api/workspace", async (_, res) => {
    const [profile, campaigns, leads, gigs, metrics, artwork, settings, publicProfile, diagnostics, totalCampaigns, leadCounts, lastResults, lastSuccesses, sellerAccount] = await Promise.all([
      store.profile.findOne({ _id: "seller" }),
      store.campaigns.find().sort({ createdAt: -1 }).limit(30).toArray(),
      store.leads.find({ status: { $ne: "superseded" } }).sort({ addedAt: -1 }).limit(150).toArray(),
      store.gigs.find().limit(100).toArray(),
      store.metrics.find().sort({ end: -1 }).limit(300).toArray(),
      store.artwork.find().sort({ importedAt: -1 }).limit(30).toArray(),
      store.settings.findOne({ _id: "operator" }),
      store.publicProfiles.findOne({ _id: sellerName }),
      store.diagnostics.findOne({ _id: "local" }),
      store.campaigns.countDocuments(),
      store.leads.aggregate<{ _id: Lead["status"]; count: number }>([
        { $match: { status: { $ne: "superseded" } } }, { $group: { _id: "$status", count: { $sum: 1 } } },
      ]).toArray(),
      store.campaigns.aggregate<{ _id: Agent; step: Step; campaign: string }>([
        { $unwind: "$steps" },
        { $match: { "steps.result": { $exists: true } } },
        { $sort: { "steps.finishedAt": -1 } },
        { $group: { _id: "$steps.agent", step: { $first: "$steps" }, campaign: { $first: "$_id" } } },
      ]).toArray(),
      store.campaigns.aggregate<{ _id: Agent; at: string }>([
        { $unwind: "$steps" },
        { $match: { "steps.status": { $in: ["completed-with-results", "awaiting-approval"] }, "steps.finishedAt": { $type: "string" } } },
        { $group: { _id: "$steps.agent", at: { $max: "$steps.finishedAt" } } },
      ]).toArray(),
      seller.status(),
    ]);
    const pipeline = Object.fromEntries(leadStages.map((stage) => [stage, 0]));
    for (const row of leadCounts) {
      const stage = ({ new: "discovered", replied: "contacted", closed: "lost" } as Record<string, string>)[row._id] ?? row._id;
      pipeline[stage] = (pipeline[stage] ?? 0) + row.count;
    }
    const draftCounts = { gigs: 0, proposals: 0, pending: 0 };
    for (const historical of campaigns) {
      for (const step of historical.steps) {
        for (const [index, draft] of (step.result?.drafts ?? []).entries()) {
          if (draft.action === "gig-publish" && draft.target === "Create a gig in Fiverr") draftCounts.gigs++;
          if (draft.action === "message" || draft.action === "offer") draftCounts.proposals++;
          if (!historical.approvals?.some((record) => record._id === `${historical._id}:${step.agent}:${index}` &&
            record.digest === stableId(draft) && ["approved", "applied"].includes(record.state))) draftCounts.pending++;
        }
      }
    }
    const latestFiverr = new Map<string, number | null>();
    for (const item of metrics) if (item.source.toLowerCase() === "fiverr" && !latestFiverr.has(item.gig)) latestFiverr.set(item.gig, item.orders);
    const observedOrders = [...latestFiverr.values()].filter((count): count is number => count !== null);
    res.json({
      profile: profile ?? defaultProfile,
      campaigns: campaigns.map(({ _id, input, status, createdAt, updatedAt, steps }) =>
        ({ _id, input, status, createdAt, updatedAt, activeAgents: steps.filter((step) => step.status === "running").length })),
      leads, gigs, metrics: analyzeMetrics(metrics), artwork, sellerAccount, capabilities: manual.capabilities,
      detectedCapabilities: sellerCapabilities(diagnostics?.tools.filter((tool) => tool.status === "ok" || tool.status === "empty").map((tool) => tool.name) ?? [], sellerAccount),
      settings: { ...defaultSettings, ...settings }, sourceRegistry: leadSourceRegistry, diagnostics, publicProfile, lastResults, lastSuccesses,
      overview: { totalCampaigns, pipeline, draftCounts, observedOrders: observedOrders.length ? observedOrders.reduce((a, b) => a + b, 0) : null,
        discovered: leadCounts.reduce((a, b) => a + b.count, 0), activeAgents: campaigns.reduce((total, item) => total + item.steps.filter((step) => step.status === "running").length, 0) },
      costGuard: creditReloadOff(settings?.codexCostConfirmed),
    });
  });

  app.put("/api/settings", async (req, res) => {
    const settings = settingsInput.parse(req.body);
    const unique = { ...settings, sources: [...new Set(settings.sources)] };
    await store.settings.updateOne({ _id: "operator" }, { $set: unique }, { upsert: true });
    res.json(unique);
  });

  app.post("/api/integrations/check", async (req, res) => {
    const askCodex = z.boolean().default(false).parse(req.body?.codex);
    const signal = AbortSignal.timeout(96_000);
    const tools: ToolRun[] = [];
    async function probe(name: string, work: () => Promise<unknown>) {
      const started = Date.now();
      try {
        await work();
        tools.push({ name, status: "ok", ms: Date.now() - started });
      } catch (error) {
        tools.push({ name, status: "blocked", ms: Date.now() - started, detail: error instanceof Error ? error.message.slice(0, 320) : "Probe failed." });
      }
    }
    const n8n = async () => {
      const endpoint = `http://127.0.0.1:${n8nPort}/healthz/readiness`;
      const response = await fetch(endpoint, { redirect: "error", signal: AbortSignal.timeout(5500) });
      if (!response.ok) throw new Error(`n8n readiness returned HTTP ${response.status}.`);
      await response.body?.cancel();
    };
    let ai: AiUse = { status: "unused", occurred: false, detail: "Select the Codex check to request a live inference." };
    await Promise.all([
      probe("MongoDB", () => store.client.db("admin").command({ ping: 1 })),
      probe("Local n8n", n8n),
      (async () => {
        const market = await marketSnapshot("MERN and dashboard development", false, signal);
        tools.push(...market.traces);
        if (market.data?.supported.includes("find_freelancers")) tools.push({ name: "find_freelancers", status: "ok", ms: 0, detail: "Advertised by the MCP server. Comparison execution is recorded in a research run." });
      })(),
      (async () => {
        if (!askCodex) return;
        const settings = await store.settings.findOne({ _id: "operator" });
        const confirmed = settings?.codexCostConfirmed === true;
        if (!creditReloadOff(confirmed)) {
          ai = { status: "blocked", occurred: false, detail: codexSetupMessage };
          return;
        }
        const started = Date.now();
        let occurred = false;
        try {
          const schema = z.strictObject({ connection: z.literal("ok") });
          const run = await serializeInference(() => runCodexDetailed('Return the JSON object {"connection":"ok"}. Do not use tools.',
            z.toJSONSchema(schema, { target: "draft-7" }), () => { occurred = true; }, signal, "auto", confirmed));
          schema.parse(run.value);
          ai = { status: "inferred", occurred: true, driver: run.driver, usage: run.usage, quota: run.quota, ms: Date.now() - started };
        } catch (error) {
          ai = { status: occurred ? "invalid" : "blocked", occurred, ms: Date.now() - started, detail: error instanceof Error ? error.message.slice(0, 360) : "Codex probe failed." };
        }
      })(),
    ]);
    const previous = await store.diagnostics.findOne({ _id: "local" });
    const value = { at: new Date().toISOString(), tools, ai: askCodex ? ai : previous?.ai ?? ai };
    await store.diagnostics.updateOne({ _id: "local" }, { $set: value }, { upsert: true });
    res.json(value);
  });

  app.put("/api/profile", async (req, res) => {
    const profile = skillInput.parse(req.body);
    await store.profile.updateOne({ _id: "seller" }, { $set: profile }, { upsert: true });
    res.json(profile);
  });
  app.post("/api/gigs", async (req, res) => {
    const gig = gigInput.parse(req.body);
    const id = stableId(gig.title.toLowerCase());
    const saved = { _id: id, ...gig, source: "manual" } as const;
    await store.gigs.replaceOne({ _id: id }, saved, { upsert: true });
    res.status(201).json(saved);
  });
  app.post("/api/leads", async (req, res) => {
    const data = leadInput.parse(req.body);
    const host = data.url ? new URL(data.url).hostname : "";
    const id = leadId(data);
    const lead: Lead = {
      ...data, excerpt: redact(data.excerpt), _id: id, addedAt: new Date().toISOString(), status: "discovered",
      eligibility: ["news.ycombinator.com", "remotive.com"].includes(host) ? "human-only" : data.eligibility,
    };
    const saved = await store.leads.updateOne({ _id: id }, { $setOnInsert: lead }, { upsert: true });
    res.status(saved.upsertedCount ? 201 : 200).json({ lead: await store.leads.findOne({ _id: id }), duplicate: !saved.upsertedCount });
  });
  app.patch("/api/leads/:id", async (req, res) => {
    const status = z.enum(leadStages).parse(req.body?.status);
    if (["contacted", "responded", "negotiating", "won", "lost"].includes(status) && req.body?.confirmed !== true) {
      throw new HttpError(400, "Confirm the real outcome before recording it.");
    }
    const saved = await store.leads.updateOne({ _id: req.params.id }, { $set: { status } });
    if (!saved.matchedCount) throw new HttpError(404, "Lead not found.");
    res.json({ status });
  });
  app.put("/api/leads/:id/application-permission", async (req, res) => {
    const { permitted } = z.object({ permitted: z.boolean() }).parse(req.body);
    const eligibility = permitted ? "reply-allowed" : "unknown";
    const result = await store.leads.updateOne({
      _id: req.params.id, source: "remotive", url: /^https:\/\/remotive\.com\//,
    }, { $set: { eligibility, permissionReviewedAt: new Date().toISOString() } });
    if (!result.matchedCount) throw new HttpError(404, "Remotive opportunity not found.");
    await refreshLeadApproval(store, req.params.id);
    res.json({ eligibility });
  });
  app.post("/api/metrics", async (req, res) => {
    const csv = z.string().min(3).max(250_000).parse(req.body?.csv);
    const rows = readMetricCsv(csv);
    await store.metrics.bulkWrite(rows.map((row) => ({
      replaceOne: { filter: { _id: row._id }, replacement: row, upsert: true },
    })), { ordered: false });
    const metrics = await store.metrics.find().sort({ end: -1 }).limit(300).toArray();
    res.json({ imported: rows.length, analytics: analyzeMetrics(metrics) });
  });
  app.post("/api/artwork", express.raw({ type: ["image/png", "image/jpeg"], limit: "4mb" }), async (req, res) => {
    const input = z.object({
      title: z.string().trim().min(1).max(100), provenance: z.string().trim().min(1).max(160), rights: z.literal("confirmed"),
    }).parse(req.query);
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, "Upload a PNG or JPEG image.");
    const id = await importArtwork(req.body);
    const asset = { _id: id, title: input.title, provenance: input.provenance, importedAt: new Date().toISOString() };
    await store.artwork.updateOne({ _id: id }, { $setOnInsert: asset }, { upsert: true });
    res.status(201).json(asset);
  });
  app.get("/api/assets/:id", (req, res) => {
    if (!assetIdPattern.test(req.params.id)) throw new HttpError(404, "Image not found.");
    res.type("png").sendFile(`${req.params.id}.png`, { root: assetDirectory, cacheControl: false });
  });

  app.post("/api/campaigns", async (req, res) => {
    const settings = await store.settings.findOne({ _id: "operator" }) ?? defaultSettings;
    const parsed = campaignInput.parse({ sources: settings.sources, aiMax: settings.aiMax, ...req.body });
    if (parsed.sources.some((source) => !settings.sources.includes(source)) || (parsed.hnThread && !settings.sources.includes("hn"))) {
      throw new HttpError(400, "Enable that discovery source under Settings first.");
    }
    res.status(202).json(await service.start(parsed));
  });
  app.get("/api/campaigns/:id", async (req, res) => {
    const id = identity.parse(req.params.id);
    const campaign = await store.campaigns.findOne({ _id: id });
    if (!campaign) throw new HttpError(404, "Campaign not found.");
    const versions = Object.fromEntries(campaign.steps.flatMap((step) => (step.result?.drafts ?? [])
      .map((draft, index) => [`${id}:${step.agent}:${index}`, stableId(draft)])));
    const approvals = (campaign.approvals ?? []).filter((approval) => approval.digest === versions[approval._id]);
    res.json({ campaign, approvals, versions });
  });
  app.post("/api/campaigns/:id/control", async (req, res) => {
    res.json(await service.control(identity.parse(req.params.id), controls.parse(req.body?.action)));
  });
  app.put("/api/campaigns/:id/drafts/:agent/:index", async (req, res) => {
    const id = identity.parse(req.params.id);
    const agent = z.enum(agentOrder).parse(req.params.agent);
    const index = z.coerce.number().int().min(0).max(100).parse(req.params.index);
    const edited = z.object({
      title: z.string().trim().min(1).max(200),
      content: z.string().trim().min(1).max(9500),
    }).parse(req.body);
    const next = await service.update(id, (campaign) => {
      const approval = campaign.approvals?.find((item) => item._id === `${id}:${agent}:${index}`);
      if (approval?.state === "applied") throw new HttpError(409, "The applied version is retained in campaign history.");
      const original = findDraft(campaign, agent, index);
      const updated = { ...original, ...edited };
      campaign.steps.find((step) => step.agent === agent)!.result!.drafts[index] = updated;
      refreshDraftStatus(campaign, agent);
      const now = new Date().toISOString();
      campaign.updatedAt = now;
      campaign.log = [...campaign.log, { at: now, detail: `${agent} draft version edited for manual review.` }].slice(-250);
      return updated;
    });
    if (next.value.leadId) await refreshLeadApproval(store, next.value.leadId);
    res.json(next.value);
  });
  app.post("/api/campaigns/:id/drafts/:agent/:index", async (req, res) => {
    const campaignId = identity.parse(req.params.id);
    const agent = z.enum(agentOrder).parse(req.params.agent);
    const index = z.coerce.number().int().min(0).max(100).parse(req.params.index);
    const action = z.enum(["approve", "revoke", "export", "mark-applied", "send"]).parse(req.body?.action);
    const key = `${campaignId}:${agent}:${index}`;
    if (action === "send") {
      const campaign = await store.campaigns.findOne({ _id: campaignId });
      const draft = findDraft(campaign, agent, index);
      const digest = stableId(draft);
      const approval = campaign?.approvals?.find((item) => item._id === key);
      if (!approval || req.body?.version !== digest) throw new HttpError(409, "Approve the current version before sending it.");
      if (!(await seller.status()).replyEnabled) throw new HttpError(409, "Connect Fiverr with inbox read and write permissions in Settings.");
      const lead = draft.leadId ? await store.leads.findOne({ _id: draft.leadId }) : null;
      const messageId = await deliverSellerReply(store.fiverrDeliveries, seller, draft, approval, lead);
      await service.update(campaignId, (current) => {
        const saved = current.approvals?.find((item) => item._id === key && item.digest === digest);
        if (saved && stableId(findDraft(current, agent, index)) === digest) {
          saved.state = "applied";
          saved.appliedAt = new Date().toISOString();
          refreshDraftStatus(current, agent);
        }
        current.updatedAt = new Date().toISOString();
        current.log = [...current.log, { at: current.updatedAt, detail: "Fiverr confirmed the reply was sent." }].slice(-250);
      });
      if (lead) await store.leads.updateOne({ _id: lead._id, status: { $in: ["discovered", "qualified", "proposal-prepared", "approved"] } },
        { $set: { status: "contacted" } });
      return res.json({ state: "applied", messageId });
    }
    if (action === "approve" || action === "export") {
      const current = await store.campaigns.findOne({ _id: campaignId });
      const draft = findDraft(current, agent, index);
      if (draft.leadId) {
        const lead = await store.leads.findOne({ _id: draft.leadId });
        if (!lead || !permitsDraft(lead)) throw new HttpError(409, "Verify the current application or reply permission before using this draft.");
      }
    }
    if (action === "export") {
      const campaign = await store.campaigns.findOne({ _id: campaignId });
      const draft = findDraft(campaign, agent, index);
      const approval = campaign?.approvals?.find((item) => item._id === key);
      if (req.body?.version !== stableId(draft)) throw new HttpError(409, "The draft changed. Review its latest version.");
      if (!approval || approval.state === "revoked" || approval.digest !== stableId(draft)) {
        throw new HttpError(409, "Approve this exact draft first.");
      }
      const output = manual.prepare(draft, approval.digest);
      const manualUrl = draft.action !== "gig-publish" && draft.target.startsWith("https://") ? draft.target : output.capability.manualUrl;
      return res.json({ ...output, manualUrl });
    }
    const result = await service.update(campaignId, (campaign) => {
      const draft = findDraft(campaign, agent, index);
      const digest = stableId(draft);
      if (req.body?.version !== digest) throw new HttpError(409, "The draft changed. Review its latest version.");
      const approval = campaign.approvals?.find((item) => item._id === key);
      if (action !== "approve" && (!approval || approval.state !== "approved" || approval.digest !== digest)) {
        throw new HttpError(409, "Approve this exact draft first.");
      }
      if (approval?.state === "applied") throw new HttpError(409, "This draft was already recorded as applied.");
      const state = action === "mark-applied" ? "applied" : action === "revoke" ? "revoked" : "approved";
      const now = new Date().toISOString();
      campaign.approvals = [
        ...(campaign.approvals ?? []).filter((item) => item._id !== key),
        { _id: key, digest, state, decidedAt: state === "applied" ? approval?.decidedAt ?? now : now,
          ...(state === "applied" ? { appliedAt: now } : {}) },
      ];
      refreshDraftStatus(campaign, agent);
      campaign.updatedAt = now;
      campaign.log = [...campaign.log, { at: now, detail: `${agent} draft ${state}.` }].slice(-250);
      return { state, leadId: draft.leadId };
    });
    if (result.value.leadId) await refreshLeadApproval(store, result.value.leadId);
    return res.json({ state: result.value.state });
  });

  app.use("/api", (_, _res, next) => next(new HttpError(404, "API route not found.")));
  app.use("/internal", (_, _res, next) => next(new HttpError(404, "Workflow route not found.")));
  app.use(express.static(resolve("dist"), { etag: false, dotfiles: "deny", cacheControl: false }));
  const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    if (error instanceof SellerApiError) return res.status(error.status).json({ error: error.message });
    if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues.map((issue) => issue.message).slice(0, 6).join(" ") });
    if (error instanceof Error && ("status" in error || "code" in error)) {
      const code = "status" in error && typeof error.status === "number" ? error.status : undefined;
      if (code && [400, 404, 413].includes(code)) return res.status(code).json({ error: code === 413 ? "Upload exceeds the allowed size." : "Request could not be processed." });
    }
    const message = error instanceof Error ? error.message : "Unexpected local error.";
    console.error(message.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[MongoDB URI]").slice(0, 200));
    return res.status(500).json({ error: "The local operation failed. Check the terminal log." });
  };
  app.use(handleError);
  return app;
}
