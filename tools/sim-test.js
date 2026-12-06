// Runs src/scripts/main.js on the PC against a fake clock, a fake bar, fake Spotify and a fake tempo service.
// It never touches the network or the bar. Run: node tools/sim-test.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const src = fs.readFileSync(path.join(__dirname, "..", "src", "scripts", "main.js"), "utf8");

let T = 1000000;                       // virtual clock, ms
const timers = [];                     // { id, at, fn, every }
let nextId = 1;
function addTimer(fn, ms, every) { const t = { id: nextId++, at: T + Math.max(0, ms || 0), fn, every }; timers.push(t); return t.id; }
function clearT(id) { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); }
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
async function advance(ms) {
  const end = T + ms;
  for (;;) {
    await flush();
    timers.sort((a, b) => a.at - b.at || a.id - b.id);
    const t = timers[0];
    if (!t || t.at > end) break;
    T = t.at;
    if (t.every) t.at += t.every; else timers.shift();
    t.fn();
  }
  T = end;
  await flush();
}

// ---- fakes ----
const logs = [], draws = [], deletes = [], spotifyCalls = [], tempoCalls = [], playCalls = [], volumeCalls = [], skipCalls = [];
let apiVolume = 30, apiVolumeForced = null;   // what Spotify reports; forced = it lands on a different number than asked
const onBarIds = new Set(), badDeletes = [];
const queueCalls = []; let queueCancelled = false, queueBytes = 0;
const powerCalls = []; const chimes = []; const lyCalls = []; let lyExtra = 0, lyMode = "ok", lyBytesRead = 0, lyCancelled = false, sleepStatus = 200;
let track = null;                      // what Spotify says is playing: { id, name, artists, durationMs, progressMs, playing, isrc }
let spotifyDelay = 1500;               // ms a Spotify answer takes
let spotifyFail = false;
let inFlightSpotify = 0, maxInFlightSpotify = 0;
let tempoValue = 100;
let djTalking = false, djKind = "unknown", djPlaying = true;   // Spotify answers 200 with no item while the DJ talks
let staleBy = 0;                       // ms: Spotify answers with a position this far behind the truth
const pos = () => Math.max(0, track.baseMs + (track.playing ? T - track.baseAt : 0) - staleBy);
function setPlaying(v) { track.baseMs = pos() + staleBy; track.baseAt = T; track.playing = v; }

function resp(status, body) {
  const text = body === undefined ? "" : JSON.stringify(body);
  return { status, ok: status >= 200 && status < 300, headers: { get: () => null }, text: () => Promise.resolve(text), json: () => Promise.resolve(JSON.parse(text)) };
}
const later = (ms, v) => new Promise((res) => addTimer(() => res(v), ms));

function fakeFetch(url, opts) {
  opts = opts || {};
  if (url.indexOf("http://localhost/api/apps/settings") === 0)
    return Promise.resolve(resp(200, { version: 1, values: { client_id: "cid", client_secret: "sec", refresh_token: "rt", debug_mode: true, timed_leds: false } }));
  if (url === "http://localhost/api/display/draw") {
    const body = JSON.parse(opts.body);
    if (opts.method === "DELETE") {
      // like the real bar: one id that is not on the screen refuses the WHOLE delete (HTTP 400) and removes nothing
      if (body.element_ids.some((i) => !onBarIds.has(i))) { badDeletes.push({ at: T, ids: body.element_ids }); return Promise.resolve(resp(400, { error: "one of element_ids is non-existent" })); }
      body.element_ids.forEach((i) => onBarIds.delete(i));
      deletes.push({ at: T, ids: body.element_ids });
    } else { body.elements.forEach((e) => onBarIds.add(e.id)); draws.push({ at: T, ids: body.elements.map((e) => e.id), els: body.elements }); }
    return Promise.resolve(resp(200, { result: "OK" }));
  }
  if (url.indexOf("https://accounts.spotify.com/api/token") === 0)
    return Promise.resolve(resp(200, { access_token: "tok", expires_in: 3600 }));
  if (url.indexOf("https://api.spotify.com/v1/me/player/currently-playing") === 0) {
    spotifyCalls.push(T);
    if (djTalking) return later(spotifyDelay).then(() => resp(200, { progress_ms: 0, is_playing: djPlaying, item: null, currently_playing_type: djKind }));
    inFlightSpotify++; maxInFlightSpotify = Math.max(maxInFlightSpotify, inFlightSpotify);
    return later(spotifyDelay).then(() => {
      inFlightSpotify--;
      if (spotifyFail) throw new Error("network down");
      if (!track) return resp(204);
      return resp(200, {
        progress_ms: pos(), is_playing: track.playing,
        item: { id: track.id, type: "track", name: track.name, duration_ms: track.durationMs,
                artists: track.artists.map((n) => ({ name: n })), external_ids: { isrc: track.isrc } }
      });
    });
  }
  if (url.indexOf("https://api.reccobeats.com/v1/audio-features") === 0) {
    tempoCalls.push({ at: T, url });
    return later(300).then(() => resp(200, { content: [{ tempo: tempoValue }] }));
  }
  if (url === "https://api.spotify.com/v1/me/player/play" || url === "https://api.spotify.com/v1/me/player/pause") {
    const what = url.slice(url.lastIndexOf("/") + 1);
    playCalls.push({ at: T, what, method: opts.method });
    return later(200).then(() => { if (track) setPlaying(what === "play"); return resp(204); });
  }
  if (url === "https://api.spotify.com/v1/me/player") {
    return later(300).then(() => resp(200, { device: { volume_percent: apiVolume }, is_playing: false }));
  }
  if (url.indexOf("https://api.spotify.com/v1/me/player/volume?volume_percent=") === 0) {
    const asked = parseInt(url.split("=")[1], 10);
    volumeCalls.push({ at: T, asked, method: opts.method });
    return later(200).then(() => { apiVolume = apiVolumeForced !== null ? apiVolumeForced : asked; return resp(204); });
  }
  if (url === "https://api.spotify.com/v1/me/player/next" || url === "https://api.spotify.com/v1/me/player/previous") {
    skipCalls.push({ at: T, what: url.slice(url.lastIndexOf("/") + 1), method: opts.method });
    return later(200).then(() => resp(204));
  }
  if (url === "https://api.spotify.com/v1/me/player/queue") {
    queueCalls.push({ at: T, busy: inFlightSpotify });
    const MARKETS = Array.from({ length: 185 }, (_, i) => String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + ((i * 7) % 26)));
    const mk = (id, name, artist) => ({ album: { album_type: "single", artists: [{ id: "AA", name: "Album Artist", type: "artist" }], available_markets: MARKETS, images: [{ height: 640, url: "https://i.scdn.co/image/x", width: 640 }], name: "Album", type: "album" }, artists: [{ id: "TA", name: artist, type: "artist" }], available_markets: MARKETS, disc_number: 1, duration_ms: 180000, explicit: false, external_ids: { isrc: "ISRCQ" }, id, is_local: false, name, popularity: 50, track_number: 1, type: "track", uri: "spotify:track:" + id });
    const bytes = Buffer.from(JSON.stringify({ currently_playing: mk("CUR", "Current", "Cur Artist"), queue: [mk("NEXT1", "Next Song", "Next Artist"), mk("N2", "Second", "Two")].concat(Array.from({ length: 20 }, (_, i) => mk("X" + i, "Filler " + i, "F"))) }, null, 2), "utf8");
    let off = 0; queueCancelled = false; queueBytes = 0;
    return later(300).then(() => ({ status: 200, ok: true, headers: { get: () => null }, body: { getReader: () => ({
      read: () => { if (queueCancelled || off >= bytes.length) return Promise.resolve({ done: true }); const c = new Uint8Array(bytes.subarray(off, off + 700)); off += c.length; queueBytes += c.length; return Promise.resolve({ done: false, value: c }); },
      cancel: () => { queueCancelled = true; } }) } }));
  }
  if (url === "http://192.168.1.50:8080/sleep") {   // the owner's phone: sleepStatus controls the test scenario (a number = that HTTP status, "fail" = unreachable)
    powerCalls.push({ at: T, method: opts && opts.method, url });
    if (sleepStatus === "fail") return Promise.reject(new Error("connect ECONNREFUSED"));
    return Promise.resolve(resp(sleepStatus, sleepStatus >= 200 && sleepStatus < 300 ? { result: "OK" } : "not ok"));
  }
  if (url === "http://localhost/api/audio/play") { chimes.push({ at: T, body: JSON.parse(opts.body) }); return Promise.resolve(resp(200, { result: "OK" })); }
  if (url.indexOf("https://lrclib.net/api/get?") === 0) {
    lyCalls.push({ at: T, url });
    const q = {}; url.split("?")[1].split("&").forEach((kv) => { const a = kv.split("="); q[a[0]] = decodeURIComponent(a[1]); });
    if (lyMode === "fail1") { lyMode = "ok"; return later(200).then(() => { throw new Error("Inactivity timeout"); }); }   // one network failure, then fine
    if (lyMode === "404" || (lyMode === "cut" && q.track_name.indexOf("(") >= 0)) return later(200).then(() => ({ status: 404, ok: false }));
    const synced = lyMode === "null" ? null : "[00:25.00] First line\n[00:30.50] Second line is a bit longer today\n[00:40.00] \u00bfQu\u00e9 pasa?\n[00:50.00]\n[00:55.00] This is a very long lyric line that is surely far too wide for the little screen\n";
    const bytes = Buffer.from(JSON.stringify({ id: 1, trackName: q.track_name, plainLyrics: "x", syncedLyrics: synced, lyricsfile: "y".repeat(40000) }), "utf8");
    let off = 0; lyBytesRead = 0; lyCancelled = false;
    return later(300 + lyExtra).then(() => ({ status: 200, ok: true, body: { getReader: () => ({
      read: () => { if (lyCancelled || off >= bytes.length) return Promise.resolve({ done: true }); const c = new Uint8Array(bytes.subarray(off, off + 700)); off += c.length; lyBytesRead += c.length; return Promise.resolve({ done: false, value: c }); },
      cancel: () => { lyCancelled = true; } }) } }));
  }
  throw new Error("unexpected fetch " + url);
}

let inputHandler = null;
const ctx = vm.createContext({
  console: { error: (m) => logs.push(T + " " + m), log: (m) => logs.push(T + " " + m) },
  setTimeout: (fn, ms) => addTimer(fn, ms), clearTimeout: clearT,
  setInterval: (fn, ms) => addTimer(fn, ms, ms), clearInterval: clearT,
  Date: { now: () => T }, fetch: fakeFetch,
  listen: (name, fn) => { inputHandler = fn; return () => { inputHandler = null; }; }
});

// ---- assertions ----
let failed = 0;
function check(name, ok, detail) { console.log((ok ? "PASS " : "FAIL ") + name + (ok || !detail ? "" : "  -> " + detail)); if (!ok) failed++; }

(async () => {
  track = { id: "TRACKA", name: "Song A", artists: ["One", "Two", "Three"], durationMs: 200000, baseMs: 10000, baseAt: T, playing: true, isrc: "ISRC1" };
  vm.runInContext(src, ctx);                       // starts the app
  ctx.POWER_TEST_HOLD = false; ctx.POWER_TEST_TRIPLE = false;   // the temporary power-off triggers are enabled only for their own checks
  ctx.SKIP_GUESS = false;                          // the fake Spotify never changes songs on a skip, so the guess is tested on its own below
  ctx.NEXT_SONG_DELAY_MS = 1e9;                    // the always-on next-song read is switched on only for its own checks below
  await advance(2000);

  const first = draws.find((d) => d.ids.indexOf("eq") >= 0);
  check("first track draw has title, artist, both progress elements and equalizer", first && ["title", "artist", "bar", "barf", "eq"].every((i) => first.ids.indexOf(i) >= 0), JSON.stringify(draws.map((d) => d.ids)));
  check("all three artists are shown, joined with a small x (U+00D7), no ampersand, no commas", draws.some((d) => d.els.some((e) => e.id === "artist" && e.text === "One × Two × Three")), JSON.stringify(draws.map((d) => d.els.filter((e) => e.id === "artist").map((e) => e.text))));
  check("title keeps 62 px before the bars, artist 52 px in skip mode (room for the mode icon)", (() => { const d = first.els; return d.find((e) => e.id === "title").width === 62 && d.find((e) => e.id === "artist").width === 52; })(), "");
  check("a new track is drawn static: no scroll options on the title or the artist yet", ["title", "artist"].every((i) => { const e = first.els.find((x) => x.id === i); return e && e.scroll_rate === undefined && e.scroll_start_delay === undefined && e.scroll_repeat_delay === undefined; }), JSON.stringify(first.els.filter((e) => e.type === "text").map((e) => [e.id, e.scroll_rate, e.scroll_repeat_delay])));
  const lastEl = (id) => { const d = draws.filter((x) => x.ids.indexOf(id) >= 0).slice(-1)[0]; return d && d.els.find((e) => e.id === id); };
  check("a black strip on row 15 sits above the artist text and under the progress line, so a j hook cannot show there", (() => { const m = lastEl("barmask"), a = lastEl("artist"), b = lastEl("bar"), f = lastEl("barf"); return !!(m && a && b && f && m.y === 15 && m.height === 1 && m.width === 62 && m.x === 0 && m.z_index > a.z_index && b.z_index > m.z_index && f.z_index > m.z_index); })(), "");
  // a scroll pass redraws one text line with scroll options (repeat delay 3600000); everything else is progress only
  check("Puerto Rico flag: Bad Bunny alone (any case) gets it, a feature and others do not; light blue, 2 px after the name", (() => { const lit = (e) => e.data.indexOf("LRRRRRR") > 0; const on = ctx.flagEl("Bad Bunny"), on2 = ctx.flagEl("bad bunny"), f1 = ctx.flagEl("Bad Bunny \u00d7 Anitta"), f2 = ctx.flagEl("One \u00d7 Two"); return lit(on) && lit(on2) && !lit(f1) && !lit(f2) && on.x === 37 && on.y === 9 && on.z_index === 4 && on.data.indexOf("#40A0F0") > 0; })(), "");
  check("flag list: picked artists alone get their flag after the name (ending by x=55 at the latest), features and others do not", (() => { const lit = (e) => e.data.indexOf("RRRRRR") > 0 || e.data.indexOf("YYYYYYY") > 0; const m = ctx.flagEl("Young Miko"), r = ctx.flagEl("RAUW ALEJANDRO"), d = ctx.flagEl("Daddy Yankee"), f = ctx.flagEl("Young Miko \u00d7 Bad Bunny"), o = ctx.flagEl("Taylor Swift"); return lit(m) && lit(r) && lit(d) && !lit(f) && !lit(o) && m.x === ctx.lyWidth("Young Miko") + 2 && r.x === 48 && d.x === 48; })(), "");
  check("every country flag is 7x5 with only valid colour lines; artists of other countries get theirs", (() => { const hdr = (a) => ctx.flagEl(a).data.split(String.fromCharCode(10))[1]; return ["Shakira", "Peso Pluma", "Bizarrap", "Danny Ocean", "Aventura", "Celia Cruz", "Sech", "Rosalia", "C. Tangana", "Abraham Mateo"].every((a) => hdr(a) === "7 5 " + (ctx.flagEl(a).data.split(String.fromCharCode(10)).filter((l) => / c #/.test(l)).length + 1) + " 1") && ctx.flagEl("Shakira").data.indexOf("Y c #FCD116") > 0 && ctx.flagEl("Peso Pluma").data.indexOf("G c #006847") > 0; })(), "");
  check("Kali gets the Polish flag (white over red); Kali Uchis keeps only the Colombian one", (() => { const k = ctx.flagEl("Kali").data, u = ctx.flagEl("Kali Uchis").data; return k.indexOf("WWWWWWW") > 0 && k.indexOf("RRRRRRR") > 0 && k.indexOf("Y c") < 0 && u.indexOf("YYYYYYY") > 0 && u.split(String.fromCharCode(10))[1].split(" ")[0] === "7"; })(), "");
  check("Miguel Bose has Panama and Spain flags (15 px wide)", ctx.flagEl("Miguel Bose").data.split(String.fromCharCode(10))[1].split(" ")[0] === "15" && ctx.flagEl("miguel bose").data.indexOf("#005293") < 0, "");
  check("an artist of two countries gets both flags side by side (15 px wide, 1 px gap): Camila Cabello Cuba+Mexico, Romeo Santos Puerto Rico+Dominican Republic, Mau y Ricky Venezuela+Argentina", (() => { const w = (a) => ctx.flagEl(a).data.split(String.fromCharCode(10))[1].split(" ")[0]; const e = ctx.flagEl("Camila Cabello"); return w("Camila Cabello") === "15" && w("Romeo Santos") === "15" && w("Mau y Ricky") === "15" && w("Nicky Jam") === "15" && w("Ivy Queen") === "15" && e.x + 15 <= 55 && ctx.flagEl("Camila Cabello").data.split(String.fromCharCode(10)).pop().length === 15; })(), "");
  check("the flag element is always in the draw (transparent for other artists), so it can be switched off", first.ids.indexOf("flag") >= 0 || draws.some((d) => d.ids.indexOf("flag") >= 0), "");
  check("the artist fades cover rows 9..14 only, so they never dim the title's descenders on rows 7..8", (() => { const f = lastEl("artistfade"), l = lastEl("artistfadel"); return f && l && f.y === 9 && f.height === 6 && l.y === 9 && l.height === 6; })(), "");
  check("the title's fades cover rows 0..8 (descenders fade with their letters), the artist's rows 9..14", (() => { const f = lastEl("titlefade"), l = lastEl("titlefadel"); return f && l && f.y === 0 && f.height === 9 && l.y === 0 && l.height === 9; })(), "");
  const progressOrPass = (d) => d.els.every((e) => e.id === "bar" || e.id === "barf" || e.id === "titlefadel" || e.id === "artistfadel" || (e.type === "text" && e.scroll_repeat_delay === 3600000));
  const eqEl = first.els.find((e) => e.id === "eq");
  check("equalizer starts with the 100 BPM default file, full height at y=0", eqEl && eqEl.path === "animations/eq_1000.anim" && eqEl.y === 0 && eqEl.x === 64, JSON.stringify(eqEl));

  await advance(20000);
  check("tempo looked up exactly once, after the delay", tempoCalls.length === 1 && tempoCalls[0].at - 1000000 >= 3000, JSON.stringify(tempoCalls));
  check("tempo lookup used the track id first", tempoCalls[0] && tempoCalls[0].url.indexOf("ids=TRACKA") >= 0, tempoCalls[0] && tempoCalls[0].url);
  check("equalizer file swapped to the 100 BPM file", draws.some((d) => d.els.some((e) => e.id === "eq" && e.path === "animations/eq_1000.anim")), "");
  check("swap resent neither title nor artist", draws.slice(draws.findIndex((d) => d.ids.indexOf("eq") >= 0) + 1).filter((d) => d.els.some((e) => e.path === "animations/eq_1000.anim")).every((d) => d.ids.every((i) => i === "eq" || i === "bar" || i === "barf")), JSON.stringify(draws.map((d) => d.ids)));

  // polling cadence: next poll starts 5 s after the previous one finished (answer takes 1.5 s)
  const gaps = spotifyCalls.slice(1, 8).map((t, i) => t - spotifyCalls[i]);
  check("poll gap is answer time + 5 s (about 6.5 s)", gaps.length >= 3 && gaps.every((g) => g >= 6400 && g <= 6600), gaps.join(","));
  check("polls never overlap", maxInFlightSpotify === 1, "max in flight " + maxInFlightSpotify);

  // the 1 s redraw only sends the bar, and only when the pixel width changes
  const since = draws.length;
  await advance(30000);
  const recent = draws.slice(since);
  check("redraws between polls send only the progress elements", recent.length > 0 && recent.every(progressOrPass), JSON.stringify(recent.map((d) => d.ids)));
  check("progress is redrawn about once a second, not more", recent.length >= 20 && recent.length <= 33, "draws " + recent.length + " in 30 s");
  check("the fractional pixel changes every second, the whole bar only when a pixel completes", (() => {
    const barDraws = recent.filter((d) => d.ids.indexOf("bar") >= 0).length;
    const barfDraws = recent.filter((d) => d.ids.indexOf("barf") >= 0).length;
    return barfDraws > barDraws * 2 && barDraws >= 1;
  })(), "bar " + recent.filter((d) => d.ids.indexOf("bar") >= 0).length + ", barf " + recent.filter((d) => d.ids.indexOf("barf") >= 0).length);

  // Spotify answers with a stale position twice: the bar must not step backwards
  const widths = () => { let w = 0, a = 0; const out = []; for (const d of draws) { const b = d.els.find((e) => e.id === "bar"), f = d.els.find((e) => e.id === "barf");
    if (b) w = b.width; if (f) a = parseInt(f.fill_colors[0].slice(7), 16); if (b || f) out.push(w + a / 256); } return out; };
  const w0 = widths().length;
  staleBy = 4000;
  await advance(8000);
  staleBy = 0;
  await advance(8000);
  const ws = widths().slice(w0 - 1);
  check("stale poll positions never move the bar backwards", ws.every((w, i) => i === 0 || w >= ws[i - 1]), ws.join(","));
  check("polls behind the estimate are logged", logs.some((l) => /behind=/.test(l)), "");

  // ok button during an in-flight poll runs one more poll afterwards, not in parallel
  const before = spotifyCalls.length;
  await advance(2600 - ((T - spotifyCalls[spotifyCalls.length - 1]) % 2500));   // land inside a poll
  inputHandler({ key: "ok", action: "short" }); inputHandler({ key: "ok", action: "short" });
  await advance(10000);
  check("still never two polls at once after ok presses", maxInFlightSpotify === 1, "max " + maxInFlightSpotify);

  // a failed poll changes nothing
  const drawsBefore = draws.length, delBefore = deletes.length;
  spotifyFail = true;
  await advance(12000);
  check("failed polls draw nothing but progress and clear nothing", draws.slice(drawsBefore).every(progressOrPass) && deletes.length === delBefore, JSON.stringify(draws.slice(drawsBefore).map((d) => d.ids)));
  check("failed polls are logged as errors", logs.filter((l) => /poll error/.test(l)).length >= 1, "");
  spotifyFail = false;
  await advance(70000);                               // backoff is bounded, polling resumes
  check("polling resumes after failures", logs.slice(-6).some((l) => /poll playing/.test(l)), logs.slice(-3).join(" | "));

  // pause: equalizer removed, no more bar redraws
  setPlaying(false);
  await advance(25000);
  check("pause clears the equalizer", deletes.some((d) => d.ids.indexOf("eq") >= 0), "");
  const drawsPaused = draws.length;
  await advance(10000);
  check("paused: no redraw traffic", draws.length === drawsPaused, "extra draws " + (draws.length - drawsPaused));

  // start button: play, then pause right after. The second press must send the opposite command at once.
  inputHandler({ key: "start", action: "short" });
  await advance(300);
  inputHandler({ key: "start", action: "short" });
  await advance(8000);
  check("start pressed twice quickly sends play then pause, in order", playCalls.length === 2 && playCalls[0].what === "play" && playCalls[1].what === "pause" && playCalls.every((c) => c.method === "PUT"), JSON.stringify(playCalls));
  const lastText = (id) => draws.filter((x) => x.ids.indexOf(id) >= 0).slice(-1)[0].els.find((e) => e.id === id);
  check("paused text is static: no scroll options on the title or the artist", ["title", "artist"].every((i) => { const e = lastText(i); return e.scroll_rate === undefined && e.scroll_start_delay === undefined && e.scroll_repeat_delay === undefined; }), JSON.stringify([lastText("title"), lastText("artist")]));
  check("after play then pause the app ends paused (Spotify paused too)", track.playing === false && logs.slice(-6).some((l) => /poll paused/.test(l)), logs.slice(-3).join(" | "));

  // volume mode: the meter moves on each wheel click at once; the PUT follows; the API's number wins in the end
  const modeData = () => { const d = draws.filter((x) => x.ids.indexOf("mode") >= 0).slice(-1)[0]; return d && d.els.find((e) => e.id === "mode").data; };
  inputHandler({ key: "ok", action: "short" });          // wheel button: volume mode
  await advance(2500);                                    // level read: 30
  const shownAt30 = modeData();
  check("in volume mode the artist box is 43 px wide and its fade ends there; icons sit on rows 9..13", lastText("artist").width === 43 && lastText("artistfade").x === 43 - 8 && draws.filter((x) => x.ids.indexOf("mode") >= 0).slice(-1)[0].els.find((e) => e.id === "mode").y === 9, JSON.stringify([lastText("artist").width, lastText("artistfade").x]));
  apiVolumeForced = 40;                                   // Spotify will end up at 40 although 45 is asked
  for (let i = 0; i < 3; i++) inputHandler({ key: "encoder", action: "turn", delta: 1 });
  await advance(50);                                      // before the PUT (it waits 150 ms after the last click)
  const shownAt45 = modeData();
  check("volume meter changes right after the wheel clicks, before any request", shownAt45 !== shownAt30 && volumeCalls.length === 0, "calls " + volumeCalls.length);
  await advance(250);
  check("one volume request with the final level (45) goes out after the wheel pauses", volumeCalls.length === 1 && volumeCalls[0].asked === 45 && volumeCalls[0].method === "PUT", JSON.stringify(volumeCalls));
  await advance(4000);
  check("the meter follows Spotify when it reports a different number (40, not 45)", logs.some((l) => /volume is 40 \(was shown as 45\)/.test(l)) && modeData() !== shownAt45, logs.slice(-3).join(" | "));

  // skip mode: the wheel click starts the skip animation at once (one animation element, played by the bar), the
  // request follows, and the element is removed afterwards; rewinding plays the mirrored file
  inputHandler({ key: "ok", action: "short" });          // back to skip mode
  await advance(500);
  const animDraws = () => draws.filter((d) => d.ids.indexOf("skipanim") >= 0);
  const animBefore = animDraws().length, delBefore2 = deletes.length;
  inputHandler({ key: "encoder", action: "turn", delta: 1 });
  await advance(30);
  const fwd = animDraws().slice(animBefore);
  check("a clockwise click starts the forward skip animation and sends its skip at once", fwd.length === 1 && fwd[0].els.length === 1 && fwd[0].els[0].type === "animation" && fwd[0].els[0].path === "animations/skip_fwd.anim" && fwd[0].els[0].loop === false && fwd[0].els[0].x === 56 && fwd[0].els[0].y === 9 && skipCalls.length === 1, JSON.stringify(fwd.map((d) => d.els)));
  await advance(900);
  check("the animation element is still on screen 0.9 s after the click (the animation lasts 2.5 s)", !deletes.slice(delBefore2).some((d) => d.ids.indexOf("skipanim") >= 0), JSON.stringify(deletes.slice(delBefore2)));
  await advance(1900);
  check("a single next request was sent and the animation element was removed afterwards", skipCalls.length === 1 && skipCalls[0].what === "next" && skipCalls[0].method === "POST" && deletes.slice(delBefore2).some((d) => d.ids.indexOf("skipanim") >= 0), JSON.stringify(skipCalls) + " " + JSON.stringify(deletes.slice(delBefore2)));
  const delBefore3 = deletes.length;
  inputHandler({ key: "encoder", action: "turn", delta: -1 });
  await advance(30);
  const back = animDraws().slice(animBefore + 1);
  check("a counterclockwise click starts the mirrored (rewind) animation at once", back.length === 1 && back[0].els[0].path === "animations/skip_back.anim", JSON.stringify(back.map((d) => d.els)));
  await advance(3000);
  check("rewind sent a single previous request and removed the animation", skipCalls.length === 2 && skipCalls[1].what === "previous" && deletes.slice(delBefore3).some((d) => d.ids.indexOf("skipanim") >= 0), JSON.stringify(skipCalls));
  // one scroll = several clicks close together: ONE animation and ONE skip, until the spinning stops
  const burstDel = deletes.length, burstAnim = animDraws().length, burstSkips = skipCalls.length;
  for (let i = 0; i < 4; i++) { inputHandler({ key: "encoder", action: "turn", delta: 1 }); await advance(60); }
  await advance(3000);
  check("a scroll of four clicks plays the animation once, skips ONE track, and clears it once", animDraws().length - burstAnim === 1 && skipCalls.length - burstSkips === 1 && skipCalls.slice(burstSkips).every((c) => c.what === "next") && deletes.slice(burstDel).filter((d) => d.ids.indexOf("skipanim") >= 0).length === 1, "anims " + (animDraws().length - burstAnim) + " skips " + (skipCalls.length - burstSkips) + " clears " + deletes.slice(burstDel).length);
  // the animation does not depend on the spinning speed: a second scroll in the same direction while it is playing skips
  // but does not restart it; once it has ended, the next scroll plays it again
  const twoAnim = animDraws().length, twoSkips = skipCalls.length;
  inputHandler({ key: "encoder", action: "turn", delta: 1 }); await advance(900);
  inputHandler({ key: "encoder", action: "turn", delta: 1 }); await advance(3000);
  check("a second scroll 500 ms later, same direction, skips again but does not restart the animation", animDraws().length - twoAnim === 1 && skipCalls.length - twoSkips === 2, "anims " + (animDraws().length - twoAnim) + " skips " + (skipCalls.length - twoSkips));
  const thrAnim = animDraws().length;
  inputHandler({ key: "encoder", action: "turn", delta: 1 }); await advance(3000);
  check("a scroll after the animation has ended plays it again", animDraws().length - thrAnim === 1, "anims " + (animDraws().length - thrAnim));
  // the animation keeps its fixed length however long the scroll lasts: one click every 300 ms for 4 s, one draw, no early delete
  const longAnim = animDraws().length, longDel = deletes.length, longSkips = skipCalls.length;
  for (let i = 0; i < 13; i++) { inputHandler({ key: "encoder", action: "turn", delta: 1 }); await advance(300); }
  const longDeletes = deletes.slice(longDel).filter((d) => d.ids.indexOf("skipanim") >= 0).length;
  check("a 4 s scroll: one animation, one skip, and the element is removed once at the end of the animation", animDraws().length - longAnim === 1 && skipCalls.length - longSkips === 1 && longDeletes === 1, "anims " + (animDraws().length - longAnim) + " skips " + (skipCalls.length - longSkips) + " deletes " + longDeletes);
  await advance(1000);
  // turning back by accident inside a scroll (or right after it) does nothing: no animation, no rewind
  const revAnim = animDraws().length, revSkips = skipCalls.length;
  inputHandler({ key: "encoder", action: "turn", delta: 1 }); await advance(80);
  inputHandler({ key: "encoder", action: "turn", delta: -1 }); await advance(120);
  inputHandler({ key: "encoder", action: "turn", delta: -1 }); await advance(3000);
  check("a click the other way inside the same scroll does nothing: one animation, one next, no previous", animDraws().length - revAnim === 1 && skipCalls.slice(revSkips).map((c) => c.what).join() === "next", JSON.stringify(skipCalls.slice(revSkips)));
  // after a real pause, turning back rewinds with the mirrored animation
  const rev2Anim = animDraws().length, rev2Skips = skipCalls.length;
  inputHandler({ key: "encoder", action: "turn", delta: 1 }); await advance(900);
  inputHandler({ key: "encoder", action: "turn", delta: -1 }); await advance(3000);
  const rev2 = animDraws().slice(rev2Anim);
  check("after a pause, turning the other way rewinds with the mirrored animation", rev2.length === 2 && rev2[0].els[0].path === "animations/skip_fwd.anim" && rev2[1].els[0].path === "animations/skip_back.anim" && skipCalls.slice(rev2Skips).map((c) => c.what).join() === "next,previous", JSON.stringify(skipCalls.slice(rev2Skips)));

  // resume on the same track: equalizer returns, no second tempo lookup
  setPlaying(true);
  await advance(25000);
  check("resume brings the equalizer back", draws.slice(drawsPaused).some((d) => d.ids.indexOf("eq") >= 0), "");
  check("same track: still exactly one tempo lookup", tempoCalls.length === 1, "lookups " + tempoCalls.length);

  // new track: one more lookup, after a delay, none for repeats
  tempoValue = 160;                                   // folds to 80
  track = { id: "TRACKB", name: "Song B", artists: ["Three"], durationMs: 180000, baseMs: 500, baseAt: T, playing: true, isrc: "ISRC2" };
  await advance(3000);
  const lookupsEarly = tempoCalls.length;
  await advance(15000);
  check("new track: lookup waits for the delay", lookupsEarly === 1, "lookups after 3 s: " + lookupsEarly);
  check("new track: exactly one more lookup", tempoCalls.length === 2, "lookups " + tempoCalls.length);
  check("160 BPM folds to 80 and picks the nearest file", draws.some((d) => d.els.some((e) => e.id === "eq" && e.path === "animations/eq_801.anim")), "");

  // scroll scheduling: one line at a time; the artist rests 10 s between its passes
  const passList = (from) => { const out = []; for (const d of draws.slice(from)) for (const e of d.els) if ((e.id === "title" || e.id === "artist") && e.scroll_repeat_delay === 3600000) out.push({ at: d.at, id: e.id, text: e.text }); return out; };
  const passMs = (p) => 600 + p.text.length * (p.id === "title" ? 6.5 : 3.8) / 25 * 1000;
  // short title, long artist: only the artist scrolls, first after 4 s, then 10 s after each pass ended
  const drawsC = draws.length;
  track = { id: "TRACKC", name: "Song C", artists: ["Alpha Beta Gamma Delta"], durationMs: 400000, baseMs: 500, baseAt: T, playing: true, isrc: "ISRC3" };
  const startC = T;
  await advance(70000);
  const pc = passList(drawsC);
  check("short title: only the artist gets passes, the first about 4 s after the track appears", pc.length >= 3 && pc.every((p) => p.id === "artist") && pc[0].at - startC >= 4000 && pc[0].at - startC <= 11000, JSON.stringify(pc.map((p) => [p.id, p.at - startC])));
  check("short title: each artist pass starts at least 10 s after the previous one ended (and not much later)", pc.slice(1).every((p, i) => { const gap = p.at - pc[i].at - passMs(pc[i]); return gap >= 10000 - 50 && gap <= 11200; }), JSON.stringify(pc.slice(1).map((p, i) => p.at - pc[i].at - passMs(pc[i]))));
  // long title and long artist: passes never overlap; artist rests 10 s, title 4 s
  const drawsD = draws.length;
  track = { id: "TRACKD", name: "A Very Long Song Title Here", artists: ["Alpha Beta Gamma Delta"], durationMs: 400000, baseMs: 500, baseAt: T, playing: true, isrc: "ISRC4" };
  await advance(120000);
  const pd = passList(drawsD);
  check("long title and artist: both scroll", pd.some((p) => p.id === "title") && pd.some((p) => p.id === "artist"), JSON.stringify(pd.map((p) => [p.id, p.at])));
  check("only one line scrolls at a time: every pass starts after the previous pass plus 1.5 s", pd.length >= 4 && pd.slice(1).every((p, i) => p.at - pd[i].at >= passMs(pd[i]) + 1500 - 50), JSON.stringify(pd.slice(1).map((p, i) => [p.id, p.at - pd[i].at, Math.round(passMs(pd[i]) + 1500)])));
  const arts = pd.filter((p) => p.id === "artist"), tits = pd.filter((p) => p.id === "title");
  check("the artist rests at least 10 s and the title at least 4 s between their own passes", arts.slice(1).every((p, i) => p.at - arts[i].at >= passMs(arts[i]) + 10000 - 50) && tits.slice(1).every((p, i) => p.at - tits[i].at >= passMs(tits[i]) + 4000 - 50), JSON.stringify([arts.map((p) => p.at), tits.map((p) => p.at)]));
  // left fade: clear at rest, black-to-clear only while a line is scrolling
  const fadeStates = (id) => draws.slice(drawsD).filter((d) => d.ids.indexOf(id) >= 0).map((d) => ({ at: d.at, on: d.els.find((e) => e.id === id).fill_colors[0] === "#000000FF" }));
  const collapse = (a) => a.filter((x, i) => i === 0 || x.on !== a[i - 1].on);   // 0.3.128: the fade dims out in steps, so several "not fully on" draws follow each other
  const fa = collapse(fadeStates("artistfadel")), ft = collapse(fadeStates("titlefadel"));
  while (fa.length && !fa[0].on) fa.shift(); while (ft.length && !ft[0].on) ft.shift();
  check("left fades turn on during passes and off again, in order, for both lines", fa.length >= 2 && ft.length >= 2 && fa.every((x, i) => x.on === (i % 2 === 0)) && ft.every((x, i) => x.on === (i % 2 === 0)), JSON.stringify([fa, ft]));
  check("each left fade starts after its pass was drawn and ends before the estimated pass end", arts.every((p) => { const on = fa.find((x) => x.on && x.at >= p.at && x.at <= p.at + 2500); const off = on && fa.find((x) => !x.on && x.at > on.at); return on && off && off.at <= p.at + passMs(p) + 1000; }), JSON.stringify([arts.map((p) => p.at), fa]));
  check("the left fade is clear in the first draw of a track (static text keeps its first letters)", draws.find((d) => d.ids.indexOf("artistfadel") >= 0).els.find((e) => e.id === "artistfadel").fill_colors[0] === "#00000000", "");
  // pausing makes both static again (no scroll options) and stops the passes
  const drawsE = draws.length;
  setPlaying(false);
  await advance(40000);
  check("paused: no new passes", passList(drawsE).length === 0, JSON.stringify(passList(drawsE)));
  setPlaying(true);
  await advance(20000);
  // nothing playing
  track = null;
  await advance(10000);
  check("nothing playing shows the message and clears the equalizer", draws.some((d) => d.els.some((e) => e.id === "title" && e.text === "Nothing playing")), "");

  // the AI DJ talking: 200, no item, is_playing true. Not "Nothing playing"
  track = { id: "TRACKB", name: "Next Song", artists: ["Someone"], durationMs: 200000, baseMs: 0, baseAt: T, playing: true, isrc: "ISRC2" };
  await advance(8000);
  djTalking = true;
  await advance(14000);
  const talkTitles = draws.filter((d) => d.at > T - 14000).flatMap((d) => d.els).filter((e) => e.id === "title" && e.type === "text").map((e) => e.text);
  check("DJ talking (no item, playing) shows DJ / Talking, not Nothing playing", talkTitles.indexOf("DJ") >= 0 && talkTitles.indexOf("Nothing playing") < 0, JSON.stringify(talkTitles));
  check("while the DJ talks, polling continues at the playing pace (about 6.5 s)", (() => { const g = spotifyCalls.slice(-3).map((x, i, a) => a[i + 1] - x).filter((x) => !isNaN(x)); return g.length >= 1 && g.every((x) => x >= 6400 && x <= 6600); })(), JSON.stringify(spotifyCalls.slice(-3)));
  const markDj = draws.length;
  djKind = "track"; djPlaying = false; await advance(14000);   // what the bar really got while the DJ talked: type track, not playing
  check("DJ as the bar really sends it (200, no item, type track, is_playing false) still shows DJ", (() => { const titles = draws.flatMap((d) => d.els).filter((e) => e.id === "title" && e.type === "text").map((e) => e.text); return titles[titles.length - 1] === "DJ"; })() && !draws.slice(markDj).some((d) => d.els.some((e) => e.id === "title" && e.text === "Nothing playing")), "");
  djPlaying = true; djKind = "ad"; await advance(8000);
  check("an ad shows Ad / Spotify", draws.slice(-12).some((d) => d.els.some((e) => e.id === "title" && e.text === "Ad")), "");
  djTalking = false; djKind = "unknown"; djPlaying = true;
  await advance(15000);
  check("when the DJ stops the next song shows again, with its equalizer", (() => { const l = draws.slice(-20); return l.some((d) => d.els.some((e) => e.id === "title" && e.text === "Next Song")) && l.some((d) => d.els.some((e) => e.id === "eq")); })(), "");

  // ---- lyrics (hold Start) ----
  track = { id: "TRACKL", name: "Lyric Song (Live)", artists: ["Singer", "Other"], durationMs: 200000, baseMs: 0, baseAt: T, playing: true, isrc: "ISRC9" };
  await advance(9000);
  check("lyrics are off at start: no request to lrclib", lyCalls.length === 0, JSON.stringify(lyCalls));
  lyExtra = 4000;   // a slow lookup for this first run, so the loading animation is needed
  const tL = T; inputHandler({ key: "start", action: "long" });
  inputHandler({ key: "start", action: "repeat" });
  await advance(3000);
  check("bilingual LRC lines (original^translation) keep only the original", (() => { const l = []; ctx.lyRow("[00:05.00] Hola amigo^Hello friend", l); ctx.lyRow("[00:08.00] Solo espanol", l); return l.length === 2 && l[0].text === "Hola amigo" && l[1].text === "Solo espanol"; })(), "");
  check("turning lyrics on plays a chime (once, a stock sound)", chimes.length === 1 && /^shared\/sounds\/.*\.snd$/.test(chimes[0].body.stock_path), JSON.stringify(chimes));
  check("hold Start: the lookup starts about 1 s later, not at once", lyCalls.length === 1 && lyCalls[0].at - tL >= 900 && lyCalls[0].at - tL <= 1500, JSON.stringify(lyCalls));
  await advance(3000);
  check("then one lookup with the title, the first artist only and the rounded duration", lyCalls.length === 1 && /track_name=Lyric%20Song%20\(Live\)&artist_name=Singer&duration=200$/.test(lyCalls[0].url), JSON.stringify(lyCalls));
  check("the body is cancelled once the synced lyrics have arrived, far before the 40 KB lyricsfile", lyCancelled && lyBytesRead <= 2800, "read " + lyBytesRead);
  check("log says lyrics on and the line count", logs.some((l) => /lyrics on$/.test(l)) && logs.some((l) => /lyrics 5 lines for "Lyric Song \(Live\)"/.test(l)), logs.filter((l) => /lyrics/.test(l)).join("|"));
  await advance(12000);
  const lyLast = (id) => { const d = draws.filter((x) => x.ids.indexOf(id) >= 0).slice(-1)[0]; return d && d.els.find((e) => e.id === id); };
  const posNow = Math.round((T - track.baseAt) / 1000);
  check("lyrics layout: the normal elements are deleted, the lyric lines draw, the progress line stays", deletes.some((d) => d.at >= tL && ["title", "artist", "mode", "flag", "titlefade"].every((i) => d.ids.indexOf(i) >= 0)) && lyLast("ly1") && lyLast("bar") && deletes.some((d) => d.ids.indexOf("eq") >= 0 && d.at >= tL), JSON.stringify(deletes.slice(-3)));
  check("lyrics layout: the progress line is deleted and a full-screen glow animation pulses instead, under the text", (() => { const g = lyLast("lyglow"), t = lyLast("ly1"); return !!g && g.type === "animation" && g.path === "animations/gl_1000.anim".replace("1000", g.path.slice(14, -5)) && /^animations\/gl_\d+\.anim$/.test(g.path) && g.x === 0 && g.y === 0 && g.loop === true && g.z_index < t.z_index && deletes.some((d) => d.at >= tL && ["bar", "barf", "barmask"].every((i) => d.ids.indexOf(i) >= 0)); })(), JSON.stringify([lyLast("lyglow"), deletes.slice(-2)]));
  check("the glow file matches the equalizer's tempo file", (() => { const g = lyLast("lyglow"); const t = logs.filter((l) => /-> animations\/eq_\d+\.anim/.test(l)).pop(); const m = t && /-> animations\/eq_(\d+)\.anim/.exec(t); return !!m && g.path === "animations/gl_" + m[1] + ".anim"; })(), JSON.stringify([lyLast("lyglow").path, logs.filter((l) => /-> animations\/eq_/.test(l)).pop()]));   // the equalizer itself is not redrawn while the lyrics animation covers the screen (0.3.125), so compare with the tempo the app logged
  check("at about 27 s the first line shows alone, centred (top_mid at x=36, no width) at y=3, small font", (() => { const e = lyLast("ly1"); return e.text === "First line" && e.y === 3 && e.font === "small" && e.align === "top_mid" && e.x === 36 && e.width === undefined && e.scroll_rate === undefined; })(), JSON.stringify(lyLast("ly1")));
  await advance(6000);
  check("a line too wide for the box splits at the best space into two lines at y=0 and y=7", (() => { const a = lyLast("ly1"), b = lyLast("ly2"); return a.text + " " + b.text === "Second line is a bit longer today" && a.y === 0 && b.y === 7; })(), JSON.stringify([lyLast("ly1"), lyLast("ly2")]));
  check("halves that fit are centred and do not scroll", (() => { const a = lyLast("ly1"), b = lyLast("ly2"); return ctx.lyWidth(a.text) <= 70 && ctx.lyWidth(b.text) <= 70 && a.align === "top_mid" && b.align === "top_mid" && a.scroll_rate === undefined && b.scroll_rate === undefined && a.width === undefined; })(), JSON.stringify([lyLast("ly1"), lyLast("ly2")]));
  await advance(9000);
  check("accents and inverted marks are plain ASCII", lyLast("ly1").text === "?Que pasa?" || lyLast("ly1").text === "!Que pasa?" || lyLast("ly1").text === "?Que pasa?", lyLast("ly1").text);
  await advance(10000);
  check("an empty line is a blank (a space), never an empty text", lyLast("ly1").text === " ", JSON.stringify(lyLast("ly1").text));
  check("while the line is blank (instrumental gap) and playing, the glow is the gn_ file (outline and note pulsing opposite, locked in one file) and the static note is transparent", (() => { const g = lyLast("lyglow"), n = lyLast("lynote"); return !!g && /^animations\/gn_\d+\.anim$/.test(g.path) && !!n && n.data.indexOf("#FFFFFF") < 0; })(), JSON.stringify([lyLast("lyglow"), lyLast("lynote")]));
  await advance(4000);
  check("a half too wide for the box is left-aligned inside the outline (x=1, width 70) and scrolls once; the 2nd line starts when the 1st shows its END", (() => { const a = lyLast("ly1"), b = lyLast("ly2"); const w1 = ctx.lyWidth(a.text); return ctx.lyWidth(a.text) > 70 && ctx.lyWidth(b.text) > 70 && a.x === 1 && a.width === 70 && a.align === "top_left" && a.scroll_rate === 1200 && a.scroll_start_delay === 0 && a.scroll_repeat_delay === 3600000 && b.scroll_rate === 1200 && b.scroll_repeat_delay === 3600000 && b.scroll_start_delay === Math.round((w1 - 70) / 20 * 1000) && b.scroll_start_delay > 0; })(), JSON.stringify([lyLast("ly1"), lyLast("ly2")]));
  check("no lyric element touches the outline: text boxes stay inside x=1..70", draws.flatMap((d) => d.els).filter((e) => (e.id === "ly1" || e.id === "ly2") && e.type === "text").every((e) => e.align === "top_mid" ? ctx.lyWidth(e.text) <= 72 : (e.x >= 1 && e.x + (e.width !== undefined ? e.width : ctx.lyWidth(e.text)) <= 71)), "");
  await advance(10000);
  check("each line appears ONCE: when the scroll has shown the end of a line it is redrawn static as its last words, right-aligned in the box (no snap back, no second pass)", (() => { const a = lyLast("ly1"), b = lyLast("ly2"); const full = "This is a very long lyric line that is surely far too wide for the little screen"; const okTail = (e) => e.scroll_rate === undefined && e.width === undefined && full.indexOf(e.text) >= 0 && e.x + ctx.lyWidth(e.text) === 71 && e.x >= 1; return okTail(a) && okTail(b); })(), JSON.stringify([lyLast("ly1"), lyLast("ly2")]));
  const tailDraws = draws.length;
  await advance(15000);
  check("after that the lyric elements are not redrawn again (nothing loops)", !draws.slice(tailDraws).some((d) => d.ids.indexOf("ly1") >= 0 || d.ids.indexOf("ly2") >= 0), "");
  const drawsL = draws.length;
  setPlaying(false); await advance(8000);
  check("paused: the glow is removed", deletes.some((d) => d.at >= T - 8000 && d.ids.indexOf("lyglow") >= 0), JSON.stringify(deletes.slice(-2)));
  check("paused: the lyric lines are static (no scroll options)", draws.slice(drawsL).flatMap((d) => d.els).filter((e) => e.id === "ly1").every((e) => e.scroll_rate === undefined), "");
  setPlaying(true); await advance(17000);
  check("playing again: the glow is back", draws.slice(-6).some((d) => d.ids.indexOf("lyglow") >= 0), "");
  // hold again: back to the normal screen, lyric lines removed
  const tOff = T; inputHandler({ key: "start", action: "long" });
  await advance(3000);
  check("hold Start again: lyrics off, the lyric lines are deleted and title/artist are drawn again", deletes.some((d) => d.at >= tOff && d.ids.indexOf("ly1") >= 0 && d.ids.indexOf("lyglow") >= 0) && draws.some((d) => d.at >= tOff && d.ids.indexOf("title") >= 0 && d.ids.indexOf("artist") >= 0) && logs.some((l) => /lyrics off$/.test(l)), "");
  check("turning lyrics off plays a different chime (volume_change)", chimes.length === 2 && chimes[1].body.stock_path === "shared/sounds/volume_change.snd" && chimes[0].body.stock_path !== chimes[1].body.stock_path, JSON.stringify(chimes.map((c) => c.body.stock_path)));
  check("the lyrics delay setting defaults to 100 percent", logs.some((l) => /lyrics delay 100%$/.test(l)), "");
  check("lyrics on: the fill animation is drawn over everything at once; the burst only after the fill and when the lyrics are ready; both removed afterwards", (() => { const fl = draws.filter((d) => d.ids.indexOf("lyfill") >= 0), bu = draws.filter((d) => d.ids.indexOf("lyburst") >= 0); return fl.length >= 1 && fl[0].els[0].path === "animations/ly_fill.anim" && fl[0].els[0].z_index === 10 && fl[0].els[0].loop === false && bu.length >= 1 && bu[0].els[0].path === "animations/ly_burst.anim" && bu[0].els[0].z_index === 12 && bu[0].at - fl[0].at >= 3900 && deletes.some((d) => d.ids.indexOf("lyfill") >= 0) && deletes.some((d) => d.ids.indexOf("lyburst") >= 0); })(), JSON.stringify(draws.filter((d) => d.ids.some((i) => /^ly(fill|load|burst)$/.test(i))).map((d) => [d.at, d.ids[0]])));
  check("while the lyrics are still loading, the loading animation (looped, z 11) is drawn after the fill and before the burst", (() => { const f = draws.find((d) => d.ids.indexOf("lyfill") >= 0), l = draws.find((d) => d.ids.indexOf("lyload") >= 0), b = draws.find((d) => d.ids.indexOf("lyburst") >= 0); return !!l && l.els[0].path === "animations/ly_load.anim" && l.els[0].loop === true && l.els[0].z_index === 11 && l.at >= f.at + 3900 && l.at <= b.at; })(), JSON.stringify(draws.filter((d) => d.ids.some((i) => /^ly(fill|load|burst)$/.test(i))).map((d) => [d.at, d.ids[0]])));
  check("while the request to LRCLIB runs the screen says PULLING (ly_pull.anim, looped, z 11), drawn before the LOADING text; both are cleared at the end", (() => { const p = draws.find((d) => d.ids.indexOf("lypull") >= 0), l = draws.find((d) => d.ids.indexOf("lyload") >= 0); return !!p && p.els[0].path === "animations/ly_pull.anim" && p.els[0].loop === true && p.els[0].z_index === 11 && (!l || p.at <= l.at); })(), JSON.stringify(draws.filter((d) => d.ids.some((i) => /^ly(fill|pull|load|burst)$/.test(i))).map((d) => [d.at, d.ids[0]])));
  const nCalls = lyCalls.length; const reDraws = draws.length; inputHandler({ key: "start", action: "long" }); await advance(14000);
  check("re-entering lyrics on the same song shows the lyric lines after the explosion (not a black outline)", draws.slice(reDraws).some((d) => d.ids.indexOf("ly1") >= 0), JSON.stringify(draws.slice(reDraws).map((d) => [d.at, d.ids.join("+")]).slice(-12)));
  check("the same track is not fetched twice", lyCalls.filter((c) => /Lyric%20Song/.test(c.url)).length === 1, "");
  // a track with no lyrics keeps the normal screen
  const introBefore = draws.filter((d) => d.ids.indexOf("lyfill") >= 0).length;
  lyMode = "404"; track = { id: "TRACKM", name: "Plain Song", artists: ["Solo"], durationMs: 200000, baseMs: 0, baseAt: T, playing: true, isrc: "ISRC8" };
  await advance(12000);
  check("a song switch shows the new song first: the launch animation starts about 3 s after the new title is drawn", (() => { const t = draws.find((d) => d.at >= T - 12000 && d.els.some((e) => e.id === "title" && /Plain Song/i.test(e.text))), f = draws.find((d) => d.at >= T - 12000 && d.ids.indexOf("lyfill") >= 0); return !!t && !!f && f.at - t.at >= 2500 && f.at - t.at <= 4500; })(), JSON.stringify(draws.filter((d) => d.at >= T - 12000 && (d.ids.indexOf("lyfill") >= 0 || d.ids.indexOf("title") >= 0)).map((d) => [d.at, d.ids[0]])));
  await advance(10000);
  check("no lyrics: log says none, and the lyrics layout shows the message (centred where it fits) with the glow", logs.some((l) => /lyrics none for "Plain Song"/.test(l)) && lyLast("ly1").text + " " + lyLast("ly2").text === "You'll have to guess the lyrics" && lyLast("ly1").align === "top_mid" && !!lyLast("lyglow"), JSON.stringify([lyLast("ly1"), lyLast("ly2")]));
  check("switching songs while lyrics are on plays the launch animation again", draws.filter((d) => d.ids.indexOf("lyfill") >= 0).length > introBefore, "");
  // 0.3.113: a song change while the PREVIOUS song's own lyrics fetch is still in flight must cancel that fetch at once
  // (not leave it streaming in the background): two such buffers held together is what pushed the real bar's heap into
  // an out-of-memory crash (jerryscript fatal error 10). See CLAUDE.md. Calls lyricsLoad directly (the exact function the
  // app calls on a song change) so the test is not at the mercy of the launch animation's own timing.
  lyMode = "ok"; lyExtra = 6000;
  ctx.lyricsLoad({ id: "UX", title: "UX Song", firstArtist: "Solo", durationMs: 200000 });
  await advance(500);   // the request for UX has gone out, and will not resolve for about 6 more seconds
  const abortX = ctx.lyrics.abort;
  check("a lyrics lookup gets its own cancellable abort box, and it is in flight", ctx.lyrics.id === "UX" && !!abortX && abortX.stop === false && ctx.lyrics.state === "loading", JSON.stringify([ctx.lyrics.id, ctx.lyrics.state]));
  lyExtra = 0;
  ctx.lyricsLoad({ id: "UY", title: "UY Song", firstArtist: "Solo", durationMs: 200000 });   // a new song's lookup starts while UX's is still pending
  for (let i = 0; i < 20 && ctx.lyrics.state === "loading"; i++) await advance(500);         // UY's own (fast) lookup resolves
  for (let i = 0; i < 20 && !logs.some((l) => /lyrics read 0 bytes, no synced lyrics/.test(l)); i++) await advance(500);   // UX's abandoned fetch reaches its own mock delay
  check("the superseded lookup is cancelled at once (it is not left to read on, 0 bytes) and the new song's own lookup takes over", abortX.stop === true && logs.some((l) => /lyrics read 0 bytes, no synced lyrics/.test(l)) && logs.some((l) => /lyrics \d+ lines for "UY Song"/.test(l)) && ctx.lyrics.id === "UY" && ctx.lyrics.state === "found", JSON.stringify([abortX.stop, ctx.lyrics.id, ctx.lyrics.state, logs.filter((l) => /lyrics read 0 bytes|UY Song/.test(l))]));
  lyMode = "fail1"; const f0 = lyCalls.length; track = { id: "TRACKF", name: "Flaky Song", artists: ["Solo"], durationMs: 200000, baseMs: 0, baseAt: T, playing: true, isrc: "ISRCF" };
  await advance(30000);
  check("a failed lyrics lookup is retried and then found, it never says no lyrics", lyCalls.length - f0 >= 2 && logs.some((l) => /lyrics lookup failed for "Flaky Song"/.test(l)) && logs.some((l) => /lyrics \d+ lines for "Flaky Song"/.test(l)) && !logs.some((l) => /lyrics none for "Flaky Song"/.test(l)), JSON.stringify(logs.filter((l) => /Flaky/.test(l))));
  lyMode = "cut"; const c0 = lyCalls.length; track = { id: "TRACKN", name: "Cut Me (Remix)", artists: ["Solo"], durationMs: 200000, baseMs: 0, baseAt: T, playing: true, isrc: "ISRC7" };
  await advance(14000);
  check("when the first try fails, one retry with the title cut at the first (", lyCalls.length - c0 === 2 && /track_name=Cut%20Me&/.test(lyCalls[lyCalls.length - 1].url), JSON.stringify(lyCalls.slice(c0)));
  inputHandler({ key: "start", action: "long" });   // lyrics off for the rest of the run
  await advance(2000);
  track = { id: "TRACKK", name: "Collab Song", artists: ["Someone", "Kali", "Other Guy"], durationMs: 200000, baseMs: 0, baseAt: T, playing: true, isrc: "ISRC6" };
  await advance(9000);
  check("Kali's collabs show only him: the artist text is just Kali, with the Polish flag", (() => { const a = draws.filter((d) => d.ids.indexOf("artist") >= 0).pop().els.find((e) => e.id === "artist"), f = draws.filter((d) => d.ids.indexOf("flag") >= 0).pop().els.find((e) => e.id === "flag"); return a.text === "Kali" && f.data.indexOf("WWWWWWW") > 0 && f.data.indexOf("RRRRRRR") > 0; })(), JSON.stringify(draws.filter((d) => d.ids.indexOf("artist") >= 0).pop().els.find((e) => e.id === "artist")));

  // debug mode: 4 short Start presses within 10 s toggle lyrics (lyrics are off here); 3 presses, or 4 spread over more than 10 s, do not
  const dbgLogs = () => logs.filter((l) => /debug: 4 Start presses/.test(l)).length;
  check("debug mode setting is read as on", logs.some((l) => /remote control mode on/.test(l)), "");
  for (let i = 0; i < 3; i++) { inputHandler({ key: "start", action: "short" }); await advance(500); }
  await advance(11000);
  for (let i = 0; i < 4; i++) { inputHandler({ key: "start", action: "short" }); await advance(4000); }   // 4 presses 4 s apart: the first has left the 10 s window when the 4th comes
  check("debug mode: 3 quick presses, or 4 presses 4 s apart (over 10 s), do not toggle lyrics", dbgLogs() === 0, "combos " + dbgLogs());
  await advance(11000);
  for (let i = 0; i < 4; i++) { inputHandler({ key: "start", action: "short" }); await advance(2000); }   // 4 presses 2 s apart: inside 10 s
  await advance(1500);
  check("debug mode: 4 Start presses 2 s apart (inside 10 s) toggle lyrics on", dbgLogs() === 1 && logs.slice(-40).some((l) => /lyrics on/.test(l)), JSON.stringify(dbgLogs()));
  inputHandler({ key: "start", action: "long" });   // lyrics off again
  await advance(11000);
  const dbg0 = dbgLogs();
  const dbgPlay = playCalls.length;
  for (let i = 0; i < 4; i++) { inputHandler({ key: "start", action: "short" }); await advance(400); }
  await advance(1500);
  check("debug mode: 4 quick Start presses toggle lyrics on, and each press still sent its play/pause", dbgLogs() - dbg0 === 1 && logs.slice(-12).some((l) => /lyrics on/.test(l)) && playCalls.length - dbgPlay === 4, JSON.stringify([dbgLogs(), playCalls.length - dbgPlay]));
  inputHandler({ key: "start", action: "long" });   // lyrics off again
  await advance(2000);

  // ---- skip guess: the text switches to the song that is coming at the moment of the skip, the poll confirms or corrects ----
  ctx.wheelMode = "skip"; ctx.NEXT_SONG_DELAY_MS = 1500; ctx.SKIP_GUESS = true;
  const titleDraws = (from) => draws.slice(from).filter((d) => d.els.some((e) => e.id === "title")).map((d) => [d.at, d.els.find((e) => e.id === "title").text]);
  track = { id: "CUR", name: "Current", artists: ["Cur Artist"], durationMs: 200000, baseMs: 20000, baseAt: T, playing: true, isrc: "ISRCG" };
  const qBefore = queueCalls.length;
  await advance(22000);
  check("next song: with lyrics OFF the queue is read once per song, in a quiet moment, and the first item is remembered", queueCalls.length === qBefore + 1 && logs.some((l) => /next songs known: \d+, first "Next Song"/.test(l)), JSON.stringify([queueCalls.length - qBefore, logs.filter((l) => /next song/.test(l))]));
  let g0 = draws.length, tg = T, s0 = skipCalls.length;
  inputHandler({ key: "encoder", action: "turn", delta: 1 });
  await advance(120);
  const gd = titleDraws(g0);
  check("skip guess: the title of the next song is drawn within 100 ms of the click, before Spotify has answered", gd.length > 0 && /Next Song/.test(gd[0][1]) && gd[0][0] - tg <= 100 && skipCalls.length === s0 + 1, JSON.stringify([gd, tg, skipCalls.length - s0]));
  check("skip guess: the skip animation is in the SAME draw request as the new title", draws.slice(g0).some((d) => d.ids.indexOf("skipanim") >= 0 && d.ids.indexOf("title") >= 0), JSON.stringify(draws.slice(g0, g0 + 4).map((d) => d.ids)));
  await advance(2400);   // Spotify has not switched yet: the poll after the skip (answered about 2.3 s after the click) still says "Current"
  const staleSeen = logs.some((l) => /ignored \(still the old song after a skip guess\)/.test(l));
  const flipBack = titleDraws(g0).some((x) => /Current/.test(x[1]));
  track = { id: "NEXT1", name: "Next Song", artists: ["Next Artist"], durationMs: 180000, baseMs: 0, baseAt: T, playing: true, isrc: "ISRCQ" };
  await advance(5000);
  check("skip guess: a poll that still reports the old song is ignored (the title does not flip back) and a later poll confirms the guess", staleSeen && !flipBack && logs.some((l) => /skip guess confirmed by the poll/.test(l)), JSON.stringify([staleSeen, flipBack, logs.filter((l) => /skip guess/.test(l)).slice(-3)]));
  // a wrong guess: the poll says it is another song
  track = { id: "CUR", name: "Current", artists: ["Cur Artist"], durationMs: 200000, baseMs: 20000, baseAt: T, playing: true, isrc: "ISRCG" };
  await advance(22000);
  g0 = draws.length;
  inputHandler({ key: "encoder", action: "turn", delta: 1 });
  await advance(150);
  const guessed = titleDraws(g0).some((x) => /Next Song/.test(x[1]));
  track = { id: "TRACKZ", name: "Other Song", artists: ["Z"], durationMs: 150000, baseMs: 0, baseAt: T, playing: true, isrc: "ISRCZ" };
  await advance(4000);
  const lastTitle = titleDraws(g0).slice(-1)[0];
  check("skip guess: when the poll shows another song the screen is corrected to it", guessed && lastTitle && /Other Song/.test(lastTitle[1]) && logs.some((l) => /skip guess corrected by the poll/.test(l)), JSON.stringify([guessed, lastTitle, logs.filter((l) => /skip guess/.test(l)).slice(-2)]));
  // a skip back after 3 s into a song only restarts it, like Spotify
  g0 = draws.length;
  inputHandler({ key: "encoder", action: "turn", delta: -1 });
  await advance(150);
  check("skip guess: previous more than 3 s into a song is a restart (no other song shown)", logs.some((l) => /skip guess: restart of the same song/.test(l)) && !titleDraws(g0).some((x) => !/Other Song/.test(x[1])), JSON.stringify(titleDraws(g0)));
  ctx.NEXT_SONG_DELAY_MS = 1e9;
  await advance(6000);

  // 0.3.115: the button's original functions are restored (hold Start still only toggles lyrics, no power-off test
  // triggers left); the only trigger for power off is idleCheck (AUTO_OFF_MS without a playing track). powerOff asks
  // a phone on the home network (192.168.1.50:8080/sleep, outside the bar's own JS allowlist, triggers a macro there that sends
  // the bar's real off sequence) and does NOTHING ELSE on any outcome but a 2xx: no fallback, no retry of its own (the
  // next try is idleCheck's own next tick, another full AUTO_OFF_MS later if the bar is still silent then).
  const lyBefore = ctx.lyricsOn;
  inputHandler({ key: "start", action: "long" });
  await advance(500);
  check("holding Start only toggles lyrics again (no power-off test trigger left on the button)", ctx.lyricsOn !== lyBefore && powerCalls.length === 0, JSON.stringify([lyBefore, ctx.lyricsOn, powerCalls]));
  inputHandler({ key: "start", action: "long" });   // back off, for the rest of the run
  await advance(500);
  track.playing = false;   // nothing playing: idleCheck's own silence condition
  ctx.cfg = Object.assign({}, ctx.cfg, { autoOffUrl: "http://192.168.1.50:8080/sleep" });   // the address now comes from the setting "Auto off address"
  ctx.autoOffOn = true; ctx.idleSince = 0; ctx.lastPowerAt = 0;
  const runIdle = async () => { for (let ms = 0; ms <= ctx.AUTO_OFF_MS + ctx.AUTO_OFF_CHECK_MS; ms += ctx.AUTO_OFF_CHECK_MS) { ctx.idleCheck(); await advance(ctx.AUTO_OFF_CHECK_MS); } };   // idleTimer itself was only started at app launch, from the setting's value then; called directly here, same function
  sleepStatus = 200;
  await runIdle();
  check("10 minutes of silence asks the phone once, and a 2xx answer is logged as accepted, nothing more sent", powerCalls.length === 1 && powerCalls[0].url === "http://192.168.1.50:8080/sleep" && logs.some((l) => /power off: the phone accepted it \(HTTP 200\)/.test(l)), JSON.stringify([powerCalls, logs.filter((l) => /power off/.test(l))]));
  const pc1 = powerCalls.length;
  ctx.idleSince = 0; ctx.lastPowerAt = 0;
  sleepStatus = 500;
  await runIdle();
  check("a bad answer from the phone (not 2xx) is logged and nothing else is tried", powerCalls.length === pc1 + 1 && logs.some((l) => /power off: the phone answered HTTP 500 .*doing nothing else/.test(l)), JSON.stringify(logs.filter((l) => /power off/.test(l)).slice(-2)));
  const pc2 = powerCalls.length;
  ctx.idleSince = 0; ctx.lastPowerAt = 0;
  sleepStatus = "fail";
  await runIdle();
  check("the phone being unreachable is logged and nothing else is tried either", powerCalls.length === pc2 + 1 && logs.some((l) => /power off: the phone could not be reached .*doing nothing else/.test(l)), JSON.stringify(logs.filter((l) => /power off/.test(l)).slice(-2)));
  ctx.autoOffOn = false; track.playing = true;
  // back pressed: everything released
  inputHandler({ key: "back", action: "short" });
  await advance(20000);
  check("back stops polling and timers", timers.length === 0, "timers left: " + timers.length);

  check("no DELETE ever named an element that was not on the bar (the real bar refuses the whole request)", badDeletes.length === 0, JSON.stringify(badDeletes.slice(0, 4)));
  // LED pulse: exactly BusyClaude's "thinking" pulse in green (sine of period 4500 ms, brightness 0.004 + 0.996 * u^2.4, error diffusion)
  const lg = (t) => parseInt(ctx.ledColorAt(t).slice(3, 5), 16);
  const ideal = (t) => { const u = 0.5 + 0.5 * Math.sin(t / 4500 * 2 * Math.PI); return 255 * (0.004 + 0.996 * Math.pow(u, 2.4)); };
  ctx.ledErr = 0;
  const lseq = []; for (let t = 0; t < 4500; t += 100) lseq.push([t, lg(t)]);
  check("LED pulse: follows BusyClaude's curve (within 1 step of 255), peaks at the top, reaches the bottom, period 4.5 s, colour #00GG00FF",
    lseq.every(([t, v]) => Math.abs(v - ideal(t)) <= 1.01) && Math.max.apply(null, lseq.map((x) => x[1])) >= 254 && Math.min.apply(null, lseq.map((x) => x[1])) <= 2 &&
    Math.abs(lg(4500 * 7) - ideal(0)) <= 1.01 && /^#00[0-9A-F]{2}00FF$/.test(ctx.ledColorAt(1234)), JSON.stringify(lseq.map((x) => x[1])));
  console.log("\npoll log sample:\n" + logs.filter((l) => /poll /.test(l)).slice(0, 4).join("\n"));
  console.log(failed ? "\n" + failed + " FAILED" : "\nALL PASSED");
  process.exit(failed ? 1 : 0);
})();
