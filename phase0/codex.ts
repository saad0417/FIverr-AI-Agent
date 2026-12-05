import assert from "node:assert/strict";
import { z } from "zod";
import { runCodex } from "../src/codex.ts";

export async function checkCodex(onInference: () => void) {
  const evidence = {
    title: "I will build websites and web apps",
    basic: "USD 80 for three responsive pages and source code",
    standard: "USD 150 with authentication but no page or role limits stated",
  };
  const schema = z.strictObject({
    summary: z.string(),
    finding: z.strictObject({
      evidence: z.enum(["title", "basic", "standard"]),
      weakness: z.string(),
      recommendation: z.string(),
    }),
    unknown: z.string(),
  });
  const result = schema.parse(await runCodex(
    "Audit this fictional Fiverr gig using only the JSON below. " +
    "Return one concrete listing weakness and a specific edit tied to one evidence field. " +
    "Use the unknown field for one detail the seller should verify. " +
    "Do not use tools, access files, or invent performance data.\n" + JSON.stringify(evidence),
    z.toJSONSchema(schema, { target: "draft-7" }), onInference,
  ));
  for (const value of [result.summary, result.finding.weakness, result.finding.recommendation, result.unknown]) {
    assert(value.trim(), "The structured audit contained an empty text field.");
  }
  return result;
}
