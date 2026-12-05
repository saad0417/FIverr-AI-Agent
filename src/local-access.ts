import { randomBytes, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { resolve } from "node:path";

export const keyPattern = /^[a-f\d]{64}$/;
export const dashboardKeyPath = resolve("data/dashboard-key");
export const dashboardAuthorization = (key: string) => `Basic ${Buffer.from(`fiverr:${key}`).toString("base64")}`;

export function verifiesKey(value: string | undefined, expected: string) {
  const left = Buffer.from(value ?? "");
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function isDirectLoopback(address: string | undefined, headers: Record<string, unknown>, expectedHost: string) {
  return (address === "127.0.0.1" || address === "::ffff:127.0.0.1") && headers.host === expectedHost &&
    !Object.keys(headers).some((name) => name === "forwarded" || name === "via" || name.startsWith("x-forwarded-"));
}

export async function privateKey(path: string) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw new Error("A project key must be a regular file.");
      if (stat.mode & 0o077) await file.chmod(0o600);
      const key = (await file.readFile("utf8")).trim();
      if (!keyPattern.test(key)) throw new Error("A project key file is invalid.");
      return key;
    } finally { await file.close(); }
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    const key = randomBytes(32).toString("hex");
    const file = await open(path, "wx", 0o600);
    try { await file.writeFile(`${key}\n`); }
    finally { await file.close(); }
    return key;
  }
}
