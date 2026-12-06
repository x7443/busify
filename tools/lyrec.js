// Records the real bar's screen (about 3 frames a second) while lyrics show, then reports for each lyric line whether its
// second row moved. node tools/lyrec.js <seconds> [address]   -> docs/lyrec-<time>.json and a summary on stdout
const fs = require("fs");
const BAR = process.argv[3] || "10.0.4.20", SEC = Number(process.argv[2] || 60);
const frames = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function reader() {
  const end = Date.now() + SEC * 1000;
  while (Date.now() < end) {
    try {
      const t = Date.now();
      const r = await fetch("http://" + BAR + "/api/screen?display=0", { signal: AbortSignal.timeout(8000) });
      const b = Buffer.from((await r.text()).trim(), "base64");
      if (b.length === 72 * 16 * 3) frames.push({ t, b });
    } catch (e) {}
  }
}
const lum = (b, x, y) => b[(y * 72 + x) * 3] + b[(y * 72 + x) * 3 + 1] + b[(y * 72 + x) * 3 + 2];
const rowsSig = (b, y0, y1) => { let s = ""; for (let y = y0; y <= y1; y++) for (let x = 1; x < 71; x++) s += lum(b, x, y) > 150 ? "#" : "."; return s; };
const leftmost = (b, y0, y1) => { for (let x = 1; x < 71; x++) for (let y = y0; y <= y1; y++) if (lum(b, x, y) > 150) return x; return -1; };
const rightmost = (b, y0, y1) => { for (let x = 70; x > 0; x--) for (let y = y0; y <= y1; y++) if (lum(b, x, y) > 150) return x; return -1; };
(async () => {
  await Promise.all([reader(), sleep(150).then(reader)]);
  frames.sort((a, c) => a.t - c.t);
  // group by identical first-row content; report line 2 (rows 9..13) left/right edge over time within each group
  let cur = null; const groups = [];
  for (const f of frames) {
    const k = rowsSig(f.b, 2, 6);
    if (!cur || cur.k !== k) { cur = { k, t0: f.t, n: 0, l2: [] }; groups.push(cur); }
    cur.n++; cur.l2.push([f.t - cur.t0, leftmost(f.b, 9, 13), rightmost(f.b, 9, 13)]);
  }
  for (const g of groups) {
    if (g.n < 2) continue;
    const lefts = g.l2.map((x) => x[1]), moved = new Set(lefts).size > 1 || new Set(g.l2.map((x) => x[2])).size > 1;
    const wide = g.l2.some((x) => x[2] - x[1] > 60);
    console.log(new Date(g.t0).toISOString().slice(11, 23), g.n + " frames", "line2 left/right: " + g.l2.map((x) => x[1] + ".." + x[2]).filter((v, i, a) => i === 0 || v !== a[i - 1]).slice(0, 8).join(" "), moved ? "MOVES" : (wide ? "STATIC but wide" : "static"));
  }
  fs.writeFileSync(__dirname + "/../docs/lyrec-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json", JSON.stringify(frames.map((f) => ({ t: f.t, b: f.b.toString("base64") }))));
  console.log("frames", frames.length);
})();
