import { randomUUID } from "node:crypto";
import { executeAgent } from "./agents.ts";
import { agentOrder, campaignInput, defaultProfile, defaults, readyStep, sellerName, type Agent, type Campaign, type CampaignInput, type Lead, type Objective, type Step, type ToolRun } from "./domain.ts";
import { analyzeMetrics } from "./metrics.ts";
import type { FiverrSellerApi } from "./seller-api.ts";
import { syncSellerInquiries } from "./seller-work.ts";
import type { Store } from "./store.ts";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const now = () => new Date().toISOString();
const maxAttempts = 3;
const leaseLength = 145_000;
const writeLog = (campaign: Campaign, detail: string) => {
  campaign.updatedAt = now();
  campaign.log = [...campaign.log, { at: campaign.updatedAt, detail }].slice(-250);
};
const leased = (step: Step) => step.status === "running" && (step.leaseUntil ?? 0) > Date.now();
const endLease = (step: Step) => {
  delete step.lease;
  delete step.leaseUntil;
};

const planned: Record<Objective, Agent[]> = {
  complete: [...agentOrder], clients: ["research", "leads", "sales", "campaign"],
  profile: ["research", "profile", "gigs", "creative", "campaign"],
  research: ["research", "leads", "campaign"], generate: ["research", "leads", "gigs", "creative", "campaign"],
  improve: ["research", "gigs", "creative", "campaign"], performance: ["campaign"],
};
const emptyExecution = (input: string, startedAt: string, next: string, limitations: string[] = []) => ({
  input, tools: [], evidence: [], ai: { status: "unused" as const, occurred: false }, records: 0,
  ms: Math.max(0, Date.now() - Date.parse(startedAt)), limitations, next, startedAt,
});
export function newCampaign(input: CampaignInput): Campaign {
  const createdAt = now();
  const parsed = campaignInput.parse(input);
  const active = planned[parsed.objective];
  return {
    _id: randomUUID(), input: parsed, status: "queued", revision: 0, runId: randomUUID(), aiCalls: 0,
    steps: agentOrder.map((agent) => active.includes(agent) ? { agent, status: "pending", attempts: 0 } : {
      agent, status: "skipped", attempts: 0, finishedAt: createdAt,
      execution: emptyExecution(input.focus, createdAt, "Choose a campaign objective that includes this agent.", ["This step is outside the selected objective."]),
    }),
    createdAt, updatedAt: createdAt, log: [{ at: createdAt, detail: "Campaign requested by user." }],
  };
}

export function transition(campaign: Campaign, action: "pause" | "resume" | "stop") {
  if (["completed", "stopped"].includes(campaign.status)) throw new HttpError(409, "This campaign is closed.");
  if (action === "pause") {
    if (!["queued", "running"].includes(campaign.status)) throw new HttpError(409, "Only an active campaign can be paused.");
    campaign.status = "paused";
  } else if (action === "stop") {
    campaign.status = "stopped";
    campaign.runId = randomUUID();
    for (const step of campaign.steps.filter((step) => ["running", "pending"].includes(step.status))) {
      step.status = "cancelled";
      step.finishedAt = now();
      step.execution = emptyExecution(campaign.input.focus, step.startedAt ?? step.finishedAt, "Start a new campaign to run this step.", ["Run stopped by the user."]);
      endLease(step);
    }
  } else {
    if (campaign.steps.some(leased)) throw new HttpError(409, "Wait for the current step to reach its boundary before resuming.");
    if (campaign.status === "queued" && Date.now() - Date.parse(campaign.updatedAt) < 20_000) {
      throw new HttpError(409, "n8n is still dispatching this run. Pause it first or try again shortly.");
    }
    campaign.status = "queued";
    campaign.runId = randomUUID();
    for (const step of campaign.steps.filter((step) => ["running", "failed"].includes(step.status))) {
      step.status = "pending";
      step.attempts = 0;
      delete step.error;
      endLease(step);
    }
  }
  writeLog(campaign, `User requested ${action}.`);
}

export function claim(campaign: Campaign, runId: string, agent: Agent, lease: string) {
  const step = campaign.steps.find((entry) => entry.agent === agent);
  if (!step || campaign.runId !== runId || !["queued", "running"].includes(campaign.status) || readyStep(step.status)) return "skipped";
  if (leased(step) || agentOrder.slice(0, agentOrder.indexOf(agent)).some((earlier) =>
    !campaign.steps.some((entry) => entry.agent === earlier && readyStep(entry.status)))) return "busy";
  if (step.attempts >= maxAttempts) {
    step.status = "failed";
    step.error = "Retry limit reached after the previous lease expired.";
    step.execution = emptyExecution(campaign.input.focus, step.startedAt ?? now(), "Resume the campaign to retry.", [step.error]);
    endLease(step);
    campaign.status = "failed";
    writeLog(campaign, `${agent} exceeded its retry budget.`);
    return "exhausted";
  }
  step.attempts++;
  step.status = "running";
  step.startedAt = now();
  step.lease = lease;
  step.leaseUntil = Date.now() + leaseLength;
  campaign.status = "running";
  writeLog(campaign, `${agent} started, attempt ${step.attempts}.`);
  return "claimed";
}

export class CampaignService {
  store: Store;
  dispatchWorkflow: (campaign: Campaign) => Promise<void>;
  active = new Map<string, AbortController>();
  sourceFlights = new Map<string, Promise<Lead[]>>();
  private launching = false;
  private readonly seller?: FiverrSellerApi;
  constructor(store: Store, dispatch: (campaign: Campaign) => Promise<void>, seller?: FiverrSellerApi) {
    this.store = store;
    this.dispatchWorkflow = dispatch;
    this.seller = seller;
  }

  async update<T>(id: string, update: (campaign: Campaign) => T) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const record = await this.store.campaigns.findOne({ _id: id });
      if (!record) throw new HttpError(404, "Campaign not found.");
      const revision = record.revision;
      const value = update(record);
      record.revision++;
      const saved = await this.store.campaigns.replaceOne({ _id: id, revision }, record);
      if (saved.matchedCount) return { record, value };
    }
    throw new HttpError(409, "The campaign changed concurrently. Retry the action.");
  }

  async start(input: CampaignInput) {
    return this.withLaunchSlot(undefined, async () => {
      const campaign = newCampaign(input);
      await this.store.campaigns.insertOne(campaign);
      return this.dispatch(campaign);
    });
  }

  private async withLaunchSlot<T>(excluding: string | undefined, launch: () => Promise<T>) {
    if (this.launching) throw new HttpError(409, "A campaign is being dispatched. Try again shortly.");
    this.launching = true;
    try {
      const count = await this.store.campaigns.countDocuments({
        $or: [
          { status: { $in: ["queued", "running"] } },
          { status: "paused", steps: { $elemMatch: { status: "running", leaseUntil: { $gt: Date.now() } } } },
        ],
        ...(excluding ? { _id: { $ne: excluding } } : {}),
      }, { limit: 1 });
      if (count) throw new HttpError(409, "A campaign is already active. Pause or stop it before starting another.");
      return await launch();
    } finally {
      this.launching = false;
    }
  }

  async readSource(name: string, hours: number, read: () => Promise<Lead[]>) {
    const key = `source:${name}`;
    const cached = await this.store.cache.findOne({ _id: key, expiresAt: { $gt: new Date() } });
    if (cached?.error) throw new Error(`Recent source failure (cooldown applies). ${cached.error}`);
    if (cached && Array.isArray(cached.value)) return { records: cached.value as Lead[], cached: true };
    const running = this.sourceFlights.get(key);
    if (running) return { records: await running, cached: true };
    const task = (async () => {
      const expiresAt = new Date(Date.now() + hours * 3_600_000);
      try {
        const rows = await read();
        await this.store.cache.replaceOne({ _id: key }, { value: rows, expiresAt }, { upsert: true });
        return rows;
      } catch (error) {
        if (!(error instanceof Error && error.name === "AbortError")) {
          await this.store.cache.replaceOne({ _id: key }, { error: safeError(error), expiresAt }, { upsert: true });
        }
        throw error;
      }
    })();
    this.sourceFlights.set(key, task);
    try { return { records: await task, cached: false }; }
    finally { this.sourceFlights.delete(key); }
  }

  async saveQualified(items: Lead[]) {
    if (!items.length) return;
    await this.store.leads.bulkWrite(items.map(({ _id, match, status, ...facts }) => ({
      updateOne: {
        filter: { _id },
        update: [{ $set: {
          ...Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)
            .map(([field, value]) => [field, { $ifNull: [`$${field}`, { $literal: value }] }])),
          match: { $literal: match },
          status: { $cond: [{ $in: [{ $ifNull: ["$status", "discovered"] }, ["discovered", "new"]] }, status, "$status"] },
        } }],
        upsert: true,
      },
    })), { ordered: false });
  }

  async control(id: string, action: "pause" | "resume" | "stop") {
    if (action === "resume") return this.withLaunchSlot(id, async () => {
      const { record } = await this.update(id, (campaign) => transition(campaign, action));
      return this.dispatch(record);
    });
    const { record } = await this.update(id, (campaign) => transition(campaign, action));
    if (action === "stop") this.active.get(id)?.abort();
    return record;
  }

  async dispatch(campaign: Campaign) {
    try {
      await this.dispatchWorkflow(campaign);
      return (await this.store.campaigns.findOne({ _id: campaign._id })) ?? campaign;
    } catch (error) {
      return (await this.update(campaign._id, (current) => {
        if (current.runId === campaign.runId && current.status === "queued") {
          current.status = "failed";
          writeLog(current, `n8n dispatch failed. ${safeError(error)}`);
        }
      })).record;
    }
  }

  private async refreshInbox(signal: AbortSignal): Promise<ToolRun | undefined> {
    const seller = this.seller;
    if (!seller || !(await seller.status()).inboxEnabled) return;
    const started = Date.now();
    const tool = { name: "Connected Fiverr inbox", source: "https://www.fiverr.com/inbox" };
    try {
      const result = await syncSellerInquiries(this.store, seller, AbortSignal.any([signal, AbortSignal.timeout(20_000)]));
      return { ...tool, status: result.found ? "ok" : result.failed ? "blocked" : "empty", ms: Date.now() - started,
        count: result.found, detail: `Checked ${result.checked} recent conversations; ${result.imported} new inquiries; ${result.failed} failed reads.` };
    } catch (error) {
      signal.throwIfAborted();
      return { ...tool, status: "blocked", ms: Date.now() - started, detail: safeError(error) };
    }
  }

  async step(id: string, runId: string, agent: Agent) {
    const lease = randomUUID();
    const { record, value } = await this.update(id, (current) => claim(current, runId, agent, lease));
    if (value !== "claimed") return value;
    const abort = new AbortController();
    this.active.set(id, abort);
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(124_000)]);
    try {
      const inboxCheck = agent === "leads" && record.input.marketplace && ["complete", "clients"].includes(record.input.objective ?? "complete")
        ? await this.refreshInbox(signal) : undefined;
      const [profile, gigs, leads, metrics, history, savedPublicProfile, operatorSettings] = await Promise.all([
        this.store.profile.findOne({ _id: "seller" }),
        this.store.gigs.find().limit(100).toArray(),
        this.store.leads.find().sort({ addedAt: -1 }).limit(150).toArray(),
        agent === "campaign" ? this.store.metrics.find().sort({ end: -1 }).limit(100).toArray() : [],
        agent === "campaign" ? this.store.campaigns.find({ _id: { $ne: id } }).sort({ createdAt: -1 }).limit(4)
          .project<Campaign>({ "input.name": 1, status: 1, "steps.agent": 1, "steps.result.leadIds": 1 }).toArray() : [],
        agent === "profile" ? this.store.publicProfiles.findOne({ _id: sellerName }) : null,
        record.input.useAi || ["leads", "sales"].includes(agent) ? this.store.settings.findOne({ _id: "operator" }) : null,
      ]);
      signal.throwIfAborted();
      const approved = agent === "leads" ? operatorSettings?.sources ?? [] : undefined;
      const requestedSources = new Set(record.input.sources ?? []);
      if (record.input.hnThread) requestedSources.add("hn");
      const discoveryRemoved = approved ? [...requestedSources].filter((source) => !approved.includes(source)) : [];
      const input = approved ? {
        ...record.input, sources: [...requestedSources].filter((source) => approved.includes(source)),
        hnThread: approved.includes("hn") ? record.input.hnThread : undefined,
      } : record.input;
      const priorStop = record.steps.map((step) => step.execution?.ai).find((ai) => ai?.status === "blocked" && ai.detail &&
        /quota is exhausted|allowance is unavailable|included usage is unavailable|credit balance|user namespace|not in ChatGPT mode|confirm the existing ChatGPT Plus plan|preflight exited/i.test(ai.detail))?.detail;
      const claimAi = async (correction = false) => (await this.update(id, (current) => {
        if (current.runId !== runId || !current.steps.some((step) => step.lease === lease)) return false;
        const pending = correction ? current.steps.filter((step) => step.status === "pending" &&
          (step.agent !== "campaign" || current.input.objective === "performance")).length : 0;
        if ((current.aiCalls ?? 0) + pending >= (current.input.aiMax ?? defaults.aiMax)) return false;
        current.aiCalls = (current.aiCalls ?? 0) + 1;
        return true;
      })).value;
      const context = {
        input, discoveryRemoved, inboxCheck, shareBuyerText: operatorSettings?.shareBuyerText === true,
        profile: profile ?? defaultProfile,
        savedPublicProfile: savedPublicProfile ?? undefined,
        gigs, leads, signal,
        performance: analyzeMetrics(metrics).slice(0, 5).map((row) => `Performance · ${row.gig} · ${row.end} · ${row.recommendation}`),
        previousCampaigns: history.map((run) => ({ goal: run.input.name, outcome: run.status,
          matches: run.steps.find((step) => step.agent === "leads")?.result?.leadIds?.length ?? 0 })),
        pipeline: { contacted: leads.filter((lead) => ["contacted", "responded", "negotiating", "won", "replied"].includes(lead.status)).length,
          won: leads.filter((lead) => lead.status === "won").length },
        previous: Object.fromEntries(record.steps.filter((step) => step.result).map((step) => [step.agent, step.result])),
        saveLeads: async (items: typeof leads) => {
          signal.throwIfAborted();
          await this.saveQualified(items);
        },
        readSource: this.readSource.bind(this),
        reasoning: {
          enabled: record.input.useAi,
          signal,
          stopReason: priorStop,
          costConfirmed: operatorSettings?.codexCostConfirmed === true,
          claim: claimAi,
          claimRepair: agent === "profile" || agent === "gigs" || agent === "sales" ? () => claimAi(true) : undefined,
          cache: {
            get: async (key: string) => (await this.store.cache.findOne({ _id: `ai:${key}`, expiresAt: { $gt: new Date() } }))?.value,
            put: async (key: string, value: unknown) => {
              const _id = `ai:${key}`;
              await this.store.cache.replaceOne({ _id }, { value, expiresAt: new Date(Date.now() + 3 * 86_400_000) }, { upsert: true });
            },
          },
        },
      };
      const { result, execution } = await executeAgent(agent, context);
      signal.throwIfAborted();
      const saved = await this.update(id, (current) => {
        const step = current.steps.find((entry) => entry.lease === lease);
        if (current.runId !== runId || !step) return false;
        step.status = result.outcome ?? "completed-with-results";
        step.result = result;
        step.execution = execution;
        step.finishedAt = now();
        delete step.error;
        endLease(step);
        writeLog(current, `${agent} · ${step.status} · ${execution.records} records · AI ${execution.ai.status} · ${execution.ms} ms.`);
        return true;
      });
      if (saved.value && agent === "research") {
        try {
          const publicGigs = result.gigs?.filter((gig) => gig.source === "fiverr") ?? [];
          if (publicGigs.length) await this.store.gigs.bulkWrite(publicGigs.map((gig) => ({
            replaceOne: { filter: { _id: gig._id }, replacement: gig, upsert: true },
          })));
          if (result.inventoryComplete) await this.store.gigs.updateMany({
            source: "fiverr", _id: { $regex: `^${sellerName}/`, $nin: publicGigs.map((gig) => gig._id) },
          }, { $set: { listingState: "not-in-last-snapshot" } });
          if (result.publicProfile) await this.store.publicProfiles.updateOne({ _id: sellerName }, { $set: result.publicProfile }, { upsert: true });
        } catch (error) {
          await this.update(id, (current) => writeLog(current, `Public snapshot index could not be refreshed. The step retained its results. ${safeError(error)}`));
        }
      }
      if (saved.value && agent === "sales") {
        const leadIds = [...new Set(result.drafts.flatMap((draft) => draft.leadId ? [draft.leadId] : []))];
        if (leadIds.length) await this.store.leads.updateMany({ _id: { $in: leadIds }, status: { $in: ["discovered", "qualified"] } },
          { $set: { status: "proposal-prepared" } }).catch(() => {});
      }
      return saved.value ? "completed" : "skipped";
    } catch (error) {
      return (await this.update(id, (current) => {
        const step = current.steps.find((entry) => entry.lease === lease);
        if (current.runId !== runId || !step) return "skipped";
        const exhausted = step.attempts >= maxAttempts;
        const paused = current.status === "paused";
        step.status = exhausted ? "failed" : "pending";
        step.error = safeError(error);
        step.execution = emptyExecution(current.input.focus, step.startedAt ?? now(), "Resume the campaign to retry.", [step.error]);
        endLease(step);
        if (exhausted && !paused) current.status = "failed";
        writeLog(current, `${agent} failed on attempt ${step.attempts}. ${step.error}`);
        return exhausted || paused ? "failed" : "retry";
      })).value;
    } finally {
      if (this.active.get(id) === abort) this.active.delete(id);
    }
  }

  async finish(id: string, runId: string) {
    return (await this.update(id, (campaign) => {
      if (campaign.runId !== runId || !["running", "queued"].includes(campaign.status)) return;
      if (campaign.steps.every((step) => readyStep(step.status))) {
        campaign.status = "completed";
        const blocked = campaign.steps.filter((step) => step.status === "blocked").length;
        writeLog(campaign, blocked ? `Campaign finished with ${blocked} blocked steps. Available results are saved.`
          : "n8n completed the campaign. Open its report and review the available drafts.");
      } else {
        campaign.status = "failed";
        writeLog(campaign, "n8n finished with incomplete steps. Resume to retry.");
      }
    })).record.status;
  }
}

function safeError(error: unknown) {
  return (error instanceof Error ? error.message : "Unexpected error").replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[MongoDB URI]").slice(0, 350);
}
