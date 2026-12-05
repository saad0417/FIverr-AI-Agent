import assert from "node:assert/strict";
import { test } from "node:test";
import { dashboardPort, defaultMongoPort, defaultN8nBrokerPort, defaultN8nPort, readN8nPort, reserveProjectPorts } from "../src/local-ports.ts";

function simulateSockets(occupied: number[] = []) {
  const held = new Set(occupied);
  const reserve = async (requested: number) => {
    let port = requested;
    if (port === 0) {
      port = 41239;
      while (held.has(port)) port++;
    }
    if (held.has(port)) throw Object.assign(new Error("Port is in use"), { code: "EADDRINUSE" });
    held.add(port);
    return { port, release: async () => { held.delete(port); } };
  };
  return { held, reserve };
}

test("n8n and MongoDB use their normal ports when available", async () => {
  const { reserve, held } = simulateSockets();
  const ports = await reserveProjectPorts({ managedMongo: true }, reserve);
  assert.deepEqual([...held], [dashboardPort, defaultMongoPort, defaultN8nPort, defaultN8nBrokerPort]);
  await ports.release();
  assert.equal(held.size, 0);
});

test("busy n8n web, task broker, and MongoDB ports receive distinct fallbacks", async () => {
  const occupied = [defaultMongoPort, defaultN8nPort, defaultN8nBrokerPort];
  const { reserve, held } = simulateSockets(occupied);
  const ports = await reserveProjectPorts({ managedMongo: true }, reserve);
  assert.deepEqual([ports.mongo?.port, ports.web.port, ports.broker.port], [41239, 41240, 41241]);
  await ports.release();
  assert.deepEqual([...held], occupied);
});

test("the web port can be pinned to 5679 and the task broker moves out of its way", async () => {
  const { reserve } = simulateSockets();
  const ports = await reserveProjectPorts({ n8n: defaultN8nBrokerPort, managedMongo: false }, reserve);
  assert.equal(ports.web.port, defaultN8nBrokerPort);
  assert.equal(ports.broker.port, 41239);
  assert.equal(ports.mongo, undefined);
  await ports.release();
});

test("fixed port conflicts preserve existing listeners and release project reservations", async () => {
  const { reserve, held } = simulateSockets([defaultN8nBrokerPort]);
  await assert.rejects(reserveProjectPorts({ broker: defaultN8nBrokerPort, managedMongo: true }, reserve), /task broker port 5679.*FIVERR_N8N_BROKER_PORT/);
  assert.deepEqual([...held], [defaultN8nBrokerPort]);
  await assert.rejects(reserveProjectPorts({ n8n: dashboardPort, managedMongo: false }, reserve), /n8n web port 4317.*FIVERR_N8N_PORT/);
  assert.deepEqual([...held], [defaultN8nBrokerPort]);
  assert.equal(readN8nPort("5700"), 5700);
  assert.throws(() => readN8nPort("0"), /FIVERR_N8N_PORT/);
});
