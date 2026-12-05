import { MongoClient } from "mongodb";
import type { Campaign, Gig, Lead, Metric, Profile, PublicProfile, Settings, ToolRun, AiUse } from "./domain.ts";

export type Artwork = { _id: string; title: string; provenance: string; importedAt: string };
export type FiverrDelivery = { _id: string; approvalId: string; digest: string; state: "sending" | "sent" | "unknown"; startedAt: string; messageId?: string };

export async function connectStore(uri: string, database: string) {
  const url = new URL(uri);
  if (url.protocol !== "mongodb:" || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) {
    throw new Error("Configure a single local MongoDB host.");
  }
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3500, directConnection: true });
  try {
    const db = client.db(database);
    await db.command({ ping: 1 });
    const store = {
      client,
      campaigns: db.collection<Campaign>("campaigns"),
      gigs: db.collection<Gig>("gigs"),
      leads: db.collection<Lead>("leads"),
      metrics: db.collection<Metric>("metrics"),
      profile: db.collection<Profile & { _id: string }>("profile"),
      artwork: db.collection<Artwork>("artwork"),
      publicProfiles: db.collection<PublicProfile & { _id: string }>("publicProfiles"),
      settings: db.collection<Settings & { _id: string }>("settings"),
      cache: db.collection<{ _id: string; value?: unknown; error?: string; expiresAt: Date }>("agentCache"),
      diagnostics: db.collection<{ _id: string; at: string; tools: ToolRun[]; ai?: AiUse }>("diagnostics"),
      fiverrDeliveries: db.collection<FiverrDelivery>("fiverrDeliveries"),
    };
    await store.campaigns.createIndex({ createdAt: -1 });
    await store.campaigns.createIndex({ status: 1 });
    await store.campaigns.createIndex({ "steps.result.drafts.leadId": 1 }, { sparse: true });
    await store.metrics.createIndex({ gig: 1, source: 1, end: -1 });
    await store.leads.createIndex({ status: 1, "match.score": -1, addedAt: -1 });
    await store.leads.createIndex({ addedAt: -1 });
    await store.cache.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    return store;
  } catch (error) {
    await client.close();
    throw error;
  }
}
export type Store = Awaited<ReturnType<typeof connectStore>>;
