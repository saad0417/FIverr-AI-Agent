import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { executeAgent } from "../src/agents.ts";
import { claim, newCampaign, transition } from "../src/campaign.ts";
import { agentOrder, defaultProfile, leadId, stableId, type Agent, type Lead, type Result } from "../src/domain.ts";
import { ManualSellerExecution } from "../src/execution.ts";
import { discoverHn } from "../src/leads.ts";
import { importArtwork } from "../src/media.ts";
import { analyzeMetrics, readMetricCsv } from "../src/metrics.ts";
import { rankComparables } from "../src/marketplace.ts";

const input = { name: "Local integration feature check", focus: "React dashboard", marketplace: false, useAi: false };

test("lead discovery reports skipped when no sources or saved requests are available", async () => {
  const run = await executeAgent("leads", { input, profile: defaultProfile, gigs: [], leads: [], previous: {},
    signal: AbortSignal.timeout(1000), async saveLeads() { throw new Error("Unexpected attempt to save an invented request"); } });
  assert.equal(run.result.outcome, "skipped");
  assert.match(run.result.summary, /No approved sources/);
  assert.deepEqual(run.result.leadIds, []);
});

test("HN discovery verifies a freelance thread posted by a different author and excludes sellers", async (t) => {
  const time = Math.floor(Date.now() / 1000) - 3600;
  const title = "Ask HN: Freelancer? Seeking freelancer?";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === "hn.algolia.com") return Response.json({ hits: [{ objectID: "117", title }] });
    assert.equal(hostname, "hacker-news.firebaseio.com");
    if (pathname.endsWith("/117.json")) return Response.json({ id: 117, type: "story", title, time, kids: [118, 119] });
    if (pathname.endsWith("/118.json")) return Response.json({ id: 118, type: "comment", time,
      text: "SEEKING FREELANCER | React dashboard with Node.js | Remote contract" });
    if (pathname.endsWith("/119.json")) return Response.json({ id: 119, type: "comment", time,
      text: "SEEKING WORK | React dashboard with Node.js | Remote contract" });
    throw new Error(`Unexpected API request ${pathname}`);
  });
  const leads = await discoverHn(undefined, AbortSignal.timeout(1_000));
  assert.deepEqual(leads.map(({ url, eligibility }) => [url, eligibility]),
    [["https://news.ycombinator.com/item?id=118", "human-only"]]);
});

test("all seven local agents produce results while respecting source eligibility", async () => {
  const directory = await mkdtemp(".phase0-media-test-");
  try {
    const previous: Partial<Record<Agent, Result>> = {};
    const request: Lead = {
      _id: "one", title: "React dashboard", excerpt: "Build a React dashboard with a MongoDB integration by next month.",
      source: "fiverr-inbound", url: "https://www.fiverr.com/inbox/example", budgetUsd: 300,
      addedAt: new Date().toISOString(), status: "new", eligibility: "unknown",
    };
    let records = [request, { ...request, _id: "two", source: "hn" as const, title: "React human-only", eligibility: "human-only" as const }];
    for (const key of agentOrder) {
      const run = await executeAgent(key, {
        input, profile: defaultProfile, previous, mediaDirectory: directory,
        gigs: [{ _id: "example/gig", source: "fiverr", title: "React dashboard", description: "React dashboard with MongoDB", price: 100, currency: "USD" }],
        leads: records,
        signal: AbortSignal.timeout(10_000), async saveLeads(items) { records = items; },
      });
      previous[key] = run.result;
      assert.equal(run.execution.ai.occurred, false);
    }
    assert.equal(Object.keys(previous).length, 7);
    assert.equal(previous.profile!.drafts.length, 0);
    assert.equal(previous.gigs!.gigReview!.existing.length, 1);
    assert.equal(previous.gigs!.gigReview!.newGig, undefined);
    assert.deepEqual(new Set(previous.leads!.leadIds), new Set(["one", "two"]));
    assert.equal(previous.sales!.outcome, "skipped");
    assert.equal(previous.sales!.drafts.length, 0);
    assert.equal(previous.creative!.assets!.length, 2);
    assert.match(previous.campaign!.summary, /2 qualified, 0 drafts, 2 image files/);
    const asset = previous.creative!.assets![0].id;
    const thumbnail = await readFile(join(directory, `${asset}.png`));
    const image = await sharp(thumbnail).metadata();
    assert.deepEqual([image.format, image.width, image.height], ["png", 1280, 769]);
    const artwork = await sharp(thumbnail).resize(500).jpeg().toBuffer();
    const imported = await importArtwork(artwork, directory);
    assert.equal((await sharp(join(directory, `${imported}.png`)).metadata()).width, 1280);
    await assert.rejects(importArtwork(Buffer.from("not media"), directory));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("campaign claims reject out-of-order and stale n8n callbacks and honor pause and stop", () => {
  const record = newCampaign(input);
  const firstRunId = record.runId;
  assert.equal(claim(record, firstRunId, "gigs", "lease"), "busy");
  assert.equal(claim(record, firstRunId, "research", "lease"), "claimed");
  assert.equal(claim(record, firstRunId, "research", "other"), "busy");
  transition(record, "pause");
  assert.equal(claim(record, firstRunId, "research", "other"), "skipped");
  assert.throws(() => transition(record, "resume"), /boundary/);
  record.steps[0].status = "completed";
  transition(record, "resume");
  assert.notEqual(record.runId, firstRunId);
  assert.equal(claim(record, firstRunId, "research", "other"), "skipped");
  assert.equal(claim(record, record.runId, "research", "other"), "skipped");
  assert.equal(claim(record, record.runId, "profile", "other"), "claimed");
  transition(record, "stop");
  assert.equal(record.status, "stopped");
  assert.equal(record.steps.find((step) => step.agent === "profile")?.status, "cancelled");
  assert.equal(claim(record, record.runId, "research", "new"), "skipped");
});

test("public imports deduplicate and produce source-aware rates and a bottleneck recommendation", () => {
  assert.equal(leadId({ title: "A", excerpt: "B", url: "https://example.org/jobs/1?utm_source=email" }),
    leadId({ title: "Edited", excerpt: "Edited", url: "https://example.org/jobs/1#open" }));
  const metrics = readMetricCsv([
    "gig,source,start,end,impressions,clicks,orders",
    "dash,Fiverr,2026-01-01,2026-01-07,80,8,1",
    "dash,Fiverr,2026-01-08,2026-01-14,100,0,0",
    "dash,Fiverr,2026-01-08,2026-01-14,100,0,0",
    "dash,Other,2026-01-08,2026-01-14,,0,0",
  ].join("\n"));
  assert.equal(metrics.length, 3);
  const analysis = analyzeMetrics(metrics);
  assert.equal(analysis[1].baselineEnd, "2026-01-07");
  assert.equal(analysis[1].deltaCtr, -.1);
  assert.match(analysis[1].recommendation, /thumbnail/);
  assert.equal(analysis[2].ctr, null);
});

test("review and export bind to the exact draft and direct seller writes are disabled", async () => {
  const adapter = new ManualSellerExecution();
  const draft = { action: "offer" as const, title: "One", target: "Buyer", content: "USD 300" };
  assert.throws(() => adapter.prepare(draft, undefined), /Approve/);
  assert.equal(adapter.prepare(draft, stableId(draft)).mode, "manual");
  assert.throws(() => adapter.prepare({ ...draft, content: "USD 400" }, stableId(draft)), /Approve/);
  await assert.rejects(adapter.execute("offer"), /Open Fiverr to apply this change/);
});

test("workflow JSON dispatches all seven agents before the completion callback", async () => {
  const flow = JSON.parse(await readFile("workflows/campaign.json", "utf8"));
  const nodeNames = flow.nodes.map((node: { name: string }) => node.name);
  assert.equal(nodeNames.length, 9);
  assert.equal(flow.nodes[0].parameters.authentication, "headerAuth");
  agentOrder.forEach((agent, index) => assert.match(flow.nodes[index + 1].parameters.url, new RegExp(`/steps/${agent}`)));
  assert.match(flow.nodes.at(-1).parameters.url, /\/finish/);
  for (let index = 0; index < nodeNames.length - 1; index++) assert.equal(flow.connections[nodeNames[index]].main[0][0].node, nodeNames[index + 1]);
});

test("comparable selection scores packages before trimming a seller's bounded results", () => {
  const common = { source: "fiverr" as const, currency: "USD", price: 80 };
  const gigs = ["Data entry and reporting", "Python bot", "Build React dashboard"].map((name, index) => ({
    ...common, _id: String(index), title: name, description: name,
  }));
  const list = rankComparables(gigs, "MERN React dashboards");
  assert.deepEqual(list.map(({ _id }) => _id), ["2"]);
});
