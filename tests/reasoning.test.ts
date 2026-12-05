import assert from "node:assert/strict";
import { test } from "node:test";
import { executeAgent, type AgentContext } from "../src/agents.ts";
import { defaultProfile, type Evidence, type Lead } from "../src/domain.ts";
import { newGigSchema, reason } from "../src/reasoning.ts";

const sample = { id: "request-1", label: "Confirmed request", observation: "React admin dashboard with CSV export and role access", kind: "confirmed" } satisfies Evidence;
const signal = AbortSignal.timeout(10_000);

test("the cost gate blocks inference before claiming an AI request", async () => {
  const before = process.env.FIVERR_CODEX_RELOAD_OFF;
  process.env.FIVERR_CODEX_RELOAD_OFF = "0";
  try {
    const result = await reason("research", {}, [sample], { enabled: true, signal, claim: async () => { throw new Error("unexpected claim"); } },
      async () => { throw new Error("unexpected inference"); });
    assert.equal(result.ai.status, "blocked");
    assert.equal(result.ai.occurred, false);
  } finally {
    if (before === undefined) delete process.env.FIVERR_CODEX_RELOAD_OFF;
    else process.env.FIVERR_CODEX_RELOAD_OFF = before;
  }
});

test("mocked structured responses reject invented evidence and distinguish cached output from live inference", async () => {
  const before = process.env.FIVERR_CODEX_RELOAD_OFF;
  process.env.FIVERR_CODEX_RELOAD_OFF = "1";
  let invocations = 0;
  try {
    const cache = new Map<string, unknown>();
    const options = { enabled: true, signal, claim: async () => true, cache: {
      get: async (key: string) => cache.get(key), put: async (key: string, value: unknown) => { cache.set(key, value); },
    } };
    const fake = (id: string) => async (_prompt: string, _schema: object, callback?: () => void) => {
      invocations++; callback?.();
      return { driver: "cli" as const, quota: { primaryUsed: 12 }, value: {
        keywords: ["dashboard CSV export"], opportunities: [{ offer: "React reporting dashboard", gap: "CSV scope is explicit", evidence: [id] }], hypotheses: [],
      } };
    };
    assert.equal((await reason("research", {}, [sample], options, fake("invented"))).ai.status, "invalid");
    assert.equal((await reason("research", {}, [sample], options, fake(sample.id))).ai.status, "inferred");
    const reused = await reason("research", {}, [sample], options, fake(sample.id));
    assert.equal(reused.ai.status, "cached");
    assert.equal(reused.ai.occurred, false);
    assert.equal(invocations, 2);
  } finally {
    if (before === undefined) delete process.env.FIVERR_CODEX_RELOAD_OFF;
    else process.env.FIVERR_CODEX_RELOAD_OFF = before;
  }
});

const gigDraft = {
    title: "I will build a React reporting dashboard", category: "Programming & Tech", subcategory: "Web Applications",
    tags: ["react", "dashboard", "mern"], description: "A scoped reporting dashboard with an agreed handoff.",
    packages: ["Basic", "Standard", "Premium"].map((name, idx) => ({ name, deliverables: ["One agreed scope"], usd: 100 + idx * 100, days: 4 + idx, revisions: 1 })),
    faq: [{ question: "Is hosting included?", answer: "Confirm hosting before work starts." }],
    requirements: ["Data sample"], exclusions: ["Ongoing support"], thumbnail: "High contrast reporting motif",
    positioning: "For small teams with CSV workflows", rationale: "Buyer requested CSV", evidence: ["request-1", "skill-2"],
};

test("gig schema checks all three package tiers, prices and complete listing fields", () => {
  assert(newGigSchema.safeParse(gigDraft).success);
  assert(!newGigSchema.safeParse({ ...gigDraft, packages: gigDraft.packages.toReversed() }).success);
  assert(!newGigSchema.safeParse({ ...gigDraft, exclusions: [] }).success);
});

test("Gig Manager uses freshly qualified Lead Hunter evidence without comparable listings", async (t) => {
  const before = process.env.FIVERR_CODEX_RELOAD_OFF;
  process.env.FIVERR_CODEX_RELOAD_OFF = "1";
  t.after(() => {
    if (before === undefined) delete process.env.FIVERR_CODEX_RELOAD_OFF;
    else process.env.FIVERR_CODEX_RELOAD_OFF = before;
  });
  const lead: Lead = { _id: "fresh", title: "React CSV export", excerpt: sample.observation, source: "remotive",
    status: "qualified", url: "https://remotive.com/remote-jobs/software-dev/example", addedAt: new Date().toISOString(), eligibility: "unknown" };
  const { result, execution } = await executeAgent("gigs", {
    input: { name: "One acquisition run", focus: "React dashboard", marketplace: true, useAi: true, objective: "complete" },
    profile: defaultProfile, gigs: [], leads: [{ ...lead, _id: "irrelevant", excerpt: "Unrelated mechanical drafting" }, lead],
    previous: { leads: { summary: "Found a fresh qualified request", findings: [], drafts: [], leadIds: [lead._id] } },
    saveLeads: async () => {}, signal, reasoning: { signal, enabled: true, claim: async () => true },
    invokeForTest: async (prompt, _, callback) => {
      assert.match(prompt, /role access/);
      assert.doesNotMatch(prompt, /mechanical drafting/);
      callback?.();
      return { driver: "cli", quota: { primaryUsed: 10 }, value: { edits: [], newGig: gigDraft } };
    },
  });
  assert.equal(result.outcome, "awaiting-approval");
  assert.equal(result.gigReview?.newGig?.title, gigDraft.title);
  assert.equal(execution.evidence.find((item) => item.id === "request-1")?.url, lead.url);
});

test("sales consumes qualified IDs, validates per-request grounding and excludes human-only channels using a mocked model", async () => {
  const before = process.env.FIVERR_CODEX_RELOAD_OFF;
  process.env.FIVERR_CODEX_RELOAD_OFF = "1";
  try {
    const lead: Lead = { _id: "buyer", title: "React dashboard", excerpt: sample.observation, source: "fiverr-inbound",
      status: "qualified", url: "https://www.fiverr.com/inbox/example", addedAt: new Date().toISOString(), eligibility: "unknown", budgetUsd: 250 };
    const ctx: AgentContext = {
      input: { name: "Fixture", focus: "React dashboard", marketplace: false, useAi: true, objective: "clients" },
      profile: { ...defaultProfile, portfolio: ["Internal inventory dashboard with CSV exports"] },
      gigs: [], leads: [lead, { ...lead, _id: "human", source: "hn", eligibility: "human-only" }],
      previous: { leads: { summary: "Qualified", findings: [], drafts: [], leadIds: ["buyer", "human"] } },
      saveLeads: async () => {}, signal, shareBuyerText: true, reasoning: { signal, enabled: true, claim: async () => true },
      invokeForTest: async (prompt, _, callback) => {
        assert.match(prompt, /CSV export/);
        assert.match(prompt, /Internal inventory dashboard/);
        assert(!prompt.includes('"human"'));
        callback?.();
        return { driver: "cli", quota: { primaryUsed: 15 }, value: { proposals: [
          { id: "buyer", reply: "I can scope a role-restricted reporting page with CSV export.", questions: ["Which roles can export?"],
            quoteUsd: 230, priceReason: "Estimated for one page after confirming data access.", scope: "One reporting page with CSV download and role access",
            deliveryDays: 5, exclusions: ["Hosting changes"], followUp: null, evidence: ["request-1", "work-1"] },
        ], exclusions: [] } };
      },
    };
    const privateRun = await executeAgent("sales", { ...ctx, shareBuyerText: false,
      invokeForTest: async () => { throw new Error("Private buyer text must not reach the model."); } });
    assert.equal(privateRun.result.outcome, "skipped");
    assert.equal(privateRun.execution.ai.occurred, false);
    assert(!JSON.stringify(privateRun).includes(sample.observation));
    const { result, execution } = await executeAgent("sales", ctx);
    assert.equal(result.outcome, "awaiting-approval");
    assert.equal(result.drafts.length, 2);
    assert.match(result.drafts[0].content, /CSV export/);
    assert.equal(result.drafts[0].leadId, "buyer");
    assert.equal(execution.ai.status, "inferred");
  } finally {
    if (before === undefined) delete process.env.FIVERR_CODEX_RELOAD_OFF;
    else process.env.FIVERR_CODEX_RELOAD_OFF = before;
  }
});
