// Stress and latency test for Busify on the BUSY Bar Emulator. EMULATOR ONLY (refuses any other address).
//   node tools/stress.js            scripted scenarios, then a random soak (SOAK_S seconds, default 90)
//   node tools/stress.js scripted   only the scripted scenarios
//   node tools/stress.js soak       only the random soak
// For each scenario it prints what should happen, what happened, and how long it took, measured two ways:
//   screen = the harness reads /api/screen every few ms and notes when the display really changed (outside view)
//   app    = the app's own "t <action> <what> <ms> ms" log lines (inside view, counted from the app getting the input)
// Writes the full report to docs/stress-<time>.md. It sends real button presses, so Spotify really skips, pauses and so on.
const fs = require("fs");
const path = require("path");
const { spawn, execFile } = require("child_process");

const BAR = process.env.BAR || "127.0.0.1:8640";
// Emulator by default. The REAL bar (USB 10.0.4.20) only with REAL_BAR_OK=1, which is set only when the owner said so in that turn.
const REAL = BAR === "10.0.4.20" && process.env.REAL_BAR_OK === "1";
if (!REAL && !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(BAR)) { console.error("stress.js talks to the emulator only (BAR=" + BAR + "); the real bar needs BAR=10.0.4.20 REAL_BAR_OK=1"); process.exit(2); }
const B = "http://" + BAR;
const EMU = process.env.LOCALAPPDATA + "\\busy-emulator\\bin\\busy-emulator.exe";
const ID = "app.dacreator.busify";
const MODE = process.argv[2] || "all";
const SOAK_S = Number(process.env.SOAK_S || 90);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const rows = [];   // report lines

async function api(p, opt) { return fetch(B + p, Object.assign({ signal: AbortSignal.timeout(25000) }, opt || {})); }

// ---- screen sampler -------------------------------------------------------------------------------------------
function decode(b64) { return Buffer.from(b64.trim(), "base64"); }
function lum(buf, x, y) { const i = (y * 72 + x) * 3; return buf[i] + buf[i + 1] + buf[i + 2]; }
function region(buf, x0, x1, y0, y1) { const o = []; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) o.push((lum(buf, x, y) >> 3).toString(36)); return o.join(""); }
function lit(buf, x0, x1, y0, y1) { let n = 0; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (lum(buf, x, y) > 60) n++; return n; }
function signature(buf) {
  return {
    eq: lit(buf, 64, 71, 7, 15),
    icon: region(buf, 56, 63, 9, 13),
    title: region(buf, 1, 61, 0, 8),
    artist: region(buf, 0, 55, 9, 14),
    all: lit(buf, 0, 71, 0, 15),
    prog: lit(buf, 0, 61, 15, 15),
    outline: lit(buf, 0, 71, 0, 0) + lit(buf, 0, 71, 15, 15),
  };
}
let samples = [], sampling = false, lastBuf = null;
async function sampler() {
  sampling = true;
  if (REAL && process.env.FAST_SAMPLE) { sampleLoop(); await sleep(140); }   // 0.3.129: off by default, two readers flooded the bar's web server (it stopped answering HTTP and needed a restart)   // the real bar answers one read in about 300 ms: two readers 140 ms apart double the frame rate (owner: pull as many frames as possible)
  await sampleLoop();
}
async function sampleLoop() {
  while (sampling) {
    try {
      const t = now();
      const r = await api("/api/screen?display=0");
      const buf = decode(await r.text());
      if (buf.length === 72 * 16 * 3) { lastBuf = buf; samples.push({ t, sig: signature(buf) }); if (samples.length > 1 && samples[samples.length - 2].t > t) samples.sort((x, y) => x.t - y.t); }
    } catch (e) { /* skip */ }
    await sleep(REAL ? Number(process.env.SAMPLE_GAP_MS || 300) : 4);   // back to back; the real bar paces itself by its answer time
  }
}
// first time after t0 that field `f` differs from its value at t0 (or satisfies pred), else null
function firstChange(f, t0, pred) {
  const before = [...samples].reverse().find((s) => s.t <= t0);
  const base = before ? before.sig[f] : null;
  for (const s of samples) {
    if (s.t < t0) continue;
    if (pred ? pred(s.sig, base) : s.sig[f] !== base) return s.t - t0;
  }
  return null;
}

// ---- log reader -----------------------------------------------------------------------------------------------
let seen = new Set();
async function logLines() {
  let txt = "";
  for (let k = 0; k < 5; k++) {   // a busy real bar answers a log read late or not at all: try again instead of ending the whole run
    try {
      await api("/api/log_dump", { method: "POST" });
      txt = await (await api("/api/storage/read?path=/ext/log.txt")).text();
      break;
    } catch (e) { if (k === 4) throw e; await sleep(6000); }
  }
  const out = [];
  for (const ln of txt.split(String.fromCharCode(10))) {
    if (REAL) {   // "70601174 <esc>[0;34m[D][app.dacreator.busify] <esc>[0mbusify: text"
      const m = /^(\d+) \S*?\[([DEWI])\]\[app\.dacreator\.busify\] \S*?busify: (.*)$/.exec(ln.split(String.fromCharCode(13)).join(""));
      if (!m) continue;
      out.push({ t: Number(m[1]), kind: m[2] === "E" ? "error" : m[2] === "W" ? "warn" : "log", text: m[3], raw: "app.dacreator.busify log: busify: " + m[3] });
      continue;
    }
    const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) \[(\w+)\] (.*)$/.exec(ln);
    if (!m) continue;
    out.push({ t: Date.parse(m[1]), kind: m[2], text: m[3].replace(/^.*busify: /, ""), raw: m[3] });
  }
  return out;
}
// A position in the log to read "everything since": the emulator counts by time, the real bar (uptime clock) by line.
async function mark() { if (!REAL) return now() - 50; const a = await logLines(); return a.length ? a[a.length - 1].t : 0; }   // the real bar keeps a rolling log: mark by its uptime clock, not by line number
async function newLogs(m) {
  const all = await logLines();
  if (REAL) return all.filter((l) => l.t > m);
  return all.filter((l) => l.t >= m && /app\.dacreator\.busify/.test(l.raw));
}

// ---- actions --------------------------------------------------------------------------------------------------
async function tap(key) { const t = now(); await api("/api/input?key=" + key, { method: "POST" }); return t; }
function holdStart(ms) {
  const t = now();
  if (REAL) { (async () => { for (let i = 0; i < 4; i++) { await tap("start"); await sleep(700); } })(); return t; }   // real bar: HTTP cannot hold; 4 short taps = remote control mode's lyrics toggle (they also toggle play/pause 4x)
  spawn(EMU, ["press", "start", "--hold", String(ms)], { stdio: "ignore" });
  return t;
}
async function relaunch() { await api("/api/apps/launch?app_id=" + ID, { method: "POST" }); await sleep(2500); }
async function state() {
  const l = (await logLines()).filter((x) => /poll (playing|paused)/.test(x.text));
  const last = l[l.length - 1];
  return last ? (/playing/.test(last.text) ? "playing" : "paused") : "unknown";
}

// ---- heap: the emulator reports "heap peak N of 128 KiB" only when the app exits, so each scenario runs in a fresh app run ----
const heaps = [];   // [label, peak KiB]
let heapLabel = null;
function cli(args) { return new Promise((res) => execFile(EMU, args, { timeout: 15000 }, (e, out) => res(out || ""))); }
async function freshRun(nextLabel) {
  await api("/api/apps/quit", { method: "POST" });
  await sleep(1200);
  if (REAL) { await api("/api/apps/launch?app_id=" + ID, { method: "POST" }); await sleep(6000); heapLabel = nextLabel; return; }   // no heap reading from the real bar's API
  try {
    const j = JSON.parse(await cli(["logs", "--json", "--kind", "lifecycle", "--lines", "6"]));
    const ex = (j.lines || []).filter((l) => /heap peak/.test(l.text));
    const last = ex[ex.length - 1];
    const m = last && /heap peak ([\d.]+) of/.exec(last.text);
    if (heapLabel && m) { heaps.push([heapLabel, Number(m[1])]); console.log("heap peak of '" + heapLabel + "': " + m[1] + " KiB of 128"); }
  } catch (e) { /* no reading */ }
  await api("/api/apps/launch?app_id=" + ID, { method: "POST" });
  await sleep(4500);
  heapLabel = nextLabel;
}

// ---- reporting ------------------------------------------------------------------------------------------------
function say(s) { console.log(s); rows.push(s); }
function ms(v) { return v === null || v === undefined ? "never" : v + " ms"; }
function appMarks(logs, name) {
  const o = {};
  for (const l of logs) { const m = new RegExp("^t " + name + " (\\w+) (\\d+) ms").exec(l.text); if (m && o[m[1]] === undefined) o[m[1]] = Number(m[2]); }
  return o;
}
function count(logs, re) { return logs.filter((l) => re.test(l.text)).length; }
function errs(logs) { return logs.filter((l) => l.kind === "error" || l.kind === "warn").map((l) => l.text); }

async function scenario(title, expected, fn) {
  say("\n### " + title);
  say("should: " + expected);
  await freshRun(title);
  const t0 = now(); const m0 = await mark();
  let res;
  try { res = await fn(); } catch (e) { say("HARNESS ERROR: " + e.message); res = {}; }
  await sleep(res && res.wait ? res.wait : 1800);
  const logs = await newLogs(m0);
  if (res && res.report) res.report(logs);
  const e = errs(logs);
  if (e.length) say("errors/warnings: " + e.join(" | "));
  // NO-LYRICS WATCH (owner 2026-12-04): "no lyrics available" on a song that has lyrics means the wrong song or an error
  const nol = logs.filter((l) => /lyrics none for|lyrics lookup failed|lyrics lookup gave up|lyrics HTTP 404|skip guess: (next|previous) /.test(l.text || l)).map((l) => (l.text || l).replace(/^\d+ /, "").slice(0, 150));
  if (nol.some((x) => /none for|failed|gave up|404/.test(x))) say("NO-LYRICS WATCH: " + nol.join(" || "));
  return logs;
}

async function scripted() {
  await freshRun("start-up and idle");
  await sleep(10000);
  const st0 = await state();
  say("start state: " + st0);

  await scenario("Start press: pause/play toggle", "the screen flips to " + (st0 === "playing" ? "paused" : "playing") + " at once (equalizer " + (st0 === "playing" ? "disappears" : "appears") + "), Spotify command answered, a poll confirms", async () => {
    const t = await tap("start");
    return { wait: 2500, report: (logs) => {
      const a = appMarks(logs, "start");
      say("did: screen first changed after " + ms(firstChange("title", t)) + " (title), eq region " + ms(firstChange("eq", t, (s, b) => (b > 0 ? s.eq === 0 : s.eq > 0))) + "; app marks: " + JSON.stringify(a));
    } };
  });
  await tap("start"); await sleep(2500);   // back to the start state

  await scenario("OK press: wheel mode skip <-> volume", "the mode icon changes at once (|> becomes the speaker)", async () => {
    const t = await tap("ok");
    return { report: (logs) => say("did: icon changed after " + ms(firstChange("icon", t)) + "; app marks: " + JSON.stringify(appMarks(logs, "mode"))) };
  });
  await sleep(300);
  await scenario("Volume mode: one wheel click", "the meter changes at once; one PUT volume follows; Spotify may refuse (403) on a device without remote volume", async () => {
    const t = await (async () => { const t = now(); await api("/api/input?key=up", { method: "POST" }); await sleep(900); await api("/api/input?key=down", { method: "POST" }); return t; })();
    return { wait: 2500, report: (logs) => say("did: icon/meter changed after " + ms(firstChange("icon", t)) + "; app marks: " + JSON.stringify(appMarks(logs, "vol")) + "; volume lines: " + logs.filter((l) => /volume/.test(l.text)).map((l) => l.text).join(" / ")) };
  });
  await tap("ok"); await sleep(1500);   // back to skip mode

  await scenario("Wheel +1 in skip mode", "the skip animation starts at once, one 'skip next', the next song's title shows within about 1.5 s", async () => {
    const t = now(); await api("/api/input?key=up", { method: "POST" });
    return { wait: 4000, report: (logs) => say("did: icon (animation) changed after " + ms(firstChange("icon", t)) + ", title changed after " + ms(firstChange("title", t, (s, b) => s.title !== b && s.all > 40)) + "; skips sent: " + count(logs, /skip next HTTP/) + "; app marks: " + JSON.stringify(appMarks(logs, "wheel"))) };
  });

  await scenario("Wheel burst: 6 clicks in 250 ms", "ONE skip only (a whole scroll counts as one), the animation once", async () => {
    const t = now();
    for (let i = 0; i < 6; i++) { await api("/api/input?key=up", { method: "POST" }); await sleep(40); }
    return { wait: 4500, report: (logs) => say("did: skips sent next=" + count(logs, /skip next HTTP/) + " previous=" + count(logs, /skip previous HTTP/) + "; wheel lines " + count(logs, /^wheel/) + "; first visible change " + ms(firstChange("icon", t)) + "; app marks: " + JSON.stringify(appMarks(logs, "wheel"))) };
  });

  await scenario("Wheel +1 then -1 within 150 ms", "ONE skip next, the quick turn back is ignored", async () => {
    await api("/api/input?key=up", { method: "POST" }); await sleep(150); await api("/api/input?key=down", { method: "POST" });
    return { wait: 4000, report: (logs) => say("did: next=" + count(logs, /skip next HTTP/) + " previous=" + count(logs, /skip previous HTTP/)) };
  });

  const st1 = await state();
  await scenario("Start spam: 6 presses 100 ms apart", "an even count ends where it began (" + st1 + "); the screen follows every press at once; only the end state matters", async () => {
    const t = now();
    for (let i = 0; i < 6; i++) { await tap("start"); await sleep(100); }
    return { wait: 6000, report: async (logs) => {
      say("did: play/pause commands sent: " + count(logs, /^(play|pause) HTTP/) + " (" + logs.filter((l) => /^(play|pause) HTTP/.test(l.text)).map((l) => l.text).join(", ") + "); end poll: " + logs.filter((l) => /poll (playing|paused)/.test(l.text)).slice(-1).map((l) => l.text.slice(0, 20)) + "; app marks: " + JSON.stringify(appMarks(logs, "start")));
    } };
  });

  await scenario("Hold Start: lyrics ON", "chime plays, the liquid fill starts within about 1 s, lyrics layout appears after the fill and lookup", async () => {
    const t = holdStart(900);
    await sleep(14000);
    return { wait: 500, report: (logs) => say("did: first screen change " + ms(firstChange("all", t)) + " after the command start (includes about 0.4 s for the command line to start); app marks: " + JSON.stringify(appMarks(logs, "lyrics"))) };
  });
  await scenario("Hold Start: lyrics OFF", "chime, the normal screen is back at once", async () => {
    const t = holdStart(900);
    await sleep(3500);
    return { wait: 500, report: (logs) => say("did: app marks: " + JSON.stringify(appMarks(logs, "lyrics")) + "; outline back to normal? lit px " + (lastBuf ? lit(lastBuf, 0, 71, 0, 15) : "?")) };
  });
}

// One lyrics toggle that is CONFIRMED by the app's log (the CLI hold is flaky when two overlap): retries once.
async function lyToggle() {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = (await logLines()).filter((l) => /busify: lyrics (on|off)$/.test(l.raw)).length;
    holdStart(700);
    for (let i = 0; i < 12; i++) {
      await sleep(250);
      const n = (await logLines()).filter((l) => /busify: lyrics (on|off)$/.test(l.raw)).length;
      if (n > before) return true;
    }
  }
  say("HARNESS: lyrics toggle never reached the app");
  return false;
}
async function lyricsStress() {
  const hold = () => holdStart(700);
  const up = () => api("/api/input?key=up", { method: "POST" });
  const clean = (logs) => {
    const bad = logs.filter((l) => /HTTP 4\d\d|non-existent|intro clear HTTP/.test(l.text));
    const intro = logs.filter((l) => /^intro: /.test(l.text)).map((l) => l.text.slice(7)).join(" > ");
    say("intro sequence: " + (intro || "none") + "; HTTP 4xx lines: " + bad.length + (bad.length ? " (" + [...new Set(bad.map((l) => l.text))].slice(0, 4).join(" | ") + ")" : ""));
    const f = lastBuf ? signature(lastBuf) : null;
    say("screen after: lit px " + (f ? f.all : "?") + (f && f.all > 1000 ? "  STUCK FULL" : "  ok"));
  };
  await scenario("Lyrics: ON then OFF 1 s later (during the fill)", "fill starts, then is removed; normal screen back; no stray layer", async () => {
    await lyToggle(); await sleep(900); await lyToggle(); return { wait: 6000, report: clean };
  });
  await scenario("Lyrics: 5 quick toggles, 1.3 s apart", "ends ON (odd count); every draw cleared by the next; at the end exactly one intro runs", async () => {
    for (let i = 0; i < 5; i++) { hold(); await sleep(1300); }
    return { wait: 12000, report: clean };
  });
  await scenario("Lyrics ON, then OFF during the burst (about 6 s in)", "burst removed at once, normal screen", async () => {
    await lyToggle(); await sleep(6000); await lyToggle(); return { wait: 5000, report: clean };
  });
  await scenario("Lyrics ON, wheel skip x3 spaced 2.5 s during the animation", "each song change restarts the intro after 3 s; no layer left over", async () => {
    await lyToggle(); await sleep(1000);
    for (let i = 0; i < 3; i++) { await up(); await sleep(2500); }
    return { wait: 22000, report: clean };
  });
  await scenario("Lyrics ON, pause and resume while lyrics show", "lyrics stay, outline stops when paused and returns on play", async () => {
    await sleep(500); await tap("start"); await sleep(2500); await tap("start"); return { wait: 5000, report: clean };
  });
  await scenario("Lyrics OFF then ON immediately, 4 times fast (400 ms)", "ends OFF; no stuck fill", async () => {
    for (let i = 0; i < 4; i++) { hold(); await sleep(900); }
    return { wait: 8000, report: clean };
  });
  await scenario("Lyrics ON + wheel burst + volume mode + Start spam mix", "app survives, one intro, lyrics eventually shown or cleanly removed", async () => {
    await lyToggle(); await sleep(800);
    for (let i = 0; i < 8; i++) { await up(); await tap(i % 2 ? "start" : "ok"); await sleep(150); }
    return { wait: 25000, report: clean };
  });
  // leave lyrics off
  const l = (await logLines()).filter((x) => /lyrics (on|off)$/.test(x.text));
  if (l.length && /on$/.test(l[l.length - 1].text)) { await lyToggle(); await sleep(3000); }
}

// Song switching in every phase of the lyrics feature (owner: "that seems to mess things up").
async function switchStress() {
  const up = () => api("/api/input?key=up", { method: "POST" });
  const down = () => api("/api/input?key=down", { method: "POST" });
  const phases = [["right at the start of the fill", 300], ["mid fill", 1800], ["fill end / loading text", 4200], ["during the burst", 5800], ["lyrics just showing", 8500], ["lyrics showing, 15 s in (tail swaps, prefetch window)", 15000], ["lyrics showing, 28 s in (prefetch done)", 28000]];
  for (const [name, delay] of phases) {
    await scenario("Song switching, lyrics ON, " + name, "each skip restarts the intro after 3 s, old layers cleared, lyrics for the NEW song end up on screen, nothing stuck", async () => {
      await lyToggle();
      await sleep(delay);
      for (let i = 0; i < 4; i++) { await (i % 3 === 2 ? down() : up()); await sleep(650); }   // 4 separate scrolls (gap over 400 ms)
      await sleep(REAL ? 60000 : 16000);   // longest chain: skip restart 3 s + fill 4 s + lookup + burst 1.8 s
      return { wait: 500, report: (logs) => {
        const intro = logs.filter((l) => /^intro: /.test(l.text)).map((l) => l.text.slice(7)).join(" > ");
        const lyr = logs.filter((l) => /^lyrics (read|\d+ lines|none|from the prefetch)|prefetch/.test(l.text)).map((l) => l.text.slice(0, 60));
        const bad = logs.filter((l) => /HTTP 4\d\d|non-existent/.test(l.text) && !/403/.test(l.text));
        const f = lastBuf ? signature(lastBuf) : null;
        say("skips " + count(logs, /skip (next|previous) HTTP/) + "; intro: " + intro);
        say("lyrics lines: " + lyr.join(" | "));
        say("HTTP 4xx (not 403): " + bad.length + (bad.length ? " " + [...new Set(bad.map((l) => l.text))].join(" | ") : "") + "; screen lit px " + (f ? f.all : "?") + (f && f.all > 1000 ? " STUCK FULL" : "") + ", outline px " + (f ? f.outline : "?") + " (about 140 = lyrics outline showing)");
      } };
    });
  }
  await scenario("Song switching: 12 scrolls 500 ms apart through the whole lyrics start", "no crash, no stuck layer, ends with the last song's intro", async () => {
    await lyToggle(); await sleep(500);
    for (let i = 0; i < 12; i++) { await up(); await sleep(500); }
    await sleep(18000);
    return { wait: 500, report: (logs) => say("intro: " + logs.filter((l) => /^intro: /.test(l.text)).map((l) => l.text.slice(7)).join(" > ") + "; screen lit px " + (lastBuf ? signature(lastBuf).all : "?")) };
  });
  const l = (await logLines()).filter((x) => /lyrics (on|off)$/.test(x.text));
  if (l.length && /on$/.test(l[l.length - 1].text)) { await lyToggle(); await sleep(3000); }
}

// Human-like sessions: behaviours with human timing (gaps of 100 ms to 2 s, jittered), regrets and reverts, plus a few
// unlikely super-fast bursts. Each behaviour is logged with its start time so a problem can be matched to it.
async function humanStress() {
  await freshRun("human sessions");
  const R = (a, b) => a + Math.random() * (b - a);
  const gap = (a, b) => sleep(R(a, b));
  const wheel = (d) => api("/api/input?key=" + (d > 0 ? "up" : "down"), { method: "POST" });
  const press = (k) => api("/api/input?key=" + k, { method: "POST" });
  const lyOnce = () => { holdStart(700); };
  const log = [];
  const B = {
    "mash start, then revert": async () => { const n = 3 + Math.floor(R(0, 5)); for (let i = 0; i < n; i++) { await press("start"); await gap(120, 450); } if (n % 2) { await gap(300, 900); await press("start"); } },
    "impatient: press, wait, press again because nothing seemed to happen": async () => { await press("start"); await gap(600, 1400); await press("start"); await gap(500, 1200); await press("start"); },
    "scroll through songs, then regret and go back": async () => { const n = 2 + Math.floor(R(0, 4)); for (let i = 0; i < n; i++) { await wheel(1); await gap(500, 1500); } await gap(800, 2000); for (let i = 0; i < n; i++) { await wheel(-1); await gap(500, 1500); } },
    "fast wheel flurry (several clicks) then immediate reverse": async () => { for (let i = 0; i < 4; i++) { await wheel(1); await gap(40, 120); } await gap(200, 600); for (let i = 0; i < 3; i++) { await wheel(-1); await gap(40, 120); } },
    "volume session: switch mode, turn up, turn down, switch back": async () => { await press("ok"); await gap(300, 900); const n = 3 + Math.floor(R(0, 6)); for (let i = 0; i < n; i++) { await wheel(1); await gap(60, 300); } await gap(400, 1200); for (let i = 0; i < n; i++) { await wheel(-1); await gap(60, 300); } await gap(300, 1500); await press("ok"); },
    "mode flip-flop (OK mashed) while turning the wheel": async () => { for (let i = 0; i < 5; i++) { await press("ok"); await gap(100, 400); await wheel(i % 2 ? -1 : 1); await gap(100, 500); } },
    "lyrics on, watch a bit, off again": async () => { lyOnce(); await gap(4000, 14000); lyOnce(); },
    "lyrics on, change song while it loads, then off": async () => { lyOnce(); await gap(1500, 6000); await wheel(1); await gap(3000, 9000); lyOnce(); },
    "lyrics toggled twice in a row (accidental double hold)": async () => { lyOnce(); await gap(1400, 2200); lyOnce(); await gap(1400, 2200); },
    "pause, wander off, come back and resume": async () => { await press("start"); await gap(3000, 8000); await press("start"); },
    "pause during lyrics, skip song while paused, resume": async () => { await press("start"); await gap(800, 2000); await wheel(1); await gap(1500, 3000); await press("start"); },
    "ULTRA FAST: 12 mixed inputs within 400 ms": async () => { const ks = ["up", "down", "start", "ok"]; for (let i = 0; i < 12; i++) { await press(ks[Math.floor(R(0, 4))]); await sleep(R(0, 35)); } },
    "ULTRA FAST: wheel 20 clicks in 800 ms": async () => { for (let i = 0; i < 20; i++) { await wheel(i % 7 === 6 ? -1 : 1); await sleep(R(10, 60)); } },
    "back button tap (app exits), relaunch": async () => { await press("back"); await gap(1200, 2500); await relaunch(); },
  };
  const names = Object.keys(B), weights = names.map((n) => (/ULTRA/.test(n) ? 0.6 : /back/.test(n) ? 0.25 : /lyrics/.test(n) ? 1.6 : 1));
  const wt = weights.reduce((a, b) => a + b, 0);
  const t0 = now(); const m0 = await mark();
  let n = 0;
  while (now() - t0 < SOAK_S * 1000) {
    let r = Math.random() * wt, i = 0;
    for (; i < names.length; i++) { r -= weights[i]; if (r < 0) break; }
    const nm = names[Math.min(i, names.length - 1)];
    log.push([now() - t0, nm]); n++;
    await B[nm]();
    await gap(500, 4000);   // a human looks at the screen
  }
  say("\n### Human sessions, " + SOAK_S + " s, " + n + " behaviours");
  say("should: nothing crashes, nothing stays stuck, the app recovers to a normal screen after a quiet spell");
  const counts = {};
  for (const [, nm] of log) counts[nm] = (counts[nm] || 0) + 1;
  for (const nm of names) say("  " + String(counts[nm] || 0).padStart(3) + " x " + nm);
  await sleep(1000);
  // end of session: lyrics off, skip mode, then a quiet look
  const ly = (await logLines()).filter((x) => /busify: lyrics (on|off)$/.test(x.raw));
  if (ly.length && /on$/.test(ly[ly.length - 1].text)) { await lyToggle(); }
  say("quiet spell 25 s ...");
  await sleep(25000);
  const logs = await newLogs(m0);
  const bad = errs(logs).filter((e) => !/HTTP 403/.test(e));
  say("errors/warnings other than the known 403s: " + (bad.length ? [...new Set(bad)].join(" | ") : "none") + "; 403s: " + errs(logs).filter((e) => /403/.test(e)).length);
  say("app exits/launches seen: " + logs.filter((l) => /exited|Launch app/.test(l.raw)).length);
  const intro = logs.filter((l) => /^intro: /.test(l.text)).map((l) => l.text.slice(7));
  say("intro requests: " + intro.length + "; last five: " + intro.slice(-5).join(" > "));
  const bad4 = logs.filter((l) => /HTTP 4\d\d|non-existent/.test(l.text) && !/403/.test(l.text));
  say("HTTP 4xx (not 403): " + bad4.length + (bad4.length ? " " + [...new Set(bad4.map((l) => l.text))].join(" | ") : ""));
  const marks = {};
  for (const l of logs) { const m = /^t (\w+) (\w+) (\d+) ms/.exec(l.text); if (m) (marks[m[1] + "." + m[2]] = marks[m[1] + "." + m[2]] || []).push(Number(m[3])); }
  for (const k of Object.keys(marks).sort()) { const a = marks[k].sort((x, y) => x - y); say("  latency " + k + ": n=" + a.length + " median " + a[Math.floor(a.length / 2)] + " ms, p90 " + a[Math.floor(a.length * 0.9)] + " ms, max " + a[a.length - 1] + " ms"); }
  const f = lastBuf ? signature(lastBuf) : null;
  say("final screen: lit px " + (f ? f.all : "?") + " of 1152, outline " + (f ? f.outline : "?") + ", equalizer " + (f ? f.eq : "?") + (f && f.all > 1000 ? "  STUCK FULL" : "  ok"));
}

// Lyric sync: song after song, how late does each of the first lyric lines land (the app logs "lyric line N late X ms")?
async function syncStress() {
  await freshRun("lyric sync");
  const m0 = await mark();
  await lyToggle();
  const songs = Number(process.env.SYNC_SONGS || 4);
  say("\n### Lyric sync over " + songs + " songs (late = how long after its own start a lyric line landed on screen; the first line after the intro is meaningless, it is simply the current one)");
  for (let k = 0; k < songs; k++) {
    await sleep(Number(process.env.SYNC_WAIT_S || 55) * 1000);
    if (k < songs - 1) { await api("/api/input?key=up", { method: "POST" }); await sleep(1500); }
  }
  const logs = await newLogs(m0);
  let song = 0, cur = [];
  const all = [];
  for (const l of logs) {
    if (/^lyrics \d+ lines for|^lyrics from the prefetch/.test(l.text)) { if (cur.length) all.push(cur); cur = []; song++; }
    const m = /^lyric line (\d+) late (-?\d+) ms \(draw took (\d+) ms, lead (\d+)/.exec(l.text);
    if (m) cur.push([Number(m[1]), Number(m[2]), Number(m[3])]);
  }
  if (cur.length) all.push(cur);
  all.forEach((c, i) => say("  song " + (i + 1) + ": " + c.map((x) => "L" + x[0] + "=" + x[1]).join(" ") + "   (ms late)"));
  const polls = logs.filter((l) => /^poll (playing|paused) (\d+)ms/.test(l.text)).map((l) => Number(/(\d+)ms/.exec(l.text)[1]));
  const slow = logs.filter((l) => /slow, kept our position/.test(l.text)).length;
  say("polls: " + polls.length + ", median " + polls.sort((a, b) => a - b)[Math.floor(polls.length / 2)] + " ms, max " + polls[polls.length - 1] + " ms; slow polls that kept our own position: " + slow);
  say("errors: " + (errs(logs).length ? [...new Set(errs(logs))].join(" | ") : "none"));
  const ly = (await logLines()).filter((x) => /busify: lyrics (on|off)$/.test(x.raw));
  if (ly.length && /on$/.test(ly[ly.length - 1].text)) await lyToggle();
}

async function soak() {
  say("\n### Random soak, " + SOAK_S + " s");
  await freshRun("random soak");
  say("should: no stuck screen, no crash, no stray errors; after the last press and a quiet spell the screen shows the real state");
  const t0 = now(); const m0 = await mark();
  const kinds = [["start", 3], ["wheel", 4], ["ok", 2], ["burst", 1], ["hold", 1.5], ["back", 0.15], ["flip", 1]];
  const total = kinds.reduce((a, k) => a + k[1], 0);
  const used = {};
  const pick = () => { let r = Math.random() * total; for (const k of kinds) { r -= k[1]; if (r < 0) return k[0]; } return "start"; };
  let backs = 0;
  while (now() - t0 < SOAK_S * 1000) {
    const k = pick();
    used[k] = (used[k] || 0) + 1;
    if (k === "start") await tap("start");
    else if (k === "wheel") await api("/api/input?key=" + (Math.random() < 0.7 ? "up" : "down"), { method: "POST" });
    else if (k === "ok") await tap("ok");
    else if (k === "burst") { for (let i = 0; i < 5; i++) { await api("/api/input?key=up", { method: "POST" }); await sleep(30); } }
    else if (k === "flip") { await api("/api/input?key=up", { method: "POST" }); await sleep(100); await api("/api/input?key=down", { method: "POST" }); }
    else if (k === "hold") holdStart(900);
    else if (k === "back") { await tap("back"); backs++; await sleep(1500); await relaunch(); }
    await sleep(30 + Math.floor(Math.random() * 1500));
  }
  say("actions sent: " + JSON.stringify(used));
  // settle: make sure the wheel mode is skip and lyrics are off, then watch the quiet screen
  say("quiet spell 20 s ...");
  await sleep(20000);
  const logs = await newLogs(m0);
  const bad = errs(logs);
  const ex = [...new Set(bad)];
  say("errors/warnings during the soak (" + bad.length + "): " + (ex.length ? ex.join(" | ") : "none"));
  const exits = logs.filter((l) => /exited|Launch app/.test(l.text));
  say("app log lines total " + logs.length + "; skips sent next=" + count(logs, /skip next HTTP/) + " previous=" + count(logs, /skip previous HTTP/) + "; play/pause commands " + count(logs, /^(play|pause) HTTP/));
  const marks = {};
  for (const l of logs) { const m = /^t (\w+) (\w+) (\d+) ms/.exec(l.text); if (m) { (marks[m[1] + "." + m[2]] = marks[m[1] + "." + m[2]] || []).push(Number(m[3])); } }
  for (const k of Object.keys(marks).sort()) {
    const a = marks[k].sort((x, y) => x - y);
    say("  latency " + k + ": n=" + a.length + " median " + a[Math.floor(a.length / 2)] + " ms, p90 " + a[Math.floor(a.length * 0.9)] + " ms, max " + a[a.length - 1] + " ms");
  }
  const f = lastBuf ? signature(lastBuf) : null;
  say("final screen: lit px " + (f ? f.all : "?") + " of 1152 (a stuck liquid fill would be about 1100), outline px " + (f ? f.outline : "?") + ", equalizer px " + (f ? f.eq : "?"));
  say("stuck-screen check: " + (f && f.all > 1000 ? "FAIL, screen is full" : "ok"));
}

(async () => {
  const v = await (await api("/api/version")).json();
  console.log("emulator " + BAR + " api " + v.api_semver);
  sampler();
  await sleep(300);
  say("# Busify stress test " + new Date().toISOString());
  if (MODE === "all" || MODE === "scripted") await scripted();
  if (MODE === "all" || MODE === "lyrics") await lyricsStress();
  if (MODE === "all" || MODE === "switch") await switchStress();
  if (MODE === "all" || MODE === "human") await humanStress();
  if (MODE === "sync") await syncStress();
  if (MODE === "all" || MODE === "soak") await soak();
  await freshRun(null);   // quit and relaunch once more: the last run's heap peak is reported at exit
  if (heaps.length) {
    say("\n### Heap peak per run (KiB of 128; reported only when the app exits, each run started fresh)");
    for (const h of heaps) say("  " + h[1].toFixed(1).padStart(6) + "  " + h[0]);
  }
  sampling = false;
  const out = path.join(__dirname, "..", "docs", "stress-" + MODE + "-" + new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19) + ".md");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, rows.join("\n") + "\n");
  console.log("\nreport: " + out + " (" + samples.length + " screen samples)");
  process.exit(0);
})();
