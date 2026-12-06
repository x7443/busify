// Renders the equalizer tempo ladder at a chosen height, from the kit's source frames.
// Same look and timing as visualizer-kit/animgen/ladder2.js + smooth.js (3 staggered bars, 16 ms frames,
// 16 beats per loop), but the files are 8 x H instead of 8 x 16, with the bar heights scaled so the
// tallest source bar (15 rows) just fills H rows. Only the 148 tempos from 54 to 130.2 BPM are rendered.
// Run: node tools/eqgen.js [H=9] [outDir=assets/eq_ladder_h<H>]
// The animation is then drawn at y = 16 - H, so its bottom stays on the last screen row.
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const KIT = path.join(ROOT, "visualizer-kit");
const { Us, readPng } = require(path.join(KIT, "animgen", "port.js"));

const EQH = parseInt(process.argv[2] || "9", 10);
const OUT = path.resolve(process.argv[3] || path.join(ROOT, "assets", "eq_ladder_h" + EQH));
if (!(EQH >= 4 && EQH <= 16)) throw new Error("H must be 4..16");

// Bar heights per source frame (rows lit in columns 0, 3 and 6 of the 8x16 source frames).
const dir = path.join(KIT, "eq_frames80");
const files = fs.readdirSync(dir).filter((f) => /png$/i.test(f))
  .sort((a, b) => (a.match(/\d+/g).join("") | 0) - (b.match(/\d+/g).join("") | 0));
const H = [[], [], []];
files.forEach((f) => {
  const im = readPng(path.join(dir, f));
  [0, 3, 6].forEach((c, j) => {
    let h = 0;
    for (let y = 0; y < 16; y++) { const o = (y * 8 + c) * 4; if (im.data[o] + im.data[o + 1] + im.data[o + 2] > 60) h++; }
    H[j].push(h);
  });
});
const SRC_MAX = Math.max(...H.map((a) => Math.max(...a)));
const SCALE = EQH / SRC_MAX;

const OFF = [0, 7, 13], G = [29, 185, 84];
function height(p, t) { // t in source-frame units (20 per beat), wraps over the 4-beat pattern
  t = ((t - OFF[p]) % 80 + 80) % 80;
  const b = Math.floor(t / 20), i = Math.floor(t - b * 20), fr = t - b * 20 - i, a = H[p][b * 20 + i];
  return i < 19 ? a + (H[p][b * 20 + i + 1] - a) * fr : a;
}
function frame(phBeats) {
  const d = new Uint8ClampedArray(8 * EQH * 4);
  for (let i = 0; i < 8 * EQH; i++) d[i * 4 + 3] = 255;
  for (let p = 0; p < 3; p++) {
    const h = Math.min(EQH, Math.max(0, height(p, phBeats * 20) * SCALE)), full = Math.floor(h), fr = h - full;
    for (const c of [1 + 2 * p, 2 + 2 * p]) {
      for (let y = EQH - full; y < EQH; y++) { const o = (y * 8 + c) * 4; d[o] = G[0]; d[o + 1] = G[1]; d[o + 2] = G[2]; }
      if (fr > 0.05 && full < EQH) {
        const o = ((EQH - 1 - full) * 8 + c) * 4;
        d[o] = Math.round(G[0] * fr); d[o + 1] = Math.round(G[1] * fr); d[o + 2] = Math.round(G[2] * fr);
      }
    }
  }
  return { width: 8, height: EQH, data: d };
}
async function gen(N, L, fps) {
  const fr = [];
  for (let j = 0; j < N; j++) fr.push(frame((j * L / N) % 4));
  return Buffer.from(await (await Us(fr, { fps, colorMode: "rgb888" })).arrayBuffer());
}

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const list = []; let last = -1;
  for (let t = 54; t <= 174.5; t *= 1.006) {
    const N = Math.round(60000 / t), bpm = 60000 / N, label = Math.round(bpm * 10);
    if (label === last) continue;
    last = label;
    if (label > 1302) break;
    const buf = await gen(N, 16, 80);
    fs.writeFileSync(path.join(OUT, `eq_${label}.anim`), buf);
    list.push({ label, bpm: +bpm.toFixed(3), N, bytes: buf.length });
  }
  fs.writeFileSync(path.join(OUT, "ladder.json"), JSON.stringify(list));
  fs.writeFileSync(path.join(OUT, "list.txt"), list.map((x) => `eq_${x.label}.anim`).join("\n") + "\n");
  const tot = list.reduce((a, x) => a + x.bytes, 0);
  console.log(`H=${EQH} scale=${SCALE.toFixed(3)} (source max ${SRC_MAX}) files=${list.length} total=${(tot / 1e6).toFixed(2)} MB biggest=${Math.max(...list.map((x) => x.bytes))} bytes`);
  console.log("out", OUT);
})();
