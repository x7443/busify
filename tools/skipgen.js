// Renders the two skip-icon animations, played once by the bar itself when the wheel skips a track.
//   assets/skip_anim/skip_fwd.anim   the |> arrow moves right, vanishes at the right edge, re-enters from the left
//   assets/skip_anim/skip_back.anim  the mirrored <| arrow moves left, vanishes at the left edge, re-enters from the right
// 8 x 5 pixels, drawn at x=56, y=9 (the icon rests at x=58..62, rows 9..13). Opaque black background, so it also
// hides the static icon underneath while it plays. The arrow starts bright white and fades out while it leaves, then
// fades in from black and ends as the dim grey (#808080) resting icon. Frames are clipped at the window edges.
// Run: node tools/skipgen.js     (writes assets/skip_anim/, prints the duration the app waits before clearing it)
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const { Us } = require(path.join(ROOT, "visualizer-kit", "animgen", "port.js"));
const OUT = path.join(ROOT, "assets", "skip_anim");

const W = 8, H = 5, FPS = 60;
const ICON = ["#.#..", "#.##.", "#.###", "#.##.", "#.#.."];          // |>, 5 wide
const MIRROR = ICON.map((r) => r.split("").reverse().join(""));       // <|
const REST_X = 2;                                                      // the icon rests at columns 2..6 of the window (x=58..62)
const REST_LEVEL = 0.5;                                                // #808080
const STEP = 3;                                                        // frames per pixel of travel (50 ms per pixel at 60 fps)

// dx may be fractional: each lit pixel is split between the two columns it straddles (brightness blend), so the
// motion is smooth instead of jumping a whole pixel at a time.
function frame(shape, dx, level) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) d[i * 4 + 3] = 255;                   // opaque black
  const v = 255 * Math.max(0, Math.min(1, level));
  const base = Math.floor(dx), frac = dx - base;
  const put = (y, px, amount) => {
    if (px < 0 || px >= W || amount <= 0) return;                       // clipped at the window edge
    const o = (y * W + px) * 4, g = Math.min(255, Math.round(d[o] + v * amount));
    d[o] = d[o + 1] = d[o + 2] = g;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < 5; x++) {
      if (shape[y][x] !== "#") continue;
      put(y, x + base, 1 - frac);
      put(y, x + base + 1, frac);
    }
  }
  return { width: W, height: H, data: d };
}

// Timing, in frames at FPS: the arrow first TURNS WHITE in place (ramp, then hold), only then does it move; it comes
// back WHITE and then settles to the resting grey. Motion is 1/SUB pixel per frame (STEP = SUB frames per pixel).
// FADE_K: the fade is only over the first/last 1/FADE_K of the travel (a linear fade over the whole way is too dark to see
// for most of the slide, so the arrow seemed to pop in at the end); in between it is full white.
const FADE_K = 3;
// ENTER_HOLD: white for a full second after arriving (60 frames), then SETTLE: a slow fade to the resting grey (0.5 s).
const FLASH_IN = 5, HOLD = 8, GAP = 6, ENTER_HOLD = 60, SETTLE = 30, REST_HOLD = 3, SUB = STEP;

// dir +1: leaves right, enters from the left. dir -1: mirrored, leaves left, enters from the right.
function frames(dir) {
  const shape = dir > 0 ? ICON : MIRROR, fr = [];
  const exitEnd = dir > 0 ? W : -5, enterStart = dir > 0 ? -5 : W;
  const exitSteps = Math.abs(exitEnd - REST_X), enterSteps = Math.abs(REST_X - enterStart);
  // 1. turns white where it rests: dim grey up to full white, then held so the white is clearly seen
  for (let i = 1; i <= FLASH_IN; i++) fr.push(frame(shape, REST_X, REST_LEVEL + (1 - REST_LEVEL) * i / FLASH_IN));
  for (let k = 0; k < HOLD; k++) fr.push(frame(shape, REST_X, 1));
  // 2. leaving: white fading to nothing as it reaches the edge (position and fade change on every frame)
  for (let i = 1; i <= exitSteps * SUB; i++) fr.push(frame(shape, REST_X + dir * i / SUB, Math.min(1, FADE_K * (1 - i / (exitSteps * SUB)))));
  for (let k = 0; k < GAP; k++) fr.push(frame(shape, 0, 0));            // nothing on screen for a moment
  // 3. entering from the other side: fading in from black up to WHITE
  for (let i = 0; i <= enterSteps * SUB; i++) fr.push(frame(shape, enterStart + dir * i / SUB, Math.min(1, FADE_K * i / (enterSteps * SUB))));
  // 4. arrived: stays white a moment, then settles to the resting grey
  for (let k = 0; k < ENTER_HOLD; k++) fr.push(frame(shape, REST_X, 1));
  for (let i = 1; i <= SETTLE; i++) fr.push(frame(shape, REST_X, 1 - (1 - REST_LEVEL) * i / SETTLE));
  for (let k = 0; k < REST_HOLD; k++) fr.push(frame(ICON, REST_X, REST_LEVEL)); // rest: always the normal |> icon, as the static one
  return fr;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, dir] of [["skip_fwd.anim", 1], ["skip_back.anim", -1]]) {
    const fr = frames(dir);
    const buf = Buffer.from(await (await Us(fr, { fps: FPS, colorMode: "rgb888" })).arrayBuffer());
    fs.writeFileSync(path.join(OUT, name), buf);
    console.log(name, fr.length + " frames", Math.round(fr.length * 1000 / FPS) + " ms", buf.length + " bytes");
  }
  fs.writeFileSync(path.join(OUT, "list.txt"), "skip_fwd.anim\nskip_back.anim\n");
  console.log("out", OUT);
})();
