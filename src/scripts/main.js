// Busify: Spotify now playing for the BUSY Bar.
// Runs under JerryScript on the bar. Not Node, not a browser. Plain ES5 style on purpose.
// It is a script, not a module: it runs top to bottom once and ends by calling main().

var APP_ID = "app.dacreator.busify";
var LOG = "busify: ";

// ---------- Tunables ----------
var POLL_GAP_MS = 5000;       // while playing: the next poll starts this long after the previous one FINISHES
var POLL_IDLE_MS = 15000;     // gap while paused or nothing is playing (a resume from the phone is noticed up to this late, accepted)
var END_POLL_AFTER_MS = 300;  // one extra poll this long after the predicted end of the song, never sooner than 1 s from now
var VOLUME_REFRESH_MS = 10000; // volume level re-read this often, only while the wheel is in volume mode
var TICK_MS = 1000;           // screen refresh from the last poll, no network
var BAR_MIN_GAP_MS = 800;     // the progress line is sent at most this often (a draw right after a poll would double it)
var MAX_ARTISTS = 10;         // a safety cap on the artist list length
var POLL_SLOW_MS = 3000;       // a poll that took longer than this does not move the song clock
var STALE_MS = 8000;          // a position this far or less behind what is shown counts as stale, not a seek
var TEMPO_DELAY_MS = 3000;    // wait this long after a track change before the tempo lookup, so heavy requests don't land together
var POLL_MAX_BACKOFF_MS = 60000;
var BODY_CAP = 16384;         // never read more than this from Spotify (bytes)
var SCROLL_RATE = 1500;       // pixels per minute for long text: 25 px/s (0.3.38 tried 2400, the owner asked for the old speed back in 0.3.39)
// Scrolling is scheduled by the app, one line at a time (0.3.37). The bar scrolls a line on its own, with no way to
// make two lines take turns, so every line is drawn STATIC and the app starts a single pass on one line at a time:
// the element is redrawn with scroll options and a repeat delay so long that it never repeats by itself (measured on
// the bar: SCROLL_NEVER_MS is accepted and gives exactly one pass; redrawing with a different scroll_start_delay
// starts another pass). The bar moves SCROLL_RATE / 60 pixels per second (measured at 1500: 25 px/s), and a pass moves
// the text by its own width: measured 6.5 px per character for the bold title and 3.8 for the small artist font.
var SCROLL_FIRST_MS = 4000;           // the artist's first pass starts this long after new text appears (owner's spec: 4000 ms)
var TITLE_FIRST_MS = 2000;            // the title's first pass: sooner, owner: "the title takes a bit too long to start scrolling" (0.3.50)
var TITLE_SCROLL_PAUSE_MS = 4000;     // rest after a title pass before it may scroll again (owner's spec: 4000 ms)
var ARTIST_SCROLL_PAUSE_MS = 10000;   // rest after an artist pass before it may scroll again (owner: 10 s)
var SCROLL_PASS_START_MS = 600;       // scroll_start_delay inside a pass (alternates by 1 ms so each redraw differs)
var SCROLL_NEVER_MS = 3600000;        // scroll_repeat_delay: a pass never repeats on its own
var SCROLL_GAP_AFTER_MS = 1500;       // quiet time after a pass before the other line may start
var SCROLL_PX_PER_S = SCROLL_RATE / 60;   // 25 px/s at SCROLL_RATE 1500 px per minute
var PX_PER_CHAR_BOLD = 6.5, PX_PER_CHAR_SMALL = 3.8;
var SCROLL_FADE_END_FRACTION = 0.85;  // the left fade ends at this fraction of the estimated pass
var SCROLL_FADE_NEED_FRACTION = 1.1;  // the left fade is used only from this fraction of the box: between 0.85 and this the text may not really move, and a fade over a still line looks like a glitch
var SCROLL_NEED_FRACTION = 0.85;      // a line counts as long (needs a pass) from this fraction of its box width: errs on the side of scrolling

// Layout on the 72x16 front screen (font heights and positions measured on the bar).
// Measured on the bar: "bold" capitals start 2 rows below y, so y=-2 puts them on the top row.
var TITLE_FONT = "bold", TITLE_Y = -2;   // as in the owner's layout notes: rows 0..8; -3 (0.3.32) cut off the top row of the capitals
var ARTIST_FONT = "small", ARTIST_Y = 7;
var TEXT_W = 62;              // title, artist and progress end at x=61; the equalizer bars are at x=65..70 (x=62..64 stay empty)
var TITLE_W = TEXT_W;         // the equalizer is full height again, so the title keeps clear of it too
var ARTIST_W_SKIP = 52, ARTIST_W_VOLUME = 43;   // artist box width per wheel mode (owner's spec), so it stops before the mode icon
function artistW() { return wheelMode === "volume" ? ARTIST_W_VOLUME : ARTIST_W_SKIP; }
var BAR_Y = 15, BAR_W = TEXT_W;

// Equalizer: one looping animation file per tempo, played by the bar itself (see visualizer-kit/README.md).
var EQ_X = 64;
var EQ_H = 16;               // height of the animation files (src/animations, the originals): the full screen height
var EQ_Y = 16 - EQ_H;        // drawn here, so its bottom stays on the last screen row (y=0 for the full height)
var EQ_FOLD_LOW = 54, EQ_FOLD_HIGH = 130;   // fold tempos into [54, 130)
var EQ_DEFAULT_BPM = 100;                    // used until the tempo arrives, and for songs with no tempo
// Labels (BPM * 10) of the animation files uploaded to the bar: ladder.json entries with label <= 1302.
var LABELS = [540,546,553,560,567,573,580,587,594,601,609,616,623,631,638,646,654,662,670,678,686,694,703,711,719,728,737,746,755,764,773,782,792,801,811,821,831,840,851,861,871,882,893,904,915,924,936,948,958,971,982,993,1000,1007,1019,1031,1043,1054,1068,1081,1093,1107,1119,1134,1147,1161,1174,1190,1205,1217,1232,1247,1263,1277,1293,1302];

var WHITE = "#FFFFFFFF", GREY = "#FFFFFF80", GREEN = "#1DB954FF";

// ---------- State ----------
var stopped = false;
var pollTimer = null;
var pollInFlight = false;     // polls run one at a time
var pollQueued = false;       // a poll was requested while one was in flight: run it when that one finishes
var tickTimer = null;         // 1 s screen refresh
var tempoTimer = null;        // delayed tempo lookup
var endPollTimer = null;      // the one extra poll just after the song should end
var unbindInput = null;
var cfg = null;               // { clientId, clientSecret, refreshToken }
var EQ_BAR_DELAY_DEFAULT_MS = 120;
var barDelayMs = EQ_BAR_DELAY_DEFAULT_MS;   // setting bar_delay_ms: shifts when equalizer bars restart (larger = later). Read once at start. No effect yet: Busify2 has no beat-sync restarts
var accessToken = "";
var accessExpiresAt = 0;
var failures = 0;
var sent = {};                // element id -> JSON last sent (the draw cache)
var barSentAt = 0;              // when a progress element was last sent
var drawing = false;
var extraEls = [];            // one-shot elements (the skip animation) sent with the next draw, outside the cache
var pendingFrame = null;      // latest frame waiting for the in-flight draw
var trackId = "";             // Spotify track id the equalizer file was chosen for
var eqFile = "";              // animation file for that track
var shownId = "", shownMs = 0;    // what the progress bar last showed, to keep it from stepping backwards
var lastTrack = null;         // last poll result for a track, to redraw when the tempo arrives
var onBar = {};               // element ids drawn on the bar and not deleted since (unlike `sent`, survives a cache reset)
var layoutNow = "normal";     // "normal" or "lyrics": which layout the last draw used

// Log lines. Real failures go through console.error (shown as errors in the log); everything else is information
// and goes through console.log.
function note(line, bad) {
  if (bad) console.error(line); else console.log(line);
}
function report(err) {
  console.error(LOG + (err && err.message ? err.message : String(err)));
}

// Action timing. Added 2026-12-04 for the stress test: every user action starts a trace (traceBegin) and the places
// where its effects become visible mark it (traceMark), each mark once, logged as "t <action> <what> <ms> ms" counted
// from the moment the app got the input. Marks: screen (the first draw that includes the action was answered), title (a
// new title was drawn), spotify (the Spotify request was answered), confirmed (a poll showed the new state),
// newtrack (a poll showed the new song), chime / fill / burst / lyrics for the lyrics toggle. Only logs, no behaviour.
var traces = {};
function traceBegin(name) { traces[name] = { t0: Date.now() }; return traces[name]; }
function traceMark(name, what) {
  var t = traces[name];
  if (!t || t[what] !== undefined) return;
  t[what] = Date.now() - t.t0;
  note(LOG + "t " + name + " " + what + " " + t[what] + " ms");
}
function traceOpen() {   // names of the traces whose action has not been drawn yet: a frame built now carries them
  var out = [];
  for (var k in traces) if (traces[k].screen === undefined) out.push(k);
  return out;
}
function traceShown(names, ids) {
  if (!names) return;
  for (var i = 0; i < names.length; i++) {
    traceMark(names[i], "screen");
    if (names[i] === "wheel" && ids.indexOf("title") >= 0) traceMark("wheel", "title");
    if (names[i] === "lyrics" && ids.indexOf("ly1") >= 0) traceMark("lyrics", "lyrics");
  }
}

// ---------- Text helpers ----------

var FOLD = {
  "\u00c0": "A", "\u00c1": "A", "\u00c2": "A", "\u00c3": "A", "\u00c4": "A", "\u00c5": "A", "\u00c6": "AE", "\u00c7": "C",
  "\u00c8": "E", "\u00c9": "E", "\u00ca": "E", "\u00cb": "E", "\u00cc": "I", "\u00cd": "I", "\u00ce": "I", "\u00cf": "I",
  "\u00d0": "D", "\u00d1": "N", "\u00d2": "O", "\u00d3": "O", "\u00d4": "O", "\u00d5": "O", "\u00d6": "O", "\u00d8": "O",
  "\u00d9": "U", "\u00da": "U", "\u00db": "U", "\u00dc": "U", "\u00dd": "Y", "\u00df": "ss",
  "\u00e0": "a", "\u00e1": "a", "\u00e2": "a", "\u00e3": "a", "\u00e4": "a", "\u00e5": "a", "\u00e6": "ae", "\u00e7": "c",
  "\u00e8": "e", "\u00e9": "e", "\u00ea": "e", "\u00eb": "e", "\u00ec": "i", "\u00ed": "i", "\u00ee": "i", "\u00ef": "i",
  "\u00f1": "n", "\u00f2": "o", "\u00f3": "o", "\u00f4": "o", "\u00f5": "o", "\u00f6": "o", "\u00f8": "o",
  "\u00f9": "u", "\u00fa": "u", "\u00fb": "u", "\u00fc": "u", "\u00fd": "y", "\u00ff": "y",
  "\u0141": "L", "\u0142": "l", "\u0152": "OE", "\u0153": "oe", "\u0160": "S", "\u0161": "s", "\u017d": "Z", "\u017e": "z",
  "\u2018": "'", "\u2019": "'", "\u201c": "\"", "\u201d": "\"", "\u2013": "-", "\u2014": "-", "\u2026": "..."
};

// The bar's fonts are printable ASCII plus, as probed on the bar, the multiplication sign U+00D7: in the small font
// it is a symmetric 3x3 X centered on the middle row of the line. allowTimes keeps it (artist line only: it is the
// separator between artists). Everything else is folded, or replaced with "?".
function ascii(s, allowTimes) {
  var out = "";
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    var code = s.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      out += ch;
    } else if (allowTimes && code === 0xd7) {
      out += ch;
    } else if (FOLD[ch] !== undefined) {
      out += FOLD[ch];
    } else if (code >= 0x300 && code <= 0x36f) {
      // combining accent: drop
    } else {
      out += "?";
    }
  }
  out = out.replace(/\?{2,}/g, "?").replace(/^\s+|\s+$/g, "");
  return out.length ? out : " ";
}

var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(s) {
  var out = "";
  for (var i = 0; i < s.length; i += 3) {
    var a = s.charCodeAt(i), b = i + 1 < s.length ? s.charCodeAt(i + 1) : NaN, c = i + 2 < s.length ? s.charCodeAt(i + 2) : NaN;
    out += B64.charAt(a >> 2);
    out += B64.charAt(((a & 3) << 4) | ((isNaN(b) ? 0 : b) >> 4));
    out += isNaN(b) ? "=" : B64.charAt(((b & 15) << 2) | ((isNaN(c) ? 0 : c) >> 6));
    out += isNaN(c) ? "=" : B64.charAt(c & 63);
  }
  return out;
}

// ---------- Drawing ----------
// Each frame is { title, artist, titleColor, artistColor, progress (0..1) }.

// A long line is drawn static (no scroll options) unless scroll says otherwise: "auto" = the bar scrolls it by itself
// (message lines), a number n > 0 = pass n of a pass the app started (see scrollAdvance).
function textEl(id, text, font, y, color, width, z, pauseMs, scroll) {
  var el = { id: id, type: "text", text: text, font: font, color: color, x: 0, y: y, align: "top_left",
             width: width, z_index: z, display: "front" };
  if (scroll === "auto") {
    el.scroll_rate = SCROLL_RATE; el.scroll_start_delay = SCROLL_FIRST_MS; el.scroll_repeat_delay = pauseMs;
  } else if (scroll > 0) {
    el.scroll_rate = SCROLL_RATE; el.scroll_start_delay = SCROLL_PASS_START_MS + (scroll % 2); el.scroll_repeat_delay = SCROLL_NEVER_MS;
  }
  return el;
}

// The one-line-at-a-time scheduler. Called with every frame (the 1 s tick redraws while playing). New text, a new
// artist width (wheel mode) or playing again starts over: both lines static, first pass after SCROLL_FIRST_MS.
// A line that is long enough gets a pass when its rest is over and no other pass (plus SCROLL_GAP_AFTER_MS) is
// running; the line that has been ready longest goes first (the title on a tie). With a short title only the
// artist scrolls, every ARTIST_SCROLL_PAUSE_MS after its pass.
var scrollKey = "", scrollPass = { title: 0, artist: 0 }, scrollReady = { title: 0, artist: 0 }, scrollBusyUntil = 0;
function textPx(text, font) { return text.length * (font === "bold" ? PX_PER_CHAR_BOLD : PX_PER_CHAR_SMALL); }
function scrollAdvance(frame) {
  if (frame.scroll !== true) { scrollKey = ""; scrollPass.title = 0; scrollPass.artist = 0; scrollFade.title.until = 0; scrollFade.artist.until = 0; return; }
  var now = Date.now(), sep = String.fromCharCode(10), key = frame.title + sep + frame.artist + sep + artistW();
  if (key !== scrollKey) {
    scrollKey = key; scrollPass.title = 0; scrollPass.artist = 0; scrollFade.title.until = 0; scrollFade.artist.until = 0;
    scrollReady.title = now + TITLE_FIRST_MS; scrollReady.artist = now + SCROLL_FIRST_MS; scrollBusyUntil = 0;
  }
  if (now < scrollBusyUntil) return;
  var lines = [
    { id: "title", text: frame.title, font: TITLE_FONT, box: TITLE_W, rest: TITLE_SCROLL_PAUSE_MS },
    { id: "artist", text: frame.artist, font: ARTIST_FONT, box: artistW(), rest: ARTIST_SCROLL_PAUSE_MS }
  ], pick = null;
  for (var i = 0; i < lines.length; i++) {
    var L = lines[i];
    if (textPx(L.text, L.font) <= L.box * SCROLL_NEED_FRACTION || scrollReady[L.id] > now) continue;
    if (pick === null || scrollReady[L.id] < scrollReady[pick.id]) pick = L;
  }
  if (pick === null) return;
  var passMs = SCROLL_PASS_START_MS + textPx(pick.text, pick.font) / SCROLL_PX_PER_S * 1000;
  scrollPass[pick.id]++;
  var fadeOk = textPx(pick.text, pick.font) > pick.box * SCROLL_FADE_NEED_FRACTION;
  scrollFade[pick.id].from = now + SCROLL_PASS_START_MS;
  scrollFade[pick.id].until = !fadeOk ? 0 : now + SCROLL_PASS_START_MS + (passMs - SCROLL_PASS_START_MS) * SCROLL_FADE_END_FRACTION;
  scrollBusyUntil = now + passMs + SCROLL_GAP_AFTER_MS;
  scrollReady[pick.id] = now + passMs + pick.rest;
}

// Fade for the right edge of the title: a clear-to-black gradient over its last pixels, above the title text
// (z 3), so letters dim out instead of being cut. It covers only the title rows, not the artist line below.
// The artist's fades cover rows 9..14 only (capitals 9..13, descenders row 14), NOT rows 7..8: those rows belong to the
// descenders of the title (a g, j, p, q or y in the bold font reaches row 8), and a fade over them dimmed the bottom of
// a title letter that stands at the right end of the artist box (0.3.47).
var FADE_W = 8, FADE_H = 9;   // title fades: rows 0..8, the whole title including its descenders (rows 7..8); was 7 rows (0..6) until 0.3.48
var ARTIST_FADE_Y = ARTIST_Y + 2, ARTIST_FADE_H = 6;
function fadeEl(id, y, right, h) {
  return { id: id, type: "rectangle", x: right - FADE_W, y: y, align: "top_left", width: FADE_W, height: h || FADE_H,
           fill: "gradient_h", fill_colors: ["#00000000", "#000000FF"], border_width: 0, z_index: 3, display: "front" };
}
// Left-edge fade, only while that line is scrolling (0.3.40): letters dissolve as they leave on the left, like they
// already do on the right. It is always present and only its colours change (opaque black to clear while active,
// fully clear otherwise), because the draw cache can add or change an element but cannot remove one. Active from
// the moment the text starts to move (a pass starts SCROLL_PASS_START_MS after the redraw) until
// SCROLL_FADE_END_FRACTION of the estimated pass: the estimate runs a little long, and a fade that stays on after the
// text has snapped back to the start would dim its first letters.
var LEFT_FADE_OUT_MS = 2400;   // the left fade dims out over this long after the pass nears its end
var LEFT_FADE_W = 4;   // shorter than the right-edge fade (8): owner asked for much shorter (2, 0.3.41), then "increase it a bit" (4, 0.3.49)
var scrollFade = { title: { from: 0, until: 0 }, artist: { from: 0, until: 0 } };
function leftFadeEl(id, line, y, h) {
  // 0.3.128: the fade no longer switches off in one go (owner saw it pop off): after `until` its opacity ramps down over
  // LEFT_FADE_OUT_MS (the draw runs every second, so that is a few steps).
  var now = Date.now(), f = scrollFade[line], lvl = 0;
  if (f.until > 0 && now >= f.from) lvl = now < f.until ? 1 : Math.max(0, 1 - (now - f.until) / LEFT_FADE_OUT_MS);
  var ah = Math.round(lvl * 255).toString(16).toUpperCase();
  if (ah.length < 2) ah = "0" + ah;
  return { id: id, type: "rectangle", x: 0, y: y, align: "top_left", width: LEFT_FADE_W, height: h || FADE_H,
           fill: "gradient_h", fill_colors: ["#000000" + ah, "#00000000"], border_width: 0, z_index: 3, display: "front" };
}
// The title's right fade exists only while the title is long enough to need scrolling (same test as the scheduler,
// SCROLL_NEED_FRACTION of the box); for a short title it is sent fully clear (the draw cache cannot remove an element).
function titleFadeEl(title) {
  var el = fadeEl("titlefade", 0, TITLE_W);
  if (textPx(title, TITLE_FONT) <= TITLE_W * SCROLL_NEED_FRACTION) el.fill_colors = ["#00000000", "#00000000"];
  return el;
}
function artistFadeEl() { return fadeEl("artistfade", ARTIST_FADE_Y, artistW(), ARTIST_FADE_H); }   // rows 9..14, above the progress line on row 15

// Flags after the artist name, only when the WHOLE artist text is one name from FLAG_ARTISTS (a feature joins names with
// the small x, so it never matches). Owner request 0.3.46 (Puerto Rico, Bad Bunny), widened in 0.3.57 and 0.3.59: the
// owner picked the artists by number from a list I made (tools/latin_artists.txt). An artist with two countries gets
// both flags side by side. Each flag is 7x5 px on rows 9..13 (level with the artist capitals), drawn as one bitmap
// (1 px gap between flags). The element is always present: for any other artist the same element is sent fully
// transparent, because the draw cache can add or change an element but cannot remove one. z 4, above the artist fade.
// Pixel characters: the bar accepts letters like these (tested 0.3.59: R W L S B Y G N all valid) as well as . # - =;
// "m" and "+" are rejected. The colours are my picks for 72x16 LEDs, not official palettes.
var FLAG_Y = ARTIST_Y + 2, FLAG_MAX_END = 55;   // the flags sit 2 px after the name (lyWidth), but must end by x=55 at the latest: a longer name gets them as a badge over the end of the artist box, clear of the mode icon at x=57/58
var FLAG_COLORS = { R: "#CE1126", W: "#FFFFFF", L: "#40A0F0", S: "#75AADB", B: "#0033A0", Y: "#FCD116", G: "#006847", N: "#8C5A2B" };
var FLAGS = {
  PR: ["LRRRRRR", "LLWWWWW", "WLLRRRR", "LLWWWWW", "LRRRRRR"],   // light blue triangle with a white star pixel, red and white stripes
  MX: ["GGWWWRR", "GGWWWRR", "GGWNWRR", "GGWWWRR", "GGWWWRR"],   // vertical green, white, red; a brown pixel for the eagle
  CO: ["YYYYYYY", "YYYYYYY", "YYYYYYY", "BBBBBBB", "RRRRRRR"],
  AR: ["SSSSSSS", "WWWWWWW", "WWWYWWW", "WWWWWWW", "SSSSSSS"],   // light blue and white, a yellow pixel for the sun
  VE: ["YYYYYYY", "YYYYYYY", "BWBWBWB", "RRRRRRR", "RRRRRRR"],   // stars as white pixels in the blue row
  DO: ["BBBWRRR", "BBBWRRR", "WWWWWWW", "RRRWBBB", "RRRWBBB"],   // white cross, blue and red quarters
  CU: ["RBBBBBB", "RRWWWWW", "RWRBBBB", "RRWWWWW", "RBBBBBB"],   // red triangle with a white star pixel, blue and white stripes
  PA: ["WWWWRRR", "WBWWRRR", "WWWWRRR", "BRBBWWW", "BBBBWWW"],   // quarters with a blue and a red star pixel
  ES: ["RRRRRRR", "YYYYYYY", "YYYYYYY", "YYYYYYY", "RRRRRRR"],   // red, yellow, red (1:2:1 on 5 rows is 1:3:1); plain yellow, no coat of arms
  PL: ["WWWWWWW", "WWWWWWW", "WWWWWWW", "RRRRRRR", "RRRRRRR"],   // white over red (halves do not fit 5 rows: 3 white, 2 red)
  SE: ["BBYBBBB", "BBYBBBB", "YYYYYYY", "BBYBBBB", "BBYBBBB"]    // blue with a yellow Nordic cross (uses B, the same blue as Panama's; a lighter Swedish blue would need a new pixel letter, untested on the bar)
};
var FLAG_ARTISTS = {   // 0.3.129: one "|name|name|" string per country (an array of strings costs about three times the heap)
  PR: "|bad bunny|young miko|rauw alejandro|daddy yankee|ozuna|anuel aa|farruko|don omar|wisin|yandel|wisin & yandel|myke towers|jhay cortez|jhayco|omar courtz|lunay|eladio carrion|residente|calle 13|ricky martin|luis fonsi|chayanne|olga tanon|tito el bambino|tego calderon|nengo flow|de la ghetto|brray|jowell & randy|alexis & fido|zion & lennox|chencho corleone|noriel|mora|bryant myers|darell|tony dize|hector lavoe|tito nieves|jennifer lopez|marc anthony|arcangel|plan b|willie colon|nejo|bruno mars|nicky jam|ivy queen|romeo santos|",
  MX: "|peso pluma|thalia|carlos santana|grupo frontera|fuerza regida|becky g|selena gomez|julieta venegas|camila cabello|",
  CO: "|shakira|j balvin|karol g|maluma|feid|ryan castro|camilo|sebastian yatra|juanes|manuel turizo|kali uchis|morat|ovy on the drums|",
  AR: "|bizarrap|duki|paulo londra|nicki nicole|tini|maria becerra|milo j|tiago pzk|mau y ricky|",
  VE: "|danny ocean|arca|mau y ricky|",
  DO: "|ozuna|romeo santos|aventura|juan luis guerra|juan luis guerra 4.40|prince royce|el alfa|rochy rd|tokischa|natti natasha|ivy queen|cardi b|nicky jam|yailin la mas viral|",
  CU: "|celia cruz|camila cabello|pitbull|gente de zona|",
  PA: "|sech|boza|miguel bose|",
  ES: "|rosalia|c. tangana|aitana|quevedo|bad gyal|alejandro sanz|la oreja de van gogh|abraham mateo|saiko|manuel carrasco|david bisbal|julio iglesias|enrique iglesias|miguel bose|",
  SE: "|abba|tove lo|zara larsson|carola|mans zelmerlow|avicii|swedish house mafia|sabaton|refused|kent|veronica maggio|medina|yung lean|seinabo sey|einar|hov1|hakan hellstrom|robyn|samir & viktor|samir and viktor|eric saade|darin|",
  PL: "|kali|"
};
// Order matters for artists with two countries: the first listed is drawn first (left).
var FLAG_ORDER = ["PR", "DO", "CU", "MX", "CO", "VE", "AR", "PA", "ES", "PL", "SE"];
function lowerAscii(s) {
  var out = "";
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    out += c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : s.charAt(i);   // no toLowerCase: unconfirmed on the bar
  }
  return out;
}
function flagCountries(artist) {
  var key = lowerAscii(artist), out = [];
  for (var i = 0; i < FLAG_ORDER.length; i++) {
    if (FLAG_ARTISTS[FLAG_ORDER[i]].indexOf("|" + key + "|") >= 0) out.push(FLAG_ORDER[i]);
  }
  return out;
}
function flagEl(artist) {
  var nl = String.fromCharCode(10), codes = flagCountries(artist), n = codes.length;
  var head, rows = [];
  if (n === 0) {
    head = ["! XPM2", "7 5 1 1", ". c none"];
    rows = [".......", ".......", ".......", ".......", "......."];
  } else {
    var used = {}, w = 7 * n + (n - 1);
    for (var r = 0; r < 5; r++) {
      var line = "";
      for (var k = 0; k < n; k++) {
        var row = FLAGS[codes[k]][r];
        line += (k ? "." : "") + row;
        for (var q = 0; q < row.length; q++) used[row.charAt(q)] = true;
      }
      rows.push(line);
    }
    head = ["! XPM2", w + " 5 " + (1 + countKeys(used)) + " 1", ". c none"];
    for (var ch in used) head.push(ch + " c " + FLAG_COLORS[ch]);
  }
  var width = n === 0 ? 7 : 7 * n + (n - 1);
  return { id: "flag", type: "xpmbitmap", data: head.concat(rows).join(nl), x: Math.min(lyWidth(artist) + 2, FLAG_MAX_END - width), y: FLAG_Y, align: "top_left", opacity: 100, z_index: 4, display: "front" };
}
function countKeys(o) { var n = 0; for (var k in o) n++; return n; }

// Mode icon on rows 9..13 (level with the artist capitals), centred in the 8 px band x=56..63 between the artist line (56 px wide) and the equalizer
// (x=64; column 64 does not draw reliably). The wheel button toggles it. Skip mode: the 5x5 |> at x=58..62 (2 px free
// on the left, 1 on the right: 8 - 5 is odd, and the triangle's narrow tip is on the right, so this looks balanced).
// Volume mode: a speaker (3x5 at x=57..59) and, to its right, a 2-wide level meter (x=61..62) that always shows
// the current volume: lit rows from the bottom, the rest dim, the boundary row in between. 6x5 at x=57..62, 1 px
// free on both sides.
var wheelMode = "skip";
// XPM colors must be #RRGGBB (no alpha), so "dim white" is a grey.
var ICON_SKIP = ["#.#..", "#.##.", "#.###", "#.##.", "#.#.."];   // |> : a bar, then a triangle pointing right
// Skip animation: a pre-rendered file the bar plays once by itself (tools/skipgen.js, uploaded like the equalizer
// files): the arrow leaves through the right edge and re-enters from the left, fading out and in; rewinding is the
// mirror image, leaving left and re-entering from the right. 8x5 px at x=56, rows 9..13, opaque black, it ends on
// the resting dim icon and then STAYS on its last frame, so the app removes the element when it is over.
// SKIP_ANIM_MS is the length of the files (152 frames at 60 fps, printed by tools/skipgen.js). The element is removed
// SKIP_ANIM_TAIL_MS after the animation's end, whatever the wheel does: the animation never depends on how fast or
// how often the wheel is turned. It plays through once at its own fixed speed; a skip made while it is playing in the
// same direction does not restart or cut it, only a skip the other way replaces it with the mirrored one.
var SKIP_ANIM_X = 56, SKIP_ANIM_MS = 2533, SKIP_ANIM_TAIL_MS = 150;
var skipAnimTimer = null, skipAnimDir = 0;   // skipAnimTimer is not null while an animation element is on screen
var ICON_SPEAKER = ["..#", "###", "###", "###", "..#"];
var ICON_Y = 9;    // rows 9..13 (was 10..14 before 0.3.33)
function modeEl() {
  var nl = String.fromCharCode(10), head, rows, x;
  if (wheelMode === "volume") {
    // Two separate bars, filled one after the other: the left bar takes 0..50 %, and only when it is full does
    // the right bar start (50..100 %). 10 steps of 5 rows each; a boundary row is half-lit from 0.5 up.
    var units = volume === null ? 0 : Math.max(0, Math.min(100, volume)) / 100 * 10;
    var cols = [];
    for (var c = 0; c < 2; c++) {
      var lit = Math.max(0, Math.min(5, units - 5 * c));
      cols.push({ full: Math.floor(lit), part: lit - Math.floor(lit) });
    }
    rows = [];
    for (var r = 0; r < 5; r++) {
      var fromBottom = 4 - r, line = ICON_SPEAKER[r] + ".";
      for (var k = 0; k < 2; k++) {
        line += fromBottom < cols[k].full ? "#" : (fromBottom === cols[k].full && cols[k].part >= 0.5 ? "=" : "-");
      }
      rows.push(line);
    }
    // Pixel characters tested against the bar's validator: "m" and "+" are rejected ("must have valid XPM pixel data").
    head = ["! XPM2", "6 5 4 1", ". c none", "# c #808080", "= c #484848", "- c #202020"];
    x = 57;
  } else {
    rows = ICON_SKIP;
    head = ["! XPM2", "5 5 2 1", ". c none", "# c #808080"];
    x = 58;
  }
  return { id: "mode", type: "xpmbitmap", data: head.concat(rows).join(nl), x: x, y: ICON_Y, align: "top_left", opacity: 100, z_index: 5, display: "front" };
}

// The progress line: whole lit pixels ("bar") plus one more pixel ("barf") whose brightness is the fraction of
// that pixel already reached, so the line creeps forward a little every second instead of jumping a pixel
// every few seconds. Both elements are always present (width/alpha change, nothing is added or removed).
var GREEN_RGB = "#FFFFFF";   // the progress line is white (name kept from when it was green)
var TRACK_GREY = "#404040FF";   // the rest of the line, under the white part
function hex2(n) { var h = Math.max(0, Math.min(255, Math.round(n))).toString(16); return h.length < 2 ? "0" + h : h; }
function barEls(progress) {
  var p = Math.max(0, Math.min(1, progress)) * BAR_W;
  var full = Math.min(BAR_W, Math.floor(p));
  var frac = full >= BAR_W ? 0 : p - full;
  return [
    // Black strip on the progress row, under the line (z 1) and above the artist text (z 0): the small font's "j" has a
    // hook pixel on row 15 (measured on the bar: the stem ends on row 14, the hook is on row 15; g, p, q, y stop on
    // row 14), which would merge into the line or float next to it. The strip hides that one pixel.
    { id: "barmask", type: "rectangle", x: 0, y: BAR_Y, align: "top_left", width: BAR_W, height: 1, fill: "solid",
      fill_colors: [TRACK_GREY], border_width: 0, z_index: 1, display: "front" },
    { id: "bar", type: "rectangle", x: 0, y: BAR_Y, align: "top_left", width: Math.max(1, full), height: 1, fill: "solid",
      fill_colors: [full > 0 ? WHITE : GREEN_RGB + "00"], border_width: 0, z_index: 2, display: "front" },
    { id: "barf", type: "rectangle", x: Math.min(full, BAR_W - 1), y: BAR_Y, align: "top_left", width: 1, height: 1, fill: "solid",
      fill_colors: [GREEN_RGB + hex2(frac * 255)], border_width: 0, z_index: 2, display: "front" }
  ];
}

// The equalizer is a single animation element. The bar loops it by itself, so it is sent only when it changes.
// Redrawing it with the same id RESTARTS the animation.
function eqEl(file) {
  return { id: "eq", type: "animation", path: file, x: EQ_X, y: EQ_Y, align: "top_left", display: "front",
           timeout: 0, loop: true, await_previous_end: false, opacity: 100 };
}

// A frame is { title, artist, titleColor, artistColor, progress, eqFile, scroll }. eqFile is null when no
// equalizer should show (paused, nothing playing, messages).
function elementsFor(frame) {
  if (typeof frame.lyric === "string") {   // lyrics layout: only the current lyric line and the progress line
    scrollAdvance({ scroll: false });      // forget the title/artist scrolling; it starts over when the normal screen returns
    var lyr = lyEls(frame.lyric, frame.scroll === true);
    lyr.push(noteEl(frame.lyric.replace(/\s/g, "") === "" && frame.lyricFound === true && !frame.glow));   // static note only while paused; playing, the note is inside the gn_ glow file
    if (frame.glow) lyr.push(glowEl(frame.glow));
    return lyr;
  }
  scrollAdvance(frame);
  var auto = frame.scroll === "auto";
  var els = [
    textEl("title", frame.title, TITLE_FONT, TITLE_Y, frame.titleColor, TITLE_W, 2, TITLE_SCROLL_PAUSE_MS, auto ? "auto" : scrollPass.title),  // above the equalizer, so a descender over a bar stays readable
    textEl("artist", frame.artist, ARTIST_FONT, ARTIST_Y, frame.artistColor, artistW(), 0, ARTIST_SCROLL_PAUSE_MS, auto ? "auto" : scrollPass.artist),
    titleFadeEl(frame.title),
    artistFadeEl(),
    leftFadeEl("titlefadel", "title", 0),
    leftFadeEl("artistfadel", "artist", ARTIST_FADE_Y, ARTIST_FADE_H),
    modeEl(),
    flagEl(frame.artist)
  ].concat(barEls(frame.progress));
  if (frame.eqFile) els.push(eqEl(frame.eqFile));
  return els;
}

// Remove the equalizer. If this fails the cache entry stays, so the next draw tries again.
function clearEq() {
  return fetch("http://localhost/api/display/draw", {
    method: "DELETE",
    body: JSON.stringify({ application_name: APP_ID, element_ids: ["eq"] })
  }).then(function (res) {
    if (res.ok) delete sent.eq;
    else report(new Error("clear eq HTTP " + res.status));
  }, report);
}

// Remove elements of the other layout (title, artist, fades, icon and flag when lyrics start; the lyric lines when
// they end). Never blocks the draw: a failure is logged and the ids are dropped from the books anyway.
function clearIds(ids) {
  return fetch("http://localhost/api/display/draw", {
    method: "DELETE",
    body: JSON.stringify({ application_name: APP_ID, element_ids: ids })
  }).then(function (res) {
    if (!res.ok) report(new Error("clear layout HTTP " + res.status));
  }, report).then(function () {
    for (var i = 0; i < ids.length; i++) { delete sent[ids[i]]; delete onBar[ids[i]]; }
  });
}

// Redrawing an element restarts its scroll, so send only elements that changed.
function draw(frame) {
  if (stopped) return;
  if (frame.tr === undefined) frame.tr = traceOpen();
  if (drawing) { pendingFrame = frame; return; }
  drawing = true;

  var clearFirst = !frame.eqFile && sent.eq !== undefined;
  var layout = typeof frame.lyric === "string" ? "lyrics" : "normal";
  layoutNow = layout;
  var stale = layout === "lyrics" ? NORMAL_IDS : LYRIC_IDS, gone = [];
  for (var g = 0; g < stale.length; g++) if (onBar[stale[g]]) gone.push(stale[g]);
  if (layout === "lyrics" && !frame.glow && onBar.lyglow) gone.push("lyglow");   // paused: no pulsing outline
  (clearFirst ? clearEq() : Promise.resolve()).then(function () {
    return gone.length ? clearIds(gone) : null;
  }).then(function () {
    var changed = [], next = {}, els = elementsFor(frame);
    for (var i = 0; i < els.length; i++) {
      // 0.3.125: while the lyrics animation covers the screen the equalizer is left alone: a redraw of it (the tempo swap
      // comes a few seconds after a song is noticed) showed through on the right side of the green screen, a flicker
      // right before the lyrics (owner). The books keep the old file, so it is sent again if it differs once the animation is gone.
      if (els[i].id === "eq" && introOn && layout === "normal") continue;
      var json = JSON.stringify(els[i]);
      next[els[i].id] = json;
      if (sent[els[i].id] !== json) changed.push(els[i]);
    }
    var extras = extraEls;
    extraEls = [];
    if (layout === "lyrics") extras = [];                      // the lyrics layout never shows the skip icon
    if (layout === "lyrics" && skipAnimOnBar) clearSkipAnim();   // one that is still on the bar (it keeps its last frame) goes now
    for (var xe = 0; xe < extras.length; xe++) changed.push(extras[xe]);
    if (!changed.length) { traceShown(frame.tr, []); return; }
    var onlyBar = true;
    for (var c = 0; c < changed.length; c++) if (changed[c].id !== "bar" && changed[c].id !== "barf") onlyBar = false;
    if (onlyBar && Date.now() - barSentAt < BAR_MIN_GAP_MS) return;   // too soon: the next tick sends it
    var postAt = Date.now();
    return fetch("http://localhost/api/display/draw", {
      method: "POST",
      body: JSON.stringify(ledNow(ledDrawLag) ? { application_name: APP_ID, priority: 50, led_notification_color: ledSent, elements: changed } : { application_name: APP_ID, priority: 50, elements: changed })
    }).then(function (res) {
      if (res.ok) {
        ledDrawLag = Math.round((ledDrawLag * 3 + Math.min(1500, Date.now() - postAt)) / 4);   // how long a draw takes to land: its LED colour is picked for that moment
        if (ledSent) { ledLit = ledSent !== "#000000FF"; ledColor = ledSent; }
        for (var k in next) sent[k] = next[k];
        for (var q = 0; q < changed.length; q++) {
          if (changed[q].id === "skipanim") skipAnimLanded();
          else onBar[changed[q].id] = true;
        }
        var shownIds = [];
        for (var sq = 0; sq < changed.length; sq++) shownIds.push(changed[sq].id);
        traceShown(frame.tr, shownIds);
        if (lyTailFireAt !== 0) {   // a tail swap was waiting: learn how long it took
          var lag = Math.min(LY_TAIL_LAG_MAX, Date.now() - lyTailFireAt);
          lyTailFireAt = 0;
          lyTailLag = Math.round((lyTailLag + lag) / 2);
          note(LOG + "tail swap took " + lag + " ms, next one " + Math.round(lyTailLag * 0.9) + " ms early");
        }
        for (var le = 0; le < changed.length; le++) {   // the equalizer / glow file just started: the LED counts its beats from now
          if (changed[le].id !== "eq" && changed[le].id !== "lyglow") continue;
          var lm = /_(\d+)\.anim$/.exec(changed[le].path || "");
          if (lm) { ledBeatMs = 600000 / Number(lm[1]); ledT0 = postAt + LED_START_LAG_MS; }
        }
        lySchedTails(changed, postAt);
        var lyShown = false;
        for (var ls = 0; ls < changed.length; ls++) if (changed[ls].id === "ly1" || changed[ls].id === "ly2") lyShown = true;
        if (lyShown && frame.lyT !== undefined) {
          var took = Date.now() - postAt;
          lyDrawLag = Math.round((lyDrawLag * 3 + Math.min(LY_LEAD_MAX_MS, took)) / 4);
          if (lyLagLogged < 14 && lastTrack) {   // the first lines of a song: how late did each land against our own clock
            lyLagLogged++;
            var nowLp = positionMs(lastTrack) + (100 - lyricsDelayPct) * LY_PCT_MS;
            note(LOG + "lyric line " + lyLagLogged + " late " + (nowLp - frame.lyT) + " ms (draw took " + took + " ms, lead " + lyLead() + " ms)");
          }
        }
        if (next.bar !== undefined) barSentAt = Date.now();
      } else {
        sent = {};  // a higher-priority app may own the screen: resend everything next time
        lyTailFireAt = 0;
      }
    });
  }).then(null, function (err) {
    sent = {};
    lyTailFireAt = 0;
    report(err);
  }).then(function () {
    drawing = false;
    var p = pendingFrame;
    pendingFrame = null;
    // A frame queued while a draw was in flight was built with an older position (seconds old when the bar is slow):
    // build it again from the track so a lyric line is never sent late.
    if (p && p.track && lastTrack) p = frameFor(lastTrack);
    if (p && !stopped) draw(p);
  });
}

// A draw of just some elements of a frame, sent AT ONCE even while another draw is in flight (the mode icon must not wait
// for the progress bar's draw to be answered). Only those ids that differ from what the bar has; the books are updated
// on success. Everything else of the frame goes through draw() as usual.
function drawNow(frame, ids) {
  if (stopped) return;
  var els = elementsFor(frame), changed = [], jsons = {};
  for (var i = 0; i < els.length; i++) {
    if (ids.indexOf(els[i].id) < 0) continue;
    var json = JSON.stringify(els[i]);
    if (sent[els[i].id] !== json) { changed.push(els[i]); jsons[els[i].id] = json; }
  }
  if (!changed.length) return;
  fetch("http://localhost/api/display/draw", {
    method: "POST",
    body: JSON.stringify(ledNow(ledDrawLag) ? { application_name: APP_ID, priority: 50, led_notification_color: ledSent, elements: changed } : { application_name: APP_ID, priority: 50, elements: changed })
  }).then(function (res) {
    if (!res.ok) { sent = {}; return; }
    for (var k in jsons) { sent[k] = jsons[k]; onBar[k] = true; }
    traceShown(frame.tr, ids);
  }, report);
}

function showMessage(line1, line2) {
  draw({ title: ascii(line1), artist: ascii(line2 || ""), titleColor: WHITE, artistColor: GREY, progress: 0, eqFile: null, scroll: "auto" });
}

// ---------- Settings ----------

function loadConfig() {
  return fetch("http://localhost/api/apps/settings?app_id=" + APP_ID).then(function (res) {
    if (!res.ok) throw new Error("settings HTTP " + res.status);
    return res.json();
  }).then(function (doc) {
    var v = (doc && doc.values) || {};
    return {
      clientId: typeof v.client_id === "string" ? v.client_id : "",
      clientSecret: typeof v.client_secret === "string" ? v.client_secret : "",
      refreshToken: typeof v.refresh_token === "string" ? v.refresh_token : "",
      barDelay: typeof v.bar_delay_ms === "string" ? v.bar_delay_ms : "",
      lyricsDelay: typeof v.lyrics_delay_pct === "string" ? v.lyrics_delay_pct : "",
      debug: v.debug_mode === true,
      led: v.timed_leds !== false,
      autoOffUrl: typeof v.auto_off_url === "string" ? v.auto_off_url.replace(/^\s+|\s+$/g, "") : ""
    };
  });
}

// ---------- Spotify ----------

// Read a response as text, never more than `cap` bytes. Servers may not report a size,
// so stream when the runtime allows it and cancel as soon as the cap is passed.
// UNVERIFIED: whether this runtime has res.body.getReader / TextDecoder. The fallback is res.text().
function readCapped(res, cap) {
  var len = 0;
  try { len = parseInt(res.headers.get("content-length") || "0", 10) || 0; } catch (e) { len = 0; }
  if (len > cap) return Promise.reject(new Error("response too big: " + len));

  if (res.body && typeof res.body.getReader === "function" && typeof TextDecoder === "function") {
    var reader = res.body.getReader();
    var decoder = new TextDecoder();
    var text = "", total = 0;
    var step = function () {
      return reader.read().then(function (r) {
        if (r.done) return text + decoder.decode();
        total += r.value.length;
        if (total > cap) {
          try { reader.cancel(); } catch (e) {}
          throw new Error("response over cap");
        }
        text += decoder.decode(r.value, { stream: true });
        return step();
      });
    };
    return step();
  }
  return res.text().then(function (t) {
    if (t.length > cap) throw new Error("response too big: " + t.length);
    return t;
  });
}

function refreshAccessToken() {
  var body = "grant_type=refresh_token&refresh_token=" + encodeURIComponent(cfg.refreshToken);
  var headers = { "Content-Type": "application/x-www-form-urlencoded" };
  if (cfg.clientSecret) {
    headers["Authorization"] = "Basic " + base64(cfg.clientId + ":" + cfg.clientSecret);
  } else {
    body += "&client_id=" + encodeURIComponent(cfg.clientId);
  }
  return fetch("https://accounts.spotify.com/api/token", { method: "POST", headers: headers, body: body })
    .then(function (res) {
      if (!res.ok) {
        // Spotify explains a refusal in a small JSON body (error, error_description). Never log secrets.
        return readCapped(res, 1024).then(function (t) {
          var why = "";
          try { var e = JSON.parse(t); why = " " + (e.error || "") + ": " + (e.error_description || ""); } catch (x) {}
          throw new Error("token HTTP " + res.status + why + " (id len " + cfg.clientId.length +
            ", secret len " + cfg.clientSecret.length + ", refresh len " + cfg.refreshToken.length + ")");
        });
      }
      return readCapped(res, 4096);
    }).then(function (text) {
      var j = JSON.parse(text);
      if (!j.access_token) throw new Error("token reply has no access_token");
      accessToken = j.access_token;
      accessExpiresAt = Date.now() + Math.max(60, (j.expires_in || 3600) - 60) * 1000;
      // Spotify may rotate the refresh token. Settings are read-only for an app, so keep it for this run only.
      if (j.refresh_token) cfg.refreshToken = j.refresh_token;
    });
}

function ensureToken() {
  if (accessToken && Date.now() < accessExpiresAt) return Promise.resolve();
  return refreshAccessToken();
}

// Resolves to { state: "nothing" } or { state: "track", playing, title, artist, progress } or
// { state: "retry", afterMs } on rate limiting.
function fetchNowPlaying(isRetry) {
  return ensureToken().then(function () {
    return fetch("https://api.spotify.com/v1/me/player/currently-playing?additional_types=episode", {
      headers: { "Authorization": "Bearer " + accessToken }
    });
  }).then(function (res) {
    if (res.status === 204) return { state: "nothing" };
    if (res.status === 401 && !isRetry) {
      accessToken = "";
      return fetchNowPlaying(true);
    }
    if (res.status === 429) {
      var wait = 30;
      try { wait = parseInt(res.headers.get("retry-after") || "30", 10) || 30; } catch (e) {}
      return { state: "retry", afterMs: wait * 1000 };
    }
    if (!res.ok) throw new Error("player HTTP " + res.status);
    return readCapped(res, BODY_CAP).then(function (text) {
      var j = JSON.parse(text);
      text = null;  // drop the big string early
      var item = j.item;
      if (!item) {
        // A 200 answer with no item: the AI DJ talking (and ads). Seen on the bar with the DJ on: type=track and
        // playing=false, so is_playing cannot be used to tell it from silence (0.3.51 trusted it and still said
        // "Nothing playing"). A real "nothing playing" comes as 204 (no content), handled above.
        note(LOG + "no item: type=" + j.currently_playing_type + " playing=" + j.is_playing);
        return { state: "talk", kind: j.currently_playing_type };
      }
      var artist = "", firstArtist = "";
      if (item.artists && item.artists.length) {
        // All artists, separated by a small x (U+00D7, drawn as a symmetric 3x3 X). The text scrolls by itself when it is wider than the screen.
        var names = [];
        for (var a = 0; a < item.artists.length && a < MAX_ARTISTS; a++) {
          if (item.artists[a].name) names.push(item.artists[a].name);
        }
        firstArtist = names.length ? names[0] : "";
        artist = names.join(" \u00d7 ");   // written as an escape so the file stays plain ASCII
        for (var k = 0; k < names.length; k++) {
          if (lowerAscii(names[k]) === "kali") { artist = names[k]; break; }   // all of his songs are collabs: show only him (and his flag)
        }
      } else if (item.show && item.show.name) {
        artist = item.show.name;
      }
      var dur = item.duration_ms || 0;
      return {
        state: "track",
        progressMs: j.progress_ms || 0,
        durationMs: dur,
        id: typeof item.id === "string" ? item.id : "",
        isTrack: item.type === "track",
        isrc: (item.external_ids && typeof item.external_ids.isrc === "string") ? item.external_ids.isrc : "",
        playing: j.is_playing === true,
        title: item.name || "",
        artist: artist,
        firstArtist: firstArtist,
        progress: dur > 0 ? Math.max(0, Math.min(1, (j.progress_ms || 0) / dur)) : 0
      };
    });
  });
}

// ---------- Tempo and equalizer file ----------

// Fold a tempo into [54, 130) (fast songs feel like half time) and pick the nearest uploaded file.
// No tempo means the default. Returns e.g. "animations/eq_1198.anim" (the files ship inside the app package).
function pickFile(tempo) {
  var t = tempo > 0 ? tempo : EQ_DEFAULT_BPM;
  while (t < EQ_FOLD_LOW) t *= 2;
  while (t >= EQ_FOLD_HIGH) t /= 2;
  var best = LABELS[0];
  for (var i = 0; i < LABELS.length; i++) {
    if (Math.abs(LABELS[i] / 10 - t) < Math.abs(best / 10 - t)) best = LABELS[i];
  }
  return "animations/eq_" + best + ".anim";
}

// Tempo source: ReccoBeats (free, no key). It is sent the played track's Spotify id, and its ISRC as a
// fallback: the owner approved this third party. Spotify's own tempo endpoints are closed to this app.
// ReccoBeats answers are small, so res.json() is safe here.
function queryTempo(key) {
  return fetch("https://api.reccobeats.com/v1/audio-features?ids=" + encodeURIComponent(key), {
    headers: { "Accept": "application/json" }
  }).then(function (res) {
    if (!res.ok) throw new Error("tempo HTTP " + res.status);
    return res.json();
  }).then(function (j) {
    var list = (j && j.content) || [];
    for (var i = 0; i < list.length; i++) {
      if (typeof list[i].tempo === "number" && list[i].tempo > 0) return list[i].tempo;
    }
    return null;
  });
}

// Resolves to a tempo in BPM, or null when there is none.
function lookupTempo(id, isrc) {
  return queryTempo(id).then(function (t) {
    if (t !== null || !isrc) return t;
    return queryTempo(isrc);
  });
}

// ---- Switching the text at the moment of a skip (owner 2026-12-04: "the bar knows what song is coming next, switch the
// text as soon as one skips, no waiting for a poll, then update with a poll if it is wrong") ----
// nextSong: the queue's first item, read once per song in a quiet moment.
// trackHistory: the last songs, for a skip back. On a skip the screen shows that song at once (a "guess": lastTrack.guess),
// the Spotify request goes out as before, and the poll that follows confirms it or corrects it. While Spotify is still
// switching, a poll that reports the OLD song is ignored for SKIP_HOLD_MS (skipHold) so the title does not flip back.
var SKIP_GUESS = true;   // false: no switching at the moment of a skip, the screen waits for the poll as before
var lySkipHold = false, lySkipHoldTimer = null;   // set by a skip while lyrics mode is on: the normal view shows until the new song is known
var HISTORY_MAX = 1, trackHistory = [], NEXT_SONG_DELAY_MS = 3000, SKIP_HOLD_MS = 4000, SKIP_RESTART_MS = 3000;
var nextSong = { forId: "", list: [] }, nextSongTimer = null, nextSongBusy = false, nextSongTries = 0, skipHold = null;
function historyPush(t) {
  trackHistory.push({ id: t.id, title: t.title, artist: t.artist, firstArtist: t.firstArtist, durMs: t.durationMs });
  if (trackHistory.length > HISTORY_MAX) trackHistory.shift();
}
function nextSongSoon(ms) {
  if (nextSongTimer !== null) clearTimeout(nextSongTimer);
  nextSongTries = 0;
  nextSongTimer = setTimeout(nextSongRun, ms);
}
function nextSongRun() {
  nextSongTimer = null;
  if (stopped || !lastTrack || !lastTrack.isTrack || !lastTrack.playing || lastTrack.guess) return;
  var cur = lastTrack.id;
  if (nextSong.forId === cur && nextSong.list.length) return;   // once per song, again when the list ran out
  if (pollInFlight || nextSongBusy || tempoBusy || tempoTimer !== null || introOn || introWait || queuedSkips > 0 ||
      (lyrics.id === cur && lyrics.state === "loading")) {   // a quiet moment only (0.3.113: also while the current song's own lyrics lookup is in flight)
    if (++nextSongTries <= 6) nextSongTimer = setTimeout(nextSongRun, 2000);
    return;
  }
  nextSong = { forId: cur, list: [] };
  nextSongBusy = true;
  qNext().then(function (q) {
    if (q && q.length && q[0].id !== cur) { nextSong.list = q; note(LOG + "next songs known: " + q.length + ", first \"" + ascii(q[0].title) + "\""); }
    else note(LOG + "next song: " + (q ? "queue head is the current song" : "none found"));
  }).then(null, report).then(function () { nextSongBusy = false; });
}
// A skip: show the song that will play at once. Returns without doing anything when it is not known.
function skipGuess(dir) {
  if (!SKIP_GUESS || stopped || !lastTrack || !lastTrack.isTrack) return false;
  var now = Date.now(), pos = positionMs(lastTrack), g = null;
  if (lastTrack.guess) pos = Math.max(0, pos - 3000);   // a guessed song only starts when Spotify has switched, about 2 to 3 s after the click: "previous" within 3 s of that goes back a song
  if (dir > 0) {
    if (nextSong.list.length && nextSong.forId === lastTrack.id) g = nextSong.list[0];
  } else if (pos > SKIP_RESTART_MS) {   // Spotify's rule: "previous" after 3 s only restarts the song
    lastTrack.progressMs = 0; lastTrack.at = now; shownMs = 0;
    skipHold = { id: lastTrack.id, oldId: lastTrack.id, restart: true, t0: now, until: now + SKIP_HOLD_MS };
    note(LOG + "skip guess: restart of the same song");
    scheduleEndPoll(lastTrack);
    draw(frameFor(lastTrack));
    return true;
  } else if (trackHistory.length) {
    var h = trackHistory[trackHistory.length - 1];
    g = { id: h.id, title: h.title, artist: h.artist, firstArtist: h.firstArtist, durMs: h.durMs };
  }
  if (!g) { note(LOG + "skip guess: next song not known, waiting for the poll"); return false; }
  var r = { state: "track", progressMs: 0, durationMs: g.durMs, id: g.id, isTrack: true, isrc: "", playing: lastTrack.playing,
            title: g.title, artist: g.artist, firstArtist: g.firstArtist || g.artist, progress: 0, at: now, guess: true };
  skipHold = { id: g.id, oldId: lastTrack.id, restart: false, t0: now, until: now + SKIP_HOLD_MS };
  if (dir < 0) { trackHistory.pop(); r.back = true; }   // that song is current again
  nextSong = dir > 0 ? { forId: g.id, list: nextSong.list.slice(1) } : { forId: "", list: [] };   // the rest of the list serves the next skip at once
  note(LOG + "skip guess: " + (dir > 0 ? "next" : "previous") + " \"" + ascii(g.title) + "\"");
  onNewTrack(r);
  lastTrack = r;
  scheduleEndPoll(r);
  draw(frameFor(r));
  return true;
}

// Called when a new track id shows up: use the default file at once, then look the tempo up ONCE for this
// track id, in the background, a few seconds later so two heavy requests do not land together. The file is
// swapped when the answer arrives (that restarts the animation, which is expected).
function lySkipHoldEnd() {
  if (lySkipHoldTimer !== null) { clearTimeout(lySkipHoldTimer); lySkipHoldTimer = null; }
  lySkipHold = false;
}
function onNewTrack(r) {
  traceMark("wheel", "newtrack");
  lySkipHoldEnd();
  lyLagLogged = 0;
  if (lastTrack && lastTrack.isTrack && lastTrack.id && lastTrack.id !== r.id && !(r.guess && r.back)) historyPush(lastTrack);   // going back (a guess) must not push the song we leave
  if (r.isTrack && !r.guess) nextSongSoon(NEXT_SONG_DELAY_MS);
  else if (r.isTrack) nextSongSoon(NEXT_SONG_DELAY_MS + 2000);
  trackId = r.id;
  eqFile = pickFile(null);
  if (lyricsOn) {   // a new song replays the launch animation while lyrics are on, after the song has been on screen a few seconds
    introStop();
    if (r.isTrack) {
      introWait = true;   // the normal screen of the new song until the animation starts
      introDelayTimer = setTimeout(function () {
        introDelayTimer = null;
        introWait = false;
        if (lyricsOn && lastTrack && lastTrack.id === r.id) introStart();
        else if (lastTrack) draw(frameFor(lastTrack));
      }, INTRO_SONG_DELAY_MS);
    }
  }
  lyricsSchedule(r);
  if (tempoTimer !== null) { clearTimeout(tempoTimer); tempoTimer = null; }
  if (!r.id || !r.isTrack) {
    note(LOG + "no tempo lookup for this item");
    return;
  }
  var wanted = r.id, isrc = r.isrc;
  if (tempoKnown.hasOwnProperty(wanted)) {   // already looked up earlier in this run: no request, the file is right from the start
    eqFile = pickFile(tempoKnown[wanted]);
    note(LOG + "tempo " + (tempoKnown[wanted] === null ? "none" : tempoKnown[wanted]) + " (" + wanted + ") from memory -> " + eqFile);
    return;
  }
  tempoTimer = setTimeout(function () { runTempo(wanted, isrc); }, TEMPO_DELAY_MS);
}

// Tempos already looked up (song id -> BPM or null), the last 40: a song that comes back needs no new request.
var tempoKnown = {}, tempoOrder = [];
function tempoRemember(id, tempo) {
  if (!tempoKnown.hasOwnProperty(id)) {
    tempoOrder.push(id);
    if (tempoOrder.length > 3) delete tempoKnown[tempoOrder.shift()];
  }
  tempoKnown[id] = tempo;
}

function runTempo(wanted, isrc) {
  tempoTimer = null;
  if (stopped || trackId !== wanted) return;  // the track changed while we waited
  if (nextSongBusy) { tempoTimer = setTimeout(function () { runTempo(wanted, isrc); }, 1500); return; }   // one request at a time
  tempoBusy = true;
  lookupTempo(wanted, isrc).then(null, function (err) {
    report(err);
    return null;
  }).then(function (tempo) {
    tempoBusy = false;
    tempoRemember(wanted, tempo);
    if (stopped || trackId !== wanted) return;
    eqFile = pickFile(tempo);
    note(LOG + "tempo " + (tempo === null ? "none" : tempo) + " (" + wanted + ") -> " + eqFile);
    if (lastTrack && lastTrack.id === wanted) draw(frameFor(lastTrack));
  });
}

// Position now = the position at the last poll plus the time since that poll, only while playing.
function positionMs(r) {
  var pos = r.progressMs + (r.playing ? Date.now() - r.at : 0);
  if (r.durationMs > 0 && pos > r.durationMs) pos = r.durationMs;
  return pos < 0 ? 0 : pos;
}

// The screen for a track. The equalizer shows only while the song is playing.
function frameFor(r) {
  // Spotify's position is often a little stale, so a fresh poll can land slightly behind what is already shown.
  // Never step the bar backwards for a small difference; a real seek back (STALE_MS or more) is followed.
  var pos = positionMs(r);
  if (r.id === shownId && shownMs > pos && shownMs - pos < STALE_MS) pos = shownMs;
  shownId = r.id;
  shownMs = pos;
  var showLyrics = lyricsOn && !lySkipHold && !introOn && !introWait && lyrics.id === r.id && (lyrics.state === "found" || lyrics.state === "none");
  lyLineTimerClear();   // set again below when this frame shows lyrics
  var f = {
    track: true,   // built from a track: a queued copy is rebuilt with a fresh position before it is sent
    title: ascii(r.title),
    artist: ascii(r.artist, true),
    titleColor: r.playing ? WHITE : GREY,
    artistColor: GREEN,  // same green as the progress bar
    progress: r.durationMs > 0 ? pos / r.durationMs : 0,
    eqFile: r.playing && !showLyrics ? eqFile : null,
    scroll: !!r.playing   // true while playing (scrolling is scheduled by scrollAdvance); false: paused text is static
  };
  if (showLyrics) {
    var lp = pos + (100 - lyricsDelayPct) * LY_PCT_MS + (r.playing ? lyLead() : 0);   // the line that will be current when this draw lands
    f.lyric = lyrics.state === "found" ? lyLineAt(lyrics.lines, lp) : NO_LYRICS_TEXT;   // no lyrics: the message, all song long
    if (lyrics.state === "found") { f.lyT = lyStartAt(lyrics.lines, lp); lyScheduleLine(lyrics.lines, lp, r.playing); }
    f.lyricFound = lyrics.state === "found";
    // the glow file of the same tempo as the equalizer file; on a blank line of found lyrics the gn_ file, whose frames also
    // hold the double note pulsing opposite to the outline (one lit at a time, locked together inside the file)
    f.glow = r.playing ? eqFile.replace("eq_", f.lyricFound && f.lyric.replace(/\s/g, "") === "" ? "gn_" : "gl_") : null;
  }
  return f;
}

// ---------- Lyrics ----------
// Hold Start turns lyrics mode on or off (off at every app start). With it on and timed lyrics found for the playing
// track, the screen shows only the progress line and the current lyric line. While they load, or if there are none,
// the normal screen stays up. Source: LRCLIB (lrclib.net), free, no key; owner approved. After the mode is switched on
// it is sent the track title, the first artist and the duration, once per track id.
// MEMORY: the bar's JS heap is small and LRCLIB answers carry a huge "lyricsfile" field after the lyrics. Never read a
// whole answer (r.json() on 41 KB and a content-length cap both crashed the bar in the old Busify): lyGet streams the
// body and cancels as soon as the whole "syncedLyrics" value has arrived (about 3 to 7 KB in).
var lyricsDelayPct = 100;     // setting lyrics_delay_pct: lyric timing against the music; each percent under 100 shows a line LY_PCT_MS sooner, over 100 later
var LY_PCT_MS = 50;
var LYRICS_DELAY_MS = 1000;   // lookup this long after a track change or toggle, so it does not land with the Spotify and tempo requests
var LY_CAP = 20000;           // give up after this many bytes buffered (0.3.113: lowered from 24000, OOM crash fix: see below)
var LY_BOX_X = 1, LY_BOX_W = 70;   // inside the outline (columns 0 and 71)
var LY_FIT_W = 70;            // a line up to this wide is centred and does not scroll; wider ones never reach columns 0 or 71 (the outline)
var LY_CLIP_PX = 4;           // a line over the box by this much or less is NOT scrolled: it stays left-aligned and its last pixels are clipped (a scroll of 2 px and a tail that drops a letter would be worse)
var lyShown = { ly1: "", ly2: "" };            // the text each lyric element showed last: a new text starts that line afresh
var lyTail = { ly1: false, ly2: false };       // true once the line has scrolled far enough to show its end: it then stays there
var lyTailTimers = { ly1: null, ly2: null };
var LY_RATE = 1200;           // lyric scroll speed, pixels per minute (20 px/s)
var NO_LYRICS_TEXT = "You'll have to guess the lyrics";
var lyricsOn = false;
var lyrics = { id: "", state: "", lines: [] };   // state: "" none yet, "loading", "found", "none"; phase while loading: "pull" (request running) or "load" (answer in, being read)
var lyricsTimer = null;
var NORMAL_IDS = ["title", "artist", "titlefade", "artistfade", "titlefadel", "artistfadel", "mode", "flag", "barmask", "bar", "barf"];
var LYRIC_IDS = ["ly1", "ly2", "lyglow", "lynote"];

var LYM = { "\u00a1": "!", "\u00bf": "?" };
// ASCII only: accents folded (FOLD), inverted ! and ? to plain, curly quotes, dashes and the ellipsis as in FOLD,
// every other non-ASCII character dropped.
function lyAscii(s) {
  if (/^[\x20-\x7e]*$/.test(s)) return s.replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
  var out = "";
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i), code = s.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) out += ch;
    else if (LYM[ch] !== undefined) out += LYM[ch];
    else if (FOLD[ch] !== undefined) out += FOLD[ch];
  }
  return out.replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
}

// LRC text to [{ t (ms), text }] sorted by time. A line may carry several timestamps.
// 0.3.120: no regular expressions per line. Measured on the real bar: the regex version took 1.5 to 2.6 s for 61 to 73
// lines (the whole app and the bar's network stood still meanwhile: lyric draws 3 to 8 s late, "Inactivity timeout").
function lyAsciiFast(s) {   // true when every character is printable ASCII, with no double, leading or trailing space
  var n = s.length, prev = 32;
  if (n === 0) return true;
  if (s.charCodeAt(0) === 32 || s.charCodeAt(n - 1) === 32) return false;
  for (var i = 0; i < n; i++) {
    var c = s.charCodeAt(i);
    if (c < 32 || c > 126 || (c === 32 && prev === 32)) return false;
    prev = c;
  }
  return true;
}
// One LRC row ("[mm:ss.xx][mm:ss.xx]text") appended to out as { t, text } for each timestamp; returns false when a row
// makes `out` unsorted. Rows without a timestamp ([ar:...] and the like) add nothing.
function lyRow(ln, out) {
  var pos = 0, times = [], n = ln.length, ok = true;
  while (pos < n && ln.charCodeAt(pos) === 91) {   // "["
    var e = ln.indexOf("]", pos);
    if (e < 0) break;
    var tag = ln.slice(pos + 1, e), c = tag.indexOf(":");
    var mm = c > 0 ? parseInt(tag.slice(0, c), 10) : NaN;
    if (isNaN(mm) || mm < 0) { times = []; break; }
    var rest = tag.slice(c + 1), d = rest.indexOf("."), d2 = rest.indexOf(":");
    if (d < 0 || (d2 >= 0 && d2 < d)) d = d2;
    var ss = parseInt(d >= 0 ? rest.slice(0, d) : rest, 10);
    if (isNaN(ss)) { times = []; break; }
    var ms = 0;
    if (d >= 0) { var fr = parseInt((rest.slice(d + 1) + "00").slice(0, 3), 10); ms = isNaN(fr) ? 0 : fr; }
    times.push(mm * 60000 + ss * 1000 + ms);
    pos = e + 1;
  }
  if (!times.length) return ok;
  while (pos < n && (ln.charCodeAt(pos) === 32 || ln.charCodeAt(pos) === 9)) pos++;
  var raw = ln.slice(pos), cr = String.fromCharCode(13);
  if (raw.indexOf(cr) >= 0) raw = raw.split(cr).join("");
  // Some LRCLIB entries are bilingual: "original^translation" on one line (seen for LATINA FOREVA). Keep the original.
  var caret = raw.indexOf("^");
  if (caret >= 0) raw = raw.slice(0, caret);
  var text = lyAsciiFast(raw) ? raw : lyAscii(raw);
  for (var k = 0; k < times.length; k++) {
    if (out.length && out[out.length - 1].t > times[k]) ok = false;
    out.push({ t: times[k], text: text });
  }
  return ok;
}

// Timing of the lyric lines (owner 2026-12-04: the first few lines were out of sync, later ones fine).
// 1) lead: a draw takes some time to land on the bar (early in a song, with the lookups and animations, seconds), so the
//    line chosen is the one that will be current when the draw lands: position + a share of the recent draw time.
// 2) the next line change gets its own timer, so a line no longer waits for the next 1 s tick.
var LY_LEAD_FRACTION = 0.6, LY_LEAD_MAX_MS = 1500, lyDrawLag = 150, lyLineTimer = null, lyLagLogged = 0;
function lyLead() { return Math.round(Math.min(LY_LEAD_MAX_MS, lyDrawLag) * LY_LEAD_FRACTION); }
function lyLineTimerClear() { if (lyLineTimer !== null) { clearTimeout(lyLineTimer); lyLineTimer = null; } }
function lyStartAt(lines, pos) {   // start time of the line being sung at pos, -1 before the first line
  var t = -1;
  for (var i = 0; i < lines.length; i++) { if (lines[i].t > pos) break; t = lines[i].t; }
  return t;
}
function lyScheduleLine(lines, pos, playing) {
  if (!playing || stopped) return;
  var next = -1;
  for (var i = 0; i < lines.length; i++) if (lines[i].t > pos) { next = lines[i].t; break; }
  if (next < 0) return;
  var wait = next - pos;
  if (wait > 10000) return;   // far away: the 1 s ticks come back here anyway
  lyLineTimer = setTimeout(function () {
    lyLineTimer = null;
    if (!stopped && lastTrack && lastTrack.playing) draw(frameFor(lastTrack));
  }, wait < 30 ? 30 : wait);
}

// The text of the line being sung at pos (ms): the last line that has started. "" before the first line.
function lyLineAt(lines, pos) {
  var text = "";
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].t > pos) break;
    text = lines[i].text;
  }
  return text;
}

// Widths in pixels of the characters 32..126 in the bar's small font (advance, including the 1 px gap after the
// glyph), measured on the bar by drawing each character before a "|" and reading the screen. They give exact line
// widths, for centring, for splitting and for the scroll timing.
var LYW = "22464552334423234344444444234444555555555245465555554546444333446444443442342644443434464444245";
function lyWidth(s) {
  var w = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i) - 32;
    w += c >= 0 && c < 95 ? LYW.charCodeAt(c) - 48 : 4;
  }
  return w > 0 ? w - 1 : 0;   // no gap after the last glyph
}

// The lyric text lives INSIDE the outline: x=1..70 (the outline is column 0 and 71), rows 1..14 (rows 0 and 15).
// A line that fits LY_BOX_W is split in two only when it does not: at the space that makes the wider half the
// narrowest (by pixels).
function lySplit(text) {
  if (lyWidth(text) <= LY_BOX_W) return [text];
  var best = -1, bestW = 100000;
  for (var i = 0; i < text.length; i++) {
    if (text.charAt(i) !== " ") continue;
    var m = Math.max(lyWidth(text.slice(0, i)), lyWidth(text.slice(i + 1)));
    if (m < bestW) { bestW = m; best = i; }
  }
  if (best < 0) return [text];
  return [text.slice(0, best), text.slice(best + 1)];
}

// The glow: a green outline around the whole display, pulsing at the song's tempo, in place of the progress line
// (tools/glowgen.js, one looping file per tempo like the equalizer's, uploaded after every install). A full-screen
// animation with an opaque black inside, under the lyric text (z 1 against the text's 2). Not drawn while paused.
// A double musical note (beamed eighth notes, 10x9, white) in the middle while the lyrics are flashing the outline but
// there is no line to show (an instrumental gap). The bar's fonts have no such glyph, so it is a bitmap; always part of
// the lyrics frame (fully transparent when not wanted: the draw cache cannot remove an element).
var NOTE_ROWS = ["..########", "..########", "..#......#", "..#......#", "..#......#", "..#......#", "###....###", "###....###", ".#......#."];
var NOTE_BLANK = ["..........", "..........", "..........", "..........", "..........", "..........", "..........", "..........", ".........."];
function noteEl(show) {
  var nl = String.fromCharCode(10);
  var head = show ? ["! XPM2", "10 9 2 1", ". c none", "# c #FFFFFF"] : ["! XPM2", "10 9 1 1", ". c none"];
  return { id: "lynote", type: "xpmbitmap", data: head.concat(show ? NOTE_ROWS : NOTE_BLANK).join(nl), x: 31, y: 3,
           align: "top_left", opacity: 100, z_index: 2, display: "front" };
}
function glowEl(file) {
  return { id: "lyglow", type: "animation", path: file, x: 0, y: 0, align: "top_left", display: "front",
           timeout: 0, loop: true, await_previous_end: false, opacity: 100, z_index: 1 };
}

// A short sound when lyrics mode turns on or off (stock sounds of the bar, played at the bar's current volume): the
// reminder sound for on, the volume blip for off, so the two can be told apart.
function lyricsChime(on) {
  fetch("http://localhost/api/audio/play", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ application_name: APP_ID, stock_path: on ? "shared/sounds/calendar_reminder_ends.snd" : "shared/sounds/volume_change.snd" })
  }).then(function (res) {
    note(LOG + "lyrics chime " + (on ? "on" : "off") + " HTTP " + res.status, res.status >= 400);
    traceMark("lyrics", "chime");
  }, report);
}

// One lyric line. A line that fits is centred: the bar centres a label that has no width on its x (measured: a "Hi"
// at x=36 with align top_mid has its ink in columns 33..38, the middle of the display). A line that does not fit is
// left-aligned in the box x=1, width 70 and, while playing, scrolls ONCE (repeat delay of an hour: a second pass would
// put the two lines out of step) after `delay` ms.
function lyTextEl(id, text, y, scroll, delay) {
  if (lyShown[id] !== text) {   // a new line of text: forget the end-shown state of the old one
    lyShown[id] = text; lyTail[id] = false;
    if (lyTailTimers[id] !== null) { clearTimeout(lyTailTimers[id]); lyTailTimers[id] = null; }
  }
  var w = lyWidth(text);
  var el = { id: id, type: "text", text: text === "" ? " " : text, font: "small", color: WHITE, y: y,
             z_index: 2, display: "front" };
  if (w <= LY_FIT_W) {
    el.x = 36; el.align = "top_mid";
  } else if (w - LY_BOX_W <= LY_CLIP_PX) {
    el.x = LY_BOX_X; el.align = "top_left"; el.width = LY_BOX_W;
  } else if (lyTail[id]) {
    // Each line appears ONCE: the bar's own scroll would run the text off the left edge and snap it back to the
    // start (the line shows twice). So the scroll is cut at the moment the end is showing: the line is redrawn
    // static as its last words, right-aligned to the box, which is the same picture as the end of the scroll.
    var tail = lyTailText(text);
    el.text = tail; el.x = LY_BOX_X + LY_BOX_W - lyWidth(tail); el.align = "top_left";
  } else {
    el.x = LY_BOX_X; el.align = "top_left"; el.width = LY_BOX_W;
    if (scroll) { el.scroll_rate = LY_RATE; el.scroll_start_delay = delay; el.scroll_repeat_delay = SCROLL_NEVER_MS; }
  }
  return el;
}

// The longest end of the text that fits the box (it starts at a whole character).
function lyTailText(text) {
  var i = 0;
  while (i < text.length - 1 && lyWidth(text.slice(i)) > LY_BOX_W) i++;
  while (i < text.length - 1 && text.charAt(i) === " ") i++;   // no leading space
  return text.slice(i);
}

// After a draw that started a scroll: when the scroll has shown the end of the line (its start delay plus its travel,
// width - box at LY_RATE), redraw the line static as its tail. Called for the elements a draw really sent.
function lyTailAt(id, text, ms) {
  if (lyTailTimers[id] !== null) clearTimeout(lyTailTimers[id]);
  if (ms < 0) ms = 0;
  lyTailTimers[id] = setTimeout(function () {
    lyTailTimers[id] = null;
    if (stopped || lyShown[id] !== text || !lastTrack) return;   // the line has changed meanwhile
    lyTail[id] = true;
    if (lyTailFireAt === 0) lyTailFireAt = Date.now();   // the swap's real lateness is measured from here, until its draw is answered
    draw(frameFor(lastTrack));
  }, ms);
}
// Measured on the bar (0.3.80): the scroll starts when the bar RECEIVES the draw, not when it is answered, and the end of
// the text is exactly at the box edge (9.0 s for a 249 px line, as computed); a swap that comes late lets the text run
// past its end and then snap back. So the time is counted from the moment the draw was SENT, and the swap is made
// LY_TAIL_EARLY_MS early (it needs a request of its own): at worst the text hops forward a few pixels at the end.
// 0.3.83: the fixed 150 ms was too little on the bar (the text overshot its end by 2 to 8 px, then snapped back: measured
// with a 45 s screen recording). The swap now goes out early by the time the last swap really took, from the moment its
// timer fired to its draw being answered (waiting for a draw in progress included), averaged with the earlier ones.
var LY_TAIL_EARLY_MS = 150;   // only the first guess (LY_TAIL_LAG_START)
var LY_TAIL_LAG_START = 400, LY_TAIL_LAG_MAX = 1500;
var lyTailLag = LY_TAIL_LAG_START, lyTailFireAt = 0;
function lySchedTails(els, sentAt) {
  var used = sentAt ? Date.now() - sentAt : 0;
  for (var i = 0; i < els.length; i++) {
    var e = els[i];
    if ((e.id === "ly1" || e.id === "ly2") && e.scroll_rate) {
      note(LOG + "scroll sent " + e.id + " w=" + lyWidth(e.text) + " start=" + e.scroll_start_delay + " \"" + e.text.slice(0, 22) + "\"");
      lyTailAt(e.id, e.text, e.scroll_start_delay + Math.round((lyWidth(e.text) - LY_BOX_W) / (LY_RATE / 60) * 1000) - used - Math.round(lyTailLag * 0.9));
    }
  }
}
function lyResetTails() {
  lyShown.ly1 = ""; lyShown.ly2 = ""; lyTail.ly1 = false; lyTail.ly2 = false;
  for (var id in lyTailTimers) if (lyTailTimers[id] !== null) { clearTimeout(lyTailTimers[id]); lyTailTimers[id] = null; }
}

// Two lines (y=0 and y=7: capitals on rows 2..6 and 9..13) or one (y=3). Both elements are always present (an empty one
// is a space), because the draw cache cannot remove an element. The second line starts scrolling when the first line
// shows the END of itself (it has moved by its width minus the box), not when it has gone completely; if the first
// line fits, the second starts at once.
function lyEls(text, scroll) {
  var parts = lySplit(text);
  if (parts.length === 1) return [lyTextEl("ly1", parts[0], 3, scroll, 0), lyTextEl("ly2", "", ARTIST_Y, false, 0)];
  var w1 = lyWidth(parts[0]);
  var d2 = w1 - LY_BOX_W > LY_CLIP_PX ? Math.round((w1 - LY_BOX_W) / (LY_RATE / 60) * 1000) : 0;
  return [lyTextEl("ly1", parts[0], 0, scroll, 0), lyTextEl("ly2", parts[1], ARTIST_Y, scroll, d2)];
}

// The bytes arrive as chunks of a Uint8Array. They are kept as a "byte string" (one character per byte) and decoded
// by hand: this runtime may have no TextDecoder.
function lyU8(s) {
  if (!/[\x80-\xff]/.test(s)) return s;   // pure ASCII (most lyrics): no copy (0.3.119: the char-by-char copy of a 6 KB string was a big transient allocation)
  var out = "", i = 0, n = s.length;
  while (i < n) {
    var c = s.charCodeAt(i++), extra, cp;
    if (c < 128) { out += String.fromCharCode(c); continue; }
    if (c >= 240) { extra = 3; cp = c & 7; } else if (c >= 224) { extra = 2; cp = c & 15; } else if (c >= 192) { extra = 1; cp = c & 31; } else continue;
    for (var k = 0; k < extra && i < n; k++) cp = (cp << 6) | (s.charCodeAt(i++) & 63);
    if (cp >= 0x10000) { cp -= 0x10000; out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 1023)); }
    else out += String.fromCharCode(cp);
  }
  return out;
}

// A chunk of bytes as a byte string (one character per byte), built in blocks of 64 bytes: one String.fromCharCode call
// per block instead of one string concatenation per byte (thousands of short-lived strings per chunk, which fragments the
// small heap). 0.3.117.
function bytesStr(u) {
  var out = "", n = u.length, a = [];
  for (var i = 0; i < n; i += 64) {
    a.length = 0;
    for (var k = i; k < n && k < i + 64; k++) a.push(u[k]);
    out += String.fromCharCode.apply(null, a);
  }
  return out;
}


// GET url and resolve to the parsed lines [{ t, text }] (possibly none), or null for no synced lyrics. 0.3.125: the answer
// is read AS IT ARRIVES: nothing before "syncedLyrics" is kept, and the value is cut into rows at every JSON "\n" and parsed
// at once, so the 6 KB lyrics never sit in memory as one string (the old way held the buffer, a slice of it, a decoded copy and
// the JSON.parse result together: about 25 KB at the moment the bar ran out of memory). The request is cancelled as soon as the
// closing quote of the value has been read.
function lyGet(url, abortBox) {
  return fetch(url).then(function (res) {
    if (res.status === 404) { note(LOG + "lyrics HTTP 404"); return null; }
    if (!res.ok) throw new Error("lyrics HTTP " + res.status);
    if (!res.body || typeof res.body.getReader !== "function") throw new Error("lyrics: the body cannot be streamed");
    var rd = res.body.getReader(), buf = "", n = 0, inVal = false, lines = [], sorted = true, key = '"syncedLyrics"', BSN = String.fromCharCode(92, 110);
    var done = function (v) {
      try { rd.cancel(); } catch (e) {}
      note(LOG + "lyrics read " + n + " bytes, " + (v === null ? "no synced lyrics" : "found"));
      if (v !== null && lyrics.state === "loading" && lyricsOn) { lyrics.phase = "load"; introCheck(); }   // answer in: from here the screen says LOADING
      return v;
    };
    var finish = function () { if (!sorted) lines.sort(function (a, b) { return a.t - b.t; }); return lines; };
    var rowIn = function (seg) {   // one JSON-escaped row of the value
      seg = lyU8(seg);
      if (seg.indexOf("\\") >= 0) { try { seg = JSON.parse('"' + seg + '"'); } catch (e) { return; } }
      if (!lyRow(seg, lines)) sorted = false;
    };
    // Rows complete in buf; true when the closing quote of the value was reached.
    var eat = function () {
      var p = 0;
      for (;;) {
        var nl = buf.indexOf(BSN, p), q = buf.indexOf('"', p);
        while (q >= 0 && q > 0 && buf.charCodeAt(q - 1) === 92) q = buf.indexOf('"', q + 1);   // an escaped quote inside a lyric
        if (nl >= 0 && (q < 0 || nl < q)) { rowIn(buf.slice(p, nl)); p = nl + 2; continue; }
        if (q >= 0) { rowIn(buf.slice(p, q)); buf = ""; return true; }
        break;
      }
      buf = p > 0 ? buf.slice(p) : buf;
      return false;
    };
    var step = function () {
      if (abortBox && abortBox.stop) return done(null);
      return rd.read().then(function (r) {
        if (abortBox && abortBox.stop) return done(null);
        if (r.done) return done(inVal ? finish() : null);
        buf += bytesStr(r.value);
        n += r.value.length;
        if (!inVal) {
          var ka = buf.indexOf(key);
          if (ka < 0) { if (buf.length > key.length) buf = buf.slice(-key.length); }
          else {
            var j = ka + key.length;
            while (j < buf.length && (buf.charAt(j) === " " || buf.charAt(j) === ":")) j++;
            if (j >= buf.length) buf = buf.slice(ka);              // the value starts in the next chunk
            else if (buf.charAt(j) !== '"') return done(null);    // "syncedLyrics": null
            else { buf = buf.slice(j + 1); inVal = true; }
          }
        }
        if (inVal && eat()) return done(finish());
        if (n > LY_CAP) return done(inVal && lines.length ? finish() : null);   // too long: what was read so far (the first part of the song) is kept
        return step();
      });
    };
    return step();
  });
}

function lyFetch(title, artist, dur, abortBox) {
  if (lyrics.state === "loading" && lyrics.phase !== "pull") { lyrics.phase = "pull"; if (lyricsOn) introCheck(); }   // a second request (cut title) is a new pull
  return lyGet("https://lrclib.net/api/get?track_name=" + encodeURIComponent(title) + "&artist_name=" +
               encodeURIComponent(artist) + "&duration=" + dur, abortBox);
}

// Raw LRC text (or null) for a title, first artist and duration in s: as it is, then once more with the title cut at
// the first ( [ or -. abortBox (optional, {stop:false}): set .stop = true from outside to cancel either request at once.
function lyLookup(title, artist, dur, abortBox) {
  return lyFetch(title, artist, dur, abortBox).then(function (raw) {
    if (raw !== null || (abortBox && abortBox.stop)) return raw;
    var cut = title.replace(/\s*[(\[\-].*$/, "");
    return cut && cut !== title ? lyFetch(cut, artist, dur, abortBox) : null;
  });
}

// Look the lyrics of track r up.
var LY_RETRY_MS = [4000, 10000];   // a failed lookup (network error, timeout, HTTP 5xx) is tried again after these waits; it is NOT "no lyrics"
function lyricsLoad(r, attempt) {
  var id = r.id, title = r.title, dur = Math.round(r.durationMs / 1000);
  attempt = attempt || 0;
  if (lyrics.abort) lyrics.abort.stop = true;   // 0.3.113: a fetch for the song we are leaving is cancelled at once, not left running
  var abortBox = { stop: false };
  lyrics = { id: id, state: "loading", phase: "pull", lines: [], abort: abortBox };
  lyLookup(title, r.firstArtist, dur, abortBox).then(function (raw) {
    if (stopped || lyrics.id !== id) return;
    var lines = raw || [];
    lyrics.lines = lines;
    lyrics.state = lines.length ? "found" : "none";
    note(LOG + (lines.length ? "lyrics " + lines.length + " lines for \"" + ascii(title) + "\"" : "lyrics none for \"" + ascii(title) + "\""));
    if (lyricsOn && lastTrack && lastTrack.id === id) draw(frameFor(lastTrack));
    introCheck();
  }, function (err) {
    report(err);
    if (stopped || lyrics.id !== id) return;
    if (attempt < LY_RETRY_MS.length) {   // a failure is not "no lyrics": keep loading and ask again
      note(LOG + "lyrics lookup failed for \"" + ascii(title) + "\", again in " + LY_RETRY_MS[attempt] + " ms");
      lyrics.phase = "pull";
      setTimeout(function () { if (!stopped && lyricsOn && lastTrack && lastTrack.id === id && lyrics.id === id && lyrics.state === "loading") lyricsLoad(lastTrack, attempt + 1); }, LY_RETRY_MS[attempt]);
      return;
    }
    lyrics.state = "error"; note(LOG + "lyrics lookup gave up for \"" + ascii(title) + "\" (the normal screen stays, not the no-lyrics message)");   // never claim "no lyrics" for a failed lookup
    if (lyricsOn && lastTrack && lastTrack.id === id) draw(frameFor(lastTrack));
    introCheck();
  });
}

// Once per track id, LYRICS_DELAY_MS after a track change or a toggle; skipped if the track changed meanwhile.
function lyricsSchedule(r) {
  if (lyricsTimer !== null) { clearTimeout(lyricsTimer); lyricsTimer = null; }
  if (stopped || !lyricsOn || !r || !r.id || !r.isTrack) return;
  if (lyrics.id === r.id && lyrics.state !== "") return;   // loading, found or none: not again
  var wanted = r.id;
  var waited = 0;
  var go = function () {
    lyricsTimer = null;
    if (stopped || !lyricsOn || !lastTrack || lastTrack.id !== wanted) return;
    if ((introWait || introPending > 0) && waited < 12000) {   // the launch animation is about to be sent or is being sent: not together with the lookup
      waited += 300;
      lyricsTimer = setTimeout(go, 300);
      return;
    }
    lyricsLoad(lastTrack);
  };
  lyricsTimer = setTimeout(go, LYRICS_DELAY_MS);
}

// The launch animation (tools/introgen.js), two files, both 72x16 with opaque frames, drawn over EVERYTHING when lyrics
// mode turns on (with the chime) and again whenever the song changes while it is on:
//   ly_fill.anim  (3.9 s, element lyfill, z 10) the bars melt and the liquid fills the screen; it holds its last frame
//                 (a full screen of liquid) until the burst
//   ly_pull.anim  (1.5 s loop, element lypull, z 11) "PULLING LYRICS" while the request to LRCLIB runs, then ly_load.anim as below once the answer is in
//   ly_load.anim  (0.7 s loop, element lyload, z 11) "LOADING LYRICS" flashing white on the full green screen; drawn
//                 after the fill only if the lyrics are not ready yet
//   ly_burst.anim (1.6 s, element lyburst, z 12) the middle explodes and the liquid ends as the outline. It starts only
//                 when the fill is done AND the lyrics are ready (found, none, or nothing to look up), so the screen is
//                 never left on an empty outline while they load.
// After the burst the lyric layout is drawn first, then both elements are deleted.
var INTRO_FILL_MS = 3900, INTRO_BURST_MS = 1933, INTRO_TAIL_MS = 150;
var INTRO_SONG_DELAY_MS = 3000, introDelayTimer = null;
var introOn = false, introWait = false, introTimers = [], introFillDone = false, introBurst = false, introLoading = "";   // introLoading: which text is on the bar: "" none, "pull" (lypull) or "load" (lyload)
var introDrawn = {};   // ids of intro elements currently on the bar: DELETE with an id that does not exist is refused whole (HTTP 400)
function introEl(id, path, z, loop) {
  return { id: id, type: "animation", path: "animations/" + path, x: 0, y: 0, align: "top_left", display: "front",
           loop: loop === true, await_previous_end: false, opacity: 100, z_index: z };
}
// Every intro request (draw or delete) runs through ONE chain, strictly one after another, and what a delete removes is
// worked out when it RUNS, from the books at that moment. Found 2026-12-04 (owner spammed buttons, the bar was slow, the
// screen stayed full green): a delete that was still waiting for its answer later wiped the book entry of a fill that a
// new intro had drawn meanwhile, so every later clear skipped it and the fill stayed on the bar forever.
var introChain = Promise.resolve(), introGen = 0;   // introGen: bumped by introStop/introStart; a queued draw of an older generation is dropped
var introPending = 0;   // intro requests queued or running; the lyrics lookup waits until they are answered (the 191 KB fill draw and the lookup together overload the bar: the first lookup failed almost every time)
function introRun(fn) {
  introPending++;
  var p = introChain.then(fn).then(function (v) { introPending--; return v; }, function (e) { introPending--; throw e; });
  introChain = p.then(null, report);
  return introChain;
}
function introSend(el) {
  var gen = introGen;
  introRun(function () {
    if (gen !== introGen) { note(LOG + "intro: dropped queued " + el.id); return null; }
    introDrawn[el.id] = true;
    note(LOG + "intro: draw " + el.id);
    return fetch("http://localhost/api/display/draw", {
      method: "POST", body: JSON.stringify({ application_name: APP_ID, priority: 50, elements: [el] })
    }).then(function (res) {
      if (!res.ok) { delete introDrawn[el.id]; report(new Error("lyrics intro " + el.id + " HTTP " + res.status)); }
      else if (el.id === "lyfill") traceMark("lyrics", "fill");
      else if (el.id === "lyburst") traceMark("lyrics", "burst");
    });
  });
}
function introClear(ids) {
  return introRun(function () {
    var all = ids || ["lyfill", "lypull", "lyload", "lyburst", "lyoff"], list = [];
    for (var i = 0; i < all.length; i++) if (introDrawn[all[i]]) list.push(all[i]);
    if (!list.length) return null;
    note(LOG + "intro: clear " + list.join(","));
    // One DELETE per id: a DELETE with an id that is not on the bar is refused WHOLE (HTTP 400, nothing removed). That
    // happens when a draw request timed out on a busy bar and never landed while the books say it did; with one id per
    // request the others still go. A 400 for one id means it is not there, which is what we want anyway.
    var k = 0;
    var next = function () {
      if (k >= list.length) return null;
      var id = list[k++];
      return fetch("http://localhost/api/display/draw", {
        method: "DELETE", body: JSON.stringify({ application_name: APP_ID, element_ids: [id] })
      }).then(function (res) {
        if (res.ok || res.status === 400) delete introDrawn[id];
        else report(new Error("lyrics intro clear HTTP " + res.status));
      }, report).then(next);
    };
    return next();
  });
}
function introLater(fn, ms) {   // a timer that removes itself from introTimers when it fires (clearing a fired timer makes the emulator log "Interval ... not found")
  var t = setTimeout(function () {
    for (var i = 0; i < introTimers.length; i++) if (introTimers[i] === t) { introTimers.splice(i, 1); break; }
    fn();
  }, ms);
  introTimers.push(t);
}
function introTimersClear() {
  for (var i = 0; i < introTimers.length; i++) clearTimeout(introTimers[i]);
  introTimers = [];
}
function introStop() {
  introGen++;
  if (introDelayTimer !== null) { clearTimeout(introDelayTimer); introDelayTimer = null; }
  introTimersClear();
  introClear();
  introWait = false;
  introOn = false; introFillDone = false; introBurst = false; introLoading = "";
}
function introStart() {
  if (stopped) return;
  introTimersClear();
  introGen++;
  var burstUp = introBurst || introLoading || introDrawn.lyoff === true;
  introWait = false;
  introOn = true; introFillDone = false; introBurst = false; introLoading = "";
  if (burstUp) introClear(["lypull", "lyload", "lyburst", "lyoff"]).then(function () { if (introOn) introSend(introEl("lyfill", "ly_fill.anim", 10)); });
  else introSend(introEl("lyfill", "ly_fill.anim", 10));
  introLater(function () { introFillDone = true; introCheck(); }, INTRO_FILL_MS + INTRO_TAIL_MS);
}
// Turning lyrics OFF (0.3.117): ly_off.anim (the burst backwards, then the liquid drains away) plays over the normal
// screen, which is drawn first underneath; the element is deleted when the file is over.
var INTRO_OFF_MS = 2417;
function introOff() {
  introSend(introEl("lyoff", "ly_off.anim", 12));
  introLater(function () { introClear(["lyoff"]); }, INTRO_OFF_MS + 400);
}
function introCheck() {
  if (!introOn || introBurst || !introFillDone || stopped) return;
  var pending = lastTrack && lastTrack.isTrack && lyrics.id === lastTrack.id ? lyrics.state === "loading" || lyrics.state === "" : !!(lastTrack && lastTrack.isTrack);   // "error" and "none" are answers: no more waiting
  if (pending) {
    // PULLING LYRICS while the request to LRCLIB runs, LOADING LYRICS once the answer is in and is being read into lines
    var want = lyrics.id === lastTrack.id && lyrics.state === "loading" && lyrics.phase === "load" ? "load" : "pull";
    if (introLoading !== want) {
      var old = introLoading;
      introLoading = want;
      if (old) introClear([old === "pull" ? "lypull" : "lyload"]);
      introSend(want === "pull" ? introEl("lypull", "ly_pull.anim", 11, true) : introEl("lyload", "ly_load.anim", 11, true));
    }
    return;
  }
  introBurst = true;
  introSend(introEl("lyburst", "ly_burst.anim", 12));
  introLater(function () {
    introOn = false;
    if (lastTrack) draw(frameFor(lastTrack));
    introLater(function () { introClear(); }, INTRO_TAIL_MS * 2);
  }, INTRO_BURST_MS + INTRO_TAIL_MS);
}

// ---- Reading the queue (the next song, for the skip guess) ----
var LY_QUEUE_CAP = 90000, LY_QUEUE_KEEP = 14000, tempoBusy = false;

// A JSON string value after `key` in the byte string `buf` (from `from`): { v, end } , or undefined when it is not
// complete yet, or null when there is no string there.
function qStr(buf, key, from) {
  var at = buf.indexOf(key, from);
  if (at < 0) return undefined;
  var i = at + key.length, n = buf.length;
  while (i < n && (buf.charAt(i) === " " || buf.charAt(i) === ":" || buf.charAt(i) === "\n")) i++;
  if (i >= n) return undefined;
  if (buf.charAt(i) !== '"') return null;
  var start = i;
  i++;
  while (i < n) {
    var c = buf.charCodeAt(i);
    if (c === 92) i += 2;
    else if (c === 34) return { v: JSON.parse(lyU8(buf.slice(start, i + 1))), end: i + 1 };
    else i++;
  }
  return undefined;
}

// All the complete items so far (at most `want`), in order: [] when none, undefined = need more of the stream.
function qItems(buf, fin, want) {
  var q = buf.indexOf('"queue"');
  if (q < 0) return fin ? [] : undefined;
  var out = [], from = q;
  while (out.length < want) {
    var r = qItem(buf, from, fin);
    if (r === undefined) return fin ? out : undefined;
    if (r === null) return out;
    out.push(r.item);
    from = r.end;
  }
  return out;
}
// One item after offset q: { item, end }, undefined = need more, null = none / not a track.
function qItem(buf, q, fin) {
  var d = buf.indexOf('"duration_ms"', q);
  if (d < 0) return fin ? null : undefined;
  var m = /^"duration_ms"\s*:\s*(\d+)\D/.exec(buf.slice(d, d + 40));
  if (!m) return fin ? null : undefined;
  var a = buf.lastIndexOf('"artists"', d);
  if (a < q) return null;
  var artist = qStr(buf, '"name"', a);
  var id = qStr(buf, '"id"', d);
  if (artist === undefined || id === undefined) return fin ? null : undefined;
  if (artist === null || id === null) return null;
  var title = qStr(buf, '"name"', id.end);
  if (title === undefined) return fin ? null : undefined;
  if (title === null) return null;
  var type = qStr(buf, '"type"', title.end);
  if (type === undefined) return fin ? null : undefined;
  if (type === null || type.v !== "track") return null;
  return { item: { id: id.v, title: title.v, artist: artist.v, durMs: parseInt(m[1], 10) }, end: type.end };
}

var QN_ITEMS = 1;   // the next three songs: the guess survives a run of skips
function qNext() {
  return ensureToken().then(function () {
    return fetch("https://api.spotify.com/v1/me/player/queue", { headers: { "Authorization": "Bearer " + accessToken } });
  }).then(function (res) {
    if (!res.ok) throw new Error("queue HTTP " + res.status);
    if (!res.body || typeof res.body.getReader !== "function") throw new Error("queue: the body cannot be streamed");
    // The answer starts with the whole current song (several KB) and only then the queue. Nothing is kept before the
    // word "queue" (a few characters of tail, so a split word is still found), and after it at most LY_QUEUE_KEEP
    // characters: the bar's memory is small. The stream itself may be longer (LY_QUEUE_CAP bytes) and is then cancelled.
    var rd = res.body.getReader(), buf = "", n = 0, seen = false;
    var done = function (v, why) {
      try { rd.cancel(); } catch (e) {}
      note(LOG + "queue read " + n + " bytes" + (v ? "" : ", " + why + ", starts: " + buf.slice(0, 90).replace(/[^ -~]/g, ".")));
      return v;
    };
    var step = function () {
      return rd.read().then(function (r) {
        if (r.done) { var fl = qItems(buf, true, QN_ITEMS); return done(fl.length ? fl : null, "ended without a usable first item"); }
        var u = r.value;
        buf += bytesStr(u);
        n += u.length;
        if (!seen) {
          var q = buf.indexOf('"queue"');
          if (q >= 0) { seen = true; buf = buf.slice(q); }
          else buf = buf.slice(-12);
        }
        if (seen) {
          var v = qItems(buf, false, QN_ITEMS);
          if (v !== undefined) return done(v.length ? v : null, "first item not usable");
          if (buf.length > LY_QUEUE_KEEP) { var pl = qItems(buf, true, QN_ITEMS); return done(pl.length ? pl : null, "first item not complete in " + buf.length + " chars"); }
        }
        if (n > LY_QUEUE_CAP) return done(null, "no queue in " + n + " bytes");
        return step();
      });
    };
    return step();
  });
}

function toggleLyrics() {
  if (!cfg || !cfg.clientId || !cfg.refreshToken) return;
  lyricsOn = !lyricsOn;
  note(LOG + "lyrics " + (lyricsOn ? "on" : "off"));
  lyResetTails();
  lyricsChime(lyricsOn);
  if (lyricsOn) {
    if (skipAnimTimer !== null) clearSkipAnim();   // an animation element would stay over the lyrics
    introStart();
    lyricsSchedule(lastTrack);
  } else {
    var wasShowing = introOn || lyrics.state === "found" || lyrics.state === "none";
    introStop();
    if (lyricsTimer !== null) { clearTimeout(lyricsTimer); lyricsTimer = null; }
  }
  if (lastTrack) draw(frameFor(lastTrack));
  if (!lyricsOn && wasShowing) introOff();
}

// ---------- Poll loop ----------

function schedule(ms) {
  if (stopped) return;
  if (pollTimer !== null) clearTimeout(pollTimer);
  pollTimer = setTimeout(requestPoll, ms);
}

// One extra poll shortly after the song should end, so the title changes soon after the song does instead of
// up to a full POLL_GAP_MS later. Predicted end = now + (duration - estimated position). It replaces itself after
// every poll, and it is skipped (not queued) if a poll is still in flight when it comes due.
function clearEndPoll() {
  if (endPollTimer !== null) { clearTimeout(endPollTimer); endPollTimer = null; }
}
function scheduleEndPoll(r) {
  clearEndPoll();
  if (stopped || !r.playing || !(r.durationMs > 0)) return;
  var delay = Math.max(1000, r.durationMs - positionMs(r) + END_POLL_AFTER_MS);
  endPollTimer = setTimeout(function () {
    endPollTimer = null;
    if (stopped || pollInFlight) return;
    requestPoll();
  }, delay);
}

// Polls run one at a time. A request that arrives while one is in flight runs when that one finishes.
function requestPoll() {
  if (stopped) return;
  if (pollTimer !== null) { clearTimeout(pollTimer); pollTimer = null; }
  if (pollInFlight) { pollQueued = true; return; }
  if (nextSongBusy) { pollTimer = setTimeout(requestPoll, 700); return; }   // one request at a time while the queue is read
  runPoll();
}

function runPoll() {
  pollInFlight = true;
  var t0 = Date.now(), outcome = "error", next = POLL_IDLE_MS, extra = "";
  fetchNowPlaying(false).then(function (r) {
    if (stopped) return;
    failures = 0;
    if (r.state === "retry") {
      outcome = "retry"; next = r.afterMs; extra = " wait=" + r.afterMs + "ms";
      return;
    }
    if (r.state === "talk") {
      outcome = "talk"; next = POLL_GAP_MS; extra = " type=" + r.kind;   // short, so poll at the playing pace and catch the next song
      lastTrack = null;
      clearEndPoll();
      if (r.kind === "ad") showMessage("Ad", "Spotify"); else showMessage("DJ", "Talking");
      return;
    }
    if (r.state === "nothing") {
      outcome = "nothing";
      lastTrack = null;
      clearEndPoll();
      showMessage("Nothing playing", "Spotify");
      return;
    }
    // After a skip guess the screen already shows the song that should be playing; an answer that still reports the old one
    // (Spotify takes a moment to switch) is ignored for a short while, an answer for any other song is believed.
    if (skipHold) {
      var stale = Date.now() <= skipHold.until && (skipHold.restart ? r.id === skipHold.id && r.progressMs > 3500 + (Date.now() - skipHold.t0) && lastTrack && lastTrack.id === r.id
                                                                     : r.id === skipHold.oldId && r.id !== skipHold.id);
      if (!stale) { note(LOG + "skip guess " + (r.id === skipHold.id ? "confirmed" : "corrected") + " by the poll after " + (Date.now() - skipHold.t0) + " ms"); skipHold = null; }
      else { outcome = "stale"; next = 700; extra = " ignored (still the old song after a skip guess)"; return; }
    }
    // A poll that took long (the bar's network is blocked while a lyrics lookup runs: one poll took 29 s on the real bar
    // 2026-12-04) carries a position from the START of its wait, so anchoring it at the arrival put the song's clock that
    // far behind until the next poll, and the first lyric lines came out late. Such a poll keeps our own position.
    var tookMs = Date.now() - t0;
    if (tookMs > POLL_SLOW_MS && lastTrack && lastTrack.id === r.id && lastTrack.playing && r.playing) {
      extra += " slow, kept our position (it said " + r.progressMs + ")";
      r.progressMs = positionMs(lastTrack);
    }
    r.at = Date.now();   // the position is valid as of the moment the answer arrived
    if (traces.start && traces.start.want === r.playing) traceMark("start", "confirmed");
    if (playHold) {      // a start press is still settling: an answer showing the old state does not win
      if (Date.now() > playHold.until || r.playing === playHold.playing) playHold = null;
      else r.playing = playHold.playing;
    }
    // The estimate always anchors to the newest poll. For the log: how far behind our estimate this answer was.
    if (lastTrack && lastTrack.id === r.id && lastTrack.playing && r.playing) {
      var est = positionMs(lastTrack);
      if (r.progressMs < est) extra = " behind=" + (est - r.progressMs) + "ms";
    }
    outcome = r.playing ? "playing" : "paused";
    extra += " pos=" + r.progressMs + "/" + r.durationMs + " id=" + r.id;
    if (r.id !== trackId || !eqFile) onNewTrack(r);
    lastTrack = r;
    draw(frameFor(r));
    if (r.playing) next = POLL_GAP_MS;
    scheduleEndPoll(r);
  }).then(null, function (err) {
    // A failed poll changes nothing: the last good state stays on screen. It is only logged and retried
    // after a bounded backoff. Until there has ever been good data, say so after two failures.
    report(err);
    failures++;
    // 0.3.119: until there has ever been good data (the app was opened right after the bar started, Wi-Fi/DNS not up yet:
    // "DNS error" on the first poll) retry quickly, 2 s then 4, 6, 8 s; before, the first retry waited 15 s and the first song took 17 s to show.
    next = lastTrack ? Math.min(POLL_MAX_BACKOFF_MS, POLL_IDLE_MS * failures) : Math.min(8000, 2000 * failures);
    if (!stopped && !lastTrack && failures >= 5) showMessage("No data", "Check Wi-Fi");
  }).then(function () {
    pollInFlight = false;
    note(LOG + "poll " + outcome + " " + (Date.now() - t0) + "ms" + extra, outcome === "error");
    if (stopped) return;
    if (pollQueued) { pollQueued = false; requestPoll(); return; }
    schedule(next);
  });
}

// Redraw about once a second from the last poll: no network. Only changed elements are sent, which
// normally is just the progress bar, and only when its pixel width changes.
function tick() {
  if (stopped || !lastTrack || !lastTrack.playing) return;
  draw(frameFor(lastTrack));
}

// ---------- Status LED ----------
// The LED on the bar's edge pulses at the song's tempo, in step with the visualizer on screen. Method taken from the
// "Claude Code" BUSY Bar app (Downloads/BusyClaude): the only LED control in the API is `led_notification_color`
// (#RRGGBBAA) on /api/display/draw, there is no brightness field, so the brightness goes INTO the colour (RGB scaled)
// and the colour is sent again every LED_STEP_MS; the rounding error of each channel is carried to the next step
// (dithering) so 8-bit steps do not show. Each update is one small draw of an invisible 1x1 rectangle (`ledtick`;
// a draw needs at least one element), never the screen's own elements (redrawing those restarts their animations).
// Rhythm: one swing per beat, the same cosine as the outline (tools/glowgen.js: dim at the start of the beat, brightest
// half a beat later), counted from when the equalizer / glow file was last drawn (the bar starts it on receiving the
// draw), beat = 600000 / label ms from the file name (eq_1198 = 119.8 BPM). The bar's loop and this clock drift apart
// by whatever the draw's delay was (about 50 to 300 ms), so the match is by tempo and start, not exact.
var LED_START_LAG_MS = 50;           // the bar starts the animation about this long after the draw is sent
var LED_STEP_MS = 15;               // like BusyClaude: look again 15 ms after the last request was answered (one request at a time)
var LED_FADE_MS = 4500;             // one pulse, like BusyClaude while Claude is thinking
var LED_PAUSE_MS = 600;            // no LED request this long after a button or wheel input (the screen draw goes first)
var ledEnabled = true, ledTimer = null, ledBusy = false, ledLit = false, ledColor = "", ledQuietUntil = 0;
var ledBeatMs = 0, ledT0 = 0, ledSent = "", ledDrawLag = 250, ledRtt = 150;
// The colour that should be on the LED when a request sent NOW lands (lag ms from now), "" when the LED has no job. Every
// screen draw carries it too (the LED keeps what the last request set); it was the colour of the moment the draw was
// SENT, which landed a draw-time later and overwrote the right state (the flashes at random times, owner 2026-12-04).
function ledNow(lag) {
  if (!ledWanted()) { ledSent = ledLit ? "#000000FF" : ""; return ledSent; }
  ledSent = ledColorAt(Date.now() + lag);
  return ledSent;
}
function ledPause() { ledQuietUntil = Date.now() + LED_PAUSE_MS; }
function ledWanted() { return ledEnabled && !stopped && !!(lastTrack && lastTrack.isTrack && lastTrack.playing); }   // also while the launch animation covers the screen
// The LED pulses while a song plays, exactly like BusyClaude does while Claude is thinking, but green: a sine of period
// LED_FADE_MS, brightness k = 0.004 + 0.996 * u^2.4, the brightness goes INTO the colour (the API has no brightness field),
// and the rounding error of the channel is carried to the next colour (error diffusion), so the steps are smaller than 1/255.
var ledErr = 0;
function ledColorAt(now) {
  var u = 0.5 + 0.5 * Math.sin(now / LED_FADE_MS * 2 * Math.PI), k = 0.004 + 0.996 * Math.pow(u, 2.4);
  var v = 255 * k + ledErr, q = Math.floor(v + 0.5);
  ledErr = v - q;
  return "#00" + "0123456789ABCDEF".charAt(q >> 4) + "0123456789ABCDEF".charAt(q & 15) + "00FF";
}
function ledTickEl() {
  return { id: "ledtick", type: "rectangle", x: 0, y: 0, width: 1, height: 1, fill: "solid", fill_colors: ["#00000000"], border_width: 0, z_index: 0, display: "front" };
}
function ledStep() {
  ledTimer = null;
  if (stopped) return;
  ledTimer = setTimeout(ledStep, LED_STEP_MS);
  if (ledBusy || Date.now() < ledQuietUntil) return;   // one LED request at a time (a draw in flight does NOT hold it back: the edge would land late)
  var want = ledWanted(), color;
  if (want) color = ledColorAt(Date.now() + ledRtt / 2);   // the flash edge should land on the beat, so send it half a round trip early
  else if (ledLit) color = "#000000FF";   // switch it off once
  else return;
  if (color === (ledColor || "#000000FF") && want === ledLit) return;   // nothing to change
  ledBusy = true;
  var ledAt = Date.now();
  fetch("http://localhost/api/display/draw", {
    method: "POST",
    body: JSON.stringify({ application_name: APP_ID, priority: 50, led_notification_color: color, elements: [ledTickEl()] })
  }).then(function (res) {
    ledRtt = Math.round((ledRtt * 3 + Math.min(1500, Date.now() - ledAt)) / 4);
    if (res.ok) { ledLit = want; ledColor = want ? color : ""; if (want && color === "#000000FF") ledColor = color; }
    else if (res.status !== 409) note(LOG + "led HTTP " + res.status, true);
  }, report).then(function () { ledBusy = false; });
}

// ---------- App ----------

function stop() {
  stopped = true;
  lyLineTimerClear();
  if (ledTimer !== null) { clearTimeout(ledTimer); ledTimer = null; }
  if (ledLit) {   // switch the LED off and remove the invisible element
    fetch("http://localhost/api/display/draw", { method: "POST", body: JSON.stringify({ application_name: APP_ID, priority: 50, led_notification_color: "#000000FF", elements: [ledTickEl()] }) }).then(function () {
      return fetch("http://localhost/api/display/draw", { method: "DELETE", body: JSON.stringify({ application_name: APP_ID, element_ids: ["ledtick"] }) });
    }).then(null, report);
  }
  if (pollTimer !== null) { clearTimeout(pollTimer); pollTimer = null; }
  if (tickTimer !== null) { clearInterval(tickTimer); tickTimer = null; }
  if (idleTimer !== null) { clearInterval(idleTimer); idleTimer = null; }
  if (tempoTimer !== null) { clearTimeout(tempoTimer); tempoTimer = null; }
  if (lyricsTimer !== null) { clearTimeout(lyricsTimer); lyricsTimer = null; }
  lyResetTails();
  clearEndPoll();
  stopVolumeRefresh();
  if (skipAnimTimer !== null) { clearTimeout(skipAnimTimer); skipAnimTimer = null; }
  // Removing the last listener ends the app. Do it after this handler returns.
  setTimeout(function () { if (unbindInput) unbindInput(); }, 0);
}

// Scroll wheel: clockwise skips to the next track, counterclockwise goes back. A whole scroll is ONE skip: the first
// click of a scroll skips at once, the rest of that scroll does nothing, until the spinning stops. Clicks closer
// together than SCROLL_GAP_MS are one scroll, WHATEVER their direction: turning back by accident right after a scroll
// (or in the middle of it) does nothing. Only a pause of SCROLL_GAP_MS or more starts a new scroll (and the next
// skip), in either direction. A scroll plays the skip animation once.
// Needs the user-modify-playback-state scope on the refresh token (and Spotify Premium); without it Spotify answers
// 403, which is logged. Note Spotify's own rule: "previous" more than 3 s into a track restarts that track first.
var SCROLL_GAP_MS = 800;   // owner 2026-12-04: one scroll skipped several songs; a slow turn has gaps, so a longer pause now ends a scroll
var MAX_QUEUED_SKIPS = 20;    // a safety cap on skips waiting to be sent
var lastSkipClickAt = 0, lastSkipStartAt = 0, lastSkipDir = 0;
var skipChain = Promise.resolve(), queuedSkips = 0;

// The icon reacts to the wheel click itself, before any request. One draw of one animation element: the bar plays
// it on its own. It is sent apart from the frame cache, so a failure only logs and never blocks the screen. Drawing
// the same id again restarts it; it is drawn once per scroll, and the element is removed shortly after the last click.
function playSkipAnim(dir, drew) {
  if (stopped || (layoutNow === "lyrics" && !lySkipHold)) return;   // the lyrics layout has no mode icon to animate
  var el = { id: "skipanim", type: "animation", path: dir > 0 ? "animations/skip_fwd.anim" : "animations/skip_back.anim", x: SKIP_ANIM_X, y: ICON_Y,
             align: "top_left", display: "front", loop: false, await_previous_end: false, opacity: 100, z_index: 6 };
  if (lastTrack) {   // ride along with the screen draw, so the animation and the new title appear in the same moment
    extraEls = [el];
    if (!drew) draw(frameFor(lastTrack));
  } else {
    fetch("http://localhost/api/display/draw", {
      method: "POST", body: JSON.stringify({ application_name: APP_ID, priority: 50, elements: [el] })
    }).then(function (res) {
      if (!res.ok) report(new Error("skip animation HTTP " + res.status));
    }, report);
  }
  if (skipAnimTimer !== null) clearTimeout(skipAnimTimer);
  skipAnimDir = dir;
  skipAnimTimer = setTimeout(function () { skipAnimTimer = null; clearSkipAnim(); }, SKIP_ANIM_MS + SKIP_ANIM_TAIL_MS + (lastTrack ? 8000 : 0));   // (restarted when the draw lands, see skipAnimLanded) forget the timer first: clearing one that has fired makes the emulator log "Interval ... not found"
}

// Remove the animation element (it would stay on its last frame and hide the icon underneath).
var skipAnimOnBar = false;
// The animation reached the bar: only now does its clock start (a draw that waited seconds behind a busy bar used to land
// AFTER the delete had run, and the icon then stayed on top of the screen for good).
function skipAnimLanded() {
  skipAnimOnBar = true;
  if (skipAnimTimer !== null) clearTimeout(skipAnimTimer);
  skipAnimTimer = setTimeout(function () { skipAnimTimer = null; clearSkipAnim(); }, SKIP_ANIM_MS + SKIP_ANIM_TAIL_MS);
}
function clearSkipAnim() {
  skipAnimOnBar = false;
  if (skipAnimTimer !== null) { clearTimeout(skipAnimTimer); skipAnimTimer = null; }
  fetch("http://localhost/api/display/draw", {
    method: "DELETE", body: JSON.stringify({ application_name: APP_ID, element_ids: ["skipanim"] })
  }).then(null, report);
}

function skipTrack(dir) {
  var path = dir > 0 ? "next" : "previous";
  return ensureToken().then(function () {
    return fetch("https://api.spotify.com/v1/me/player/" + path, {
      method: "POST", headers: { "Authorization": "Bearer " + accessToken, "Content-Length": "0" }, body: ""
    });
  }).then(function (res) {
    note(LOG + "skip " + path + " HTTP " + res.status, res.status >= 400);
    traceMark("wheel", "spotify");
    if (res.status >= 400 && skipHold) { skipHold = null; setTimeout(requestPoll, 300); }   // the skip did not happen: let the poll undo the guess
    if (res.status === 403) report(new Error("skip refused: token needs user-modify-playback-state, and Premium"));
  }).then(null, report);
}

// One skip per wheel click, queued so they go out one at a time in click order. When the queue has emptied,
// one poll shows the track Spotify landed on.
function queueSkip(dir) {
  if (queuedSkips >= MAX_QUEUED_SKIPS) return;
  queuedSkips++;
  skipChain = skipChain.then(function () { return stopped ? null : skipTrack(dir); }).then(function () {
    queuedSkips--;
    if (queuedSkips === 0) setTimeout(requestPoll, 600);   // let Spotify switch, then show the new track
  });
}

// Volume mode: each click is one step of VOLUME_STEP percent. The current volume comes from /me/player
// (the now-playing answer has none), then is tracked locally. The PUT is sent after a short pause.
var VOLUME_STEP = 5, VOLUME_SETTLE_MS = 150, VOLUME_CHECK_MS = 1500;
var volume = null;            // percent, null until read
var volumeTimer = null;       // pause after the last wheel click, then the PUT goes out
var volumeDirty = false;      // a wheel change has not been sent yet
var volumeBusy = false;       // a volume change is being sent
var volumeSum = 0, volumeReading = null;   // clicks made before the level was known, applied once it is
var volumeRefreshTimer = null;

// While a change is pending or on its way, an API answer must not overwrite what the wheel just set.
function volumeSettled() { return volumeTimer === null && !volumeDirty && !volumeBusy; }

function startVolumeRefresh() {
  stopVolumeRefresh();
  volumeRefreshTimer = setInterval(function () {
    if (stopped || wheelMode !== "volume" || !volumeSettled()) return;   // never over a pending change
    readVolume();
  }, VOLUME_REFRESH_MS);
}
function stopVolumeRefresh() {
  if (volumeRefreshTimer !== null) { clearInterval(volumeRefreshTimer); volumeRefreshTimer = null; }
}

// Read the level from Spotify. It is applied (and the meter redrawn) when it differs from what is shown,
// unless a wheel change is still pending or being sent.
function readVolume() {
  return ensureToken().then(function () {
    return fetch("https://api.spotify.com/v1/me/player", { headers: { "Authorization": "Bearer " + accessToken } });
  }).then(function (res) {
    if (res.status === 204 || !res.ok) { note(LOG + "volume read HTTP " + res.status, res.status !== 204); return; }
    return readCapped(res, BODY_CAP).then(function (t) {
      var j = JSON.parse(t);
      if (!(j && j.device && typeof j.device.volume_percent === "number")) return;
      var api = j.device.volume_percent;
      if (!volumeSettled()) { note(LOG + "volume read " + api + " ignored, a change is pending"); return; }
      note(LOG + "volume is " + api + (volume !== null && volume !== api ? " (was shown as " + volume + ")" : ""));
      var changed = volume !== api;
      volume = api;
      if (changed && lastTrack && !stopped) draw(frameFor(lastTrack));   // correct the meter to what Spotify says
    });
  }).then(null, report);
}

function sendVolume(pct) {
  return ensureToken().then(function () {
    return fetch("https://api.spotify.com/v1/me/player/volume?volume_percent=" + pct, {
      method: "PUT", headers: { "Authorization": "Bearer " + accessToken, "Content-Length": "0" }, body: ""
    });
  }).then(function (res) {
    note(LOG + "volume " + pct + " HTTP " + res.status, res.status >= 400);
    traceMark("vol", "spotify");
  }).then(null, report);
}

// The PUT goes out after the wheel pauses, then the level is read back a moment later: if Spotify (or the
// device) ended up at a different number, the meter follows it.
function flushVolume() {
  volumeTimer = null;
  if (stopped || !volumeDirty) return;
  volumeDirty = false;
  volumeBusy = true;
  sendVolume(volume).then(function () {
    volumeBusy = false;
    setTimeout(function () {
      if (!stopped && wheelMode === "volume" && volumeSettled()) readVolume();
    }, VOLUME_CHECK_MS);
  });
}

// One wheel click in volume mode: the level and the meter change right now; the request follows.
function stepVolume(clicks) {
  traceBegin("vol");
  volume = Math.max(0, Math.min(100, volume + clicks * VOLUME_STEP));
  volumeDirty = true;
  if (lastTrack) draw(frameFor(lastTrack));
  if (volumeTimer !== null) clearTimeout(volumeTimer);
  volumeTimer = setTimeout(flushVolume, VOLUME_SETTLE_MS);
}

function onWheel(delta) {
  note(LOG + "wheel " + (delta > 0 ? "+1" : "-1") + " " + wheelMode);   // every click, so a lost one shows in the log
  if (!cfg || !cfg.clientId || !cfg.refreshToken) return;
  if (wheelMode === "volume") {
    if (volume === null) {   // level not known yet: read it, then apply the clicks made meanwhile
      volumeSum += delta;
      if (volumeReading === null) {
        volumeReading = readVolume().then(function () {
          volumeReading = null;
          var sum = volumeSum; volumeSum = 0;
          if (volume !== null && sum && !stopped) stepVolume(sum);
        });
      }
      return;
    }
    stepVolume(delta);
    return;
  }
  var dir = delta > 0 ? 1 : -1, now = Date.now();
  var newScroll = now - lastSkipClickAt > SCROLL_GAP_MS;   // any click, even a backward one, keeps the current scroll going
  lastSkipClickAt = now;
  if (!newScroll) return;                         // the same scroll: nothing more to do
  if (queuedSkips > 0 && now - lastSkipStartAt < 3000 && dir === lastSkipDir) { note(LOG + "wheel ignored, the last skip is not answered yet"); return; }   // the tail of a long turn, not a second skip
  lastSkipStartAt = now; lastSkipDir = dir;
  traceBegin("wheel");
  ledPause();
  if (lyricsOn) {   // lyrics mode: the lyric lines and any launch animation go at once, the normal view shows with the new song
    lySkipHold = true;
    if (lySkipHoldTimer !== null) clearTimeout(lySkipHoldTimer);
    lySkipHoldTimer = setTimeout(function () {   // the skip did not bring a new song (nothing playing, a restart): lyrics come back
      lySkipHoldTimer = null;
      lySkipHold = false;
      if (lyricsOn && lastTrack && !introOn && !introWait) draw(frameFor(lastTrack));
    }, 6000);
    if (introOn || introWait || introDelayTimer !== null) introStop();
  }
  var drew = skipGuess(dir);                      // the text of the song that is coming, without waiting for a poll
  if (lyricsOn && !drew && lastTrack) { draw(frameFor(lastTrack)); drew = true; }   // no guess: still switch to the normal view now
  if (skipAnimTimer === null || skipAnimDir !== dir) playSkipAnim(dir, drew);   // the animation (same request as the text), unless this direction is already playing
  queueSkip(dir);                                 // and one skip, right away
}

// Start button: pause when playing, resume when paused (Spotify's PUT pause / play with no body resumes).
// The screen and the choice of the next press follow the press at once: lastTrack.playing is flipped locally, so a
// second press right after the first sends the opposite command instead of repeating it. Polls that still report
// the old state for PLAY_HOLD_MS are overridden (Spotify takes a moment to switch), then the poll is trusted again.
// The commands go out one after another, in press order.
var PLAY_HOLD_MS = 4000;
var playHold = null;          // { playing, until } after a press
var playChain = Promise.resolve();

function setLocalPlaying(p) {
  if (!lastTrack) return;
  lastTrack.progressMs = positionMs(lastTrack);   // freeze or restart the estimate from where it is now
  lastTrack.at = Date.now();
  lastTrack.playing = p;
  if (p) scheduleEndPoll(lastTrack); else clearEndPoll();
  draw(frameFor(lastTrack));
}

function togglePlay() {
  if (!cfg || !cfg.clientId || !cfg.refreshToken) return;
  var want = lastTrack ? !lastTrack.playing : true;
  var path = want ? "play" : "pause";
  if (traces.start) traces.start.want = want;
  playHold = { playing: want, until: Date.now() + PLAY_HOLD_MS };
  setLocalPlaying(want);
  playChain = playChain.then(function () {
    return ensureToken().then(function () {
      return fetch("https://api.spotify.com/v1/me/player/" + path, {
        method: "PUT", headers: { "Authorization": "Bearer " + accessToken, "Content-Length": "0" }, body: ""
      });
    }).then(function (res) {
      note(LOG + path + " HTTP " + res.status, res.status >= 400);
      traceMark("start", "spotify");
      if (res.status >= 400) playHold = null;   // it did not work: let the next poll show the truth
      setTimeout(requestPoll, 600);             // confirm the new state
    });
  }).then(null, function (err) { playHold = null; report(err); });
}

// The wheel button switches between skipping and volume, and redraws the icon.
function toggleWheelMode() {
  wheelMode = wheelMode === "skip" ? "volume" : "skip";
  note(LOG + "wheel mode " + wheelMode);
  ledPause();
  if (lastTrack) { var mf = frameFor(lastTrack); drawNow(mf, ["mode", "artist", "artistfade", "artistfadel"]); draw(mf); } else requestPoll();   // the icon first (its own request, not queued), the rest after it
  if (skipAnimTimer !== null) clearSkipAnim();   // after the icon draw: an animation still on screen would hide the new icon
  if (wheelMode === "volume") {
    if (cfg && cfg.refreshToken) readVolume();   // read on entering volume mode: it may have changed elsewhere (sent after the icon)
    startVolumeRefresh();                       // then every VOLUME_REFRESH_MS, only while in this mode
  } else {
    stopVolumeRefresh();
  }
}

// ---- Power off (0.3.115) ----
// An app on this bar cannot switch the bar off itself: the firmware's JS allowlist (read from the public firmware
// source, applications/services/web_server/http_api/api_root.c) does not include /api/input at all, so every key,
// not only "off", is refused for a request tagged as coming from a JS app (every fetch an app makes carries that tag,
// and the app cannot remove it) - confirmed on the real bar, HTTP 403 Forbidden from every address tried, including
// the quit+off fallback. Chasing that further is a dead end.
// What DOES work (owner 2026-12-04): a device OUTSIDE the bar's JS sandbox is not tagged and is not refused. The
// owner's phone runs a macro that is triggered by this one request and sends the bar its own real off sequence over
// the network; that is not this app's concern, only that the request reaches the phone. One trigger only: after
// AUTO_OFF_MS (10 min) without a playing track, checked every AUTO_OFF_CHECK_MS. If the phone cannot be reached, or
// answers anything but success, nothing else happens: the bar stays on, and idleCheck tries again after another full
// AUTO_OFF_MS of continued silence (not sooner: lastPowerAt's one-minute guard is unrelated to this, it only stops two
// calls within the same tick from overlapping).
var AUTO_OFF_MS = 600000, AUTO_OFF_CHECK_MS = 15000;
var autoOffOn = false, idleSince = 0, idleTimer = null, lastPowerAt = 0;
function powerOff(reason) {
  var now = Date.now();
  if (now - lastPowerAt < 60000) return;   // not twice within the same minute
  lastPowerAt = now;
  note(LOG + "power off requested (" + reason + "): calling the auto off address");
  fetch(cfg.autoOffUrl).then(function (res) {
    return res.text().then(function (t) {
      if (res.status >= 200 && res.status < 300) note(LOG + "power off: the phone accepted it (HTTP " + res.status + ")");
      else note(LOG + "power off: the phone answered HTTP " + res.status + " " + String(t).slice(0, 80) + ", doing nothing else", true);
    });
  }, function (err) { note(LOG + "power off: the phone could not be reached (" + (err && err.message ? err.message : err) + "), doing nothing else", true); });
}
function idleCheck() {
  if (stopped || !autoOffOn) return;
  var now = Date.now();
  if (lastTrack && lastTrack.playing) { idleSince = 0; return; }
  if (idleSince === 0) { idleSince = now; return; }
  if (now - idleSince >= AUTO_OFF_MS) { idleSince = now; powerOff("no music for " + Math.round(AUTO_OFF_MS / 60000) + " min"); }
}

// Debug mode (setting debug_mode, read once at start): the HTTP API can only send a quick tap, never a hold, so with
// it on, DEBUG_PRESS_COUNT short presses of Start within DEBUG_PRESS_WINDOW_MS do what holding Start does (lyrics on or
// off). Every press still toggles play/pause, the last one too, so an even count ends in the state it began in.
var DEBUG_PRESS_COUNT = 4, DEBUG_PRESS_WINDOW_MS = 10000;
var debugMode = false;
var startPresses = [];
function debugStartCombo() {
  var now = Date.now();
  startPresses.push(now);
  while (startPresses.length && now - startPresses[0] > DEBUG_PRESS_WINDOW_MS) startPresses.shift();
  if (startPresses.length < DEBUG_PRESS_COUNT) return false;
  startPresses = [];
  return true;
}

function main() {
  unbindInput = listen("input", function (event) {
    if (stopped) return;
    if (event.key === "encoder") { onWheel(event.delta > 0 ? 1 : -1); return; }
    // Log every input while developing: the log is how the real action names show up.
    note(LOG + "input " + event.key + " " + event.action);
    ledPause();
    if (event.key === "back" && event.action === "short") { stop(); return; }
    if (event.key === "start" && event.action === "short") {
      traceBegin("start");
      togglePlay();
      if (debugMode && debugStartCombo()) { note(LOG + "debug: " + DEBUG_PRESS_COUNT + " Start presses, lyrics toggle"); toggleLyrics(); }
      return;
    }
    if (event.key === "start" && event.action === "long") { traceBegin("lyrics"); toggleLyrics(); return; }   // hold Start: lyrics on or off
    if (event.key === "ok" && event.action === "short" && cfg && cfg.clientId && cfg.refreshToken) { traceBegin("mode"); toggleWheelMode(); }
  });

  showMessage("Busify", "Loading");

  loadConfig().then(function (c) {
    if (stopped) return;
    cfg = c;
    var dz = cfg.barDelay;
    if (dz !== "" && !isNaN(Number(dz)) && isFinite(Number(dz)) && Number(dz) >= -500 && Number(dz) <= 1000) barDelayMs = Number(dz);
    note(LOG + "bar delay " + barDelayMs + "ms");
    var ld = cfg.lyricsDelay;
    if (ld !== "" && !isNaN(Number(ld)) && isFinite(Number(ld)) && Number(ld) >= 0 && Number(ld) <= 500) lyricsDelayPct = Number(ld);
    note(LOG + "lyrics delay " + lyricsDelayPct + "%");
    debugMode = cfg.debug === true;
    note(LOG + "remote control mode " + (debugMode ? "on" : "off"));
    ledEnabled = cfg.led !== false;
    note(LOG + "timed leds " + (ledEnabled ? "on" : "off"));
    if (ledEnabled) ledTimer = setTimeout(ledStep, LED_STEP_MS);
    autoOffOn = /^https?:\/\//.test(cfg.autoOffUrl);   // only when the owner has entered an address in the settings
    note(LOG + "auto off " + (autoOffOn ? "on (" + Math.round(AUTO_OFF_MS / 60000) + " min without music)" : "off"));
    if (autoOffOn) idleTimer = setInterval(idleCheck, AUTO_OFF_CHECK_MS);
    if (!cfg.clientId || !cfg.refreshToken) {
      showMessage("Set up Busify", "Open app settings");
      return;
    }
    tickTimer = setInterval(tick, TICK_MS);
    requestPoll();
  }).then(null, function (err) {
    report(err);
    showMessage("Settings error", "See device log");
  });
}

main();
