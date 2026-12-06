// Renders the lyrics launch animation, played once when lyrics mode is turned on (starts with the chime):
//   1. the equalizer bars (x=65..70) melt like ice and drip,
//   2. the melted green liquid lands on the floor (row 15, where the progress line is) and spreads,
//   3. a wave of liquid rises until the whole screen is filled,
//   4. the middle explodes, pushing the liquid to the edges: what is left on the rim is the outline,
//      which is exactly the brightest frame of the pulsing glow (tools/glowgen.js, corners left out).
// 72 x 16, opaque frames (the encoder has no transparency), 60 fps, 5.5 s. It stays on its last frame (the outline) when
// it ends, until the app replaces it. Everything is deterministic (seeded noise).
// (tools/introgen_layers.js is the later three-file variant that keeps the screen visible; not in use.)
// Run: node tools/introgen.js     (writes assets/lyrics_intro/ly_fill.anim and ly_burst.anim; durations go into main.js)
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const { Us } = require(path.join(ROOT, "visualizer-kit", "animgen", "port.js"));
const OUT = path.join(ROOT, "assets", "lyrics_intro");

const W = 72, H = 16, FPS = 60, SECONDS = 5.5, T = Math.round(SECONDS * FPS);
const G = [29, 185, 84], PALE = [200, 255, 215];
const T_RISE = 1.3, T_FULL = 3.5, T_BANG = 3.9;
let seed = 12345;
function rnd() { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }

const pool = new Float32Array(W), wave = new Float32Array(W), waveV = new Float32Array(W);
const BAR_COLS = [65, 66, 67, 68, 69, 70], BAR_H0 = [12, 12, 8, 8, 14, 14];
const colH = Float32Array.from(BAR_H0), start = [], rate = [];
for (let c = 0; c < 6; c++) { start.push(0.08 + rnd() * 0.3); rate.push(BAR_H0[c] / ((1.15 + rnd() * 0.2 - start[c]) * FPS)); }
const drops = [], sparks = [];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const isRim = (x, y) => (x === 0 || x === W - 1 || y === 0 || y === H - 1) && !((x === 0 || x === W - 1) && (y === 0 || y === H - 1));
const ease = (p) => 1 - Math.pow(1 - clamp(p, 0, 1), 3);

function waterColor(x, y, ys, t) {
  const cov = clamp(y + 1 - ys, 0, 1);
  if (cov <= 0) return null;
  const depth = Math.max(0, y + 0.5 - ys);
  return [G[0], G[1], G[2], cov];   // one flat green: bars, drops and liquid share it
}

function render(f) {
  const t = f / FPS;
  for (let c = 0; c < 6; c++) {
    if (t >= start[c] && colH[c] > 0) {
      const prev = colH[c];
      colH[c] = Math.max(0, prev - rate[c]);
      if (Math.floor(prev) > Math.floor(colH[c]) && rnd() < 0.85) drops.push({ x: BAR_COLS[c], y: 16 - Math.ceil(prev) + 1, vy: 0.15 });
    }
  }
  for (let i = drops.length - 1; i >= 0; i--) {
    const d = drops[i];
    d.y += d.vy; d.vy += 0.06;
    const ys = 16 - (pool[d.x] + wave[d.x]);
    if (d.y >= ys - 0.5) {
      pool[d.x] += 0.9;
      if (d.x > 0) pool[d.x - 1] += 0.3;
      if (d.x < W - 1) pool[d.x + 1] += 0.3;
      wave[d.x] -= 0.6;
      drops.splice(i, 1);
    }
  }
  if (t >= T_RISE) {
    const r = Math.min(1, (t - T_RISE) / 0.25), inflow = 0.13 * r;
    for (let x = 0; x < W; x++) pool[x] += inflow * (0.7 + 0.6 * x / (W - 1));
  }
  for (let it = 0; it < 2; it++) {
    const np = pool.slice();
    for (let x = 0; x < W; x++) np[x] += 0.25 * ((pool[Math.max(0, x - 1)] + pool[Math.min(W - 1, x + 1)]) - 2 * pool[x]);
    pool.set(np);
  }
  if (t > 2.4) { const tgt = 17.5 * ease((t - 2.4) / 1.1); for (let x = 0; x < W; x++) pool[x] = Math.max(pool[x], tgt); }   // the liquid reaches every corner before the fill ends
  for (let x = 0; x < W; x++) {
    const acc = 0.25 * (wave[Math.max(0, x - 1)] + wave[Math.min(W - 1, x + 1)] - 2 * wave[x]);
    waveV[x] = (waveV[x] + acc) * 0.985;
  }
  for (let x = 0; x < W; x++) wave[x] += waveV[x];
  if (t >= 1.0 && t < T_FULL) wave[W - 1] = (0.5 + 0.5 * Math.min(1, (t - 1.0) / 0.6)) * Math.sin(2 * Math.PI * 1.1 * t);

  const buf = new Float32Array(W * H * 3);
  const bang = t >= T_BANG, R = bang ? ease((t - T_BANG) / 1.0) * 1.55 : 0;
  if (bang && t - T_BANG < 1 / FPS + 1e-9) {
    for (let k = 0; k < 70; k++) {
      const a = rnd() * Math.PI * 2, sp = 0.5 + rnd() * 1.2;
      sparks.push({ x: 35.5 + (rnd() - 0.5) * 4, y: 7.5 + (rnd() - 0.5) * 2, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.45, life: 1 });
    }
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const ys = 16 - (pool[x] + wave[x]);
    const wc = waterColor(x, y, ys, t);
    let col = [0, 0, 0];
    if (wc) col = [wc[0] * wc[3], wc[1] * wc[3], wc[2] * wc[3]];
    if (bang) {
      const dx = (x - 35.5) / 35.5, dy = (y - 7.5) / 7.5, d = Math.sqrt(dx * dx + dy * dy);
      const base = waterColor(x, y, -5, t);
      const liquid = [base[0], base[1], base[2]];
      if (isRim(x, y)) {
        const s = R - d;
        if (s < 0) col = liquid;
        else { const fl = Math.exp(-s * 8); col = [G[0] + (255 - G[0]) * 0.7 * fl, G[1] + (255 - G[1]) * 0.45 * fl, G[2] + (255 - G[2]) * 0.6 * fl]; }
      } else if (d < R - 0.12) {
        col = [0, 0, 0];
      } else if (d < R) {
        const q = (R - d) / 0.12;
        col = [230 * (1 - q * 0.4), 255 * (1 - q * 0.2), 235 * (1 - q * 0.4)];
      } else {
        const boost = 1 + 0.8 * Math.exp(-(d - R) * 8);
        col = [liquid[0] * boost, liquid[1] * boost, liquid[2] * boost];
      }
    }
    const o = (y * W + x) * 3;
    buf[o] = col[0]; buf[o + 1] = col[1]; buf[o + 2] = col[2];
  }
  for (let c = 0; c < 6; c++) {
    const h = colH[c];
    for (let r = 0; r < Math.ceil(h); r++) {
      const y = 15 - r, cov = Math.min(1, h - r), x = BAR_COLS[c];
      const col = G;
      const o = (y * W + x) * 3;
      for (let k = 0; k < 3; k++) buf[o + k] = buf[o + k] * (1 - cov) + col[k] * cov;
    }
  }
  for (const d of drops) {
    const y = Math.round(d.y), x = d.x;
    if (y >= 0 && y < H) { const o = (y * W + x) * 3; for (let k = 0; k < 3; k++) buf[o + k] = G[k]; }
  }
  for (let i = sparks.length - 1; i >= 0; i--) {
    const s = sparks[i];
    s.x += s.vx; s.y += s.vy;
    const x = Math.round(s.x), y = Math.round(s.y);
    if (x <= 0 || x >= W - 1 || y <= 0 || y >= H - 1) { sparks.splice(i, 1); continue; }
    const o = (y * W + x) * 3;
    for (let k = 0; k < 3; k++) buf[o + k] = Math.max(buf[o + k], G[k]);
  }
  if (t > T_BANG + 1.0) {
    const k = clamp((t - T_BANG - 1.0) / 0.5, 0, 1);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3, want = isRim(x, y) ? G : [0, 0, 0];
      for (let c = 0; c < 3; c++) buf[o + c] = buf[o + c] * (1 - k) + want[c] * k;
    }
  }
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { data[i * 4] = buf[i * 3]; data[i * 4 + 1] = buf[i * 3 + 1]; data[i * 4 + 2] = buf[i * 3 + 2]; data[i * 4 + 3] = 255; }
  return { width: W, height: H, data };
}

(async () => {
  const frames = [];
  for (let f = 0; f < T; f++) frames.push(render(f));
  const last = frames[T - 1].data;
  let bad = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4, want = isRim(x, y) ? G : [0, 0, 0];
    if (last[o] !== want[0] || last[o + 1] !== want[1] || last[o + 2] !== want[2]) bad++;
  }
  console.log("last frame differs from the outline in", bad, "pixels");
  fs.mkdirSync(OUT, { recursive: true });
  // Two files: the fill (melt, liquid rising, screen full: frames 0..F-1, holds its last frame) and the burst (the
  // explosion, ending on the outline). The app plays the burst only when the lyrics are ready.
  const F = Math.round(T_BANG * FPS);
  let blank = 0; const fl = frames[F - 1].data;
  for (let i = 0; i < W * H; i++) if (fl[i * 4] !== G[0] || fl[i * 4 + 1] !== G[1] || fl[i * 4 + 2] !== G[2]) blank++;
  console.log("last fill frame: pixels that are not the full green:", blank);
  // "LOADING LYRICS" in white, flashing, on a full green screen (the middle animation, looped while the lyrics load)
  const FONT = {
    L: ["X..", "X..", "X..", "X..", "XXX"], O: ["XXX", "X.X", "X.X", "X.X", "XXX"], A: [".X.", "X.X", "XXX", "X.X", "X.X"],
    D: ["XX.", "X.X", "X.X", "X.X", "XX."], I: ["XXX", ".X.", ".X.", ".X.", "XXX"], N: ["X..X", "XX.X", "X.XX", "X..X", "X..X"],
    G: ["XXX", "X..", "X.X", "X.X", "XXX"], Y: ["X.X", "X.X", ".X.", ".X.", ".X."], R: ["XX.", "X.X", "XX.", "X.X", "X.X"],
    C: ["XXX", "X..", "X..", "X..", "XXX"], P: ["XX.", "X.X", "XX.", "X..", "X.."], U: ["X.X", "X.X", "X.X", "X.X", "XXX"], S: ["XXX", "X..", "XXX", "..X", "XXX"], " ": ["..", "..", "..", "..", ".."]
  };
  // the same loop for any message: LOADING LYRICS (answer in, being read) and PULLING LYRICS (request to LRCLIB running)
  const textFrames = (msg) => {
    let tw = 0;
    for (const ch of msg) tw += FONT[ch][0].length + 1;
    tw -= 1;
    const x0 = Math.floor((W - tw) / 2), y0 = 5, pixels = [];
    let cx = x0;
    for (const ch of msg) { const g = FONT[ch]; for (let r = 0; r < 5; r++) for (let c = 0; c < g[r].length; c++) if (g[r][c] === "X") pixels.push([cx + c, y0 + r]); cx += g[0].length + 1; }
    console.log(msg, tw + " px wide, from x=" + x0);
    const out = [];
    const LOAD_N = 90;   // 1.5 s loop: the text fades in and out (cosine, 0 at the seam)
    for (let f = 0; f < LOAD_N; f++) {
      const d = new Uint8ClampedArray(W * H * 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; d[o] = G[0]; d[o + 1] = G[1]; d[o + 2] = G[2]; d[o + 3] = 255; }
      const lv = 0.5 - 0.5 * Math.cos(2 * Math.PI * f / LOAD_N);
      for (const [x, y] of pixels) { const o = (y * W + x) * 4; for (let k = 0; k < 3; k++) d[o + k] = Math.round(G[k] + (255 - G[k]) * lv); }
      out.push({ width: W, height: H, data: d });
    }
    return out;
  };
  const loadFrames = textFrames("LOADING LYRICS"), pullFrames = textFrames("PULLING LYRICS");
  // ly_off.anim (turning lyrics OFF): the burst played backwards (the outline implodes into a full screen of liquid),
  // then the liquid drains away downward with a wavy edge and the screen ends black; the app has already drawn the
  // normal screen underneath and deletes this element when the file is over.
  const offFrames = frames.slice(F).reverse();
  const DRAIN_N = 48;
  for (let f = 0; f < DRAIN_N; f++) {
    const d = new Uint8ClampedArray(W * H * 4), p = ease(f / (DRAIN_N - 1));
    for (let x = 0; x < W; x++) {
      const edge = p * (H + 3) - 1.5 + Math.sin(x * 0.55 + f * 0.35) * 0.9;   // rows above the edge are gone (liquid sinks from the top)
      for (let y = 0; y < H; y++) {
        const o = (y * W + x) * 4, on = y > edge;
        d[o] = on ? G[0] : 0; d[o + 1] = on ? G[1] : 0; d[o + 2] = on ? G[2] : 0; d[o + 3] = 255;
      }
    }
    offFrames.push({ width: W, height: H, data: d });
  }
  offFrames.push({ width: W, height: H, data: new Uint8ClampedArray(W * H * 4).map((v, i) => (i % 4 === 3 ? 255 : 0)) });
  // The burst ends on the outline at full level, but the glow loop (tools/glowgen.js) that takes over starts at its DIMMEST
  // (level 0.12): a visible flicker at the hand-over. So the burst gets 20 more frames (0.33 s) that ease the outline
  // down to exactly that first glow frame (rim = 0.12 of the green, rounded as glowgen does, inside black).
  const burstFrames = frames.slice(F).slice();
  const MIN_LEVEL = 0.12, FADE_N = 20;
  for (let f = 1; f <= FADE_N; f++) {
    const p = f / FADE_N, lv = 1 - (1 - MIN_LEVEL) * (0.5 - 0.5 * Math.cos(Math.PI * p));
    const d = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4, rim = isRim(x, y);
      d[o] = rim ? Math.round(G[0] * lv) : 0; d[o + 1] = rim ? Math.round(G[1] * lv) : 0; d[o + 2] = rim ? Math.round(G[2] * lv) : 0; d[o + 3] = 255;
    }
    burstFrames.push({ width: W, height: H, data: d });
  }
  for (const [name, fr] of [["ly_off.anim", offFrames], ["ly_fill.anim", frames.slice(0, F)], ["ly_load.anim", loadFrames], ["ly_pull.anim", pullFrames], ["ly_burst.anim", burstFrames]]) {
    const buf = Buffer.from(await (await Us(fr, { fps: FPS, colorMode: "rgb888" })).arrayBuffer());
    fs.writeFileSync(path.join(OUT, name), buf);
    console.log(name, fr.length + " frames", Math.round(fr.length * 1000 / FPS) + " ms", buf.length + " bytes");
  }
  fs.writeFileSync(path.join(OUT, "list.txt"), "ly_fill.anim ly_load.anim ly_pull.anim ly_burst.anim ly_off.anim");
})();
