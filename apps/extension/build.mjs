// Builds the unpacked extension into dist/ (load it from chrome://extensions).
// Also builds dist-test/content-core.js, a chrome-free bundle used by the Playwright fixture tests.
import { build, context } from "esbuild";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const watch = process.argv.includes("--watch");
const common = { bundle: true, target: "chrome116", logLevel: "info", legalComments: "none", define: { "process.env.NODE_ENV": '"production"' } };

const builds = [
  { ...common, entryPoints: ["src/content/index.ts"], outfile: "dist/content.js", format: "iife" },
  { ...common, entryPoints: ["src/background/index.ts"], outfile: "dist/background.js", format: "esm" },
  { ...common, entryPoints: ["src/sidepanel/main.tsx"], outfile: "dist/sidepanel.js", format: "iife", jsx: "automatic", minify: true },
  { ...common, entryPoints: ["src/content/core.ts"], outfile: "dist-test/content-core.js", format: "iife", globalName: "ScoutCore" },
];

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/icons", { recursive: true });
cpSync("public", "dist", { recursive: true });
for (const size of [16, 32, 48, 128]) writeFileSync(`dist/icons/icon${size}.png`, iconPng(size));

if (watch) {
  for (const b of builds) await (await context(b)).watch();
} else {
  await Promise.all(builds.map((b) => build(b)));
}

/** Minimal PNG encoder: a blue rounded square with a white magnifier ring. */
function iconPng(size) {
  const px = Buffer.alloc(size * (size * 4 + 1));
  const r = size * 0.2;
  const cx = size * 0.45, cy = size * 0.45, ring = size * 0.22, stroke = Math.max(1.2, size * 0.08);
  for (let y = 0; y < size; y++) {
    px[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const i = y * (size * 4 + 1) + 1 + x * 4;
      const dx = Math.max(r - x, 0, x - (size - 1 - r)), dy = Math.max(r - y, 0, y - (size - 1 - r));
      const inside = dx * dx + dy * dy <= r * r;
      const d = Math.hypot(x - cx, y - cy);
      const onRing = Math.abs(d - ring) <= stroke / 2;
      const onHandle = x > cx && y > cy && Math.abs((x - cx) - (y - cy)) <= stroke * 0.7 && d > ring && d < ring * 2.1;
      const white = onRing || onHandle;
      px[i] = white ? 255 : 31; px[i + 1] = white ? 255 : 111; px[i + 2] = white ? 255 : 235; px[i + 3] = inside ? 255 : 0;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(px)), chunk("IEND", Buffer.alloc(0))]);
}

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return crc ^ 0xffffffff;
}
