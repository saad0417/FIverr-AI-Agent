import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { plain, sellerName, type Gig, type PublicProfile, type ToolRun } from "./domain.ts";

export const fiverrEndpoint = "https://mcp.fiverr.com/mcp";
export const sellerUrl = `https://www.fiverr.com/${sellerName}`;
export const gigUrl = (gig: Gig) => gig.source === "fiverr" ? `https://www.fiverr.com/${gig._id}` : sellerUrl;
const marketplace = ["get_seller_profile", "list_seller_gigs", "find_freelancers"] as const;
type MarketplaceTool = typeof marketplace[number];
const price = z.object({ amount: z.coerce.number().finite().nonnegative(), currency: z.string().regex(/^[A-Z]{3}$/) });
const localized = z.union([z.string(), z.object({ original: z.string().nullish() })]).nullish();
const original = (value: z.infer<typeof localized> | undefined) => plain(typeof value === "string" ? value : value?.original ?? "");
const gigPage = z.object({
  data: z.array(z.object({
    slug: z.string().regex(/^[a-z0-9-]+$/i), title: localized, localized_title: localized,
    description: localized, preview_url: z.string().nullish(),
    packages: z.array(z.object({
      type: z.string().optional(), price, localized_title: localized, localized_description: localized,
    })).default([]),
  })),
  pagination: z.object({ has_next_page: z.boolean(), end_cursor: z.string().nullish() }),
});
const sellers = z.object({ sellers: z.array(z.object({ username: z.string().regex(/^[a-z0-9_-]+$/i) })) });
const seller = z.object({ title: z.string().nullish(), description: z.string().nullish(), skills: z.array(z.string()).nullish() });

async function openMcp<T>(fn: (client: Client, signal: AbortSignal) => Promise<T>, abort?: AbortSignal) {
  const signal = AbortSignal.any([AbortSignal.timeout(24_000), ...(abort ? [abort] : [])]);
  const client = new Client({ name: "local-fiverr-account-manager", version: "0.2.0" });
  const transport = new StreamableHTTPClientTransport(new URL(fiverrEndpoint), {
    fetch: (target, init) => fetch(target, {
      ...init, redirect: "error",
      signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
    }),
  });
  try {
    await client.connect(transport, { signal });
    return await fn(client, signal);
  } finally {
    await client.close();
  }
}

function unpack(result: Awaited<ReturnType<Client["callTool"]>>) {
  if (result.isError) throw new Error("Fiverr returned a tool error.");
  if (result.structuredContent) return result.structuredContent;
  const content = Array.isArray(result.content) ? result.content.find((item) => item.type === "text") : undefined;
  if (!content || typeof content.text !== "string") throw new Error("Fiverr returned no tool data.");
  return JSON.parse(content.text) as unknown;
}

async function readTool(client: Client, signal: AbortSignal, name: MarketplaceTool, args: Record<string, string | number>) {
  return unpack(await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 8_000 }));
}

async function readGigs(client: Client, signal: AbortSignal, username: string, maxPages: number) {
  const gigs = new Map<string, Gig>();
  const cursors = new Set<string>();
  const observedAt = new Date().toISOString();
  let missingPrice = false;
  let cursor: string | undefined;
  for (let index = 0; index < maxPages; index++) {
    const page = gigPage.parse(await readTool(client, signal, "list_seller_gigs", {
      username, limit: 10, ...(cursor ? { end_cursor: cursor } : {}),
    }));
    for (const item of page.data) {
      const basic = item.packages.find((p) => p.type?.toUpperCase() === "BASIC") ?? item.packages[0];
      if (!basic) { missingPrice = true; continue; }
      const id = `${username}/${item.slug}`;
      const title = original(item.title) || original(item.localized_title);
      const thumbnail = item.preview_url && /^https:\/\/[^\s]+$/i.test(item.preview_url) ? item.preview_url : undefined;
      gigs.set(id, {
        _id: id, source: "fiverr", title: title || item.slug.replaceAll("-", " "), titleFromSlug: !title, observedAt, listingState: "published",
        description: original(item.description).slice(0, 2000), price: basic.price.amount, currency: basic.price.currency, thumbnail,
        packages: item.packages.slice(0, 3).map((p) => ({
          tier: p.type ?? "", title: original(p.localized_title), description: original(p.localized_description).slice(0, 260),
          price: p.price.amount, currency: p.price.currency,
        })),
      });
    }
    if (!page.pagination.has_next_page) return { gigs: [...gigs.values()], complete: !missingPrice };
    cursor = page.pagination.end_cursor ?? undefined;
    if (!cursor || cursors.has(cursor)) throw new Error("Invalid Fiverr pagination cursor.");
    cursors.add(cursor);
  }
  return { gigs: [...gigs.values()], complete: false };
}

export async function publishedGigs(signal?: AbortSignal) {
  return openMcp(async (client, timeout) => {
    const tools = await client.listTools(undefined, { signal: timeout });
    if (!tools.tools.some(({ name }) => name === "list_seller_gigs")) throw new Error("Fiverr did not advertise gig listing.");
    return readGigs(client, timeout, sellerName, 5);
  }, signal);
}

async function profileData(client: Client, signal: AbortSignal): Promise<PublicProfile> {
  const data = seller.parse(await readTool(client, signal, "get_seller_profile", { username: sellerName }));
  return { title: plain(data.title ?? ""), about: (data.description ?? "").slice(0, 2600),
    skills: data.skills?.slice(0, 20) ?? [], source: sellerUrl, observedAt: new Date().toISOString() };
}

async function competitors(client: Client, signal: AbortSignal, focus: string, failed?: (error: unknown) => void) {
  const sample = sellers.parse(await readTool(client, signal, "find_freelancers", {
    brief: `Find the most directly comparable published freelancer services for a fixed-scope ${focus} project. Use concrete scope and deliverables.`,
  }));
  const usernames = [...new Set(sample.sellers.map(({ username }) => username))].filter((username) => username !== sellerName).slice(0, 3);
  const fetched = await Promise.allSettled(usernames.map((username) => readGigs(client, signal, username, 1)));
  const entries = fetched.flatMap((item) => {
    if (item.status === "rejected") { failed?.(item.reason); return []; }
    return item.value.gigs;
  });
  return rankComparables(entries, focus);
}

export function rankComparables(gigs: Gig[], focus: string) {
  const generic = new Set(["development", "business", "systems", "software", "custom", "with", "build"]);
  const focusWords = [...new Set((focus.toLowerCase().match(/[\w.]{4,}/g) ?? [])
    .filter((word) => !generic.has(word)).map((word) => word.endsWith(".js") ? word : word.replace(/s$/, "")))];
  return gigs.map((gig) => {
    const text = `${gig.title} ${gig.description} ${gig.packages?.map((tier) => tier.description).join(" ") ?? ""}`.toLowerCase();
    return { gig, score: focusWords.filter((word) => text.includes(word)).length };
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).slice(0, 6).map(({ gig }) => gig);
}

export function competitorSample(focus: string, signal?: AbortSignal) {
  return openMcp((client, timeout) => competitors(client, timeout, focus, (error) => { throw error; }), signal);
}

export async function marketSnapshot(focus: string, compare: boolean, abort: AbortSignal) {
  const traces: ToolRun[] = [];
  const errorText = (error: unknown) => {
    const value = error instanceof Error ? error : new Error(String(error));
    return `${value.message}${value.cause instanceof Error ? ` (${value.cause.message})` : ""}`.slice(0, 350);
  };
  async function trace<T>(name: string, source: string, job: () => Promise<T>, count: (value: T) => number = () => 1) {
    const start = Date.now();
    try {
      const data = await job();
      const observed = count(data);
      traces.push({ name, source, status: observed ? "ok" : "empty", count: observed, ms: Date.now() - start });
      return data;
    } catch (error) {
      abort.throwIfAborted();
      traces.push({ name, source, status: "blocked", detail: errorText(error), ms: Date.now() - start });
      return undefined;
    }
  }

  const data = await trace("Fiverr MCP connection", fiverrEndpoint, () => openMcp(async (client, signal) => {
    const { tools } = await client.listTools(undefined, { signal });
    const available = new Set(tools.map(({ name }) => name));
    const requireTool = (name: MarketplaceTool) => {
      if (!available.has(name)) throw new Error(`Fiverr MCP did not advertise ${name}.`);
    };
    const tasks = await Promise.all([
      trace("get_seller_profile", sellerUrl, async () => {
        requireTool("get_seller_profile");
        return profileData(client, signal);
      }),
      trace("list_seller_gigs", sellerUrl, async () => {
        requireTool("list_seller_gigs");
        return readGigs(client, signal, sellerName, 5);
      }, (data) => data.gigs.length),
      compare ? trace("find_freelancers and sample published packages", fiverrEndpoint, async () => {
        requireTool("find_freelancers");
        requireTool("list_seller_gigs");
        return competitors(client, signal, focus, (error) => traces.push({
          name: "Competitor package lookup", source: fiverrEndpoint, status: "blocked", detail: errorText(error), ms: 0,
        }));
      }, (data) => data.length) : undefined,
    ]);
    return { profile: tasks[0], gigs: tasks[1], competitors: tasks[2] ?? [], supported: marketplace.filter((name) => available.has(name)) };
  }, abort));
  return { data, traces };
}
