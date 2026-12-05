import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { AiUse } from "./domain.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = fileURLToPath(new URL("../phase0/codex-cli.sh", import.meta.url));
type LocalCodex = new (options: {
  codexPathOverride: string; env: Record<string, string>; configOverrides: string[];
}) => {
  startThread(options: {
    workingDirectory: string; skipGitRepoCheck: boolean; sandboxMode: "read-only";
    approvalPolicy: "never"; networkAccessEnabled: boolean; webSearchMode: "disabled";
  }): {
    run(prompt: string, options: { outputSchema: Record<string, unknown>; signal: AbortSignal }): Promise<{
      finalResponse: string; items: { type: string }[]; usage?: RawUsage | null;
    }>;
  };
};
const sdkModule = "@openai/codex-sdk";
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
  credits?: { hasCredits: boolean; unlimited: boolean } | null;
};
type AccountReply = {
  id?: number;
  error?: { message?: string };
  result?: {
    account?: { type?: string; planType?: string };
    rateLimits?: Quota;
    rateLimitsByLimitId?: Record<string, Quota> | null;
    ordinaryUsageAllowed?: boolean | null;
  };
};

type RawUsage = { input_tokens: number; cached_input_tokens?: number; output_tokens: number };
const usageOf = (usage?: RawUsage | null) => usage && Number.isFinite(usage.input_tokens) && Number.isFinite(usage.output_tokens)
  ? { input: usage.input_tokens, cachedInput: usage.cached_input_tokens ?? 0, output: usage.output_tokens } : undefined;

function readModelJson(message: string): unknown {
  try { return JSON.parse(message); } catch { return undefined; }
}

export async function checkIncludedAllowance(stateDirectory: string, abort?: AbortSignal) {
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
  const signal = AbortSignal.any([AbortSignal.timeout(13_000), ...(abort ? [abort] : [])]);
  let startupError = "";
  child.stderr.on("data", (chunk: Buffer) => {
    startupError = (startupError + chunk.toString()).slice(-2_000);
  });
  try {
    return await new Promise<NonNullable<AiUse["quota"]>>((resolve, reject) => {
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
            resolve(includedQuota(reply.result));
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

export function includedQuota(result: AccountReply["result"]) {
  const quota = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  assert(quota?.primary && (!quota.limitId || quota.limitId === "codex"), "Included Codex allowance is unavailable.");
  assert(result?.ordinaryUsageAllowed !== false, "Codex currently says included usage is unavailable.");
  assert(!quota.credits?.hasCredits && !quota.credits?.unlimited &&
    !result?.rateLimits?.credits?.hasCredits && !result?.rateLimits?.credits?.unlimited,
    "Codex reports an available credit balance. This app uses only included usage and pauses when credits could be drawn.");
  for (const window of [quota.primary, quota.secondary]) {
    if (!window) continue;
    assert(Number.isFinite(window.usedPercent) && window.usedPercent >= 0 && window.usedPercent < 100,
      "Codex included quota is exhausted or unavailable.");
  }
  return { primaryUsed: quota.primary.usedPercent, secondaryUsed: quota.secondary?.usedPercent };
}

export const codexSetupMessage = "In Settings → AI drafting, confirm automatic credit reload is off to enable AI drafts.";
export const creditReloadOff = (saved = false) => {
  const configured = process.env.FIVERR_CODEX_RELOAD_OFF ?? process.env.FIVERR_PHASE0_CREDIT_RELOAD_OFF;
  return configured === undefined ? saved : configured === "1";
};

type CodexOutput = { value: unknown; driver: "sdk" | "cli"; usage?: AiUse["usage"]; quota: NonNullable<AiUse["quota"]> };

async function execCli(prompt: string, outputSchema: Record<string, unknown>, workingDirectory: string,
  config: string[], signal: AbortSignal, onInference: () => void) {
  const schema = join(workingDirectory, "schema.json");
  await writeFile(schema, JSON.stringify(outputSchema), { mode: 0o600 });
  const child = spawn("codex", [
    "-a", "never", "exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check",
    "--sandbox", "read-only", "--output-schema", schema, "--json",
    ...[...config, 'web_search="disabled"'].flatMap((entry) => ["-c", entry]), "-",
  ], { cwd: workingDirectory, env: authEnv, stdio: ["pipe", "pipe", "pipe"], signal });
  const lines = createInterface({ input: child.stdout });
  let message = "";
  let usage: RawUsage | undefined;
  let sideEffect = false;
  let failure = "";
  let stderr = "";
  child.stderr.on("data", (data: Buffer) => { stderr = (stderr + data.toString()).slice(-1800); });
  child.stdin.on("error", () => {});
  lines.on("line", (line) => {
    try {
      const event = JSON.parse(line);
      if (event.type === "item.completed" && event.item?.type === "agent_message") message = event.item.text;
      if (event.item?.type && !["agent_message", "reasoning", "plan", "todo_list"].includes(event.item.type)) sideEffect = true;
      if (event.type === "turn.completed") usage = event.usage;
      if (event.type === "turn.failed" || event.type === "error") failure = String(event.error?.message ?? event.message ?? "").slice(0, 300);
    } catch {}
  });
  const completed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  try {
    child.stdin.end(prompt);
    const exit = await completed;
    if (exit !== 0 || !message) throw new Error(failure || (stderr.includes("bubblewrap")
      ? "Codex CLI cannot create a Linux user namespace in this environment."
      : `Codex CLI did not return a structured message (exit ${exit}).`));
    onInference();
    assert(!sideEffect, "Codex CLI attempted an unrequested tool action.");
    return { value: readModelJson(message), usage: usageOf(usage) ?? undefined };
  } finally {
    lines.close();
    if (child.exitCode === null) child.kill();
  }
}

export async function runCodexDetailed(prompt: string, outputSchema: Record<string, unknown>,
  onInference = () => {}, abort?: AbortSignal, mode: "sdk" | "auto" = "auto", costConfirmed = false): Promise<CodexOutput> {
  assert(creditReloadOff(costConfirmed), codexSetupMessage);
  const temporary = await mkdtemp(join(root, ".phase0-task-"));
  try {
    const stateDirectory = join(temporary, "state");
    const workingDirectory = join(temporary, "work");
    await mkdir(stateDirectory);
    await mkdir(workingDirectory);
    abort?.throwIfAborted();
    const quota = await checkIncludedAllowance(stateDirectory, abort);
    abort?.throwIfAborted();
    const config = ['forced_login_method="chatgpt"', 'model_provider="openai"', `sqlite_home=${JSON.stringify(stateDirectory)}`];
    const signal = AbortSignal.any([AbortSignal.timeout(68_000), ...(abort ? [abort] : [])]);
    let Codex: LocalCodex;
    try {
      ({ Codex } = await import(sdkModule) as { Codex: LocalCodex });
    } catch (error) {
      if (mode === "sdk" || !(error instanceof Error) || !("code" in error) || error.code !== "ERR_MODULE_NOT_FOUND") throw error;
      return { ...await execCli(prompt, outputSchema, workingDirectory, config, signal, onInference), quota, driver: "cli" };
    }
    const codex = new Codex({
      codexPathOverride: cli,
      env: authEnv,
      configOverrides: config,
    });
    const thread = codex.startThread({
      workingDirectory,
      skipGitRepoCheck: true,
      sandboxMode: "read-only",
      approvalPolicy: "never",
      networkAccessEnabled: false,
      webSearchMode: "disabled",
    });
    const result = await thread.run(prompt, { outputSchema, signal });
    assert(result.finalResponse.trim(), "The SDK returned no final text.");
    onInference();
    assert(
      result.items.every(({ type }) => type === "reasoning" || type === "agent_message"),
      "The audit run used an unexpected agent capability.",
    );
    return { value: readModelJson(result.finalResponse), driver: "sdk", usage: usageOf(result.usage) ?? undefined, quota };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function runCodex(prompt: string, schema: Record<string, unknown>, onInference?: () => void, abort?: AbortSignal) {
  return (await runCodexDetailed(prompt, schema, onInference, abort, "sdk")).value;
}
