import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, writeFile, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { dashboardPort, readN8nPort, reserveProjectPorts } from "../src/local-ports.ts";
import { dashboardAuthorization, dashboardKeyPath, privateKey } from "../src/local-access.ts";

const root = resolve("data");
const workflowRoot = resolve("workflows");
const n8nHome = resolve(root, "n8n");
const keyPath = resolve(root, "workflow-key");
const origin = `http://127.0.0.1:${dashboardPort}`;
const localBin = resolve(".n8n-runtime/node_modules/.bin/n8n");
const n8nBin = process.env.FIVERR_N8N_BIN ?? (existsSync(localBin) ? localBin : "n8n");
const { FIVERR_API_CLIENT_ID, FIVERR_API_CLIENT_SECRET, FIVERR_API_SCOPES, FIVERR_MONGODB_URI,
  FIVERR_WORKFLOW_KEY: inheritedWorkflowKey, ...serviceEnv } = process.env;
const children: ChildProcess[] = [];
let ending = false;

function stop(code: number) {
  if (ending) return;
  ending = true;
  for (const child of children.toReversed()) child.kill("SIGTERM");
  setTimeout(() => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    process.exit(code);
  }, 3000).unref();
  process.exitCode = code;
}

process.once("SIGINT", () => stop(0));
process.once("SIGTERM", () => stop(0));

function run(label: string, command: string, args: string[], env: NodeJS.ProcessEnv = serviceEnv) {
  return new Promise<void>((done, reject) => {
    const child = spawn(command, args, { env, stdio: "inherit" });
    children.push(child);
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? done() : reject(new Error(`${label} exited with status ${code}.`)));
  });
}

async function unpublishBundledWorkflow(id: string, env: NodeJS.ProcessEnv) {
  const outputPath = resolve(n8nHome, `unpublish-${randomBytes(8).toString("hex")}.log`);
  const outputFile = await open(outputPath, "wx", 0o600);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(n8nBin, ["unpublish:workflow", `--id=${id}`], { env, stdio: ["ignore", outputFile.fd, outputFile.fd] });
      children.push(child);
      child.once("error", reject);
      child.once("close", resolve);
    });
    const output = (await readFile(outputPath, "utf8")).trim();
    if (output.includes(`Workflow "${id}" not found.`) ||
      (code === 0 && output.includes("Workflow unpublished successfully"))) return;
    throw new Error(`Could not unpublish bundled workflow ${id} before upgrading it (exit ${code}).\n${output.slice(-8_000)}`);
  } finally {
    await outputFile.close();
    await unlink(outputPath).catch(() => {});
  }
}

function service(label: string, command: string, args: string[], env: NodeJS.ProcessEnv = serviceEnv) {
  const child = spawn(command, args, { env, stdio: "inherit" });
  children.push(child);
  child.once("error", (error) => { console.error(`${label}: ${error.message}`); stop(1); });
  child.once("exit", (code) => {
    if (!ending) { console.error(`${label} exited with status ${code}.`); stop(1); }
  });
}

async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory()) throw new Error("Project runtime data must be stored in a local directory.");
  if (stat.mode & 0o077) await chmod(path, 0o700);
}

async function waitFor(url: string, options?: RequestInit, validate?: (response: Response) => Promise<boolean>) {
  let lastResult = "no response";
  for (let attempt = 0; attempt < 40 && !ending; attempt++) {
    try {
      const response = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(1500) });
      if (response.ok && (!validate || await validate(response))) return;
      lastResult = response.ok ? "unexpected readiness response" : `HTTP ${response.status}`;
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      lastResult = error instanceof SyntaxError ? "invalid readiness response" : "connection unavailable";
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  if (ending) return;
  throw new Error(`Startup check failed at ${url} (${lastResult}).`);
}

async function main() {
  const requestedN8nPort = readN8nPort(process.env.FIVERR_N8N_PORT);
  const requestedBrokerPort = readN8nPort(process.env.FIVERR_N8N_BROKER_PORT, "FIVERR_N8N_BROKER_PORT");
  await run("Local n8n version", n8nBin, ["--version"]).catch(() => {
    throw new Error("n8n is unavailable. Run npm run setup:n8n first or set FIVERR_N8N_BIN.");
  });
  await privateDirectory(root);
  await privateDirectory(n8nHome);
  const [key, dashboardKey] = await Promise.all([privateKey(keyPath), privateKey(dashboardKeyPath)]);
  const noProxy = [process.env.NO_PROXY, process.env.no_proxy, "127.0.0.1", "localhost"].filter(Boolean).join(",");
  const env = {
    ...serviceEnv,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
    DB_TYPE: "sqlite",
    DB_SQLITE_DATABASE: "database.sqlite",
    EXECUTIONS_MODE: "regular",
    N8N_USER_FOLDER: n8nHome,
    N8N_LISTEN_ADDRESS: "127.0.0.1",
    N8N_HOST: "127.0.0.1",
    N8N_PROTOCOL: "http",
    N8N_PATH: "/",
    N8N_ENDPOINT_HEALTH: "/healthz",
    N8N_ENDPOINT_WEBHOOK: "webhook",
    N8N_SECURE_COOKIE: "false",
    N8N_PROXY_HOPS: "0",
    N8N_PUBLIC_API_DISABLED: "true",
    N8N_BLOCK_ENV_ACCESS_IN_NODE: "true",
    N8N_BLOCK_FILE_ACCESS_TO_N8N_FILES: "true",
    N8N_DIAGNOSTICS_ENABLED: "false",
    N8N_VERSION_NOTIFICATIONS_ENABLED: "false",
    N8N_TEMPLATES_ENABLED: "false",
    N8N_PERSONALIZATION_ENABLED: "false",
    N8N_RUNNERS_MODE: "internal",
    N8N_RUNNERS_INSECURE_MODE: "false",
    N8N_RUNNERS_AUTH_TOKEN: "",
    N8N_RUNNERS_BROKER_LISTEN_ADDRESS: "127.0.0.1",
    N8N_SSRF_ALLOWED_IP_RANGES: [process.env.N8N_SSRF_ALLOWED_IP_RANGES, "127.0.0.1/32"].filter(Boolean).join(","),
    N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS: "true",
    EXECUTIONS_DATA_SAVE_ON_ERROR: "none",
    EXECUTIONS_DATA_SAVE_ON_SUCCESS: "none",
    EXECUTIONS_DATA_SAVE_ON_PROGRESS: "false",
    N8N_COMMUNITY_PACKAGES_ENABLED: "false",
    N8N_LICENSE_AUTO_RENEW_ENABLED: "false",
  };
  const workflowNames = ["campaign.json", "connectivity.json"];
  const workflowHash = createHash("sha256").update(key);
  for (const filename of workflowNames) workflowHash.update(await readFile(resolve(workflowRoot, filename)));
  const digest = workflowHash.digest("hex");
  const markerPath = resolve(n8nHome, "workflow-install.sha256");
  const marker = await readFile(markerPath, "utf8").catch(() => "");
  if (marker.trim() !== digest) {
    const credentialsPath = resolve(n8nHome, "credential-import.json");
    await writeFile(credentialsPath, JSON.stringify([{
      id: "FiverrLocalHeader01",
      name: "Fiverr local workflow key",
      type: "httpHeaderAuth",
      data: { name: "x-fiverr-workflow-key", value: key },
    }]), { mode: 0o600 });
    try {
      await run("n8n credential import", n8nBin, ["import:credentials", `--input=${credentialsPath}`], env);
      for (const filename of workflowNames) {
        const { id } = JSON.parse(await readFile(resolve(workflowRoot, filename), "utf8")) as { id: string };
        // A CLI import cannot deactivate an existing published workflow on this n8n version.
        await unpublishBundledWorkflow(id, env);
        await run("n8n workflow import", n8nBin, ["import:workflow", `--input=${resolve(workflowRoot, filename)}`], env);
        await run("n8n workflow publish", n8nBin, ["publish:workflow", `--id=${id}`], env);
      }
      await writeFile(markerPath, digest + "\n", { mode: 0o600 });
    } finally {
      await unlink(credentialsPath).catch(() => {});
    }
  }
  await run("React production build", "npm", ["run", "build"]);
  if (ending) return;
  const ports = await reserveProjectPorts({
    n8n: requestedN8nPort, broker: requestedBrokerPort, managedMongo: !FIVERR_MONGODB_URI,
  });
  try {
    if (ending) return;
    let mongoUri = FIVERR_MONGODB_URI;
    if (ports.mongo) {
      mongoUri = `mongodb://127.0.0.1:${ports.mongo.port}/`;
      const db = resolve(root, "mongo");
      await privateDirectory(db);
      await ports.mongo.release();
      if (ending) return;
      service("MongoDB", "mongod", ["--bind_ip", "127.0.0.1", "--port", String(ports.mongo.port), "--nounixsocket", "--dbpath", db,
        "--logpath", resolve(root, "mongodb.log"), "--logappend"]);
      const { MongoClient } = await import("mongodb");
      const mongo = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 650, directConnection: true });
      try {
        let available = false;
        for (let attempt = 0; attempt < 16 && !ending; attempt++) {
          try {
            available = (await mongo.db("admin").command({ ping: 1 })).ok === 1;
            if (available) break;
          } catch {}
          await new Promise((done) => setTimeout(done, 400));
        }
        if (ending) return;
        if (!available) throw new Error(`Could not ping the project MongoDB instance on port ${ports.mongo.port}. See data/mongodb.log.`);
      } finally {
        await mongo.close();
      }
    }
    const n8nOrigin = `http://127.0.0.1:${ports.web.port}`;
    const brokerOrigin = `http://127.0.0.1:${ports.broker.port}`;
    const runtimeEnv = {
      ...env,
      N8N_PORT: String(ports.web.port),
      FIVERR_N8N_PORT: String(ports.web.port),
      N8N_RUNNERS_BROKER_PORT: String(ports.broker.port),
      N8N_EDITOR_BASE_URL: n8nOrigin,
      WEBHOOK_URL: `${n8nOrigin}/`,
    };
    await ports.dashboard.release();
    if (ending) return;
    service("Express", process.execPath, ["src/main.ts"], { ...runtimeEnv, FIVERR_MONGODB_URI: mongoUri, FIVERR_WORKFLOW_KEY: key,
      FIVERR_API_CLIENT_ID, FIVERR_API_CLIENT_SECRET, FIVERR_API_SCOPES });
    await Promise.all([ports.web.release(), ports.broker.release()]);
    if (ending) return;
    console.log(`Starting project n8n at ${n8nOrigin} with its task broker at ${brokerOrigin}.`);
    service("n8n", n8nBin, ["start"], runtimeEnv);
    await Promise.all([
      waitFor(`${origin}/api/health`, { headers: { Authorization: dashboardAuthorization(dashboardKey) } }),
      waitFor(`${n8nOrigin}/healthz/readiness`),
      waitFor(`${brokerOrigin}/healthz`),
    ]);
    await waitFor(`${n8nOrigin}/webhook/fiverr-connectivity-v1`, {
      method: "POST", headers: { "x-fiverr-workflow-key": key },
    }, async (response) => (await response.json()).app === "ready");
    if (!ending) console.log(`Local stack and authenticated n8n callback are ready at ${origin}\nDashboard sign-in: username fiverr. Password is in data/dashboard-key.`);
  } finally {
    await ports.release();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  stop(1);
}
