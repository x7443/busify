// Renders the lyrics launch animation, played when lyrics mode is turned on (it starts with the chime). The bar's
// animation files have NO transparency (the encoder forces every pixel opaque), so the effect is built from three
// files that the app places and moves over the normal screen, which therefore stays visible until the liquid covers it:
//   ly_melt.anim  8x16  at x=64: the equalizer bars melt like ice, drip, and the liquid pools on rows 14..15 (1.3 s).
//   ly_film.anim  72x16 loop: liquid below a wavy surface (row 0 is the crest, rows 1..15 solid). The app shows only its
//                 top rows by placing it lower (y=14 shows 2 rows) and slides it left/up to spread and rise.
//   ly_burst.anim 72x16: full screen of liquid, the middle explodes, the liquid is pushed to the rim and settles on
//                 exactly the outline (the brightest frame of the glow files, corners left out). The app starts it only
//                 when the lyrics are ready, so the screen is never left black.
// One flat green (#1DB954, the app's green) everywhere: bars, drops, liquid. Seeded noise, deterministic.
// Run: node tools/introgen_layers.js     (writes assets/lyrics_intro/*.anim; copy the printed durations into main.js)
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const { Us } = require(path.join(ROOT, "visualizer-kit", "animgen", "port.js"));
const OUT = path.join(ROOT, "assets", "lyrics_intro");
const FPS = 60;
const G = [29, 185, 84], FLASH = [220, 255, 230];
let seed = 12345;
function rnd() { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (p) => 1 - Math.pow(1 - clamp(p, 0, 1), 3);

function canvas(w, h) { return { w, h, px: new Float32Array(w * h * 3) }; }
function put(c, x, y, col, a) { if (x < 0 || y < 0 || x >= c.w || y >= c.h) return; const o = (y * c.w + x) * 3; for (let k = 0; k < 3; k++) c.px[o + k] = c.px[o + k] * (1 - (a === undefined ? 1 : a)) + col[k] * (a === undefined ? 1 : a); }
function toFrame(c) { const d = new Uint8ClampedArray(c.w * c.h * 4); for (let i = 0; i < c.w * c.h; i++) { d[i * 4] = c.px[i * 3]; d[i * 4 + 1] = c.px[i * 3 + 1]; d[i * 4 + 2] = c.px[i * 3 + 2]; d[i * 4 + 3] = 255; } return { width: c.w, height: c.h, data: d }; }
async function save(name, frames) {
  fs.mkdirSync(OUT, { recursive: true });
  const blob = await Us(frames, { fps: FPS, colorMode: "rgb888" });
  const buf = Buffer.from(await blob.arrayBuffer());
  fs.writeFileSync(path.join(OUT, name), buf);
  console.log(name, frames.length + " frames", Math.round(frames.length * 1000 / FPS) + " ms", buf.length + " bytes");
}
function ascii(frame, title) {
  console.log(title);
  for (let y = 0; y < frame.height; y++) { let s = ""; for (let x = 0; x < frame.width; x++) { const o = (y * frame.width + x) * 4, v = frame.data[o] + frame.data[o + 1] + frame.data[o + 2]; s += v > 560 ? "*" : v > 100 ? "#" : "."; } console.log(s); }
}

// ---- 1. melt: 8 x 16, bars at columns 1..6 (x=65..70) ----
function melt() {
  const T = 78, cols = [1, 2, 3, 4, 5, 6], h0 = [12, 12, 8, 8, 14, 14], h = h0.slice(), st = [], rate = [];
  for (let i = 0; i < 6; i++) { st.push(0.08 + rnd() * 0.3); rate.push(h0[i] / ((1.0 + rnd() * 0.15 - st[i]) * FPS)); }
  const drops = [], pool = new Float32Array(8), frames = [];
  for (let f = 0; f < T; f++) {
    const t = f / FPS;
    for (let i = 0; i < 6; i++) if (t >= st[i] && h[i] > 0) {
      const prev = h[i]; h[i] = Math.max(0, prev - rate[i]);
      if (Math.floor(prev) > Math.floor(h[i]) && rnd() < 0.9) drops.push({ x: cols[i], y: 16 - Math.ceil(prev) + 1, vy: 0.15 });
    }
    for (let i = drops.length - 1; i >= 0; i--) {
      const d = drops[i]; d.y += d.vy; d.vy += 0.07;
      if (d.y >= 16 - Math.min(2, pool[d.x]) - 0.5) { pool[d.x] += 0.55; if (d.x > 0) pool[d.x - 1] += 0.2; if (d.x < 7) pool[d.x + 1] += 0.2; drops.splice(i, 1); }
    }
    const c = canvas(8, 16);
    const fin = t > 1.12 ? clamp((t - 1.12) / 0.12, 0, 1) : 0;      // settle on a full 2-row pool
    for (let x = 0; x < 8; x++) {
      const lvl = Math.min(2, pool[x]) * (1 - fin) + 2 * fin;
      for (let r = 0; r < Math.ceil(lvl - 0.2); r++) put(c, x, 15 - r, G);
    }
    for (let i = 0; i < 6; i++) for (let r = 0; r < Math.ceil(h[i]); r++) if (h[i] - r >= 0.5) put(c, cols[i], 15 - r, G);
    for (const d of drops) put(c, d.x, Math.round(d.y), G);
    frames.push(toFrame(c));
  }
  return frames;
}

// ---- 2. film: 72 x 16, 60 frames loop ----
function filmFrame(f, c0) {
  const c = c0 || canvas(72, 16);
  for (let x = 0; x < 72; x++) {
    const a = Math.sin(2 * Math.PI * (x / 18 - f / 60)) + 0.6 * Math.sin(2 * Math.PI * (x / 9 + f / 60));
    if (a > -0.5) put(c, x, 0, G);
    for (let y = 1; y < 16; y++) put(c, x, y, G);
  }
  return c;
}
function film() { const fr = []; for (let f = 0; f < 60; f++) fr.push(toFrame(filmFrame(f))); return fr; }

// ---- 3. burst: 72 x 16 ----
const isRim = (x, y) => (x === 0 || x === 71 || y === 0 || y === 15) && !((x === 0 || x === 71) && (y === 0 || y === 15));
function burst() {
  const T = 108, T0 = 0.25, frames = [], sparks = [];
  for (let f = 0; f < T; f++) {
    const t = f / FPS, R = t > T0 ? ease((t - T0) / 0.95) * 1.55 : 0;
    const c = filmFrame(f);
    if (R > 0) {
      if (t - T0 < 1 / FPS + 1e-9) for (let k = 0; k < 70; k++) { const a = rnd() * Math.PI * 2, sp = 0.5 + rnd() * 1.2; sparks.push({ x: 35.5 + (rnd() - 0.5) * 4, y: 7.5 + (rnd() - 0.5) * 2, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.45 }); }
      for (let y = 0; y < 16; y++) for (let x = 0; x < 72; x++) {
        const dx = (x - 35.5) / 35.5, dy = (y - 7.5) / 7.5, d = Math.sqrt(dx * dx + dy * dy);
        const o = (y * 72 + x) * 3;
        if (isRim(x, y)) {
          const s = R - d;
          const col = s < 0 ? G : [G[0] + (FLASH[0] - G[0]) * Math.exp(-s * 8) * 0.7, G[1] + (FLASH[1] - G[1]) * Math.exp(-s * 8) * 0.5, G[2] + (FLASH[2] - G[2]) * Math.exp(-s * 8) * 0.6];
          for (let k = 0; k < 3; k++) c.px[o + k] = col[k];
        } else if (d < R - 0.12) { c.px[o] = c.px[o + 1] = c.px[o + 2] = 0; }
        else if (d < R) { for (let k = 0; k < 3; k++) c.px[o + k] = FLASH[k]; }
      }
    }
    for (let i = sparks.length - 1; i >= 0; i--) { const s = sparks[i]; s.x += s.vx; s.y += s.vy; const x = Math.round(s.x), y = Math.round(s.y); if (x <= 0 || x >= 71 || y <= 0 || y >= 15) { sparks.splice(i, 1); continue; } put(c, x, y, G); }
    if (t > 1.2) {                                     // the last 0.6 s: settle on exactly the outline
      const k = clamp((t - 1.2) / 0.35, 0, 1);
      for (let y = 0; y < 16; y++) for (let x = 0; x < 72; x++) { const o = (y * 72 + x) * 3, want = isRim(x, y) ? G : [0, 0, 0]; for (let q = 0; q < 3; q++) c.px[o + q] = c.px[o + q] * (1 - k) + want[q] * k; }
    }
    frames.push(toFrame(c));
  }
  return frames;
}

(async () => {
  const m = melt(), fl = film(), b = burst();
  const last = b[b.length - 1].data; let bad = 0;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 72; x++) { const o = (y * 72 + x) * 4, want = isRim(x, y) ? G : [0, 0, 0]; if (last[o] !== want[0] || last[o + 1] !== want[1] || last[o + 2] !== want[2]) bad++; }
  console.log("burst's last frame differs from the outline in", bad, "pixels");
  await save("ly_melt.anim", m); await save("ly_film.anim", fl); await save("ly_burst.anim", b);
  fs.writeFileSync(path.join(OUT, "list.txt"), "ly_melt.anim\nly_film.anim\nly_burst.anim\n");
  if (process.argv[2] === "preview") {
    for (const f of [0, 20, 40, 60, 77]) ascii(m[f], "melt frame " + f);
    ascii(fl[0], "film frame 0");
    for (const f of [0, 20, 40, 55, 70, 90, 107]) ascii(b[f], "burst frame " + f);
  }
})();
