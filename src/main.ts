import { existsSync } from "node:fs";
import { chmod, lstat, readFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { appPort, createApp, localOrigin } from "./app.ts";
import { defaultMongoPort } from "./local-ports.ts";
import { connectStore } from "./store.ts";
import { dashboardKeyPath } from "./local-access.ts";

if (existsSync(".env.fiverr")) {
  const stat = await lstat(".env.fiverr");
  if (!stat.isFile()) throw new Error("Fiverr credentials must be in a regular local file.");
  if (stat.mode & 0o077) await chmod(".env.fiverr", 0o600);
  loadEnvFile(".env.fiverr");
}

const dashboardKey = (await readFile(dashboardKeyPath, "utf8")).trim();
const store = await connectStore(process.env.FIVERR_MONGODB_URI ?? `mongodb://127.0.0.1:${defaultMongoPort}/`, process.env.FIVERR_MONGODB_DATABASE ?? "fiverr_local");
try {
  const app = createApp(store, process.env.FIVERR_WORKFLOW_KEY ?? "", dashboardKey);
  await store.campaigns.updateMany({ status: { $in: ["queued", "running"] } }, {
    $set: { status: "paused", updatedAt: new Date().toISOString(), "steps.$[unfinished].leaseUntil": 0 },
    $inc: { revision: 1 },
    $push: { log: { at: new Date().toISOString(), detail: "Interrupted by app shutdown. Resume explicitly to continue." } },
  }, { arrayFilters: [{ "unfinished.status": "running" }] });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const started = app.listen(appPort, "127.0.0.1", () => resolve(started));
    started.once("error", reject);
  });
  console.log(`Express is listening at ${localOrigin}.`);
  const shutdown = () => {
    server.close();
    void store.client.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
} catch (error) {
  await store.client.close();
  throw error;
}
