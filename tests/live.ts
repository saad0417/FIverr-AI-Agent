import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MongoClient } from "mongodb";
import sharp from "sharp";
import { agentOrder, readyStep, type Campaign } from "../src/domain.ts";
import { marketSnapshot, publishedGigs } from "../src/marketplace.ts";
import { discoverHn, discoverRemotive, qualifyLead } from "../src/leads.ts";
import { defaultProfile } from "../src/domain.ts";
import { runCodexDetailed } from "../src/codex.ts";
import { z } from "zod";
import { checkCodex } from "../phase0/codex.ts";
import { dashboardPort, defaultMongoPort, readN8nPort } from "../src/local-ports.ts";
import { dashboardKeyPath } from "../src/local-access.ts";

const app = `http://127.0.0.1:${dashboardPort}`;
const workflowKey = await readFile("data/workflow-key", "utf8").then((value) => value.trim(), () => "");
const http = (url: string, options?: RequestInit) => fetch(url, { redirect: "error", ...options, signal: AbortSignal.timeout(5_000) });
const appHealth = http(`${app}/api/health`, { headers: { "x-fiverr-workflow-key": workflowKey } }).then(async (response) => {
  assert(response.ok, `Express health returned HTTP ${response.status}`);
  const data = await response.json();
  const n8nPort = readN8nPort(String(data.n8nPort), "n8n health port");
  const brokerPort = readN8nPort(data.brokerPort?.toString(), "n8n broker port");
  const mongoPort = readN8nPort(String(data.mongoPort), "MongoDB health port");
  assert(n8nPort && data.mongo === "ok", "Express health did not report MongoDB and the n8n port.");
  return { n8n: `http://127.0.0.1:${n8nPort}`, brokerPort, mongoPort };
});
const failures: string[] = [];
async function run(label: string, fn: () => Promise<string>) {
  try { console.log(`PASS ${label} — ${await fn()}`); }
  catch (error) {
    failures.push(label);
    const failure = error instanceof Error ? error : new Error(String(error));
    console.error(`FAIL ${label} — ${failure.message}${failure.cause instanceof Error ? ` (${failure.cause.message})` : ""}`);
  }
}

await Promise.all([
  run("MongoDB loopback ping", async () => {
    const uri = process.env.FIVERR_MONGODB_URI ?? await appHealth.then(
      ({ mongoPort }) => `mongodb://127.0.0.1:${mongoPort ?? defaultMongoPort}/`,
      () => `mongodb://127.0.0.1:${defaultMongoPort}/`,
    );
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000, directConnection: true });
    try { assert.equal((await client.db("admin").command({ ping: 1 })).ok, 1); return "ok: 1"; }
    finally { await client.close(); }
  }),
  run("Official Fiverr MCP and published gigs", async () => {
    const result = await publishedGigs();
    assert(result.complete && result.gigs.length);
    return `${result.gigs.length} published gigs`;
  }),
  run("Keyless Codex SDK structured audit", async () => {
    await checkCodex(() => console.log("Codex produced model text."));
    return "ChatGPT-authenticated inference returned validated audit JSON";
  }),
  run("Official Fiverr profile and comparable packages", async () => {
    const result = await marketSnapshot("React and MERN business dashboard development", true, AbortSignal.timeout(28_000));
    const issue = result.traces.filter((trace) => trace.status === "blocked").map((trace) => trace.detail).join("; ");
    assert(result.data?.profile?.about && result.data.competitors.length > 0, issue || "No comparable listings returned.");
    return `public About plus ${result.data.competitors.length} public comparable listings`;
  }),
  ...([["Hacker News", (signal: AbortSignal) => discoverHn(undefined, signal)], ["Remotive", discoverRemotive]] as const)
    .map(([name, discovery]) => run(`${name} approved live lead intake`, async () => {
      const found = await discovery(AbortSignal.timeout(20_000));
      const qualified = found.map((row) => qualifyLead(row, defaultProfile.skills, [], "MERN dashboard development")).filter((row) => row.status === "qualified");
      for (const lead of qualified.slice(0, 3)) console.log(`Live ${name} lead · ${lead.title} · ${lead.url}`);
      return `${found.length} eligible feed records · ${qualified.length} qualified matches`;
    })),
  run("Codex SDK or documented CLI structured inference", async () => {
    const schema = z.strictObject({ connection: z.literal("ok") });
    const response = await runCodexDetailed('Return JSON {"connection":"ok"}. Do not invoke tools.', z.toJSONSchema(schema, { target: "draft-7" }));
    schema.parse(response.value);
    return `${response.driver} used the existing signed-in allowance`;
  }),
  run("n8n health", async () => {
    const { n8n } = await appHealth;
    const response = await http(`${n8n}/healthz/readiness`);
    assert(response.ok, `HTTP ${response.status}`);
    return `HTTP ${response.status} at ${n8n}`;
  }),
  run("n8n task broker health", async () => {
    const { brokerPort } = await appHealth;
    assert(brokerPort, "Start the application with npm start to configure its task broker.");
    const response = await http(`http://127.0.0.1:${brokerPort}/healthz`);
    assert(response.ok, `HTTP ${response.status}`);
    return `HTTP ${response.status} on port ${brokerPort}`;
  }),
  run("Express health", async () => {
    await appHealth;
    return "Express reached MongoDB";
  }),
]);

await run("n8n to Express authenticated callback", async () => {
  const route = `${(await appHealth).n8n}/webhook/fiverr-connectivity-v1`;
  const key = (await readFile("data/workflow-key", "utf8")).trim();
  const wrong = await http(route, { method: "POST", headers: { "x-fiverr-workflow-key": "invalid" } });
  assert([401, 403].includes(wrong.status), `Expected authentication rejection, got ${wrong.status}.`);
  const callback = await http(route, { method: "POST", headers: { "x-fiverr-workflow-key": key } });
  assert(callback.ok, `HTTP ${callback.status}`);
  assert.equal((await callback.json()).app, "ready");
  return "rejected bad key; forwarded valid callback";
});

if (process.argv.includes("--campaign")) {
  await run("Real n8n campaign with all seven agents", async () => {
    const dashboardKey = (await readFile(dashboardKeyPath, "utf8")).trim();
    const login = await http(`${app}/login`, { method: "POST", redirect: "manual", headers: { origin: app },
      body: new URLSearchParams({ username: "fiverr", password: dashboardKey }) });
    assert.equal(login.status, 303, "Dashboard sign-in failed.");
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
    assert(cookie, "Dashboard sign-in did not set a session.");
    const started = await http(`${app}/api/campaigns`, {
      method: "POST", headers: { "content-type": "application/json", origin: app, cookie },
      body: JSON.stringify({ name: "Local integration smoke test", focus: "React dashboard", marketplace: false, useAi: false, sources: [] }),
    });
    assert(started.ok, `HTTP ${started.status}`);
    const id = (await started.json() as Campaign)._id;
    for (let attempt = 0; attempt < 35; attempt++) {
      const response = await http(`${app}/api/campaigns/${id}`, { headers: { cookie } });
      assert(response.ok);
      const { campaign } = await response.json() as { campaign: Campaign };
      assert(campaign.status !== "failed", campaign.log.at(-1)?.detail ?? "Campaign failed.");
      if (campaign.status === "completed") {
        assert.deepEqual(campaign.steps.filter((step) => readyStep(step.status) && step.execution).map((step) => step.agent), [...agentOrder]);
        const creative = campaign.steps.find((step) => step.agent === "creative");
        assert.equal(creative?.status, "completed-with-results", "Creative did not complete with results.");
        const asset = creative.result?.assets?.[0];
        assert(asset?.origin === "local-layout", "No persisted local thumbnail was produced.");
        const report = campaign.steps.find((step) => step.agent === "campaign")?.result;
        assert(report?.plan?.actions.length && /image files/.test(report.summary), "No actionable campaign report was stored.");
        const download = await http(`${app}/api/assets/${asset.id}`, { headers: { cookie } });
        assert(download.ok && download.headers.get("content-type")?.startsWith("image/png"), "Thumbnail could not be downloaded.");
        const image = await sharp(Buffer.from(await download.arrayBuffer())).metadata();
        assert.deepEqual([image.format, image.width, image.height], ["png", 1280, 769]);
        return "n8n produced a stored campaign report and a downloadable 1280 × 769 PNG";
      }
      await new Promise((done) => setTimeout(done, 1000));
    }
    throw new Error("Campaign did not finish within 35 seconds.");
  });
}
if (failures.length) process.exitCode = 1;
