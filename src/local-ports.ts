import { createServer } from "node:net";

export const defaultN8nPort = 5678;
export const defaultN8nBrokerPort = 5679;
export const dashboardPort = 4317;
export const defaultMongoPort = 27018;

export function readN8nPort(value: string | undefined, name = "FIVERR_N8N_PORT") {
  if (value === undefined) return undefined;
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a whole number from 1 to 65535.`);
  }
  return port;
}

type Reservation = { port: number; release(): Promise<void> };

function reserveLocalPort(port: number) {
  return new Promise<Reservation>((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Could not determine the local port."));
        return;
      }
      let release: Promise<void> | undefined;
      resolve({
        port: address.port,
        release: () => release ??= new Promise<void>((done, fail) => {
          server.close((error) => error ? fail(error) : done());
        }),
      });
    });
  });
}

export async function reserveProjectPorts({
  n8n, broker, managedMongo,
}: { n8n?: number; broker?: number; managedMongo: boolean }, reserve = reserveLocalPort) {
  const held: Reservation[] = [];
  const release = () => Promise.allSettled(held.map((port) => port.release()));
  async function take(port: number, label: string, allowFallback: boolean, override?: string) {
    let reservation: Reservation;
    try {
      reservation = await reserve(port);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EADDRINUSE") throw error;
      if (!allowFallback) {
        const instruction = override ? `Choose another ${override} or unset it for automatic selection.` : "Free that port before starting the dashboard.";
        throw new Error(`${label} port ${port} is already in use. ${instruction}`, { cause: error });
      }
      reservation = await reserve(0);
    }
    held.push(reservation);
    return reservation;
  }

  try {
    const dashboard = await take(dashboardPort, "Dashboard", false);
    // Claim explicit n8n ports before assigning ports to the other services.
    const fixedWeb = n8n === undefined ? undefined : await take(n8n, "n8n web", false, "FIVERR_N8N_PORT");
    const fixedBroker = broker === undefined ? undefined : await take(broker, "n8n task broker", false, "FIVERR_N8N_BROKER_PORT");
    const mongo = managedMongo ? await take(defaultMongoPort, "MongoDB", true) : undefined;
    const web = fixedWeb ?? await take(defaultN8nPort, "n8n web", true);
    const taskBroker = fixedBroker ?? await take(defaultN8nBrokerPort, "n8n task broker", true);
    return { dashboard, mongo, web, broker: taskBroker, release };
  } catch (error) {
    await release();
    throw error;
  }
}
