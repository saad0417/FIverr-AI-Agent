import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = fileURLToPath(new URL("./codex-cli.sh", import.meta.url));
const allowedEnv = [
  "PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "CODEX_HOME",
  "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "DBUS_SESSION_BUS_ADDRESS",
];
const authEnv: Record<string, string> = {};
for (const key of allowedEnv) {
  const value = process.env[key];
  if (value) authEnv[key] = value;
}

type QuotaWindow = { usedPercent: number };
type Quota = {
  limitId?: string | null;
  primary?: QuotaWindow | null;
  secondary?: QuotaWindow | null;
};
type AccountReply = {
  id?: number;
  error?: { message?: string };
  result?: {
    account?: { type?: string; planType?: string };
    rateLimits?: Quota;
    rateLimitsByLimitId?: Record<string, Quota>;
  };
};

async function checkIncludedAllowance(stateDirectory: string) {
  const child = spawn("codex", [
    "app-server", "--stdio",
    "-c", 'forced_login_method="chatgpt"',
    "-c", `sqlite_home=${JSON.stringify(stateDirectory)}`,
  ], {
    cwd: root,
    env: authEnv,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdout = createInterface({ input: child.stdout });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const signal = AbortSignal.timeout(15_000);
  let startupError = "";
  child.stderr.on("data", (chunk: Buffer) => {
    startupError = (startupError + chunk.toString()).slice(-2_000);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const send = (request: object) => child.stdin.write(`${JSON.stringify(request)}\n`);
      child.once("error", reject);
      child.stdin.once("error", reject);
      child.once("close", (code) => {
        const hint = startupError.includes("bubblewrap")
          ? " Linux bubblewrap/user namespaces are unavailable."
          : startupError.includes("sqlite")
            ? " Codex could not initialize its SQLite state."
            : "";
        reject(new Error(`Codex account preflight exited with code ${code}.${hint}`));
      });
      signal.addEventListener("abort", () => reject(new Error("Codex account preflight timed out.")), { once: true });
      stdout.on("line", (line) => {
        try {
          const reply = JSON.parse(line) as AccountReply;
          if (![1, 2, 3].includes(reply.id ?? 0)) return;
          if (reply.error) throw new Error(reply.error.message ?? "Codex account RPC failed.");
          if (reply.id === 1) {
            send({ method: "initialized" });
            send({ id: 2, method: "account/read", params: { refreshToken: false } });
          } else if (reply.id === 2) {
            assert.equal(reply.result?.account?.type, "chatgpt", "Existing Codex login is not in ChatGPT mode.");
            assert.equal(reply.result?.account?.planType, "plus", "Could not confirm the existing ChatGPT Plus plan.");
            send({ id: 3, method: "account/rateLimits/read" });
          } else {
            const quota = reply.result?.rateLimitsByLimitId?.codex ?? reply.result?.rateLimits;
            assert(quota?.primary && (!quota.limitId || quota.limitId === "codex"), "Included Codex allowance is unavailable.");
            for (const window of [quota.primary, quota.secondary]) {
              if (!window) continue;
              assert(
                Number.isFinite(window.usedPercent) && window.usedPercent >= 0 && window.usedPercent < 100,
                "Codex included quota is exhausted or unavailable.",
              );
            }
            resolve();
          }
        } catch (error) {
          reject(error);
        }
      });
      send({ id: 1, method: "initialize", params: { clientInfo: { name: "fiverr_phase0", version: "0.0.0" } } });
    });
  } finally {
    stdout.close();
    child.kill("SIGKILL");
    await closed;
  }
}

export async function checkCodex(onInference: () => void): Promise<unknown> {
  const temporary = await mkdtemp(join(root, ".phase0-task-"));
  try {
    const stateDirectory = join(temporary, "state");
    const workingDirectory = join(temporary, "work");
    await mkdir(stateDirectory);
    await mkdir(workingDirectory);
    await checkIncludedAllowance(stateDirectory);
    assert.equal(
      process.env.FIVERR_PHASE0_CREDIT_RELOAD_OFF,
      "1",
      "Confirm automatic credit reload is off or unavailable before allowing the live inference.",
    );
    const { Codex } = await import("@openai/codex-sdk");
    const { z } = await import("zod");
    const evidence = {
      title: "I will build websites and web apps",
      basic: "USD 80 for three responsive pages and source code",
      standard: "USD 150 with authentication but no page or role limits stated",
    } as const;
    const auditSchema = z.strictObject({
      summary: z.string(),
      finding: z.strictObject({
        evidence: z.enum(["title", "basic", "standard"]),
        weakness: z.string(),
        recommendation: z.string(),
      }),
      unknown: z.string(),
    });
    const codex = new Codex({
      codexPathOverride: cli,
      env: authEnv,
      configOverrides: [
        'forced_login_method="chatgpt"',
        'model_provider="openai"',
        `sqlite_home=${JSON.stringify(stateDirectory)}`,
      ],
    });
    const thread = codex.startThread({
      workingDirectory,
      skipGitRepoCheck: true,
      sandboxMode: "read-only",
      approvalPolicy: "never",
      networkAccessEnabled: false,
      webSearchMode: "disabled",
    });
    const result = await thread.run(
      "Audit this fictional Fiverr gig using only the JSON below. " +
        "Return one concrete listing weakness and a specific edit tied to one evidence field. " +
        "Use the unknown field for one detail the seller should verify. " +
        "Do not use tools, access files, or invent performance data.\n" +
        JSON.stringify(evidence),
      { outputSchema: z.toJSONSchema(auditSchema, { target: "draft-7" }), signal: AbortSignal.timeout(75_000) },
    );
    assert(result.finalResponse.trim(), "The SDK returned no final text.");
    onInference();
    assert(
      result.items.every(({ type }) => type === "reasoning" || type === "agent_message"),
      "The audit run used an unexpected agent capability.",
    );
    const audit = auditSchema.parse(JSON.parse(result.finalResponse));
    for (const text of [audit.summary, audit.finding.weakness, audit.finding.recommendation, audit.unknown]) {
      assert(text.trim(), "The structured audit contained an empty text field.");
    }
    return audit;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
