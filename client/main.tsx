import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { Agent, AiUse, Approval, Campaign, CampaignInput, Draft, Gig, Lead, LeadStage, Objective, Profile, PublicProfile, Settings, SourceId, Step, ToolRun } from "../src/domain.ts";
import type { analyzeMetrics } from "../src/metrics.ts";
import type { Artwork } from "../src/store.ts";
import type { ExecutionCapability } from "../src/execution.ts";
import { AgentExecution, GigDetails, aiLabels, labels, stepLabels } from "./reports.tsx";
import "./styles.css";

type SellerAccount = { configured: boolean; connected: boolean; scopes: string[]; replyEnabled: boolean; ordersEnabled: boolean; inboxEnabled: boolean };
type SellerOrder = { id: string; title: string; status: string; dueAt?: string | null; amount?: number | string | null; currency?: string | null; buyer?: string | null };
type InboxSync = { imported: number; checked: number; failed: number };
type Workspace = {
  profile: Profile;
  campaigns: (Pick<Campaign, "_id" | "input" | "status" | "createdAt"> & { activeAgents: number })[];
  leads: Lead[];
  gigs: Gig[];
  metrics: ReturnType<typeof analyzeMetrics>;
  artwork: Artwork[];
  publicProfile?: PublicProfile;
  settings: Settings;
  sourceRegistry: Record<SourceId, { name: string; url: string; permissions: string }>;
  diagnostics?: { at: string; tools: ToolRun[]; ai?: AiUse };
  lastResults: { _id: Agent; step: Step; campaign: string }[];
  lastSuccesses: { _id: Agent; at: string }[];
  capabilities: Record<Draft["action"], ExecutionCapability>;
  detectedCapabilities: { name: string; mode: string }[];
  overview: { totalCampaigns: number; activeAgents: number; discovered: number; observedOrders: number | null;
    pipeline: Record<LeadStage, number>; draftCounts: { gigs: number; proposals: number; pending: number } };
  costGuard: boolean;
  sellerAccount?: SellerAccount;
};
type Detail = { campaign: Campaign; approvals: Approval[]; versions: Record<string, string> };
const tasks: Record<Agent, string> = {
  profile: "Draft profile improvements", research: "Check listings and market prices", gigs: "Draft gig improvements",
  creative: "Make a gig thumbnail", leads: "Match buyer requests", sales: "Draft replies and offers",
  campaign: "Summarize what to do next",
};
const viewCopy = {
  Home: { label: "Home", title: "Fiverr Account Manager", detail: "" },
  Campaigns: { label: "Review work", title: "Results", detail: "" },
  Buyers: { label: "Buyers & orders", title: "Buyers & orders", detail: "Check Fiverr messages, prepare replies, and see orders from your seller account." },
  Agents: { label: "AI agents", title: "Agent executions", detail: "See the active task, actual outputs, tools, sources, and latest successful result from each agent." },
  Leads: { label: "Opportunities", title: "Buyer requests and contract opportunities", detail: "Review discovered opportunities, qualification evidence, and confirmed sales outcomes." },
  Profile: { label: "Profile", title: "Fiverr profile", detail: "See the observed profile alongside suggested changes backed by confirmed work." },
  Listings: { label: "Gigs", title: "Published gigs and drafts", detail: "Compare published listings, per-gig findings, and complete new offer drafts." },
  Creative: { label: "Creative studio", title: "Creative studio", detail: "Preview downloadable local designs and review the prompts behind the concepts." },
  Performance: { label: "Gig stats", title: "Gig stats", detail: "Import impressions, clicks, and orders from Fiverr to see what changed and what to try next." },
  Settings: { label: "Settings", title: "Settings", detail: "Connect Fiverr, choose where to look for opportunities, and check your setup." },
} as const;
type View = keyof typeof viewCopy;
const primaryViews: View[] = ["Home", "Campaigns", "Buyers", "Settings"];
const secondaryViews: View[] = ["Leads", "Profile", "Listings", "Creative", "Performance", "Agents"];
const listingDraftOrder: Agent[] = ["gigs", "sales", "profile", "creative", "campaign", "research", "leads"];
const replyDraftOrder: Agent[] = ["sales", "campaign", "gigs", "profile", "creative", "research", "leads"];
const replyRunName = "Draft replies to buyer requests";
const objectiveOptions: Record<Objective, string> = {
  complete: "Complete acquisition campaign", clients: "Find new clients", profile: "Optimize my Fiverr account",
  research: "Research new gig opportunities", generate: "Generate new gigs",
  improve: "Improve existing gigs", performance: "Analyze account performance",
};
const stageOptions: LeadStage[] = ["discovered", "qualified", "proposal-prepared", "approved", "contacted", "responded", "negotiating", "won", "lost"];
const executionOrder: Agent[] = ["research", "profile", "leads", "gigs", "creative", "sales", "campaign"];
const normalizeStage = (status: Lead["status"]) => status === "new" ? "discovered" : status === "replied" ? "contacted" : status === "closed" ? "lost" : status;
const simpleStage = (stage: string) => stage.replaceAll("-", " ");
const active = (campaign?: Pick<Campaign, "status">) => campaign?.status === "queued" || campaign?.status === "running";
const date = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const percent = (number: number | null) => number === null ? "—" : `${(number * 100).toFixed(1)}%`;
const counted = (amount: number, item: string, plural = `${item}s`) => `${amount} ${amount === 1 ? item : plural}`;
const draftKinds: Record<Draft["action"], string> = { "gig-publish": "Gig draft", "profile-edit": "Profile draft",
  message: "Buyer reply", offer: "Offer draft", promotion: "Promotion" };
const themeKey = "fiverr-dashboard-theme";

function initialTheme(): "light" | "dark" {
  try {
    const saved = localStorage.getItem(themeKey);
    if (saved === "light" || saved === "dark") return saved;
  } catch {}
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
const gigHeadings = /(?:^|\n\n)(Title|Category|Current title|Suggested title|Description|Suggested description|Search tags|Tags|Proposed packages and estimated prices|FAQs|Buyer requirements|Exclusions|Thumbnail concept|Positioning|Why this gig|Package ideas|Why)\n/g;

function copyableGigFields(draft: Draft) {
  if (draft.action !== "gig-publish") return {};
  const pieces = draft.content.split(gigHeadings);
  const fields: Record<string, string> = {};
  for (let index = 1; index < pieces.length; index += 2) fields[pieces[index]] = pieces[index + 1].trim();
  return { title: fields["Suggested title"] || fields.Title, description: fields["Suggested description"] || fields.Description,
    tags: fields.Tags || fields["Search tags"] };
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init).catch(() => {
    throw new Error("The dashboard could not reach the local app. Check that npm start is still running.");
  });
  if (response.status === 401 && response.headers.get("X-Dashboard-Login") === "required") {
    window.location.replace("/login");
    throw new Error("Your local dashboard session ended. Sign in to continue.");
  }
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("The local app did not return a result. Check the terminal where you ran npm start.");
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status}).`);
  return data as T;
}
const json = (method: string, body: unknown) => ({
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const field = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const csvExample = "gig,source,start,end,impressions,clicks,orders\nmern-dashboard,Fiverr,2026-11-01,2026-11-07,125,7,0";

function badge(status: string, step = false) {
  return <span className={`status status-${status}`}>{status === "completed" && !step ? "Finished" : stepLabels[status] ?? status}</span>;
}

function auditWithoutDraft(step: Step) {
  return step.result?.drafts.length === 0 && ["blocked", "invalid"].includes(step.execution?.ai.status ?? "") &&
    (step.agent === "profile" && Boolean(step.result.publicProfile || step.result.profileReview?.before) ||
      step.agent === "gigs" && Boolean(step.result.gigReview?.existing.length));
}

function agentBadge(step: Step) {
  return auditWithoutDraft(step) ? <span className="status status-completed-with-results">Audit ready · AI draft unavailable</span> : badge(step.status, true);
}

function App() {
  const [view, setView] = useState<View>("Home");
  const [theme, setTheme] = useState(initialTheme);
  const [detailedRun, setDetailedRun] = useState("");
  const [objective, setObjective] = useState<Objective>("complete");
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState("all");
  const [workspace, setWorkspace] = useState<Workspace>();
  const [selected, setSelected] = useState("");
  const [detail, setDetail] = useState<Detail>();
  const [activeRuns, setActiveRuns] = useState<Campaign[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [orders, setOrders] = useState<SellerOrder[]>();
  const [orderError, setOrderError] = useState("");
  const newRunId = useRef("");
  const resultsRef = useRef<HTMLElement>(null);
  const refresh = async () => setWorkspace(await request<Workspace>("/api/workspace"));
  const refreshDetail = async (id: string) => setDetail(await request<Detail>(`/api/campaigns/${id}`));

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem(themeKey, theme); } catch {}
  }, [theme]);

  useEffect(() => {
    const location = new URL(window.location.href);
    const sellerResult = location.searchParams.get("fiverr");
    if (sellerResult && ["connected", "denied", "failed", "mismatch"].includes(sellerResult)) {
      setView("Buyers");
      if (sellerResult === "connected") setMessage("Fiverr is connected. Check your permissions below.");
      else if (sellerResult === "mismatch") setError("This app is for saadakhtar680. Sign in to that Fiverr seller account in Settings.");
      else setError("Fiverr did not finish the connection. Check your approved app settings and try again.");
      location.searchParams.delete("fiverr");
      window.history.replaceState(null, "", location);
    }
    void request<Workspace>("/api/workspace").then((data) => {
      setWorkspace(data);
      setSelected((current) => current || data.campaigns[0]?._id || "");
    }).catch((failure: Error) => setError(failure.message));
  }, []);

  const sellerAccount = workspace?.sellerAccount;
  const canReadOrders = Boolean(sellerAccount?.connected && sellerAccount.ordersEnabled);
  const canReadInbox = Boolean(sellerAccount?.connected && sellerAccount.inboxEnabled);
  useEffect(() => {
    if (view !== "Buyers" || !canReadOrders) { setOrders(undefined); setOrderError(""); return; }
    const controller = new AbortController();
    void request<{ orders: SellerOrder[] }>("/api/seller/orders", { signal: controller.signal })
      .then(({ orders }) => setOrders(orders)).catch((failure: Error) => {
        if (!controller.signal.aborted) setOrderError(failure.message);
      });
    return () => controller.abort();
  }, [view, canReadOrders]);
  useEffect(() => {
    if (!selected) { setDetail(undefined); return; }
    if (view !== "Campaigns") return;
    let done = false;
    let previousStatus: Campaign["status"] | undefined;
    const reload = async () => {
      try {
        const next = await request<Detail>(`/api/campaigns/${selected}`);
        if (!done) setDetail(next);
        if (!done && previousStatus && previousStatus !== next.campaign.status) void refresh().catch(() => {});
        previousStatus = next.campaign.status;
      } catch (failure) {
        if (!done) setError(failure instanceof Error ? failure.message : "Could not load the campaign.");
      }
    };
    void reload();
    const timer = setInterval(() => void reload(), 2400);
    return () => { done = true; clearInterval(timer); };
  }, [selected, view]);

  const activeRunIds = workspace?.campaigns.filter(active).map((run) => run._id).join(",") ?? "";
  useEffect(() => {
    if (!activeRunIds || !["Agents", "Home", "Buyers"].includes(view)) return;
    const timer = setInterval(() => void refresh().catch(() => {}), 4500);
    return () => clearInterval(timer);
  }, [activeRunIds, view]);

  useEffect(() => {
    if (view !== "Agents" || !activeRunIds) { setActiveRuns([]); return; }
    let done = false;
    const reload = async () => {
      const responses = await Promise.allSettled(activeRunIds.split(",").map((id) => request<Detail>(`/api/campaigns/${id}`)));
      if (!done) setActiveRuns(responses.flatMap((response) => response.status === "fulfilled" && active(response.value.campaign) ? [response.value.campaign] : []));
    };
    void reload();
    const timer = setInterval(() => void reload(), 3000);
    return () => { done = true; clearInterval(timer); };
  }, [activeRunIds, view]);

  useEffect(() => {
    if (selected && newRunId.current === selected && detail?.campaign._id === selected && view === "Campaigns") {
      newRunId.current = "";
      resultsRef.current?.focus();
    }
  }, [detail, selected, view]);

  async function act(fn: () => Promise<void>, notice?: string) {
    setBusy(true); setError(""); setMessage("");
    try { await fn(); if (notice) setMessage(notice); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The action failed."); }
    finally { setBusy(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>, fn: (form: FormData) => Promise<void>, notice?: string) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void act(() => fn(form), notice);
  }

  const shown = detail?.campaign._id === selected ? detail : undefined;
  const campaign = shown?.campaign;
  const completeSteps = campaign?.steps.filter((step) => !["pending", "running"].includes(step.status)).length ?? 0;
  const currentStep = campaign?.steps.find((step) => step.status === "running") ??
    campaign?.steps.find((step) => step.status === "pending");
  const currentTaskLeased = campaign?.steps.some((step) => step.status === "running" && (step.leaseUntil ?? 0) > Date.now());
  const replyRun = campaign?.input.name === replyRunName;
  const draftOrder = replyRun ? replyDraftOrder : listingDraftOrder;
  const salesResults = campaign?.steps.find((step) => step.agent === "sales")?.result;
  const drafts = draftOrder.flatMap((agent) => campaign?.steps.find((step) => step.agent === agent)?.result?.drafts.map((draft, index) => ({
    agent, index, draft, state: shown?.approvals.find((approval) => approval._id === `${selected}:${agent}:${index}`)?.state,
  })) ?? []);
  const artwork = campaign?.steps.find((step) => step.agent === "creative")?.result?.assets ?? [];
  const leadStep = campaign?.steps.find((step) => step.agent === "leads");
  const runLeadIds = leadStep?.result?.leadIds ?? [];
  const runLeads = runLeadIds.flatMap((id) => workspace?.leads.find((lead) => lead._id === id) ?? []);
  const leadDiscoveryWasOff = leadStep?.execution?.limitations.some((detail) => detail.startsWith("No discovery sources were enabled."));
  const missingDrafts = campaign?.steps.filter((step) => ["profile", "gigs"].includes(step.agent) &&
    !step.result?.drafts.length && ["blocked", "invalid"].includes(step.execution?.ai.status ?? "")).map((step) => step.agent === "profile" ? "Profile" : "Gig") ?? [];
  const hasOpenRequests = workspace?.leads.some((lead) => ["discovered", "new", "qualified", "proposal-prepared"].includes(lead.status));
  const inboxLeads = workspace?.leads.filter((lead) => lead.fiverrReply) ?? [];
  const currentRun = workspace?.campaigns.find(active);
  const latestRun = workspace?.campaigns[0];
  const pendingDrafts = workspace?.overview?.draftCounts.pending ?? 0;
  const report = campaign?.steps.find((step) => step.agent === "campaign")?.result;
  const latestProfile = workspace?.lastResults?.find(({ _id }) => _id === "profile");
  const latestGigs = workspace?.lastResults?.find(({ _id }) => _id === "gigs");
  const latestCreative = workspace?.lastResults?.find(({ _id }) => _id === "creative");
  const profileReview = latestProfile?.step.result?.profileReview;
  const oldPublicProfile = workspace?.publicProfile;
  const visibleLeads = workspace?.leads.filter((lead) => (stage === "all" || normalizeStage(lead.status) === stage) &&
    `${lead.title} ${lead.excerpt} ${lead.source} ${lead.match?.service ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  const openResults = (id: string) => { newRunId.current = id; setSelected(id); setView("Campaigns"); };

  async function startRun(input: CampaignInput) {
    const record = await request<Campaign>("/api/campaigns", json("POST", input));
    openResults(record._id);
    await refresh();
  }

  function startObjective(goal: Objective, reply = false) {
    if (!workspace) return;
    const settings = workspace.settings;
    void act(() => startRun({
      objective: goal, name: reply ? replyRunName : objectiveOptions[goal], focus: settings.focus,
      marketplace: goal !== "performance", useAi: settings.aiEnabled,
      sources: reply ? [] : settings.sources, aiMax: settings.aiMax,
    }));
  }

  function connectSeller() {
    void act(async () => {
      const { url } = await request<{ url: string }>("/api/seller/connect", json("POST", {}));
      const provider = new URL(url);
      if (provider.protocol !== "https:" || !/(^|\.)fiverr\.com$/i.test(provider.hostname) || provider.username || provider.password) {
        throw new Error("Fiverr returned an unexpected sign-in address.");
      }
      window.location.assign(provider.href);
    });
  }

  async function syncInbox() {
    const result = await request<InboxSync>("/api/seller/sync", json("POST", {}));
    await refresh();
    setMessage(`Checked ${counted(result.checked, "conversation")}. Imported ${counted(result.imported, "message")}.${result.failed ? ` ${counted(result.failed, "conversation")} could not be checked.` : ""}`);
  }

  function loadOrders() {
    void act(async () => {
      setOrderError("");
      try {
        const result = await request<{ orders: SellerOrder[] }>("/api/seller/orders");
        setOrders(result.orders);
      } catch (failure) {
        setOrderError(failure instanceof Error ? failure.message : "Unable to check orders.");
      }
    });
  }

  function control(action: string) {
    if (!campaign) return;
    void act(async () => {
      await request(`/api/campaigns/${campaign._id}/control`, json("POST", { action }));
      await Promise.all([refresh(), refreshDetail(campaign._id)]);
    });
  }

  function draftAction(agent: Agent, index: number, action: string, section?: string) {
    if (!campaign) return;
    void act(async () => {
      const route = `/api/campaigns/${campaign._id}/drafts/${agent}/${index}`;
      const version = shown?.versions[`${campaign._id}:${agent}:${index}`];
      const copy = action === "copy" || action === "approve-copy";
      if (action === "approve-copy") await request(route, json("POST", { action: "approve", version }));
      const output = await request<{ draft?: Draft }>(route, json("POST", { action: copy ? "export" : action, version }));
      if (output.draft && (copy || action === "export")) {
        if (copy) {
          const text = section ? Object.entries(copyableGigFields(output.draft)).find(([label]) => label === section)?.[1]
            : output.draft.action === "profile-edit" ? output.draft.content.match(/^About\n([\s\S]*?)(?:\n\nConfirmed skills|$)/)?.[1] ?? output.draft.content
              : output.draft.content;
          try {
            if (!text) throw new Error("This field changed. Reload the draft before copying it.");
            await navigator.clipboard.writeText(text);
          } finally {
            if (action === "approve-copy") await refreshDetail(campaign._id);
          }
          return;
        }
        const url = URL.createObjectURL(new Blob([
          `${output.draft.title}\nTarget: ${output.draft.target}\n\n${output.draft.content}`,
        ], { type: "text/plain" }));
        const download = document.createElement("a");
        download.href = url;
        download.download = `fiverr-${agent}-${index + 1}.txt`;
        download.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      await Promise.all([refreshDetail(campaign._id), refresh()]);
    }, action === "approve-copy" ? "Approved and copied." : action === "copy" ? section ? `Gig ${section} copied.` : "Draft copied." : action === "export" ? "Draft downloaded." :
      action === "approve" ? "Draft approved. You can now use this version." : action === "send" ? "Reply sent through Fiverr." : undefined);
  }

  return <div className="shell">
    <aside className="sidebar">
      <a href="/" className="brand" onClick={(event) => { event.preventDefault(); setView("Home"); }}>
        <span className="brand-mark" aria-hidden="true">fa</span><span>Fiverr Account<br />Manager</span>
      </a>
      <nav aria-label="Workspace views">{primaryViews.map((item) =>
        <button key={item} aria-current={view === item ? "page" : undefined} onClick={() => setView(item)}>{viewCopy[item].label}</button>)}
        <details className="more-nav" open={secondaryViews.includes(view) || undefined}>
          <summary>More tools</summary>
          <div>{secondaryViews.map((item) => <button key={item} aria-current={view === item ? "page" : undefined}
            onClick={() => setView(item)}>{viewCopy[item].label}</button>)}</div>
        </details>
      </nav>
      <div className="sidebar-account">
        <div className="connection"><span className={workspace ? "dot online" : "dot"} /> <span>{workspace ? "Local workspace" : "Connecting locally"}</span></div>
        <form action="/logout" method="post"><button type="submit">Sign out</button></form>
      </div>
    </aside>
    <main>
      <header className="page-header"><div><h1>{viewCopy[view].title}</h1>
        {viewCopy[view].detail && <p>{viewCopy[view].detail}</p>}</div>
        <button className="theme-toggle" aria-pressed={theme === "dark"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
          <span aria-hidden="true">◐</span> Dark mode
        </button>
      </header>
      {error && <div className="notice error" role="alert">{error}</div>}
      {message && <div className="notice" role="status">{message}</div>}
      {!workspace && !error && <p>Loading local workspace…</p>}
      {view === "Home" && <>
        <section className="panel start-card home-start">
          <div><h2>Run the manager</h2>
            <p>Find leads, prepare drafts, and make gig thumbnails in one run.</p></div>
          {currentRun ? <button className="primary" onClick={() => openResults(currentRun._id)}>View run in progress</button> :
            <button className="primary" disabled={busy || !workspace?.settings} onClick={() => startObjective("complete")}>{busy ? "Starting…" : "Run manager"}</button>}
        </section>
        {latestRun && !currentRun && <section className="panel start-card run">
          <div><h2>Latest run</h2><p>{pendingDrafts ? `${counted(pendingDrafts, "draft")} to review across recent runs.` : date(latestRun.createdAt)}</p></div>
          <button onClick={() => openResults(latestRun._id)}>Open results</button>
        </section>}
        {workspace && !workspace.costGuard && <p className="run muted">AI drafting needs one-time setup. <button onClick={() => setView("Settings")}>Open settings</button></p>}
      </>}
      {view === "Buyers" && workspace && <>
        <section className="panel start-card seller-summary">
          <div><h2>{sellerAccount?.connected ? "Fiverr is connected" : "Connect your Fiverr account"}</h2>
            <p>{sellerAccount?.connected ? [
              sellerAccount.inboxEnabled ? "Inbox access" : "Inbox access unavailable",
              sellerAccount.replyEnabled ? "Approved replies can be sent here" : "Replies are sent in Fiverr",
              sellerAccount.ordersEnabled ? "Order access" : "Order access unavailable",
            ].join(" · ") : "Use Fiverr sign-in to give this app permission to check your inbox and orders."}</p>
            {!sellerAccount?.connected && !sellerAccount?.configured && <p className="muted">This local installation needs Fiverr Developer app details first.</p>}
          </div>
          {sellerAccount?.connected ? <button onClick={() => setView("Settings")}>Manage connection</button> :
            sellerAccount?.configured ? <button className="primary" disabled={busy} onClick={connectSeller}>Connect Fiverr</button> :
              <button onClick={() => setView("Settings")}>See connection setup</button>}
        </section>
        <div className="layout run buyer-layout">
          <section className="panel"><h2>Buyer messages</h2>
            <p className="muted">Check for messages, then draft replies to review. You choose what to send.</p>
            <div className="actions">
              {canReadInbox && <>
                <button className="primary" disabled={busy || Boolean(currentRun)} onClick={() => startObjective("clients", true)}>Check inbox and draft replies</button>
                <button disabled={busy} onClick={() => void act(syncInbox)}>Check for messages only</button>
              </>}
              {!canReadInbox && inboxLeads.some((lead) => !["won", "lost", "closed"].includes(lead.status)) &&
                <button disabled={busy || Boolean(currentRun)} onClick={() => startObjective("clients", true)}>Draft replies to saved requests</button>}
              {!canReadInbox && <button onClick={() => setView("Leads")}>Add a buyer request manually</button>}
              <a href="https://www.fiverr.com/inbox" target="_blank" rel="noreferrer">Open Fiverr inbox ↗</a>
            </div>
            {inboxLeads.length ? <div>{inboxLeads.map((lead) => <article className="record" key={lead._id}>
              <div className="heading"><h3>{lead.title}</h3><span className="status">{simpleStage(normalizeStage(lead.status))}</span></div>
              <p className="muted">{lead.fiverrReply?.username} · Saved {date(lead.addedAt)}</p>
              <p>{lead.excerpt}</p>
              {lead.url && <a href={lead.url} target="_blank" rel="noreferrer">Open conversation in Fiverr ↗</a>}
            </article>)}</div> : <p className="empty">{canReadInbox ?
              "Messages you import will appear here." : "Buyer messages appear here after connecting with inbox access."}</p>}
          </section>
          <section className="panel"><div className="heading"><h2>Seller orders</h2>
            {canReadOrders && <button disabled={busy} onClick={loadOrders}>Refresh</button>}</div>
            {!canReadOrders ? <p className="empty">Connect Fiverr with order access to see orders here.</p> : orderError ?
              <p className="error-text" role="alert">{orderError}</p> : !orders ? <p className="empty" role="status">Checking Fiverr for orders…</p> :
                !orders.length ? <p className="empty">Fiverr returned no orders for this account.</p> : orders.map((order) =>
                  <article className="record" key={order.id}><div className="heading"><h3>{order.title || `Order ${order.id}`}</h3>
                    {order.status && <span className="status">{simpleStage(order.status.toLowerCase().replaceAll("_", "-"))}</span>}</div>
                    <p className="muted">{[order.buyer, order.amount != null && `${order.currency ? `${order.currency} ` : ""}${order.amount}`,
                      order.dueAt && Number.isFinite(Date.parse(order.dueAt)) && `Due ${date(order.dueAt)}`].filter(Boolean).join(" · ")}</p>
                  </article>)}
          </section>
        </div>
      </>}
      {view === "Campaigns" && <>
        {!selected && workspace && <section className="panel start-card">
          <div><h2>No results yet</h2><p>Your drafts and leads will appear here.</p></div>
          <button className="primary" disabled={busy} onClick={() => startObjective("complete")}>Run manager</button>
        </section>}
        {selected && !campaign && <p className="run muted" role="status">Loading the selected run…</p>}
        {campaign && <section className="panel run run-results" ref={resultsRef} tabIndex={-1} aria-labelledby="run-heading">
          <div className="heading"><div><h2 id="run-heading">{active(campaign) ? "Manager is working" : campaign.status === "completed" ? "Work ready to review" : campaign.input.name}</h2>
            <p className="muted run-date">{date(campaign.createdAt)}</p></div>{badge(campaign.status)}</div>
          {active(campaign) && <div className="run-progress" aria-live="polite">
            <p>{campaign.status === "queued" ? "Starting…" : currentStep ? tasks[currentStep.agent] : "Saving results…"}</p>
            <progress value={completeSteps} max={campaign.steps.length} aria-label="Run progress" />
          </div>}
          {campaign.status === "failed" && <p className="error-text">The run stopped. Retry to continue from saved results.</p>}
          <div className="actions">
            {active(campaign) && <button disabled={busy} onClick={() => control("pause")}>Pause after current task</button>}
            {["paused", "failed"].includes(campaign.status) && <button disabled={busy || currentTaskLeased} onClick={() => control("resume")}>{campaign.status === "failed" ? "Retry and resume" : "Resume"}</button>}
            {active(campaign) && !currentTaskLeased && Date.now() - Date.parse(campaign.updatedAt) >= 20_000 &&
              <button disabled={busy} onClick={() => control("resume")}>Reconnect workflow</button>}
            {!["stopped", "completed"].includes(campaign.status) && <button disabled={busy} onClick={() => control("stop")}>Stop</button>}
            {campaign.status === "completed" &&
              (missingDrafts.length > 0 && !workspace?.costGuard ? <button onClick={() => setView("Settings")}>Set up AI drafts</button> :
                <button disabled={busy || Boolean(currentRun)} onClick={() => void act(() => startRun({
                  ...campaign.input, sources: replyRun ? [] : workspace?.settings.sources ?? [],
                  hnThread: workspace?.settings.sources.includes("hn") ? campaign.input.hnThread : undefined,
                }))}>Run again</button>)}
          </div>

          {(!active(campaign) || drafts.length > 0 || runLeadIds.length > 0 || artwork.length > 0) &&
            <div className="result-counts" aria-label="Run outputs">
              <div><strong>{drafts.length}</strong><span>Drafts</span></div>
              <div><strong>{runLeadIds.length}</strong><span>Qualified leads</span></div>
              <div><strong>{artwork.length}</strong><span>Images</span></div>
            </div>}
          {missingDrafts.length > 0 && <p className="result-alert">{missingDrafts.join(" and ")} {missingDrafts.length === 2 ? "drafts are" : "draft is"} unavailable. Your other results are saved.</p>}
          {leadDiscoveryWasOff && <p className="result-alert">Lead search was off. <button onClick={() => setView("Settings")}>Set up lead sources</button></p>}
          {runLeadIds.length > 0 && <section className="run-output" aria-label="Qualified leads">
            <h3>Leads to review</h3>
            {runLeads.map((lead) => <div className="compact-lead" key={lead._id}><div><strong>{lead.title}</strong><small>
              {workspace?.sourceRegistry[lead.source as SourceId]?.name ?? lead.source}{lead.match ? ` · ${lead.match.score}/100 fit` : ""}
            </small></div><button onClick={() => { setQuery(lead.title); setStage("all"); setView("Leads"); }}>Review lead</button></div>)}
            {runLeads.length < runLeadIds.length && <button onClick={() => { setQuery(""); setStage("all"); setView("Leads"); }}>Open saved opportunities</button>}
          </section>}
          {replyRun && salesResults?.drafts.length === 0 &&
            <p className="muted">No reply drafts were created. Check that your saved requests are open, relevant to your services, and allow replies.</p>}

          {!!drafts.length && <section className="run-output" aria-labelledby="drafts-heading">
            <h3 id="drafts-heading">Review your drafts</h3>
            <p className="muted">Open an item to review it. Publish gig and profile changes in Fiverr.</p>
            {drafts.map(({ agent, index, draft, state }) =>
              <details className="review-item" key={`${agent}:${index}`}>
                <summary><span><small>{draftKinds[draft.action]}{draft.origin === "local-evidence" ? " · Based on existing information" : ""}</small><strong>{draft.title}</strong></span><small>{state === "applied" ? "Used" : state === "approved" ? "Approved" : "Review"}</small></summary>
                <div className="step-body">
                  <p className="muted">{draft.target}</p>
                  <pre>{draft.content}</pre>
                  {state !== "applied" && <details className="edit-draft"><summary>Edit draft</summary>
                    <form key={`${draft.title}:${draft.content}`} onSubmit={(event) => submit(event, async (form) => {
                      await request(`/api/campaigns/${campaign._id}/drafts/${agent}/${index}`,
                        json("PUT", { title: field(form, "title"), content: field(form, "content") }));
                      await refreshDetail(campaign._id);
                    }, "Draft saved. Approve the edited version when ready.")}>
                      <label>Draft title<input name="title" required maxLength={200} defaultValue={draft.title} /></label>
                      <label>Draft text<textarea name="content" rows={5} required maxLength={draft.action === "message" && draft.fiverrReply ? 2500 : 9500} defaultValue={draft.content} /></label>
                      <button disabled={busy}>Save edited draft</button>
                    </form></details>}
                  <div className="actions">
                    {(!state || state === "revoked") && <>
                      <button className="primary" disabled={busy} onClick={() => draftAction(agent, index, "approve-copy")}>Approve &amp; copy</button>
                      <button disabled={busy} onClick={() => draftAction(agent, index, "approve")}>Approve only</button>
                    </>}
                    {(state === "approved" || state === "applied") && <>
                      {state === "approved" && draft.action === "message" && draft.fiverrReply && sellerAccount?.connected && sellerAccount.replyEnabled &&
                        <button className="primary" disabled={busy} onClick={() => {
                          if (window.confirm(`Send this approved reply to ${draft.fiverrReply?.username} on Fiverr?`)) draftAction(agent, index, "send");
                        }}>Send reply on Fiverr</button>}
                      <button disabled={busy} onClick={() => draftAction(agent, index, "export")}>Download draft</button>
                      <button disabled={busy} onClick={() => draftAction(agent, index, "copy")}>Copy draft</button>
                      {draft.action === "gig-publish" ?
                        <a href={workspace?.capabilities?.[draft.action]?.manualUrl} target="_blank" rel="noreferrer">Open Fiverr to edit or publish ↗</a> :
                        (draft.target.startsWith("https://") || workspace?.capabilities?.[draft.action]?.manualUrl) &&
                        <a href={draft.target.startsWith("https://") ? draft.target : workspace?.capabilities?.[draft.action]?.manualUrl}
                          target="_blank" rel="noreferrer">{draft.action === "message" ? "Open conversation ↗" : "Open destination ↗"}</a>}
                    </>}
                    {state === "approved" && <><button disabled={busy} onClick={() => draftAction(agent, index, "mark-applied")}>Mark as used</button>
                      <button disabled={busy} onClick={() => draftAction(agent, index, "revoke")}>Undo approval</button></>}
                  </div>
                  {(state === "approved" || state === "applied") && draft.action === "gig-publish" &&
                    <div className="actions" aria-label="Copy individual gig fields">
                      {Object.entries(copyableGigFields(draft)).filter(([, value]) => value).map(([label]) =>
                        <button key={label} disabled={busy} onClick={() => draftAction(agent, index, "copy", label)}>Copy {label}</button>)}
                    </div>}
                </div>
              </details>)}
          </section>}

          {!!artwork.length && <section className="run-output"><h3>Images ready to download</h3>
            <div className="thumbnail-grid">{artwork.map((asset, index) => <figure key={asset.id}>
              <img src={`/api/assets/${asset.id}`} alt={asset.title} loading="lazy" />
              <figcaption><a href={`/api/assets/${asset.id}`} download>Download image {index + 1} ↓</a></figcaption>
            </figure>)}</div>
          </section>}

          <details className="run-output" key={campaign._id} onToggle={(event) => setDetailedRun(event.currentTarget.open ? campaign._id : "")}>
            <summary>Research and run details</summary>
            {detailedRun === campaign._id && <>
            {report && <p className="muted">{report.summary}</p>}
            <div className="steps">{campaign.steps.map((step) =>
              <details key={step.agent} open={step.status === "failed" || undefined}>
                <summary><span><strong>{labels[step.agent]}</strong>{step.result?.summary && <small>{step.result.summary}</small>}</span>{agentBadge(step)}</summary>
                <AgentExecution step={step} />
              </details>)}</div>
            <details className="logs"><summary>Technical log</summary><ul>{campaign.log.toReversed().map((entry, index) => <li key={index}>{date(entry.at)} · {entry.detail}</li>)}</ul></details>
            </>}
          </details>
        </section>}

        <details className="panel run"><summary>Previous runs and custom tasks</summary>
          <div className="layout run">
          <section className="panel">
            <h2>Previous runs</h2>
            {workspace?.campaigns.length ? <div className="history">{workspace.campaigns.map((run) =>
              <button key={run._id} className={selected === run._id ? "selected" : ""} onClick={() => {
                if (selected === run._id) resultsRef.current?.focus();
                else { newRunId.current = run._id; setSelected(run._id); }
              }}>
                <span><strong>{run.input.name}</strong><small>{date(run.createdAt)}</small></span>{badge(run.status)}
              </button>)}</div> : <p className="empty">Your results will appear here after your first run.</p>}
          </section>
          <section className="panel">
            <details className="custom-run">
              <summary><strong>Run a specific task</strong></summary>
              <form onSubmit={(event) => { event.preventDefault(); startObjective(objective); }}>
                <label>What would you like to do?<select value={objective} onChange={(event) => setObjective(event.target.value as Objective)}>
                  {Object.entries(objectiveOptions).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                </select></label>
                <button className="primary" disabled={busy || !workspace || Boolean(currentRun)}>Start task</button>
              </form>
              <details className="custom-run"><summary>Custom focus and inputs</summary>
              <form onSubmit={(e) => submit(e, (form) => startRun({
                objective: field(form, "objective") as Objective, name: field(form, "name"), focus: field(form, "focus"), marketplace: form.has("marketplace"),
                hnThread: field(form, "hn") || undefined, useAi: form.has("ai"), aiMax: workspace?.settings?.aiMax,
              }))}>
                <label>Objective<select name="objective">{Object.entries(objectiveOptions).map(([value, label]) =>
                  <option value={value} key={value}>{label}</option>)}</select></label>
                <label>Run name<input name="name" placeholder="Three.js landing pages" required maxLength={90} /></label>
                <label>Service to focus on<input name="focus" placeholder="Three.js landing page development" required maxLength={120} /></label>
                <label className="check"><input type="checkbox" name="marketplace" /> Read public Fiverr gigs and competitor listings</label>
                <label>Approved Hacker News freelance thread ID<input name="hn" inputMode="numeric" pattern="[0-9]{1,12}" placeholder="Optional" /></label>
                <label className="check"><input type="checkbox" name="ai" defaultChecked={workspace?.settings?.aiEnabled} /> Use Codex to reason over run evidence and draft content</label>
                <button className="primary" disabled={busy || !workspace || Boolean(currentRun)}>Start custom run</button>
              </form>
              </details>
            </details>
          </section>
          </div>
        </details>
      </>}
      {view === "Agents" && <div className="agent-grid">{executionOrder.map((agent) => {
        const latest = workspace?.lastResults?.find((entry) => entry._id === agent);
        const lastSuccess = workspace?.lastSuccesses?.find((entry) => entry._id === agent);
        const currentRun = activeRuns.find((run) => run.steps.some((step) => step.agent === agent && step.status === "running"));
        const current = currentRun?.steps.find((step) => step.agent === agent);
        const output = current ?? latest?.step;
        return <section className="panel" key={agent}>
          <div className="heading"><h2>{labels[agent]}</h2>{output && agentBadge(output)}</div>
          <p>{tasks[agent]}</p>
          {currentRun && <button onClick={() => openResults(currentRun._id)}>Open {currentRun.input.name}</button>}
          {output?.result?.summary && <p className="result-summary">{output.result.summary}</p>}
          {lastSuccess && <p className="muted">Last successful result · {date(lastSuccess.at)}</p>}
          {output ? <details><summary>{current ? "Inspect current task" : "Inspect latest execution"}</summary><AgentExecution step={output} includeDrafts /></details> :
            <p className="empty">Run a campaign that includes this agent to see its output.</p>}
          {latest && <button className="open-report" onClick={() => openResults(latest.campaign)}>Open latest report</button>}
        </section>;
      })}</div>}
      {view === "Leads" && <div className="layout wide-right">
        <section className="panel"><h2>Add a genuine request</h2>
          <form onSubmit={(e) => submit(e, async (form) => {
            const response = await request<{ duplicate: boolean }>("/api/leads", json("POST", {
              title: field(form, "title"), excerpt: field(form, "excerpt"), source: field(form, "source"), url: field(form, "url"),
              eligibility: field(form, "eligibility"), budgetUsd: field(form, "budget") ? Number(field(form, "budget")) : undefined,
            }));
            await refresh(); setMessage(response.duplicate ? "This request is already saved." : "Request saved.");
          })}>
            <label>Request title<input name="title" maxLength={160} required /></label>
            <label>Buyer’s request<textarea name="excerpt" placeholder="Paste the relevant text and remove contact details first." maxLength={3000} required rows={4} /></label>
            <label>Source<select name="source"><option value="fiverr-inbound">Fiverr inbox</option><option value="mira">Mira match</option><option value="referral">Referral</option><option value="external-request">External request</option></select></label>
            <label>Source or conversation URL<input name="url" type="url" placeholder="https://…" /></label>
            <label>Allowed response<select name="eligibility"><option value="unknown">Review source rules</option><option value="reply-allowed">Reply allowed</option><option value="fiverr-link-allowed">Fiverr link allowed</option><option value="human-only">Human-written reply only</option></select></label>
            <label>Buyer budget in USD<input name="budget" type="number" min="1" step="0.01" /></label>
            <button className="primary" disabled={busy || !workspace}>Save request</button>
          </form>
        </section>
        <section className="panel"><h2>Opportunities</h2>
          <div className="lead-filters">
            <label>Search requests<input type="search" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
            <label>Pipeline stage<select value={stage} onChange={(e) => setStage(e.target.value)}>
              <option value="all">All stages</option>{stageOptions.map((value) => <option key={value} value={value}>{simpleStage(value)}</option>)}
            </select></label>
          </div>
          {!visibleLeads?.length && <p className="empty">{workspace?.leads.length ? "No saved requests match these filters." :
            "Enable a discovery source in Settings or add a real buyer request."}</p>}
          {hasOpenRequests && <div className="reply-start">
            <p className="muted">Match your open requests to your skills and draft replies where allowed.</p>
            <button className="primary" disabled={busy || active(campaign)} onClick={() => startObjective("clients", true)}>Draft replies to saved requests</button>
          </div>}
          {visibleLeads?.map((lead) => <article className="record" key={lead._id}>
            <div className="heading"><h3>{lead.title}</h3>{lead.match && <strong>{lead.match.score}/100 fit</strong>}</div>
            <p className="muted">{workspace?.sourceRegistry?.[lead.source as SourceId]?.name ?? lead.source} · Discovered {date(lead.addedAt)}</p>
            <p>{lead.excerpt}</p>
            <p><strong>Budget</strong> {lead.budgetUsd ? `USD ${lead.budgetUsd}` : lead.budgetText ?? "Unavailable"}</p>
            {lead.match && <details><summary>Fit and recommended action</summary>
              <p><strong>Matching service</strong> {lead.match.service}</p>
              <ul>{[...lead.match.reasons, ...lead.match.weakSignals].map((note, index) => <li key={index}>{note}</li>)}</ul>
              <p>{lead.match.next}</p></details>}
            <p className="muted">{lead.contactMethod ?? (lead.eligibility === "human-only" ? "Send only a human-written response through the original source." : "Verify permissions and use the original conversation.")}</p>
            {lead.url && <a href={lead.url} target="_blank" rel="noreferrer">Open source ↗</a>}
            {lead.source === "remotive" && <label className="check">
              <input type="checkbox" checked={lead.eligibility === "reply-allowed"} disabled={busy} onChange={(event) => {
                const permitted = event.target.checked;
                void act(async () => {
                  await request(`/api/leads/${lead._id}/application-permission`, json("PUT", { permitted }));
                  await refresh();
                });
              }} /> I checked the employer’s rules and can use an AI-assisted draft for this application.
            </label>}
            <label>Lead status<select value={normalizeStage(lead.status)} disabled={busy} onChange={(e) => {
              const status = e.target.value;
              const needsConfirmation = ["contacted", "responded", "negotiating", "won", "lost"].includes(status);
              if (needsConfirmation && !window.confirm(`Confirm the real outcome: ${simpleStage(status)}.`)) return;
              void act(async () => { await request(`/api/leads/${lead._id}`, json("PATCH", { status, confirmed: needsConfirmation })); await refresh(); });
            }}>{stageOptions.map((status) => <option value={status} key={status}>{simpleStage(status)}</option>)}</select></label>
          </article>)}
        </section>
      </div>}
      {view === "Profile" && <div className="layout">
        <section className="panel"><h2>Public Fiverr profile</h2>
          {oldPublicProfile ? <><p><a href={oldPublicProfile.source} target="_blank" rel="noreferrer">{oldPublicProfile.title || "Open public profile"}</a></p>
            <p className="muted">Observed {date(oldPublicProfile.observedAt)}</p><pre>{oldPublicProfile.about}</pre></> :
            <p className="empty">Run an account optimization to retrieve the public About section.</p>}
        </section>
        <section className="panel"><h2>Suggested profile changes</h2>
          {profileReview ? <>
            <div className="compare-grid"><div><h3>Before</h3><pre>{profileReview.before || "Public About was unavailable."}</pre></div>
              <div><h3>Suggested About</h3><pre>{profileReview.after || "A validated AI draft is unavailable."}</pre></div></div>
            {!!profileReview.skills.length && <p><strong>Confirmed skills</strong> {profileReview.skills.join(", ")}</p>}
            {!!profileReview.portfolio.length && <ul>{profileReview.portfolio.map((item) => <li key={item}>{item}</li>)}</ul>}
            {!!profileReview.rationale.length && <ul>{profileReview.rationale.map((item) => <li key={item}>{item}</li>)}</ul>}
            {latestProfile && <button onClick={() => openResults(latestProfile.campaign)}>Open review and approval</button>}
          </> : <p className="empty">The latest profile audit and draft will appear here.</p>}
        </section>
        {workspace && <section className="panel"><h2>Skills and past work</h2>
          <form onSubmit={(e) => submit(e, async (form) => {
            const split = (key: string) => field(form, key).split("\n").map((value) => value.trim()).filter(Boolean);
            await request("/api/profile", json("PUT", { skills: split("skills"), experience: field(form, "experience"), portfolio: split("portfolio") }));
            await refresh();
          }, "Profile evidence saved locally.")}>
            <label>Confirmed skills, one per line<textarea name="skills" rows={5} defaultValue={workspace.profile.skills.join("\n")} /></label>
            <label>Experience you can substantiate<textarea name="experience" rows={4} maxLength={1800} defaultValue={workspace.profile.experience} /></label>
            <label>Portfolio examples, one per line<textarea name="portfolio" rows={4} defaultValue={workspace.profile.portfolio.join("\n")} /></label>
            <button className="primary" disabled={busy}>Save profile evidence</button>
          </form>
        </section>}
      </div>}
      {view === "Listings" && <div className="layout">
        <section className="panel"><h2>Published gig snapshot</h2>
          {workspace?.gigs.filter((gig) => gig.source === "fiverr").map((gig) => <article className="record" key={gig._id}>
            <h3><a href={`https://www.fiverr.com/${gig._id}`} target="_blank" rel="noreferrer">{gig.title}</a></h3>
            <p>{gig.currency} {gig.price}{gig.observedAt ? ` · observed ${date(gig.observedAt)}` : ""}
              {gig.listingState === "not-in-last-snapshot" && " · absent from the last complete snapshot"}</p>
            <details><summary>Listing language and package details</summary><p>{gig.description}</p><ul>{gig.packages?.map((item, i) =>
              <li key={i}>{item.tier} · {item.currency} {item.price} · {item.title} · {item.description}</li>)}</ul></details>
          </article>)}
          {!workspace?.gigs.some((gig) => gig.source === "fiverr") && <p className="empty">Run a campaign with public Fiverr lookup to retrieve published gigs.</p>}
        </section>
        <section className="panel"><h2>Gig audits and new offer</h2>
          {latestGigs?.step.result?.gigReview?.existing.map((audit) => <article className="record" key={audit.id}><h3>{audit.title}</h3>
            <ul>{audit.findings.map((item, index) => <li key={index}>{item}</li>)}</ul></article>)}
          {latestGigs?.step.result?.gigReview?.newGig && <details className="record">
            <summary><strong>{latestGigs.step.result.gigReview.newGig.title}</strong></summary>
            <GigDetails gig={latestGigs.step.result.gigReview.newGig} />
          </details>}
          {latestGigs ? <button className="open-report" onClick={() => openResults(latestGigs.campaign)}>Open gig review and approvals</button> :
            <p className="empty">A successful gig analysis will appear here with its supporting facts.</p>}
        </section>
        <section className="panel"><h2>Add gig details by hand</h2>
          <p className="muted">Use this when you want the drafts to see gig details that the public Fiverr lookup could not load.</p>
          <form onSubmit={(e) => submit(e, async (form) => {
            await request("/api/gigs", json("POST", { title: field(form, "title"), description: field(form, "description"), price: Number(field(form, "price")), currency: field(form, "currency").toUpperCase() }));
            await refresh();
          }, "Listing snapshot saved.")}>
            <label>Title<input name="title" required maxLength={160} /></label>
            <label>Description<textarea name="description" required rows={4} maxLength={2500} /></label>
            <label>Starting price<input name="price" type="number" min={0} step="0.01" required /></label>
            <label>Currency<input name="currency" defaultValue="USD" maxLength={3} required /></label>
            <button className="primary" disabled={busy || !workspace}>Save listing</button>
          </form>
          {workspace?.gigs.filter((gig) => gig.source === "manual").map((gig) => <div className="record" key={gig._id}><strong>{gig.title}</strong><p className="muted">{gig.currency} {gig.price} · saved manually</p></div>)}
        </section>
      </div>}
      {view === "Creative" && <div className="layout">
        <section className="panel"><h2>Latest local designs</h2>
          {latestCreative?.step.result?.assets?.map((asset) => <figure key={asset.id}>
            <img src={`/api/assets/${asset.id}`} alt={asset.title} />
            <figcaption><a href={`/api/assets/${asset.id}`} download>Download PNG ↓</a> · {asset.title}</figcaption>
            {asset.prompt && <details><summary>Image generation prompt</summary><p>{asset.prompt}</p></details>}
          </figure>)}
          {latestCreative ? <button onClick={() => openResults(latestCreative.campaign)}>Open creative report and post drafts</button> :
            <p className="empty">Run an account or gig campaign to render variants.</p>}
        </section>
        <section className="panel"><h2>Import thumbnail artwork</h2>
          <form onSubmit={(e) => submit(e, async (form) => {
            const file = form.get("file");
            if (!(file instanceof File) || !file.size) throw new Error("Select a PNG or JPEG.");
            const params = new URLSearchParams({ title: field(form, "title"), provenance: field(form, "provenance"), rights: field(form, "rights") });
            await request(`/api/artwork?${params}`, { method: "POST", headers: { "Content-Type": file.type }, body: file });
            await refresh();
          }, "Artwork imported and resized for Fiverr.")}>
            <label>PNG or JPEG<input type="file" name="file" accept="image/png,image/jpeg" required /></label>
            <label>Title<input name="title" required maxLength={100} /></label>
            <label>Artwork source or AI tool<input name="provenance" maxLength={160} required /></label>
            <label className="check"><input type="checkbox" name="rights" value="confirmed" required /> I have commercial usage rights</label>
            <button className="primary" disabled={busy || !workspace}>Import image</button>
          </form>
          {workspace?.artwork.map((image) => <figure key={image._id}><img src={`/api/assets/${image._id}`} alt={image.title} /><figcaption><a href={`/api/assets/${image._id}`} download>{image.title} ↓</a> · {image.provenance}</figcaption></figure>)}
        </section>
      </div>}
      {view === "Performance" && <>
        {workspace?.overview && <section className="panel funnel"><h2>Lead pipeline</h2>
          {Object.entries(workspace.overview.pipeline).map(([name, count]) => <div key={name}>
            <span>{simpleStage(name)}</span><progress value={count} max={Math.max(1, workspace.overview.discovered)} aria-label={name} /><strong>{count}</strong>
          </div>)}
        </section>}
        <section className="panel"><h2>Import statistics</h2><p className="muted">Use comparable date windows. Leave unavailable counts blank and enter zero for a measured zero.</p>
          <form onSubmit={(e) => submit(e, async (form) => {
            const file = form.get("file");
            const csv = file instanceof File && file.size ? await file.text() : field(form, "csv");
            await request("/api/metrics", json("POST", { csv })); await refresh();
          }, "Statistics imported and analyzed.")}>
            <label>CSV file<input type="file" name="file" accept=".csv,text/csv" /></label>
            <label>Or paste CSV<textarea name="csv" rows={3} placeholder={csvExample} /></label><button className="primary" disabled={busy || !workspace}>Analyze import</button>
          </form>
        </section>
        <section className="panel run"><h2>Performance snapshots</h2>
          {workspace?.metrics.length ? <div className="table-scroll"><table><thead><tr><th>Gig / window</th><th>Impressions</th><th>Clicks</th><th>Orders</th><th>CTR</th><th>Conversion</th><th>Recommendation</th></tr></thead>
            <tbody>{workspace.metrics.map((metric) => <tr key={metric._id}><td>{metric.gig}<small>{metric.start} → {metric.end} · {metric.source}</small></td><td>{metric.impressions ?? "—"}</td>
              <td>{metric.clicks ?? "—"}</td><td>{metric.orders ?? "—"}</td><td>{percent(metric.ctr)}{metric.deltaCtr !== null && <small>{(metric.deltaCtr * 100).toFixed(1)} pp vs baseline</small>}</td>
              <td>{percent(metric.conversion)}</td><td>{metric.recommendation}</td></tr>)}</tbody></table></div> : <p className="empty">Import a snapshot to see rates and recommendations.</p>}
        </section>
      </>}
      {view === "Settings" && workspace?.settings && <>
        <section className="panel start-card seller-summary">
          <div><h2>Fiverr connection</h2>
            {sellerAccount?.connected ? <><p>Connected as <strong>saadakhtar680</strong>.</p>
              <details><summary>Granted permissions</summary><ul>{sellerAccount.scopes.map((scope) => <li key={scope}>{scope}</li>)}</ul></details></> :
              sellerAccount?.configured ? <p>Continue to Fiverr to sign in and approve inbox and order access.</p> : <>
                <p>Automatic inbox and order access needs a Fiverr-approved developer app. Public gig research is available without it.</p>
                <details><summary>Developer app setup</summary>
                  <p>Ask Fiverr to approve <code>http://127.0.0.1:4317/api/seller/callback</code> for your app. Save the approved client ID and secret in your private <code>.env.fiverr</code> file, then restart the manager.</p>
                  <p><a href="https://www.fiverr.com/docs/get-access" target="_blank" rel="noreferrer">Fiverr developer access guide ↗</a></p>
                </details>
              </>}
          </div>
          {sellerAccount?.connected ? <button disabled={busy} onClick={() => void act(async () => {
            await request("/api/seller/disconnect", json("POST", {}));
            await refresh();
          }, "Fiverr was disconnected from this app.")}>Disconnect</button> :
            sellerAccount?.configured && <button className="primary" disabled={busy} onClick={connectSeller}>Connect Fiverr</button>}
        </section>
        <div className="layout run">
        <section className="panel"><h2>What to look for</h2>
          <form key={JSON.stringify(workspace.settings)} onSubmit={(e) => submit(e, async (form) => {
            await request("/api/settings", json("PUT", {
              focus: field(form, "focus"), aiMax: Number(field(form, "aiMax")), aiEnabled: form.has("ai"),
              shareBuyerText: form.has("shareBuyerText"),
              codexCostConfirmed: form.has("codexCostConfirmed"),
              sources: form.getAll("sources"),
            }));
            await refresh();
          }, "Settings saved for future campaigns.")}>
            <label>Service focus<input name="focus" defaultValue={workspace.settings.focus} maxLength={120} required /></label>
            <fieldset><legend>Search for work outside Fiverr</legend>
              {Object.entries(workspace.sourceRegistry).map(([key, source]) => <div key={key}>
                <label className="check"><input type="checkbox" name="sources" value={key} defaultChecked={workspace.settings.sources.includes(key as SourceId)} /> {source.name}</label>
                <p className="muted">{source.permissions} <a href={source.url} target="_blank" rel="noreferrer">Source rules ↗</a></p>
              </div>)}
            </fieldset>
            <fieldset><legend>AI drafting</legend>
              <label className="check"><input name="ai" type="checkbox" defaultChecked={workspace.settings.aiEnabled} /> Use Codex to prepare drafts</label>
              <label className="check"><input name="codexCostConfirmed" type="checkbox" defaultChecked={workspace.settings.codexCostConfirmed} /> I checked that automatic credit reload is off in ChatGPT.</label>
              <p className="muted">Save this once to enable AI drafts with included Codex usage. <a href="https://help.openai.com/en/articles/12642688-using-credits-for-flexible-usage-in-chatgpt-personal-plans" target="_blank" rel="noreferrer">Find your ChatGPT credit settings ↗</a></p>
              <details className="setup-details"><summary>Privacy and request limits</summary>
                <label className="check"><input name="shareBuyerText" type="checkbox" defaultChecked={workspace.settings.shareBuyerText} /> Allow Codex to draft private buyer replies</label>
                <p className="muted">When enabled, Codex receives the relevant buyer text with contact details removed where detected.</p>
                <label>Maximum AI requests per run<input name="aiMax" type="number" min={1} max={8} defaultValue={workspace.settings.aiMax} required /></label>
                <p className="muted">Codex may receive run evidence, confirmed portfolio details and redacted requirements from eligible saved requests.</p>
              </details>
            </fieldset>
            <button className="primary" disabled={busy}>Save settings</button>
          </form>
        </section>
        <section className="panel"><h2>Integration checks</h2>
          <p>{workspace.costGuard ? "Included Codex use is enabled when your allowance is available." :
            "AI drafts are paused. Confirm automatic credit reload is off under AI drafting, then save Settings."}</p>
          <div className="actions"><button disabled={busy} onClick={() => void act(async () => {
            await request("/api/integrations/check", json("POST", { codex: false })); await refresh();
          })}>Check local services and Fiverr</button>
            <button disabled={busy || !workspace.costGuard} onClick={() => void act(async () => {
              await request("/api/integrations/check", json("POST", { codex: true })); await refresh();
            })}>Run included Codex inference check</button></div>
          {workspace.diagnostics && <><p className="muted">Last checked {date(workspace.diagnostics.at)}</p>
            <ul>{workspace.diagnostics.tools.map((tool, index) => <li key={index}>{tool.name} · {tool.status}{tool.detail ? ` · ${tool.detail}` : ""}</li>)}</ul>
            {workspace.diagnostics.ai && <p>{aiLabels[workspace.diagnostics.ai.status]} {workspace.diagnostics.ai.detail}</p>}</>}
          <h3>Fiverr operations</h3>
          <ul>{workspace.detectedCapabilities.map((ability) => <li key={ability.name}>{ability.name} · {ability.mode}</li>)}</ul>
        </section>
        </div>
      </>}
    </main>
  </div>;
}

createRoot(document.getElementById("root")!).render(<App />);
