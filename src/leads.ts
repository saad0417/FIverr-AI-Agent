import { z } from "zod";
import { leadId, plain, redact, type Gig, type Lead, type SourceId } from "./domain.ts";

const hnApi = "https://hacker-news.firebaseio.com/v0";
const hnSearch = "https://hn.algolia.com/api/v1/search_by_date";
const remotive = "https://remotive.com/api/remote-jobs?category=software-dev&limit=50";
export const leadSourceRegistry: Record<SourceId, { name: string; url: string; permissions: string; cacheHours: number }> = {
  hn: { name: "Hacker News freelance requests", url: "https://github.com/HackerNews/API",
    permissions: "Public HN Search finds threads verified by the official Hacker News API. Only explicit freelance requests. Write replies yourself.",
    cacheHours: 1 },
  remotive: { name: "Remotive contract and freelance listings", url: "https://github.com/remotive-com/remote-jobs-api",
    permissions: "Public API with attribution. Listings may be delayed. Check the employer’s application instructions and apply manually through the source.",
    cacheHours: 6 },
};

const item = z.object({
  id: z.number().int().positive(), type: z.string(), title: z.string().optional(),
  text: z.string().optional(), time: z.number().optional(), kids: z.array(z.number().int().positive()).optional(),
  deleted: z.boolean().optional(), dead: z.boolean().optional(),
});
const remotiveListing = z.object({
  title: z.string(), url: z.string(), job_type: z.string().nullish(),
  publication_date: z.string(), candidate_required_location: z.string().nullish(),
  salary: z.string().nullish(), description: z.string(),
});
const recent = (date: number, days: number) => Number.isFinite(date) && date <= Date.now() && Date.now() - date <= days * 86_400_000;

async function sourceJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok) throw new Error(`Source returned HTTP ${response.status}.`);
  return response.json();
}

function withId(item: Omit<Lead, "_id">): Lead {
  return { ...item, _id: leadId(item) };
}

export async function discoverHn(thread: string | undefined, abort: AbortSignal): Promise<Lead[]> {
  if (thread && !/^\d{1,12}$/.test(thread)) throw new Error("Invalid Hacker News thread ID.");
  const signal = AbortSignal.any([abort, AbortSignal.timeout(17_000)]);
  const read = async (id: string | number) => item.nullable().parse(await sourceJson(`${hnApi}/item/${id}.json`, signal));
  const isThread = (entry: z.infer<typeof item> | null) =>
    entry?.type === "story" && /freelancer.*seeking freelancer/i.test(entry.title ?? "");
  const isCurrentThread = (entry: z.infer<typeof item> | null) => isThread(entry) && recent((entry?.time ?? 0) * 1000, 35);
  let parent;
  if (thread) {
    parent = await read(thread);
    if (!isThread(parent)) throw new Error("Choose a Hacker News freelance thread whose rules allow genuine requests.");
  } else {
    const search = new URLSearchParams({ query: "Freelancer Seeking Freelancer", tags: "story", hitsPerPage: "12",
      numericFilters: `created_at_i>${Math.floor(Date.now() / 1000) - 35 * 86400}` });
    let searchError: unknown;
    try {
      const results = z.object({ hits: z.array(z.object({ objectID: z.string().regex(/^\d+$/), title: z.string().nullable() })) })
        .parse(await sourceJson(`${hnSearch}?${search}`, AbortSignal.any([signal, AbortSignal.timeout(5_000)])));
      const ids = [...new Set(results.hits.filter(({ title }) => /freelancer.*seeking freelancer/i.test(title ?? ""))
        .map(({ objectID }) => objectID))].slice(0, 6);
      parent = (await Promise.all(ids.map(read))).find(isCurrentThread);
    } catch (error) {
      searchError = error;
    }
    if (!parent) {
      const author = z.object({ submitted: z.array(z.number().int().positive()) })
        .parse(await sourceJson(`${hnApi}/user/whoishiring.json`, signal));
      const ids = [...new Set(author.submitted.slice(0, 12))];
      parent = (await Promise.all(ids.map(read))).find(isCurrentThread);
      if (!parent && searchError) throw searchError;
    }
  }
  if (!parent || !recent((parent.time ?? 0) * 1000, 35)) return [];
  const leads: Lead[] = [];
  const ids = (parent.kids ?? []).slice(0, 48);
  for (let index = 0; index < ids.length; index += 6) {
    const children = await Promise.all(ids.slice(index, index + 6).map(read));
    for (const child of children) {
      if (child?.type !== "comment" || child.dead || child.deleted || !recent((child.time ?? 0) * 1000, 21)) continue;
      const text = plain(child.text ?? "");
      if (!/^seeking freelancer\b/i.test(text) || /\b(no longer looking|position (?:filled|closed)|this job has closed)\b/i.test(text)) continue;
      const excerpt = redact(text).slice(0, 900);
      if (excerpt.length < 32) continue;
      const headline = excerpt.split(/[|.!]/).map((part) => part.trim()).filter((part) => part.length >= 10)[1];
      const amount = text.match(/\b(?:USD|US\$)\s*([\d,]{2,8})(?![\d,])\s*(?:fixed|budget|total|project)\b/i);
      const budget = amount ? Number(amount[1].replaceAll(",", "")) : undefined;
      leads.push(withId({
        source: "hn", url: `https://news.ycombinator.com/item?id=${child.id}`,
        title: headline?.slice(0, 150) || "Hacker News freelance request", excerpt,
        addedAt: new Date().toISOString(), publishedAt: new Date(child.time! * 1000).toISOString(), eligibility: "human-only",
        status: "discovered", contactMethod: "Open the original Hacker News comment. Follow its application instructions and write your own response.",
        ...(budget && budget <= 100000 ? { budgetUsd: budget } : {}),
      }));
    }
  }
  return leads;
}

export async function discoverRemotive(abort: AbortSignal) {
  const signal = AbortSignal.any([abort, AbortSignal.timeout(11_000)]);
  const { jobs } = z.object({ jobs: z.array(z.unknown()) }).parse(await sourceJson(remotive, signal));
  return jobs.slice(0, 50).flatMap((row) => {
    const parsed = remotiveListing.safeParse(row);
    if (!parsed.success) return [];
    const item = parsed.data;
    if (!["contract", "freelance"].includes(item.job_type?.toLowerCase() ?? "") || !recent(Date.parse(item.publication_date), 21)) return [];
    const location = item.candidate_required_location ?? "";
    if (!/\b(anywhere|worldwide|global|pakistan|asia|apac)\b/i.test(location)) return [];
    if (/\b(except|excluding|no)\b.{0,30}\bPakistan\b/i.test(location)) return [];
    const url = URL.parse(item.url);
    if (!url || url.protocol !== "https:" || url.hostname !== "remotive.com" || url.username || url.password) return [];
    return [withId({ source: "remotive", url: url.href, title: redact(item.title).slice(0, 160),
      excerpt: redact(plain(item.description)).slice(0, 900), status: "discovered", eligibility: "unknown",
      contactMethod: "Review the current contract listing and apply through Remotive’s linked application channel.",
      addedAt: new Date().toISOString(), publishedAt: new Date(item.publication_date).toISOString(),
      ...(item.salary?.trim() ? { budgetText: redact(item.salary).slice(0, 160) } : {}),
    })];
  });
}

const specific = ["mern", "react", "next.js", "express", "node.js", "nodejs", "mongodb", "three.js", "webgl",
  "n8n", "dashboard", "admin panel", "rest api", "ai agent", "automation", "3d website", "workflow", "business system"];
const fold = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, " ");
const contains = (haystack: string, needle: string) => (` ${haystack} `).includes(` ${needle} `) ||
  (` ${haystack} `).includes(` ${needle}s `);
export function qualifyLead(lead: Lead, skills: string[], gigs: Gig[], focus: string): Lead {
  const text = fold(`${lead.title} ${lead.excerpt}`);
  const terms = [...new Set([...specific, ...skills, focus].map((term) => fold(term).trim()))]
    .filter((term) => term.length >= 3 && !["website", "web", "developer", "ai"].includes(term));
  const hits = terms.filter((term) => contains(text, term));
  const matches = gigs.map((gig) => ({ gig, count: hits.filter((term) => contains(fold(`${gig.title} ${gig.description}`), term)).length }))
    .sort((a, b) => b.count - a.count);
  const match = matches[0]?.count ? matches[0].gig : undefined;
  const manualInbound = ["fiverr-inbound", "mira"].includes(lead.source);
  const score = hits.length ? Math.min(100, 24 + hits.length * 14 + (match ? 10 : 0) + (manualInbound ? 12 : 0)) : 0;
  const qualifies = score >= 48;
  const next = lead.eligibility === "human-only" ? "Read the source and verify location, contract status and application rules."
    : qualifies ? "Review scope and prepare a draft reply if the channel permits it." : "Review the fit before pursuing this opportunity.";
  const status = qualifies && ["new", "discovered"].includes(lead.status) ? "qualified" : lead.status;
  return { ...lead, status, match: {
    score, gigId: match?._id, service: match?.title ?? (hits.length ? hits.slice(0, 3).join(", ") : focus),
    reasons: [...hits.map((term) => `Requested or mentioned ${term}`), ...(match ? [`Matches listed service ${match.title}`] : [])],
    weakSignals: [...(lead.budgetUsd || lead.budgetText ? [] : ["Budget unavailable"]),
      ...(match ? [] : ["No listed gig matched"]), ...(qualifies ? [] : ["Fit below qualification threshold"])],
    next,
  } };
}

export const permitsDraft = (lead: Lead) => lead.eligibility !== "human-only" &&
  (["fiverr-inbound", "mira"].includes(lead.source) || ["reply-allowed", "fiverr-link-allowed"].includes(lead.eligibility));
