// Watches the bar's log for an app crash (jerryscript fatal error / JS fatal event), saves the last 120 lines to
// docs/crash-<time>.txt the moment it appears, then relaunches the app. Run alongside stress.js.
//   BAR=10.0.4.20 node tools/crashwatch.js        (REAL_BAR_OK=1 not needed: it only reads the log and relaunches Busify)
const fs = require("fs"), path = require("path");
const BAR = process.env.BAR || "10.0.4.20", ID = "app.dacreator.busify";
const B = "http://" + BAR;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LAST = path.join(__dirname, "..", "docs", "lastlog-bar.txt");
let seenFatal = 0, overruns = 0;
(async () => {
  console.log("crashwatch on " + BAR);
  for (;;) {
    try {
      await fetch(B + "/api/log_dump", { method: "POST", signal: AbortSignal.timeout(15000) });
      const txt = await (await fetch(B + "/api/storage/read?path=/ext/log.txt", { signal: AbortSignal.timeout(20000) })).text();
      const lines = txt.split("\n");
      if (fs.existsSync(LAST)) fs.copyFileSync(LAST, LAST + ".prev");
      fs.writeFileSync(LAST, lines.filter((l) => !/Matter/.test(l)).slice(-400).join("\n"));   // a reboot wipes the bar's log: keep the newest copy here
      const fat = lines.filter((l) => /fatal error|JS fatal event/.test(l));
      const ov = lines.filter((l) => /log overrun/.test(l)).length;
      if (ov !== overruns) { console.log(new Date().toISOString() + " log overruns in the dump: " + ov); overruns = ov; }
      if (fat.length > seenFatal) {
        seenFatal = fat.length;
        const f = path.join(__dirname, "..", "docs", "crash-" + new Date().toISOString().replace(/[:.]/g, "-") + ".txt");
        fs.writeFileSync(f, lines.slice(-120).join("\n"));
        console.log(new Date().toISOString() + " CRASH: " + fat[fat.length - 1].slice(0, 160) + " -> " + f);
        await sleep(2000);
        const r = await fetch(B + "/api/apps/launch?app_id=" + ID, { method: "POST" });
        console.log("relaunch HTTP " + r.status);
      }
    } catch (e) { console.log(new Date().toISOString() + " watch error " + e.message); }
    await sleep(Number(process.env.WATCH_MS || 30000));
  }
})();
