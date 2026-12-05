import assert from "node:assert/strict";
import { checkCodex } from "./codex.ts";

const seller = "saadakhtar680";
const fiverrUrl = new URL("https://mcp.fiverr.com/mcp");
const results = new Map<string, boolean>();

function pass(label: string, evidence: string) {
  results.set(label, true);
  console.log(`PASS  ${label} — ${evidence}`);
}

function fail(label: string, error: unknown) {
  results.set(label, false);
  const messages: string[] = [];
  let cause = error;
  while (cause instanceof Error) {
    messages.push(cause.message);
    cause = cause.cause;
  }
  const detail = [...new Set(messages)].join(" → ").replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[MongoDB URI]");
  console.error(`FAIL  ${label} — ${detail || String(error)}`);
}

async function checkMongo() {
  const label = "Local MongoDB";
  try {
    const { MongoClient } = await import("mongodb");
    const uri = process.env.FIVERR_PHASE0_MONGODB_URI ?? "mongodb://127.0.0.1:27017/";
    let url: URL;
    try {
      url = new URL(uri);
    } catch {
      throw new Error("Invalid local MongoDB URI.");
    }
    assert(
      url.protocol === "mongodb:" && ["127.0.0.1", "[::1]"].includes(url.hostname),
      "The MongoDB check requires a single numeric loopback host.",
    );
    assert(!url.search, "Put only the host, port, and optional credentials/database in the URI.");
    const client = new MongoClient(uri, {
      directConnection: true,
      serverSelectionTimeoutMS: 4_000,
      connectTimeoutMS: 3_000,
    });
    try {
      const response = await client.db("admin").command({ ping: 1 });
      assert.equal(response.ok, 1);
      pass(label, "MongoDB driver received ok: 1 from a loopback server");
    } finally {
      await client.close();
    }
  } catch (error) {
    fail(label, error);
  }
}

async function checkFiverr() {
  const connection = "Official Fiverr MCP connection";
  const published = "Fiverr published gigs";
  const signal = AbortSignal.timeout(15_000);
  try {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    const { z } = await import("zod");
    const client = new Client({ name: "fiverr-ai-agent-phase0", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(fiverrUrl, {
      fetch: (input, init) =>
        fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal }),
    });
    const tool = "list_seller_gigs";
    const pageSchema = z.object({
      data: z.array(z.object({
        slug: z.string().min(1),
        packages: z.array(z.object({
          price: z.object({
            amount: z.union([z.number().nonnegative(), z.string().regex(/^\d+(\.\d+)?$/)]),
            currency: z.string().regex(/^[A-Z]{3}$/),
          }),
        })),
      })),
      pagination: z.object({
        has_next_page: z.boolean(),
        end_cursor: z.string().nullish(),
      }),
    });
    try {
      await client.connect(transport);
      const listing = await client.listTools();
      assert(listing.tools.some(({ name }) => name === tool), `The MCP server did not advertise ${tool}.`);
      pass(connection, `initialized Streamable HTTP and discovered ${tool}`);

      const seenCursors = new Set<string>();
      const gigs = new Map<string, string[]>();
      let cursor: string | undefined;
      for (let page = 0; page < 5; page++) {
        const result = await client.callTool({
          name: tool,
          arguments: { username: seller, limit: 20, ...(cursor ? { end_cursor: cursor } : {}) },
        });
        assert(!result.isError, "Fiverr returned a tool error for list_seller_gigs.");
        const content = Array.isArray(result.content) ? result.content.find((item) => item.type === "text") : undefined;
        const payload = result.structuredContent ?? (content && JSON.parse(content.text));
        const { data, pagination } = pageSchema.parse(payload);
        for (const gig of data) {
          gigs.set(gig.slug, gig.packages.map(({ price }) => `${price.currency} ${price.amount}`));
        }
        if (!pagination.has_next_page) {
          assert(gigs.size > 0, `No published gigs returned for ${seller}.`);
          pass(published, `${gigs.size} unique live listings for ${seller}`);
          for (const [slug, prices] of gigs) console.log(`      ${slug} | ${prices.join(" / ")}`);
          return;
        }
        assert(pagination.end_cursor && !seenCursors.has(pagination.end_cursor), "Missing or repeated Fiverr cursor.");
        cursor = pagination.end_cursor;
        seenCursors.add(cursor);
      }
      throw new Error("Fiverr pagination exceeded this check's five-page budget.");
    } finally {
      await client.close();
    }
  } catch (error) {
    if (!results.has(connection)) fail(connection, error);
    fail(published, error);
  }
}

async function checkAudit() {
  const inference = "Codex SDK inference using ChatGPT";
  const audit = "Structured sample gig audit";
  try {
    const result = await checkCodex(() => pass(inference, "returned a model response in forced ChatGPT mode with no API key"));
    pass(audit, "validated JSON and checked the reference to supplied gig evidence");
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    if (!results.has(inference)) fail(inference, error);
    fail(audit, error);
  }
}

await Promise.all([checkFiverr(), checkMongo(), checkAudit()]);
const passed = [...results.values()].filter(Boolean).length;
console.log(`\nPhase 0 standalone result: ${passed}/5 checks passed.`);
if (passed !== 5) process.exitCode = 1;
