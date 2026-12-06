// Renders the lyrics-mode glow: a green outline around the whole 72x16 display that fades in and out once per beat.
// One looping file per tempo, same ladder as the equalizer (assets/eq_ladder/ladder.json: N frames = 16 beats, same
// frame timing as tools/eqgen.js), named gl_<label>.anim. Opaque black inside (the lyric text is drawn above it).
// Corners: the four corner pixels stay black (rounded).
// Run: node tools/glowgen.js        (writes assets/glow_ladder/, uploaded by tools/upload-assets.sh after every install)
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const { Us } = require(path.join(ROOT, "visualizer-kit", "animgen", "port.js"));
const OUT = path.join(ROOT, "assets", "glow_ladder");
const W = 72, H = 16, G = [29, 185, 84], MIN = 0.12;   // level swings from MIN to 1 of the green, once per beat
const ladder = JSON.parse(fs.readFileSync(path.join(ROOT, "assets", "eq_ladder", "ladder.json"), "utf8")).filter((x) => x.label <= 1302);

// The note (same bitmap as NOTE_ROWS in main.js, 10x9 white at x=31, y=3). In the gn_ files it is part of the frame and
// pulses together with the outline (same level, same moment; was opposite in 0.3.88).
const NOTE = ["..########", "..########", "..#......#", "..#......#", "..#......#", "..#......#", "###....###", "###....###", ".#......#."], NX = 31, NY = 3;
function frame(level, note) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) d[i * 4 + 3] = 255;
  if (note !== undefined) for (let r = 0; r < NOTE.length; r++) for (let c = 0; c < NOTE[r].length; c++) {
    if (NOTE[r][c] !== "#") continue;
    const o = ((NY + r) * W + NX + c) * 4, v = Math.round(255 * note);
    d[o] = v; d[o + 1] = v; d[o + 2] = v;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (x !== 0 && y !== 0 && x !== W - 1 && y !== H - 1) continue;
    if ((x === 0 || x === W - 1) && (y === 0 || y === H - 1)) continue;   // the four corner pixels are left out: slightly rounded corners
    const o = (y * W + x) * 4;
    d[o] = Math.round(G[0] * level); d[o + 1] = Math.round(G[1] * level); d[o + 2] = Math.round(G[2] * level);
  }
  return { width: W, height: H, data: d };
}
(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const names = []; let tot = 0, big = 0;
  for (const x of ladder) for (const pre of ["gl", "gn"]) {
    const fr = [];
    for (let j = 0; j < x.N; j++) {
      const s = 0.5 - 0.5 * Math.cos(2 * Math.PI * (j * 16 / x.N));   // 0..1 swing of the outline
      fr.push(frame(MIN + (1 - MIN) * s, pre === "gn" ? MIN + (1 - MIN) * s : undefined));
    }
    const buf = Buffer.from(await (await Us(fr, { fps: 80, colorMode: "rgb888" })).arrayBuffer());
    fs.writeFileSync(path.join(OUT, `${pre}_${x.label}.anim`), buf);
    names.push(`${pre}_${x.label}.anim`); tot += buf.length; big = Math.max(big, buf.length);
  }
  fs.writeFileSync(path.join(OUT, "list.txt"), names.join("\n") + "\n");
  console.log(`files=${names.length} total=${(tot / 1e6).toFixed(2)} MB biggest=${big} bytes`);
})();
