import assert from "node:assert/strict";
import { test } from "node:test";
import { executeAgent, type AgentContext } from "../src/agents.ts";
import { defaultProfile, type Evidence, type Lead } from "../src/domain.ts";
import { newGigSchema, reason } from "../src/reasoning.ts";
import { creditReloadOff, includedQuota } from "../src/codex.ts";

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

test("saved confirmation allows included drafting, with launcher overrides and paid-credit safeguards", async (t) => {
  const keys = ["FIVERR_CODEX_RELOAD_OFF", "FIVERR_PHASE0_CREDIT_RELOAD_OFF"];
  const original = keys.map((key) => [key, process.env[key]] as const);
  t.after(() => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const key of keys) delete process.env[key];
  assert.equal(creditReloadOff(), false);
  const options = { enabled: true, costConfirmed: true, signal, claim: async () => true };
  const value = { keywords: [], hypotheses: [], opportunities: [] };
  const result = await reason("research", {}, [sample], options, async (_, __, callback, _signal, _mode, confirmed) => {
    assert.equal(confirmed, true);
    callback?.();
    return { driver: "cli", quota: { primaryUsed: 12 }, value };
  });
  assert.deepEqual(result.value, value);
  process.env.FIVERR_CODEX_RELOAD_OFF = "0";
  assert.equal(creditReloadOff(true), false);
  const quota = { primary: { usedPercent: 12 }, limitId: "codex" };
  assert.equal(includedQuota({ ordinaryUsageAllowed: true, rateLimits: quota }).primaryUsed, 12);
  assert.throws(() => includedQuota({ ordinaryUsageAllowed: false, rateLimits: quota }), /included usage is unavailable/);
  assert.throws(() => includedQuota({ rateLimits: { ...quota, credits: { hasCredits: true, unlimited: false } } }), /available credit balance/);
});

test("Profile and Gig Manager save labelled drafts from confirmed facts when Codex is paused", async (t) => {
  const original = process.env.FIVERR_CODEX_RELOAD_OFF;
  process.env.FIVERR_CODEX_RELOAD_OFF = "0";
  t.after(() => {
    if (original === undefined) delete process.env.FIVERR_CODEX_RELOAD_OFF;
    else process.env.FIVERR_CODEX_RELOAD_OFF = original;
  });
  const observed = { title: "Full-stack developer", about: "I build MERN dashboards.", skills: ["React"],
    observedAt: new Date().toISOString(), source: "https://www.fiverr.com/saadakhtar680" };
  const ctx: AgentContext = {
    input: { name: "Full campaign", focus: "React dashboard", marketplace: true, useAi: true },
    profile: defaultProfile, gigs: [{ _id: "saadakhtar680/react-dashboard", source: "fiverr", title: "Build a React dashboard",
      price: 80, currency: "USD", description: "MERN dashboard with a REST API" }], leads: [],
    previous: { research: { summary: "Fiverr lookup complete", findings: [], drafts: [], publicProfile: observed } },
    saveLeads: async () => {}, signal, reasoning: { signal, enabled: true, claim: async () => { throw new Error("unexpected AI request"); } },
  };
  const [profile, gigs] = await Promise.all([executeAgent("profile", ctx), executeAgent("gigs", ctx)]);
  for (const manager of [profile, gigs]) {
    assert.equal(manager.result.outcome, "awaiting-approval");
    assert.equal(manager.execution.ai.status, "blocked");
    assert.match(manager.execution.ai.detail ?? "", /Settings/);
    assert.equal(manager.result.drafts.length, 1);
    assert.equal(manager.result.drafts[0].origin, "local-evidence");
    assert.equal(manager.execution.ai.occurred, false);
  }
  assert.equal(profile.result.profileReview?.before, observed.about);
  assert.match(profile.result.profileReview?.after ?? "", /MERN web applications/);
  assert.equal(gigs.result.gigReview?.existing.length, 1);
  assert.match(gigs.result.drafts[0].content, /Suggested title\nI will build a MERN dashboard/);
});

test("invalid Codex responses still yield distinct existing-gig drafts and an evidence-backed new offer", async (t) => {
  const before = process.env.FIVERR_CODEX_RELOAD_OFF;
  process.env.FIVERR_CODEX_RELOAD_OFF = "1";
  t.after(() => { if (before === undefined) delete process.env.FIVERR_CODEX_RELOAD_OFF; else process.env.FIVERR_CODEX_RELOAD_OFF = before; });
  const packages = ["Basic", "Standard", "Premium"].map((tier, index) => ({
    tier, price: [80, 150, 300][index], currency: "USD", title: tier, description: "Published MERN dashboard package",
  }));
  const ctx: AgentContext = {
    input: { name: "Full campaign", focus: "MERN dashboards", marketplace: true, useAi: true }, profile: defaultProfile,
    gigs: ["Build a MERN website", "Full-stack web developer"].map((title, index) => ({ _id: `saadakhtar680/example-${index}`, title,
      source: "fiverr", price: 80, currency: "USD", description: "MERN websites and admin dashboards.", packages })),
    leads: [], previous: { research: { summary: "Public evidence", findings: [], drafts: [], comparisons: [{
      title: "Build a MERN admin dashboard", url: "https://www.fiverr.com/example/mern-dashboard", currency: "USD", price: 80,
      observation: "Comparable package scope", packages,
    }] } }, saveLeads: async () => {}, signal, reasoning: { signal, enabled: true, claim: async () => true },
    invokeForTest: async (_, __, report) => {
      report?.();
      return { driver: "cli", quota: { primaryUsed: 25 }, value: { edits: "invalid shape", newGig: "unverified claim" } };
    },
  };
  const result = await executeAgent("gigs", ctx);
  assert.equal(result.execution.ai.status, "invalid");
  assert.equal(result.result.outcome, "awaiting-approval");
  assert.equal(result.result.drafts.filter(({ origin }) => origin === "local-evidence").length, 3);
  assert.match(result.result.drafts[0].content, /Suggested title\nI will build a MERN website/);
  assert.match(result.result.drafts[1].content, /Suggested title\nI will build a MERN dashboard/);
  assert.match(result.result.drafts[0].content, /Premium · USD 300/);
  assert.deepEqual(result.result.gigReview?.newGig?.packages.map(({ usd }) => usd), [80, 150, 300]);
  assert.deepEqual(result.result.gigReview?.newGig?.evidence, ["skill-1", "gig-1", "market-1"]);
  assert(!JSON.stringify(result.result).includes("unverified claim"));
  const withoutMarket = await executeAgent("gigs", { ...ctx, previous: {} });
  assert.equal(withoutMarket.result.drafts.length, 2);
  assert.equal(withoutMarket.result.gigReview?.newGig, undefined);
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
    const rejected = await reason("research", {}, [sample], options, fake("invented"));
    assert.equal(rejected.ai.status, "invalid");
    assert.match(rejected.ai.detail ?? "", /outside the supplied list/);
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

test("profile drafts carry field limits and retry a rejected answer only once within the saved request budget", async (t) => {
  const before = process.env.FIVERR_CODEX_RELOAD_OFF;
  process.env.FIVERR_CODEX_RELOAD_OFF = "1";
  t.after(() => { if (before === undefined) delete process.env.FIVERR_CODEX_RELOAD_OFF; else process.env.FIVERR_CODEX_RELOAD_OFF = before; });
  let attempts = 0;
  let repairs = 0;
  const options = { enabled: true, signal, claim: async () => true, claimRepair: async () => { repairs++; return true; } };
  const reply = { about: "I build admin dashboards with React.", skills: ["React"], portfolio: [], rationale: ["Focuses on the buyer's task"], evidence: [sample.id] };
  const result = await reason("profile", {}, [sample], options, async (prompt, raw, report) => {
    const schema = raw as { properties: { about: { description: string }; evidence: { items: { enum: string[] } } } };
    assert.match(schema.properties.about.description, /at most 600 characters/);
    assert.deepEqual(schema.properties.evidence.items.enum, [sample.id]);
    attempts++;
    if (attempts === 2) assert.match(prompt, /about \(maximum 600 characters\)/);
    report?.();
    return { driver: "cli", quota: { primaryUsed: 10 }, usage: { input: 100, cachedInput: 0, output: 50 },
      value: attempts === 1 ? { ...reply, about: "x".repeat(601) } : reply };
  });
  assert.equal(attempts, 2);
  assert.equal(repairs, 1);
  assert.equal(result.value?.about, reply.about);
  assert.match(result.ai.detail ?? "", /one correction/);
  assert.deepEqual(result.ai.usage, { input: 200, cachedInput: 0, output: 100 });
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

test("one invalid new gig does not discard a valid edit from the same response", async (t) => {
  const before = process.env.FIVERR_CODEX_RELOAD_OFF;
  process.env.FIVERR_CODEX_RELOAD_OFF = "1";
  t.after(() => { if (before === undefined) delete process.env.FIVERR_CODEX_RELOAD_OFF; else process.env.FIVERR_CODEX_RELOAD_OFF = before; });
  const edit = { id: "existing-gig", title: "Build a reporting dashboard", description: "React dashboard with CSV export.",
    tags: ["dashboard"], packageChanges: [], rationale: "Uses the confirmed reporting requirement", evidence: [sample.id] };
  const output = await reason("gigs", {}, [sample], { enabled: true, signal, claim: async () => true }, async () => ({
    driver: "cli", quota: { primaryUsed: 12 }, value: {
      edits: [edit, { ...edit, id: "wrong-gig", evidence: ["invented"] }], newGig: { ...gigDraft, packages: [] },
    },
  }));
  assert.deepEqual(output.value, { edits: [edit], newGig: null });
  assert.match(output.ai.detail ?? "", /Kept the drafts that passed validation/);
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
