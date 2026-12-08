// Rendering measurements for the JC-ROYAL 3.0 redesign (felt texture removed, table and HUD redrawn): the same
// scenarios run against the build before and after, in the same browser on the same machine, so the two sets of
// numbers can be compared. It reports what it measured and nothing else.
//
// Usage: node tests/visual/perf-royal3.mjs <label> [baseUrl]   (RUNS=3 by default)
//   Writes tests/visual/out-royal3/<label>/perf.json.
//
// Scenarios (each run RUNS times, medians reported):
//   live-desktop  1440x900 @1x, a 6-seat bot table, 20 s of play (this page checks/calls when it is asked to act)
//   live-phone    390x844 @3x, 4x CPU slowdown (a low-end phone), a 9-seat bot table, 20 s of play
//   resize        1440x900 @1x, the seated 6-seat table taken through six window sizes three times (deterministic)
//   turn-desktop  1440x900 @1x, a 6-seat bot table, 10 s of my own turn with no input: the bots wait, so what moves is
//                 the turn clock and my seat's glow (isolates what the clock costs; the play windows vary with the hand)
//   turn-phone    the same at 390x844 @3x with 4x CPU slowdown, on the 9-seat table
// ONLY=name,name runs those scenarios alone (the bundle and env are always written).
// RAF=0 leaves the frame counter off. Its requestAnimationFrame loop makes the page draw on the main thread at every
// vsync, and each of those frames samples every running CSS animation again, compositor ones included; without it the
// trace shows what the page itself asks of the main thread (frame fields are then null). DIST=dir measures another
// build's files for the bundle figures.
// Per scenario: frames (rAF) → mean FPS, p95 / max frame time, frames over 33 ms; long tasks (count, total ms); the
// trace's Paint, raster, layout and style-recalc time (and the number of style recalcs); JS heap after; CLS over the
// window.
import { chromium } from "@playwright/test";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const label = process.argv[2] ?? "run";
const base = process.argv[3] ?? "http://127.0.0.1:8798";
const RUNS = Number(process.env.RUNS ?? 3);
const ONLY = process.env.ONLY ? process.env.ONLY.split(",") : null;
const wanted = (name) => !ONLY || ONLY.includes(name);
const RAF = process.env.RAF !== "0";
const out = `tests/visual/out-royal3/${label}`;
mkdirSync(out, { recursive: true });
const stamp = Date.now().toString(36).slice(-5);
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "chrome" });

async function signUp(name, vp) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.dpr, ...(vp.mobile ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage();
  const local = `${name}${stamp}`;
  await page.goto(`${base}/register`);
  await page.getByLabel(/이메일 아이디|Email name/).fill(local);
  await page.getByLabel(/이메일 도메인|Email domain/).selectOption("__custom__");
  await page.getByLabel(/도메인 직접 입력|^Domain$/).fill("perf.dev");
  await page.getByRole("button", { name: /^(인증번호 받기|Send code)$/ }).click();
  const code = ((await page.getByTestId("dev-code").textContent()) ?? "").match(/\d{6}/)[0];
  await page.getByLabel(/^(인증번호|Verification code)$/).fill(code);
  await page.getByRole("button", { name: /^(확인|Verify)$/ }).click();
  await page.getByText(/^(인증 완료|Verified)$/).waitFor();
  await page.getByLabel(/닉네임|Nickname/).fill(local);
  await page.getByLabel(/^(생년월일|Date of birth)$/).fill("1990-01-01");
  await page.getByLabel(/^(비밀번호|Password)$/).fill("Password123!");
  await page.getByLabel(/^(비밀번호 확인|Confirm password)$/).fill("Password123!");
  await page.getByLabel(/전체 동의|Agree to all/).check();
  await page.getByText(/사용 가능한 닉네임|Nickname available/).waitFor();
  await page.getByRole("button", { name: /회원가입|Create account/ }).click();
  await page.waitForURL(`${base}/`);
  return page;
}

async function sit(page, tableId) {
  await page.goto(`${base}/table/${tableId}?sit=1`);
  await page.getByTestId("buyin-confirm").click();
  await page.waitForSelector("[data-testid=table]");
}

/** Stands up (folding first if a hand is on), so the table's one free seat is free again for the next section. */
async function leave(page) {
  const btn = page.getByTestId("leave");
  if (!(await btn.isVisible().catch(() => false))) return;
  await btn.click().catch(() => {});
  // The fold confirmation comes up only mid-hand, and a moment after the click: wait for it a little (isVisible would
  // not wait), and go on without it when no hand is on.
  const fold = page.getByTestId("leave-fold");
  const asked = await fold.waitFor({ state: "visible", timeout: 1500 }).then(() => true, () => false);
  if (asked) await fold.click().catch(() => {});
  // A seat left mid-hand stays held until that hand ends (Seat: held-N): wait until it can be sat in again.
  await page.locator("[data-testid^=sit-]").first().waitFor({ timeout: 45_000 }).catch(() => {});
  await page.waitForTimeout(500);
}

/** Starts the page-side counters: rAF intervals (unless RAF=0), long tasks, layout shifts. */
const startCounters = (page) =>
  page.evaluate((raf) => {
    const w = window;
    const st = (w.__perf = { frames: [], long: [], cls: 0, on: true });
    let last = performance.now();
    const tick = (t) => {
      st.frames.push(t - last);
      last = t;
      if (st.on) requestAnimationFrame(tick);
    };
    if (raf) requestAnimationFrame(tick);
    try {
      st.lo = new PerformanceObserver((l) => l.getEntries().forEach((e) => st.long.push(e.duration)));
      st.lo.observe({ type: "longtask" });
    } catch {}
    try {
      st.ls = new PerformanceObserver((l) => l.getEntries().forEach((e) => !e.hadRecentInput && (st.cls += e.value)));
      st.ls.observe({ type: "layout-shift" });
    } catch {}
  }, RAF);

const stopCounters = (page) =>
  page.evaluate(() => {
    const st = window.__perf;
    st.on = false;
    st.lo?.disconnect();
    st.ls?.disconnect();
    const f = st.frames.slice(1).sort((a, b) => a - b);
    const sum = f.reduce((a, b) => a + b, 0);
    const pct = (p) => f[Math.min(f.length - 1, Math.floor(p * f.length))] ?? 0;
    const counted = f.length > 0;
    return {
      frames: counted ? f.length : null,
      fps: counted ? Math.round((1000 * f.length * 10) / sum) / 10 : null,
      p95FrameMs: counted ? Math.round(pct(0.95) * 10) / 10 : null,
      maxFrameMs: counted ? Math.round((f.at(-1) ?? 0) * 10) / 10 : null,
      over33: counted ? f.filter((x) => x > 33.4).length : null,
      longTasks: st.long.length,
      longTaskMs: Math.round(st.long.reduce((a, b) => a + b, 0)),
      cls: Math.round(st.cls * 1000) / 1000,
      heapMB: performance.memory ? Math.round((performance.memory.usedJSHeapSize / 1048576) * 10) / 10 : null,
    };
  });

/** Sums the trace's rendering events (ms): Paint (main thread), raster, layout, style recalc, layer tree updates. */
function traceTotals(buf) {
  const events = JSON.parse(buf.toString()).traceEvents ?? [];
  const pick = { Paint: "paint", RasterTask: "raster", Layout: "layout", UpdateLayoutTree: "style", UpdateLayerTree: "layerTree", PrePaint: "prePaint", Layerize: "layerize" };
  const t = { paint: 0, raster: 0, layout: 0, style: 0, layerTree: 0, prePaint: 0, layerize: 0, paints: 0, recalcs: 0 };
  for (const e of events) {
    const k = pick[e.name];
    if (!k || e.ph !== "X") continue;
    t[k] += (e.dur ?? 0) / 1000;
    if (k === "paint") t.paints++;
    if (k === "style") t.recalcs++;
  }
  for (const k of Object.keys(t)) t[k] = Math.round(t[k] * 10) / 10;
  return t;
}

async function checkOrCall(page) {
  const bar = page.getByTestId("action-bar");
  if (!(await bar.isVisible().catch(() => false))) return;
  const check = bar.getByRole("button", { name: /^(체크|Check)$/ });
  const call = bar.getByRole("button", { name: /^(콜|Call)/ });
  const b = (await check.isVisible().catch(() => false)) ? check : call;
  if ((await b.isVisible().catch(() => false)) && (await b.isEnabled().catch(() => false))) await b.click({ timeout: 1_000 }).catch(() => {});
}

async function measureWindow(page, body) {
  await startCounters(page);
  await browser.startTracing(page, { categories: ["devtools.timeline", "disabled-by-default-devtools.timeline"] });
  await body();
  const trace = traceTotals(await browser.stopTracing());
  const counters = await stopCounters(page);
  return { ...counters, ...trace };
}

const median = (xs) => {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};
function summarize(runs) {
  const keys = Object.keys(runs[0] ?? {});
  return Object.fromEntries(keys.map((k) => [k, median(runs.map((r) => r[k]))]));
}

const results = {};
const scenarios = {
  "live-desktop": { vp: { width: 1440, height: 900, dpr: 1 }, table: "e2e-bd6", cpu: 1 },
  "live-phone": { vp: { width: 390, height: 844, dpr: 3, mobile: true }, table: "e2e-bd9", cpu: 4 },
};
for (const [name, s] of Object.entries(scenarios)) {
  if (!wanted(name)) continue;
  const runs = [];
  for (let r = 0; r < RUNS; r++) {
    const page = await signUp(`p${name.slice(5, 7)}${r}`, s.vp);
    const cdp = await page.context().newCDPSession(page);
    await sit(page, s.table);
    await page.getByTestId("action-bar").waitFor({ timeout: 60_000 }).catch(() => {});
    if (s.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: s.cpu });
    runs.push(
      await measureWindow(page, async () => {
        const end = Date.now() + 20_000;
        while (Date.now() < end) {
          await checkOrCall(page);
          await page.waitForTimeout(350);
        }
      }),
    );
    await leave(page);
    await page.context().close();
    console.log(name, r, JSON.stringify(runs.at(-1)));
  }
  results[name] = { runs, median: summarize(runs) };
}

const turns = {
  "turn-desktop": { vp: { width: 1440, height: 900, dpr: 1 }, table: "e2e-bd6", cpu: 1 },
  "turn-phone": { vp: { width: 390, height: 844, dpr: 3, mobile: true }, table: "e2e-bd9", cpu: 4 },
};
for (const [name, s] of Object.entries(turns)) {
  if (!wanted(name)) continue;
  const runs = [];
  for (let r = 0; r < RUNS; r++) {
    const page = await signUp(`pt${name.slice(5, 7)}${r}`, s.vp);
    const cdp = await page.context().newCDPSession(page);
    await sit(page, s.table);
    // My turn (the dock is up), with the deal's movement over; the room gives 60 s a turn.
    await page.getByTestId("action-bar").waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    if (s.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: s.cpu });
    runs.push(await measureWindow(page, () => page.waitForTimeout(10_000)));
    await leave(page);
    await page.context().close();
    console.log(name, r, JSON.stringify(runs.at(-1)));
  }
  results[name] = { runs, median: summarize(runs) };
}

if (wanted("resize")) {
  const runs = [];
  for (let r = 0; r < RUNS; r++) {
    const page = await signUp(`prs${r}`, { width: 1440, height: 900, dpr: 1 });
    await sit(page, "e2e-bd6");
    await page.waitForTimeout(1500);
    const sizes = [[1440, 900], [1280, 720], [1920, 1080], [1024, 768], [1366, 768], [1600, 900]];
    runs.push(
      await measureWindow(page, async () => {
        for (let k = 0; k < 3; k++)
          for (const [w, h] of sizes) {
            await page.setViewportSize({ width: w, height: h });
            await page.waitForTimeout(250);
          }
      }),
    );
    await leave(page);
    await page.context().close();
    console.log("resize", r, JSON.stringify(runs.at(-1)));
  }
  results.resize = { runs, median: summarize(runs) };
}

/** The built web app's files: bytes and gzip bytes by kind, and the felt texture if present. */
function bundle(dir) {
  const files = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(dir);
  const by = {};
  for (const f of files) {
    const ext = f.split(".").pop();
    const b = readFileSync(f);
    by[ext] ??= { files: 0, bytes: 0, gzip: 0 };
    by[ext].files++;
    by[ext].bytes += b.length;
    if (["js", "css", "html", "svg"].includes(ext)) by[ext].gzip += gzipSync(b).length;
  }
  return { by, felt: files.filter((f) => /felt/i.test(f)).map((f) => ({ file: f.replace(/\\/g, "/"), bytes: statSync(f).size })) };
}
// DIST: another build's output, when the build measured is not this checkout's (the "before" run against main).
results.bundle = bundle(process.env.DIST ?? "apps/web/dist");
results.env = { chrome: browser.version(), runs: RUNS, frameCounter: RAF, at: new Date().toISOString() };
writeFileSync(`${out}/perf.json`, JSON.stringify(results, null, 1));
console.log(JSON.stringify(Object.fromEntries(Object.entries(results).filter(([k]) => k !== "bundle" && k !== "env").map(([k, v]) => [k, v.median]))));
await browser.close();
