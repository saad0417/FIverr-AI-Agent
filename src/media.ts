import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";

export const assetDirectory = resolve("data/assets");
export const assetIdPattern = /^[a-f0-9]{64}$/;
const dimensions = { width: 1280, height: 769 };
const escapeXml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c] ?? c);

async function save(png: Buffer, directory: string) {
  const id = createHash("sha256").update(png).digest("hex");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(resolve(directory, `${id}.png`), png, { mode: 0o600 });
  return id;
}

export async function importArtwork(file: Buffer, directory = assetDirectory) {
  if (!file.length || file.length > 4_000_000) throw new Error("Select a PNG or JPEG up to 4 MB.");
  const image = sharp(file, { limitInputPixels: 16_000_000, failOn: "error" });
  const metadata = await image.metadata();
  if (!["png", "jpeg"].includes(metadata.format) || (metadata.pages ?? 1) > 1) throw new Error("Only still PNG and JPEG artwork are supported.");
  return save(await image.rotate().resize({ ...dimensions, fit: "cover" }).png().toBuffer(), directory);
}

const palettes = {
  forest: ["#102723", "#224b40", "#d6f278"],
  indigo: ["#101632", "#29366d", "#b9ccff"],
  slate: ["#18232c", "#324e60", "#ffd383"],
};
export async function renderThumbnail(focus: string, directory = assetDirectory,
  design?: { headline: string; subheading: string; palette: keyof typeof palettes }) {
  const words = focus.trim().split(/\s+/);
  const titleWords = design?.headline.trim().split(/\s+/) ?? words;
  const front = titleWords.slice(0, 3);
  while (front.length > 1 && front.join(" ").length > 23) front.pop();
  const first = front.join(" ").slice(0, 24);
  const second = titleWords.slice(front.length).join(" ").slice(0, 24);
  const scale = (label: string) => label.length > 17 ? 52 : label.length > 12 ? 67 : 82;
  const [background, panel, accent] = palettes[design?.palette ?? "forest"];
  const ornament = design?.palette === "indigo"
    ? `<rect x="925" y="400" width="210" height="210" rx="96" fill="${accent}"/><path d="M977 503h103m-52-52v104" stroke="${background}" stroke-width="14"/>`
    : design?.palette === "slate"
      ? `<rect x="924" y="404" width="212" height="205" rx="24" fill="${accent}"/><path d="M967 550l45-60 35 26 42-68" stroke="${background}" stroke-width="14" fill="none"/>`
      : `<rect x="916" y="397" width="220" height="220" rx="45" fill="${accent}" transform="rotate(12 1026 507)"/><path d="M962 504h123 M1023 443v122" stroke="${background}" stroke-width="16" stroke-linecap="round"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="769" viewBox="0 0 1280 769">
  <rect width="1280" height="769" fill="${background}"/>
  <circle cx="1090" cy="120" r="400" fill="${panel}"/>
  ${ornament}
  <text x="92" y="190" font-family="sans-serif" font-size="32" font-weight="700" fill="${accent}">SAAD AKHTAR</text>
  <text x="88" y="350" font-family="sans-serif" font-size="${scale(first)}" font-weight="700" fill="#fffefa">${escapeXml(first)}</text>
  <text x="88" y="463" font-family="sans-serif" font-size="${scale(second)}" font-weight="700" fill="#fffefa">${escapeXml(second)}</text>
  <path d="M92 613h750" stroke="#81a394" stroke-width="2"/>
  <text x="92" y="668" font-family="sans-serif" font-size="26" fill="#e4efea">${escapeXml(design?.subheading ?? "CUSTOM DEVELOPMENT")}</text>
  </svg>`;
  return save(await sharp(Buffer.from(svg)).png().toBuffer(), directory);
}
