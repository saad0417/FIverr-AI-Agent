import { agentOrder, defaults, objectiveLabels, type Agent, type AiUse, type CampaignInput, type Draft,
  type Evidence, type Execution, type Gig, type GigDraft, type Lead, type Profile, type PublicProfile, type Result, type SourceId, type ToolRun } from "./domain.ts";
import { discoverHn, discoverRemotive, leadSourceRegistry, permitsDraft, qualifyLead } from "./leads.ts";
import { fiverrEndpoint, gigUrl, marketSnapshot, sellerUrl } from "./marketplace.ts";
import { renderThumbnail } from "./media.ts";
import { newGigSchema, reason, type ReasoningOptions } from "./reasoning.ts";
import { localAbout, localDashboardOffer, localGigEdit } from "./local-drafts.ts";

export type AgentContext = {
  input: CampaignInput;
  profile: Profile;
  gigs: Gig[];
  leads: Lead[];
  previous: Partial<Record<Agent, Result>>;
  savedPublicProfile?: PublicProfile;
  saveLeads: (leads: Lead[]) => Promise<void>;
  signal: AbortSignal;
  mediaDirectory?: string;
  discoveryRemoved?: SourceId[];
  inboxCheck?: ToolRun;
  shareBuyerText?: boolean;
  performance?: string[];
  previousCampaigns?: { goal: string; matches: number; outcome: string }[];
  pipeline?: { contacted: number; won: number };
  reasoning?: ReasoningOptions;
  invokeForTest?: Parameters<typeof reason>[4];
  readSource?: (key: string, hours: number, read: () => Promise<Lead[]>) => Promise<{ records: Lead[]; cached: boolean }>;
};

const outcome = (summary: string, findings: string[] = [], drafts: Draft[] = [], status?: Result["outcome"]): Result =>
  ({ summary, findings, drafts, outcome: status });
const errorText = (error: unknown) => error instanceof Error
  ? `${error.message}${error.cause instanceof Error ? ` (${error.cause.message})` : ""}`.slice(0, 350)
  : String(error).slice(0, 350);
const blockedAi = (ai: AiUse) => ai.status === "blocked" || ai.status === "invalid";
const lines = (items: string[]) => items.map((item) => `• ${item}`).join("\n");
const basics = (ctx: AgentContext): Evidence[] => [
  { id: "goal", label: "Campaign focus", observation: ctx.input.focus, kind: "confirmed" },
  ...ctx.profile.skills.map((skill, index): Evidence => ({ id: `skill-${index + 1}`, label: "Confirmed skill", observation: skill, kind: "confirmed" })),
  ...ctx.profile.portfolio.map((work, index): Evidence => ({ id: `work-${index + 1}`, label: "Confirmed portfolio entry", observation: work, kind: "confirmed" })),
  ...(ctx.profile.experience ? [{ id: "experience", label: "Seller-supplied background", observation: ctx.profile.experience, kind: "confirmed" as const }] : []),
];
const allGigs = (ctx: AgentContext) => [...new Map([
  ...ctx.gigs.filter((gig) => gig.listingState !== "not-in-last-snapshot" && (!ctx.previous.research?.inventoryComplete || gig.source === "manual")),
  ...(ctx.previous.research?.gigs ?? []),
].map((gig) => [gig._id, gig])).values()];
const gigFacts = (gigs: Gig[]): Evidence[] => gigs.slice(0, 12).map((gig, index) => ({
  id: `gig-${index + 1}`, label: gig.title, kind: gig.source === "fiverr" ? "observed" : "confirmed",
  url: gig.source === "fiverr" ? gigUrl(gig) : undefined, observedAt: gig.observedAt,
  observation: `${gig.currency} ${gig.price} starting price. ${gig.description.slice(0, 650)} ${gig.packages?.map((p) => `${p.tier} ${p.currency} ${p.price}, ${p.description}`).join("; ") ?? ""}`,
}));
const marketFacts = (result?: Result): Evidence[] => (result?.comparisons ?? []).map((entry, index) => ({
  id: `market-${index + 1}`, label: entry.title, kind: "observed", url: entry.url,
  observation: `${entry.currency} ${entry.price} asking price. ${entry.observation} ${entry.packages?.map((p) => `${p.tier} ${p.currency} ${p.price}, ${p.description}`).join("; ") ?? ""}`,
}));
const privateRequest = (lead: Lead) => !["hn", "remotive"].includes(lead.source);
const leadFacts = (items: Lead[]): Evidence[] => items.map((lead, index) => ({
  id: `request-${index + 1}`, label: privateRequest(lead) ? "Private buyer inquiry" : lead.title,
  kind: lead.url ? "observed" : "confirmed", url: privateRequest(lead) ? undefined : lead.url || undefined, observedAt: lead.publishedAt ?? lead.addedAt,
  observation: `${lead.excerpt} ${lead.budgetUsd ? `Buyer budget USD ${lead.budgetUsd}.` : lead.budgetText ? `Listed compensation ${lead.budgetText}.` : ""}`,
}));
function openLead(lead: Lead) {
  if (["won", "lost", "closed", "superseded"].includes(lead.status)) return false;
  if (!lead.publishedAt) return true;
  const age = Date.now() - Date.parse(lead.publishedAt);
  return age >= 0 && age <= 21 * 86_400_000;
}

class Recorder {
  started = Date.now();
  tools: ToolRun[] = [];
  evidence: Evidence[] = [];
  limitations: string[] = [];
  ai: AiUse = { status: "unused", occurred: false };
  ctx: AgentContext;
  constructor(ctx: AgentContext) { this.ctx = ctx; }

  async ask<T extends Agent>(agent: T, input: unknown) {
    const outcome = await reason(agent, input, this.evidence, this.ctx.reasoning ?? {
      enabled: false, claim: async () => false, signal: this.ctx.signal,
    }, this.ctx.invokeForTest);
    this.ai = outcome.ai;
    if (outcome.ai.detail && !["cached", "inferred"].includes(outcome.ai.status)) this.limitations.push(outcome.ai.detail);
    return outcome.value;
  }

  addTool(name: string, status: ToolRun["status"], started: number, options: Pick<ToolRun, "source" | "count" | "detail"> = {}) {
    this.tools.push({ name, status, ms: Date.now() - started, ...options });
  }
}

type AgentFn = (ctx: AgentContext, trace: Recorder) => Promise<Result>;

const research: AgentFn = async (ctx, trace) => {
  const compare = !["clients", "profile"].includes(ctx.input.objective ?? "");
  const started = Date.now();
  const fetched = ctx.input.marketplace ? await marketSnapshot(ctx.input.focus, compare, ctx.signal) : undefined;
  if (fetched) trace.tools.push(...fetched.traces);
  else trace.addTool("Official Fiverr MCP", "skipped", started, { source: fiverrEndpoint, detail: "Public marketplace lookup was disabled." });
  const { data } = fetched ?? {};
  const blockedReads = trace.tools.filter((tool) => tool.status === "blocked");
  trace.limitations.push(...blockedReads.map((tool) => `${tool.name}: ${tool.detail}`));
  const own = [...new Map([
    ...ctx.gigs.filter((gig) => gig.listingState !== "not-in-last-snapshot" && (!data?.gigs?.complete || gig.source === "manual")),
    ...(data?.gigs?.gigs ?? []),
  ].map((gig) => [gig._id, gig])).values()];
  if (data?.gigs && !data.gigs.complete) trace.limitations.push("Listing pagination was bounded or Fiverr omitted package prices. Retained earlier public snapshots.");
  const comparisons = (data?.competitors ?? []).map((gig) => ({
    title: gig.title, url: gigUrl(gig), price: gig.price, currency: gig.currency,
    observation: gig.description.slice(0, 300), packages: gig.packages,
  }));
  const recentRequests = ctx.leads.filter((lead) => !privateRequest(lead) && openLead(lead) &&
    qualifyLead(lead, ctx.profile.skills, own, ctx.input.focus).match!.score >= 48).slice(0, 6);
  trace.evidence = [...basics(ctx), ...gigFacts(own), ...marketFacts({ summary: "", findings: [], drafts: [], comparisons }), ...leadFacts(recentRequests)];
  const priceNotes = [...Map.groupBy(comparisons, (entry) => entry.currency)].map(([currency, sample]) => {
    const prices = sample.map(({ price }) => price);
    return `${sample.length} observed starting prices in ${currency}: ${Math.min(...prices)}–${Math.max(...prices)}.`;
  });
  const findings = [
    ...(data?.gigs ? [`Official Fiverr MCP observed ${data.gigs.gigs.length} own listings${data.gigs.complete ? "" : " in the bounded sample"}.`]
      : ctx.input.marketplace ? [`Fiverr listing lookup unavailable. ${blockedReads[0]?.detail ?? "No listing data returned."}`] : []),
    ...priceNotes,
    "Public asking prices and buyer briefs support qualitative comparisons. They provide no ranking, sales or search-volume measurements.",
  ];
  const ai = compare && (comparisons.length || recentRequests.length) ? await trace.ask("research", {
    sampleCount: comparisons.length, sellerListings: own.length, recentBuyerRequests: recentRequests.length,
  }) : undefined;
  if (compare && !comparisons.length && !recentRequests.length) trace.limitations.push("No comparable listings or buyer evidence were available for an evidence-based recommendation.");
  if (ai) findings.push(...ai.hypotheses.map((item) => `Hypothesis: ${item}`));
  const status = data?.profile || own.length || comparisons.length || ai ? "completed-with-results"
    : blockedReads.length ? "blocked" : "completed-with-no-matches";
  return { ...outcome(`Reviewed ${own.length} seller listings and ${comparisons.length} comparable public offers.`, findings, [], status),
    gigs: own, publicProfile: data?.profile, comparisons, marketReview: ai, inventoryComplete: data?.gigs?.complete };
};

const profile: AgentFn = async (ctx, trace) => {
  const observed = ctx.previous.research?.publicProfile ?? ctx.savedPublicProfile;
  if (observed && !ctx.previous.research?.publicProfile) trace.limitations.push("Used the last saved public profile snapshot, dated in the evidence.");
  trace.evidence = [
    ...basics(ctx),
    ...(observed ? [{ id: "public-profile", label: observed.title || "Public Fiverr About", observation: observed.about,
      kind: "observed" as const, url: observed.source, observedAt: observed.observedAt }] : []),
  ];
  const findings = [];
  if (!observed?.about) trace.limitations.push("Current public About text is unavailable. A before-and-after comparison requires a successful public read.");
  if (!ctx.profile.portfolio.length) findings.push("Add one confirmed project with its problem, your role and an outcome you can verify.");
  if (observed?.about) {
    findings.push(`Observed positioning: ${observed.title || "No title exposed"}.`);
    if (ctx.profile.portfolio.length === 0) findings.push("A verified project could support the service claims in the current About section.");
  }
  const ai = await trace.ask("profile", { hasPublicAbout: !!observed?.about, visibleSkills: observed?.skills ?? [] });
  const local = !ai && ctx.input.useAi ? localAbout(ctx.profile, observed) : undefined;
  const draft = ai ?? local;
  if (!draft) {
    const audited = Boolean(observed?.about || observed?.title);
    const summary = audited ? "Profile audit ready. AI About draft was not created." : "Saved profile recommendations are available.";
    return {
      ...outcome(summary, findings, [], !audited && blockedAi(trace.ai) ? "blocked" : "completed-with-results"),
      publicProfile: observed, profileReview: { before: observed?.about ?? "", after: "", skills: ctx.profile.skills, portfolio: [], rationale: findings },
    };
  }
  const confirmed = new Set(ctx.profile.skills.map((skill) => skill.toLowerCase()));
  const skills = local ? local.skills : [...new Set(draft.skills.filter((skill) => confirmed.has(skill.toLowerCase())))];
  if (local) trace.addTool("Local profile draft from confirmed skills", "ok", Date.now(), { count: 1 });
  return { ...outcome("Fiverr About draft ready to review.", draft.rationale, [{
    action: "profile-edit", title: "Fiverr About and skills draft", target: sellerUrl, evidence: draft.evidence,
    ...(local ? { origin: "local-evidence" as const } : {}),
    content: `About\n${draft.about}\n\nConfirmed skills to highlight\n${lines(skills)}` +
      (draft.portfolio.length ? `\n\nPortfolio suggestions\n${lines(draft.portfolio)}` : ""),
  }]), publicProfile: observed, profileReview: { before: observed?.about ?? "", after: draft.about, skills, portfolio: draft.portfolio, rationale: draft.rationale } };
};

function overlap(a: Gig, b: Gig) {
  const tokens = (gig: Gig) => new Set(`${gig.title} ${gig.description}`.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
  const one = tokens(a);
  const two = tokens(b);
  return [...one].filter((word) => two.has(word)).length / Math.max(1, new Set([...one, ...two]).size);
}
function exportGig(gig: GigDraft) {
  return [
    `Title\n${gig.title}`,
    `Category\n${gig.category} / ${gig.subcategory}`,
    `Search tags\n${gig.tags.join(", ")}`,
    `Description\n${gig.description}`,
    "Proposed packages and estimated prices\n" + gig.packages.map((item) =>
      `${item.name} · USD ${item.usd} · ${item.days} day(s) · ${item.revisions} revision(s)\n${lines(item.deliverables)}`).join("\n\n"),
    `FAQs\n${gig.faq.map(({ question, answer }) => `${question}\n${answer}`).join("\n\n")}`,
    `Buyer requirements\n${lines(gig.requirements)}`,
    `Exclusions\n${lines(gig.exclusions)}`,
    `Thumbnail concept\n${gig.thumbnail}`,
    `Positioning\n${gig.positioning}\n\nWhy this gig\n${gig.rationale}`,
  ].join("\n\n");
}

const gigs: AgentFn = async (ctx, trace) => {
  const current = allGigs(ctx);
  const market = ctx.previous.research;
  const qualifiedIds = ctx.previous.leads?.leadIds;
  const documentedRequests = ctx.leads.filter((lead) => !privateRequest(lead) && openLead(lead) && (qualifiedIds
    ? qualifiedIds.includes(lead._id)
    : qualifyLead(lead, ctx.profile.skills, current, ctx.input.focus).match!.score >= 48)).slice(0, 5);
  const marketContext = [...marketFacts(market), ...leadFacts(documentedRequests)];
  const requestExisting = ctx.input.objective !== "generate";
  const requestNew = ctx.input.objective !== "improve" && marketContext.length > 0;
  const reviewed = requestExisting ? current.slice(0, 12).map((gig) => {
    const findings = [`Observed starting price ${gig.currency} ${gig.price}.`];
    for (const other of current.filter((item) => item._id !== gig._id && overlap(item, gig) >= .19).slice(0, 3)) {
      findings.push(`Shares substantial service language with ${other.title}. Clarify the buyer and first deliverable for each listing.`);
    }
    if (!gig.description) findings.push("No description was exposed.");
    if (!gig.packages?.length) findings.push("Package descriptions were unavailable for comparison.");
    if (gig.titleFromSlug) findings.push("Fiverr supplied a slug in this response. Confirm the display title in the seller editor.");
    return { id: gig._id, title: gig.title, findings };
  }) : [];
  trace.evidence = [...basics(ctx), ...gigFacts(current), ...marketContext];
  if (!requestNew && ctx.input.objective !== "improve") trace.limitations.push("A new offer needs actual comparable listings or a buyer request. No unsupported new gig draft was generated.");
  if (requestExisting && !current.length) trace.limitations.push("No existing listing was available for an individual audit.");
  const ai = requestNew || (requestExisting && current.length) ? await trace.ask("gigs", {
    existing: requestExisting ? current.slice(0, 6).map(({ _id, title }) => ({ id: _id, title })) : [],
    proposedOffers: market?.marketReview?.opportunities ?? [], qualifyingBuyerRequests: documentedRequests.length,
    requestNew, requestExisting,
  }) : undefined;
  const drafts: Draft[] = [];
  const drafted = new Set<string>();
  const titles = new Set<string>();
  function addEdit(gig: Gig, edit: NonNullable<ReturnType<typeof localGigEdit>> & { evidence: string[] }, local = false) {
    reviewed.find((entry) => entry.id === gig._id)?.findings.push(edit.rationale, ...edit.packageChanges);
    drafted.add(gig._id);
    titles.add(edit.title);
    const sections = [`Current title\n${gig.title}`, `Suggested title\n${edit.title}`, `Suggested description\n${edit.description}`];
    if (edit.tags.length) sections.push(`Tags\n${edit.tags.join(", ")}`);
    if (edit.packageChanges.length) sections.push(`Package ideas\n${lines(edit.packageChanges)}`);
    sections.push(`Why\n${edit.rationale}`);
    drafts.push({ action: "gig-publish", title: `Improve ${gig.title}`, target: gigUrl(gig), evidence: edit.evidence,
      ...(local ? { origin: "local-evidence" as const } : {}), content: sections.join("\n\n") });
  }
  for (const edit of requestExisting ? ai?.edits ?? [] : []) {
    const gig = current.find((item) => item._id === edit.id);
    if (gig && !drafted.has(gig._id)) addEdit(gig, edit);
  }
  if (ctx.input.useAi && requestExisting) {
    const start = Date.now();
    let count = 0;
    for (const [index, gig] of current.slice(0, 6).entries()) {
      if (drafted.has(gig._id)) continue;
      const edit = localGigEdit(gig, titles);
      if (!edit) continue;
      addEdit(gig, { ...edit, evidence: [`gig-${index + 1}`] }, true);
      count++;
    }
    if (count) trace.addTool("Local drafts from existing gig scopes", "ok", start, { count });
  }
  const validatedNew = requestNew && ai?.newGig &&
    ai.newGig.evidence.some((id) => marketContext.some((entry) => entry.id === id)) &&
    ai.newGig.evidence.some((id) => /^(skill-|work-|experience|gig-)/.test(id)) ? ai.newGig : undefined;
  if (requestNew && ai?.newGig && !validatedNew) trace.limitations.push("The AI-proposed offer omitted a required market or capability reference.");
  const local = !validatedNew && ctx.input.useAi && requestNew
    ? newGigSchema.safeParse(localDashboardOffer(ctx.input.focus, ctx.profile, current, market?.comparisons)).data : undefined;
  const newGig = validatedNew ?? local;
  if (local) trace.addTool("Local offer from a matching published comparable", "ok", Date.now(), { count: 1 });
  if (newGig) drafts.push({ action: "gig-publish", title: newGig.title, target: "Create a gig in Fiverr", content: exportGig(newGig), evidence: newGig.evidence,
    ...(local ? { origin: "local-evidence" as const } : {}) });
  return { ...outcome(`Audited ${reviewed.length} existing gigs and prepared ${drafts.length} listing drafts.`,
    reviewed.flatMap((item) => item.findings.slice(0, 1).map((finding) => `${item.title} · ${finding}`)), drafts,
    !drafts.length && !reviewed.length ? (blockedAi(trace.ai) || market?.outcome === "blocked" ? "blocked" : "completed-with-no-matches") : undefined),
    gigs: current, gigReview: { existing: reviewed, newGig } };
};

const creative: AgentFn = async (ctx, trace) => {
  const concept = ctx.previous.gigs?.gigReview?.newGig;
  trace.evidence = [...basics(ctx), ...gigFacts(allGigs(ctx)).slice(0, 3)];
  const ai = await trace.ask("creative", { focus: concept?.title ?? ctx.input.focus, thumbnailBrief: concept?.thumbnail ?? "" });
  const headline = ctx.input.focus.split(/[,;]/)[0].trim().slice(0, 35);
  const designs = ai?.concepts ?? [
    { headline, subheading: "CUSTOM WEB DEVELOPMENT", palette: "forest" as const, prompt: "", description: "High-contrast green layout and geometric accent." },
    { headline, subheading: "DEFINED SCOPE & HANDOFF", palette: "indigo" as const, prompt: "", description: "Indigo layout with a circular focal point." },
  ];
  const assets: NonNullable<Result["assets"]> = [];
  const start = Date.now();
  for (const [index, design] of designs.entries()) {
    ctx.signal.throwIfAborted();
    const id = await renderThumbnail(ctx.input.focus, ctx.mediaDirectory, design);
    assets.push({ id, title: `Thumbnail ${index + 1} · ${design.description}`, origin: "local-layout", prompt: design.prompt || undefined });
  }
  if (ai?.promotionGraphic) assets.push({
    id: await renderThumbnail(ctx.input.focus, ctx.mediaDirectory, ai.promotionGraphic),
    title: "Promotional graphic · local layout", origin: "local-layout",
  });
  trace.addTool("Sharp local PNG rendering", "ok", start, { count: assets.length });
  const drafts: Draft[] = ai ? [{ action: "promotion", title: "Service announcement draft", target: "Approved promotional channel", content: ai.promotion }] : [];
  return { ...outcome(`Rendered ${assets.length} downloadable images at 1280 × 769.`,
    ["The PNGs use local layout rendering. AI image prompts appear with validated concepts."], drafts), assets };
};

const leads: AgentFn = async (ctx, trace) => {
  if (ctx.inboxCheck) {
    trace.tools.push(ctx.inboxCheck);
    if (ctx.inboxCheck.status === "blocked" && ctx.inboxCheck.detail) trace.limitations.push(ctx.inboxCheck.detail);
  }
  const ids = new Set(ctx.input.sources ?? defaults.sources);
  if (ctx.input.hnThread) ids.add("hn");
  for (const source of ctx.discoveryRemoved ?? []) {
    const config = leadSourceRegistry[source];
    trace.addTool(config.name, "skipped", Date.now(), { source: config.url, detail: "Source permission was withdrawn before execution." });
    trace.limitations.push(`${config.name} was skipped because it is disabled in Settings.`);
  }
  const archived = new Set(ctx.leads.filter((lead) => ["won", "lost", "closed", "superseded"].includes(lead.status)).map((lead) => lead._id));
  const all = new Map(ctx.leads.filter(openLead).map((lead) => [lead._id, lead]));
  await Promise.all([...ids].map(async (source) => {
    const start = Date.now();
    const config = leadSourceRegistry[source];
    const query = () => source === "hn" ? discoverHn(ctx.input.hnThread, ctx.signal) : discoverRemotive(ctx.signal);
    try {
      const fetched = ctx.readSource ? await ctx.readSource(`${source}:${source === "hn" ? ctx.input.hnThread ?? "auto" : "software"}`, config.cacheHours, query)
        : { records: await query(), cached: false };
      trace.addTool(config.name, fetched.records.length ? "ok" : "empty", start, {
        source: config.url, count: fetched.records.length, detail: fetched.cached ? "Used a recent source snapshot within its refresh interval." : undefined,
      });
      for (const lead of fetched.records) if (!all.has(lead._id) && !archived.has(lead._id) && openLead(lead)) all.set(lead._id, lead);
    } catch (error) {
      ctx.signal.throwIfAborted();
      trace.addTool(config.name, "blocked", start, { source: config.url, detail: errorText(error) });
      trace.limitations.push(`${config.name}: ${errorText(error)}`);
    }
  }));
  const gigs = allGigs(ctx);
  const ranked = [...all.values()].map((lead) => qualifyLead(lead, ctx.profile.skills, gigs, ctx.input.focus))
    .filter((lead) => (lead.match?.score ?? 0) >= 48)
    .sort((a, b) => b.match!.score - a.match!.score || b.addedAt.localeCompare(a.addedAt)).slice(0, 15);
  const publicMatches = ranked.filter((lead) => !privateRequest(lead)).slice(0, 8);
  trace.evidence = [...basics(ctx), ...leadFacts(publicMatches)];
  const ai = publicMatches.length ? await trace.ask("leads", publicMatches.map(({ _id, title, source, match }) => ({ id: _id, title, source, match }))) : undefined;
  const byId = new Map(ai?.priorities.map((item) => [item.id, item]) ?? []);
  for (const lead of ranked) {
    const explanation = byId.get(lead._id);
    if (explanation && lead.match) {
      lead.match.reasons.push(explanation.rationale);
      if (permitsDraft(lead)) lead.match.next = explanation.next;
    }
  }
  if (ranked.length) await ctx.saveLeads(ranked);
  if (!ids.size && !ctx.inboxCheck) trace.limitations.push("No discovery sources were enabled. Scored only saved requests.");
  const findings = [
    `Scored ${all.size} eligible source or saved records. Qualification requires a niche match and at least 48 points.`,
    ...ranked.map(({ title, match, contactMethod }) => `${title} · ${match?.score}/100 · ${match?.service}. ${contactMethod ?? match?.next ?? ""}`),
    ...trace.limitations,
  ];
  const unavailable = !ids.size && !ctx.inboxCheck && !all.size;
  const summary = unavailable ? "Lead search skipped. No approved sources or saved requests were available."
    : `Found ${ranked.length} qualifying buyer requests or contract opportunities.`;
  return { ...outcome(summary, findings, [], unavailable ? "skipped" : ranked.length ? "completed-with-results" :
    trace.tools.some((tool) => tool.status === "blocked") && !trace.tools.some((tool) => ["ok", "empty"].includes(tool.status)) ? "blocked" : "completed-with-no-matches"),
    leadIds: ranked.map(({ _id }) => _id) };
};

const sales: AgentFn = async (ctx, trace) => {
  const eligibleIds = new Set(ctx.previous.leads?.leadIds ?? []);
  const eligible = ctx.leads.filter((lead) => (lead.fiverrReply ? !["contacted", "replied"].includes(lead.status) : eligibleIds.has(lead._id)) &&
    permitsDraft(lead) && openLead(lead));
  const items = eligible.filter((lead) => ctx.shareBuyerText === true || !privateRequest(lead))
    .sort((a, b) => Number(!!b.fiverrReply) - Number(!!a.fiverrReply) ||
      (b.match?.score ?? 0) - (a.match?.score ?? 0)).slice(0, 3);
  if (items.length === 0 && eligible.length > 0) {
    const detail = "Private buyer text stays on this computer. To use Codex for buyer replies, enable private buyer drafts in Settings.";
    trace.limitations.push(detail);
    return outcome("Buyer requests are available for manual review.", [detail], [], "skipped");
  }
  if (!items.length) return outcome("No qualified requests with permission for generated replies.", [
    "Human-only source requests remain in the opportunity list for manual action.",
    "Review employer instructions before enabling a draft for an eligible Remotive listing.",
  ], [], "completed-with-no-matches");
  const existing = allGigs(ctx);
  trace.evidence = [...basics(ctx), ...leadFacts(items), ...gigFacts(existing).slice(0, 6)];
  const result = await trace.ask("sales", items.map((lead) => ({ id: lead._id, title: privateRequest(lead) ? "Private buyer inquiry" : lead.title,
    status: lead.status, score: lead.match?.score, budgetUsd: lead.budgetUsd })));
  if (!result) return outcome("Qualified requests are available. Personalized drafting requires a validated AI response.", trace.limitations, [],
    blockedAi(trace.ai) ? "blocked" : "skipped");
  const drafts: Draft[] = [];
  const findings = [...result.exclusions];
  for (const [index, lead] of items.entries()) {
    const proposal = result.proposals.find((entry) => entry.id === lead._id && entry.evidence.includes(`request-${index + 1}`));
    if (!proposal) continue;
    const contact = lead.url || lead.title;
    const alreadyContacted = ["contacted", "replied", "responded", "negotiating"].includes(lead.status);
    const priceFloor = existing.find((gig) => gig._id === lead.match?.gigId && gig.currency === "USD")?.price;
    const unreasonable = lead.budgetUsd && priceFloor && lead.budgetUsd < priceFloor;
    const overBudget = lead.budgetUsd && proposal.quoteUsd && proposal.quoteUsd > lead.budgetUsd;
    const estimate = proposal.quoteUsd && !unreasonable && !overBudget
      ? `Scope estimate USD ${proposal.quoteUsd}. ${proposal.priceReason}`
      : `Confirm scope and quote. ${proposal.priceReason}`;
    if (unreasonable) findings.push(`${lead.title} · buyer budget is below the comparable listed starting price.`);
    if (overBudget) findings.push(`${lead.title} · the model's estimate exceeds the buyer's stated budget. Confirm a smaller scope or decline.`);
    if (alreadyContacted) {
      if (proposal.followUp) drafts.push({ action: "message", title: `Follow-up · ${lead.title}`, target: contact,
        content: proposal.followUp, leadId: lead._id, evidence: proposal.evidence, ...(lead.fiverrReply ? { fiverrReply: lead.fiverrReply } : {}) });
    } else {
      drafts.push({ action: "message", title: `Proposed reply · ${lead.title}`, target: contact, leadId: lead._id, evidence: proposal.evidence,
        content: `${proposal.reply}\n\n${lines(proposal.questions)}`, ...(lead.fiverrReply ? { fiverrReply: lead.fiverrReply } : {}) });
      if (["fiverr-inbound", "mira"].includes(lead.source)) drafts.push({
        action: "offer", title: `Custom offer draft · ${lead.title}`, target: contact, leadId: lead._id, evidence: proposal.evidence,
        content: `Scope\n${proposal.scope}\n\nPrice\n${estimate}\n\nDelivery\n${proposal.deliveryDays ? `Proposed ${proposal.deliveryDays} days after scope confirmation.` : "Confirm delivery after scoping."}\n\nExclusions\n${lines(proposal.exclusions)}`,
      });
    }
  }
  return outcome(`Prepared ${drafts.length} personalized proposals, replies or offers for review.`, findings, drafts,
    drafts.length ? "awaiting-approval" : "completed-with-no-matches");
};

const campaign: AgentFn = async (ctx, trace) => {
  const earlier = Object.entries(ctx.previous).filter(([, value]) => value);
  const findings = earlier.map(([agent, value]) => `${agent} · ${value.summary}`);
  const counts = { drafts: earlier.reduce((total, [, value]) => total + value.drafts.length, 0),
    leads: ctx.previous.leads?.leadIds?.length ?? 0, images: ctx.previous.creative?.assets?.length ?? 0 };
  trace.evidence = [
    ...basics(ctx).slice(0, 2),
    ...earlier.map(([agent, value]): Evidence => ({ id: `run-${agent}`, label: `${agent} result`,
      kind: "observed", observation: `${value.summary} ${value.outcome ?? ""}` })),
    ...(ctx.performance ?? []).map((value, index): Evidence => ({ id: `stats-${index}`, label: "Manual Fiverr statistics", kind: "metric", observation: value })),
    ...(ctx.previousCampaigns ?? []).slice(0, 4).map((value, index): Evidence => ({ id: `history-${index}`, label: value.goal,
      kind: "observed", observation: `${value.outcome}. Recorded ${value.matches} matches.` })),
    ...(ctx.pipeline ? [{ id: "pipeline", label: "Manually confirmed lead outcomes", kind: "confirmed" as const,
      observation: `${ctx.pipeline.contacted} marked contacted or later and ${ctx.pipeline.won} marked won.` }] : []),
  ];
  const goal = objectiveLabels[ctx.input.objective ?? "complete"];
  const ai = ctx.input.objective === "performance" && ctx.performance?.length
    ? await trace.ask("campaign", { goal, reports: ctx.performance.length }) : undefined;
  const limitations = [
    ...trace.limitations, ...(ctx.performance?.length ? [] : ["No gig statistics were available for this run."]),
    ...earlier.filter(([, output]) => output.outcome === "blocked").map(([agent]) => `${agent} was blocked. See that step for its limits.`),
  ];
  const actions = ai?.actions ?? [
    ...(counts.drafts ? [{ title: "Review and approve the applicable drafts", reason: "This run prepared material for manual use.", evidence: earlier.filter(([, o]) => o.drafts.length).map(([role]) => `run-${role}`) }] : []),
    ...(counts.leads ? [{ title: "Check qualified requests at their sources", reason: "Confirm availability and contact rules before responding.", evidence: ["run-leads"] }] : []),
    ...(counts.images ? [{ title: "Preview and download the preferred thumbnail", reason: "The Creative Agent rendered local variants.", evidence: ["run-creative"] }] : []),
    ...(ctx.performance?.length ? [{ title: "Review the performance recommendation for the latest period", reason: ctx.performance[0], evidence: ["stats-0"] }] : []),
  ];
  if (!actions.length) {
    const blocked = earlier.filter(([, output]) => output.outcome === "blocked").map(([agent]) => `run-${agent}`);
    if (blocked.length) actions.push({ title: "Check the blocked integrations in Settings and rerun", reason: "One or more steps could not get the evidence they needed.", evidence: blocked });
    else if (ctx.input.objective === "performance") actions.push({ title: "Import a Fiverr statistics CSV in Gig stats", reason: "This run had no metrics to compare.", evidence: [] });
    else if (ctx.previous.leads && !ctx.input.sources?.length && !ctx.input.hnThread) actions.push({ title: "Enable an approved source in Settings and run lead discovery", reason: "No automated buyer sources were selected for this run.", evidence: ["run-leads"] });
  }
  return { ...outcome(`Campaign report · ${counts.leads} qualified, ${counts.drafts} drafts, ${counts.images} image files.`,
    [...findings, ...(ctx.performance ?? []), ...limitations]), plan: { goal: ai?.goal ?? goal, actions, limitations: [...limitations, ...(ai?.limitations ?? [])] } };
};

const implementations: Record<Agent, AgentFn> = { research, profile, gigs, creative, leads, sales, campaign };

export async function executeAgent(agent: Agent, ctx: AgentContext) {
  const trace = new Recorder(ctx);
  const result = await implementations[agent](ctx, trace);
  const records = result.drafts.length + (result.assets?.length ?? 0) + (result.leadIds?.length ?? 0) +
    (result.gigReview?.existing.length ?? 0) + (result.marketReview?.opportunities.length ?? 0) + Number(!!result.profileReview) +
    (result.plan?.actions.length ?? 0) +
    (agent === "research" ? (result.gigs?.length ?? 0) + (result.comparisons?.length ?? 0) + Number(!!result.publicProfile) : 0);
  result.outcome ??= result.drafts.length ? "awaiting-approval" : records || result.findings.length || result.plan
    ? "completed-with-results" : "completed-with-no-matches";
  const execution: Execution = {
    input: `${ctx.input.focus} · ${objectiveLabels[ctx.input.objective ?? "complete"]}`,
    tools: trace.tools, evidence: trace.evidence, ai: trace.ai, records, ms: Date.now() - trace.started,
    limitations: [...new Set(trace.limitations)], next: result.plan?.actions[0]?.title ??
      (result.drafts.length ? "Review drafts before applying changes manually." :
        trace.ai.status === "invalid" ? "Review the validation detail and rerun this task to try again." :
          (agent === "profile" || agent === "gigs") && blockedAi(trace.ai) ? "Review any audit findings, then check AI drafting in Settings and rerun for drafts." :
          result.outcome === "blocked" ? "Check the provider or evidence issue before rerunning." : "Inspect the results for the next step."),
    startedAt: new Date(trace.started).toISOString(),
  };
  return { result, execution };
}

export const agents = Object.fromEntries(agentOrder.map((agent) => [agent, async (ctx: AgentContext) =>
  (await executeAgent(agent, ctx)).result])) as Record<Agent, (ctx: AgentContext) => Promise<Result>>;
