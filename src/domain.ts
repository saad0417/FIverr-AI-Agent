import { createHash } from "node:crypto";
import { z } from "zod";

export const sellerName = "saadakhtar680";
export const agentOrder = ["research", "profile", "leads", "gigs", "creative", "sales", "campaign"] as const;
export type Agent = typeof agentOrder[number];
export const agentLabels: Record<Agent, string> = {
  profile: "Profile Manager",
  research: "Market Research Agent",
  gigs: "Gig Manager",
  creative: "Creative Agent",
  leads: "Lead Hunter",
  sales: "Sales Agent",
  campaign: "Campaign Manager",
};
export const nicheTerms = ["mern", "react", "node.js", "mongodb", "three.js", "3d website", "ai automation", "dashboard", "web app", "website"];
export const objectiveLabels = {
  complete: "Run a complete acquisition campaign",
  clients: "Find new clients",
  profile: "Optimize my Fiverr account",
  research: "Research new gig opportunities",
  generate: "Generate new gigs",
  improve: "Improve existing gigs",
  performance: "Analyze account performance",
} as const;
export type Objective = keyof typeof objectiveLabels;
export const objectives = Object.keys(objectiveLabels) as [Objective, ...Objective[]];
export const sourceIds = ["hn", "remotive"] as const;
export type SourceId = typeof sourceIds[number];
export const leadStages = [
  "discovered", "qualified", "proposal-prepared", "approved", "contacted", "responded", "negotiating", "won", "lost",
] as const;
export type LeadStage = typeof leadStages[number];

const text = (max: number) => z.string().trim().min(1).max(max);
export const skillInput = z.object({
  skills: z.array(text(60)).max(20),
  experience: z.string().trim().max(1800),
  portfolio: z.array(text(240)).max(12),
});
export type Profile = z.infer<typeof skillInput>;
export const defaultProfile: Profile = {
  skills: ["MERN", "React", "Node.js", "MongoDB", "Three.js", "AI automation"],
  experience: "",
  portfolio: [],
};
export const gigInput = z.object({
  title: text(160),
  description: text(2500),
  price: z.number().nonnegative().max(50000),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
export type Gig = z.infer<typeof gigInput> & {
  _id: string; source: "manual" | "fiverr";
  packages?: { tier: string; title: string; description: string; price: number; currency: string }[];
  thumbnail?: string; observedAt?: string; titleFromSlug?: boolean;
  listingState?: "published" | "not-in-last-snapshot";
};
export type PublicProfile = { title: string; about: string; skills: string[]; source: string; observedAt: string };

export const urlInput = z.string().url().max(500).refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
}, "Use an HTTPS link without credentials.");

export const leadInput = z.object({
  title: text(160),
  excerpt: text(3000),
  source: z.enum(["fiverr-inbound", "mira", "referral", "external-request"]),
  url: z.union([urlInput, z.literal("")]),
  eligibility: z.enum(["unknown", "reply-allowed", "fiverr-link-allowed", "human-only"]),
  budgetUsd: z.number().positive().max(100000).optional(),
}).superRefine((lead, ctx) => {
  if (lead.source === "external-request" && !lead.url) {
    ctx.addIssue({ code: "custom", path: ["url"], message: "An external request needs its source link." });
  }
  if (lead.url && ["fiverr-inbound", "mira"].includes(lead.source)) {
    const host = new URL(lead.url).hostname;
    if (host !== "fiverr.com" && !host.endsWith(".fiverr.com")) {
      ctx.addIssue({ code: "custom", path: ["url"], message: "Use a Fiverr URL for a Fiverr request." });
    }
  }
});

export type FiverrReply = { username: string; messageId: string; stamp: string };
export type Lead = Omit<z.infer<typeof leadInput>, "source"> & {
  _id: string;
  source: z.infer<typeof leadInput>["source"] | SourceId;
  addedAt: string;
  status: LeadStage | "new" | "replied" | "closed" | "superseded";
  publishedAt?: string;
  budgetText?: string;
  contactMethod?: string;
  permissionReviewedAt?: string;
  fiverrReply?: FiverrReply;
  match?: { score: number; reasons: string[]; weakSignals: string[]; gigId?: string; service: string; next: string };
};
export const defaults = { sources: [] as SourceId[], aiMax: 7 };
export const campaignInput = z.object({
  name: text(90),
  focus: text(120),
  marketplace: z.boolean().default(false),
  hnThread: z.string().regex(/^\d{1,12}$/).optional(),
  useAi: z.boolean().default(false),
  objective: z.enum(objectives).default("complete"),
  sources: z.array(z.enum(sourceIds)).max(sourceIds.length).default([]),
  aiMax: z.number().int().min(1).max(8).default(defaults.aiMax),
});
// Older campaign documents lack the new settings until the next run.
export type CampaignInput = z.input<typeof campaignInput> & Pick<z.output<typeof campaignInput>, "marketplace" | "useAi">;
export const settingsInput = z.object({
  sources: z.array(z.enum(sourceIds)).max(sourceIds.length),
  aiEnabled: z.boolean(),
  aiMax: z.number().int().min(1).max(8),
  focus: text(120),
  shareBuyerText: z.boolean().default(false),
  codexCostConfirmed: z.boolean().default(false),
});
export type Settings = z.infer<typeof settingsInput>;
export const defaultSettings: Settings = { ...defaults, aiEnabled: true, shareBuyerText: false, codexCostConfirmed: false,
  focus: "MERN dashboards, Three.js websites, and business automation" };

export type Action = "profile-edit" | "gig-publish" | "message" | "offer" | "promotion";
export type Draft = { action: Action; title: string; target: string; content: string; evidence?: string[]; leadId?: string;
  fiverrReply?: FiverrReply; origin?: "local-evidence" };
export type Evidence = {
  id: string; label: string; observation: string; url?: string;
  kind: "observed" | "confirmed" | "metric"; observedAt?: string;
};
export type ToolRun = { name: string; status: "ok" | "empty" | "blocked" | "skipped"; count?: number; detail?: string; source?: string; ms: number };
export type AiUse = {
  status: "unused" | "disabled" | "blocked" | "invalid" | "inferred" | "cached";
  occurred: boolean; ms?: number; driver?: "sdk" | "cli"; detail?: string;
  usage?: { input: number; cachedInput: number; output: number };
  quota?: { primaryUsed: number; secondaryUsed?: number };
};
export type StepOutcome = "completed-with-results" | "completed-with-no-matches" | "skipped" | "blocked" | "awaiting-approval" | "failed" | "cancelled";
export const readyStep = (status: Step["status"]) => !["pending", "running", "failed", "cancelled"].includes(status);
export type Execution = {
  input: string; tools: ToolRun[]; evidence: Evidence[]; ai: AiUse; records: number;
  ms: number; limitations: string[]; next: string; startedAt: string;
};
export type GigDraft = {
  title: string; category: string; subcategory: string; tags: string[]; description: string;
  packages: { name: "Basic" | "Standard" | "Premium"; deliverables: string[]; usd: number; days: number; revisions: number }[];
  faq: { question: string; answer: string }[]; requirements: string[]; exclusions: string[];
  thumbnail: string; positioning: string; rationale: string; evidence: string[];
};
export type Result = {
  summary: string;
  findings: string[];
  drafts: Draft[];
  assets?: { id: string; title: string; origin?: "local-layout"; prompt?: string }[];
  gigs?: Gig[];
  inventoryComplete?: boolean;
  outcome?: StepOutcome;
  publicProfile?: PublicProfile;
  comparisons?: { title: string; url: string; price: number; currency: string; packages?: Gig["packages"]; observation: string }[];
  profileReview?: { before: string; after: string; skills: string[]; portfolio: string[]; rationale: string[] };
  marketReview?: { keywords: string[]; opportunities: { offer: string; gap: string; evidence: string[] }[]; hypotheses: string[] };
  gigReview?: { existing: { id: string; title: string; findings: string[] }[]; newGig?: GigDraft };
  leadIds?: string[];
  plan?: { goal: string; actions: { title: string; reason: string; evidence: string[] }[]; limitations: string[] };
};
export type Approval = {
  _id: string;
  digest: string;
  state: "approved" | "applied" | "revoked";
  decidedAt: string;
  appliedAt?: string;
};
export type Step = {
  agent: Agent;
  status: "pending" | "running" | "completed" | StepOutcome;
  attempts: number;
  lease?: string;
  leaseUntil?: number;
  finishedAt?: string;
  error?: string;
  result?: Result;
  startedAt?: string;
  execution?: Execution;
};
export type Campaign = {
  _id: string;
  input: CampaignInput;
  status: "queued" | "running" | "paused" | "stopped" | "failed" | "completed";
  revision: number;
  aiCalls?: number;
  runId: string;
  steps: Step[];
  approvals?: Approval[];
  log: { at: string; detail: string }[];
  createdAt: string;
  updatedAt: string;
};

const yyyyMmDd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => {
  const timestamp = Date.parse(s);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === s;
});
const count = z.number().int().min(0).max(1_000_000_000);
export const metricInput = z.object({
  gig: text(160), source: text(80), start: yyyyMmDd, end: yyyyMmDd,
  impressions: count.nullable(), clicks: count.nullable(), orders: count.nullable(),
}).superRefine((row, ctx) => {
  if (row.start > row.end) ctx.addIssue({ code: "custom", path: ["end"], message: "End must follow start." });
  if (row.impressions !== null && row.clicks !== null && row.clicks > row.impressions) {
    ctx.addIssue({ code: "custom", path: ["clicks"], message: "Clicks exceed impressions for the same window." });
  }
});
export type Metric = z.infer<typeof metricInput> & { _id: string; capturedAt: string };

export function stableId(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function leadId(lead: Pick<Lead, "url" | "title" | "excerpt">): string {
  if (lead.url) {
    const url = new URL(lead.url);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (key.startsWith("utm_") || ["ref", "source"].includes(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/$/, "") || "/";
    return stableId(url.href);
  }
  const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return stableId([normalize(lead.title), normalize(lead.excerpt)]);
}

export function plain(value: string): string {
  return value.replace(/<[^>]*>/g, " ").replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

export function redact(value: string): string {
  return value.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/(?:\+\d[\s().-]*)?(?:\d[\s().-]*){9,15}\d/g, "[phone]")
    .replace(/https?:\/\/\S+/gi, "[link]");
}
