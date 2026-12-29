// Visual grounding for the JC-ROYAL 3.0 client redesign: drives the real app (the e2e server: real workerd, built web
// app, bot tables from tests/e2e/server.mjs) and saves the same screens every run, so a "before" and an "after" run can
// be laid side by side. Nothing here asserts; the e2e suite does that. JPEG to keep the sets small.
//
// Usage: node tests/visual/capture-royal3.mjs <label> [baseUrl]
//   label: a folder under tests/visual/out-royal3/ (e.g. before, after)
//   baseUrl: default http://127.0.0.1:8798 (node tests/e2e/server.mjs)
//   ONLY=guest,lobby,phone,table6,table9,duel (env, comma-separated): shoot only those sections while iterating.
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";

const label = process.argv[2] ?? "run";
const base = process.argv[3] ?? "http://127.0.0.1:8798";
const out = `tests/visual/out-royal3/${label}`;
mkdirSync(out, { recursive: true });
const stamp = Date.now().toString(36).slice(-5);
const PASSWORD = "Password123!";
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "chrome" });
const errors = [];
const shots = [];
const metrics = {};
const only = process.env.ONLY?.split(",");
const want = (k) => !only || only.includes(k);

/** The spec's eight sizes, a phone on its side, a high-DPR phone and a desktop at 150% browser zoom (CSS px, DPR 1.5). */
const VIEWPORTS = {
  "360x640": { width: 360, height: 640, mobile: true, dpr: 2 },
  "390x844": { width: 390, height: 844, mobile: true, dpr: 1 },
  "390x844@3": { width: 390, height: 844, mobile: true, dpr: 3 },
  "430x932": { width: 430, height: 932, mobile: true, dpr: 1 },
  "768x1024": { width: 768, height: 1024, mobile: true, dpr: 1 },
  "844x390": { width: 844, height: 390, mobile: true, dpr: 1 },
  "1024x768": { width: 1024, height: 768, dpr: 1 },
  "1280x720": { width: 1280, height: 720, dpr: 1 },
  "1440x900": { width: 1440, height: 900, dpr: 1 },
  "1920x1080": { width: 1920, height: 1080, dpr: 1 },
  "1440x900z150": { width: 960, height: 600, dpr: 1.5 },
};
const PHONES = ["360x640", "390x844", "430x932", "768x1024", "844x390"];
const DESKTOPS = ["1024x768", "1280x720", "1440x900", "1920x1080", "1440x900z150"];
const ctxOpts = (vp) => ({
  viewport: { width: vp.width, height: vp.height },
  deviceScaleFactor: vp.dpr ?? 1,
  ...(vp.mobile ? { isMobile: true, hasTouch: true } : {}),
});

function watch(page, name) {
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
}

async function shot(page, name) {
  await page.screenshot({ path: `${out}/${name}.jpg`, type: "jpeg", quality: 72, fullPage: false, scale: "css" }).catch((e) => errors.push(`shot ${name}: ${e.message}`));
  shots.push(name);
}

/** The layout's own numbers for this screen: horizontal overflow, CLS so far, small tap targets, the bottom nav hidden. */
async function measure(page, name) {
  metrics[name] = await page
    .evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const buttons = Array.from(document.querySelectorAll("button, a[href], [role=button], input, select"))
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight);
      const small = buttons
        .filter(({ r }) => Math.min(r.width, r.height) < 24)
        .map(({ el, r }) => [el.tagName.toLowerCase(), el.getAttribute("data-testid") ?? "", (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 24), `${Math.round(r.width)}x${Math.round(r.height)}`].join("|"));
      // Controls pushed past the bottom of the screen (with no page scroll to reach them, on the table).
      const below = buttons.filter(({ r }) => r.top < innerHeight && r.bottom > innerHeight + 1).map(({ el }) => el.getAttribute("data-testid") ?? el.textContent?.trim().slice(0, 16));
      return {
        overflowX: document.documentElement.scrollWidth > vw + 1,
        tapTargets: buttons.length,
        under24px: small.length,
        under24pxWho: small,
        cutAtBottom: below,
        cls: Math.round((window.__cls ?? 0) * 1000) / 1000,
      };
    })
    .catch((e) => ({ error: e.message }));
}

async function newPage(name, vp) {
  const ctx = await browser.newContext(ctxOpts(vp));
  await ctx.addInitScript(() => {
    window.__cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
      }).observe({ type: "layout-shift", buffered: true });
    } catch {}
  });
  const page = await ctx.newPage();
  watch(page, name);
  return page;
}

async function signUp(name, vp) {
  const page = await newPage(name, vp);
  const local = `${name}${stamp}`;
  await page.goto(`${base}/register`);
  await page.getByLabel(/이메일 아이디|Email name/).fill(local);
  await page.getByLabel(/이메일 도메인|Email domain/).selectOption("__custom__");
  await page.getByLabel(/도메인 직접 입력|^Domain$/).fill("visual.dev");
  await page.getByRole("button", { name: /^(인증번호 받기|Send code)$/ }).click();
  const code = ((await page.getByTestId("dev-code").textContent()) ?? "").match(/\d{6}/)[0];
  await page.getByLabel(/^(인증번호|Verification code)$/).fill(code);
  await page.getByRole("button", { name: /^(확인|Verify)$/ }).click();
  await page.getByText(/^(인증 완료|Verified)$/).waitFor();
  await page.getByLabel(/닉네임|Nickname/).fill(local);
  await page.getByLabel(/^(생년월일|Date of birth)$/).fill("1990-01-01");
  await page.getByLabel(/^(비밀번호|Password)$/).fill(PASSWORD);
  await page.getByLabel(/^(비밀번호 확인|Confirm password)$/).fill(PASSWORD);
  await page.getByLabel(/전체 동의|Agree to all/).check();
  await page.getByText(/사용 가능한 닉네임|Nickname available/).waitFor();
  await page.getByRole("button", { name: /회원가입|Create account/ }).click();
  await page.waitForURL(`${base}/`);
  return page;
}

async function resize(page, key) {
  const vp = VIEWPORTS[key];
  await page.setViewportSize({ width: vp.width, height: vp.height });
  await page.waitForTimeout(450);
}

async function section(name, fn) {
  if (!want(name)) return;
  const t0 = Date.now();
  try {
    await fn();
  } catch (e) {
    errors.push(`section ${name}: ${e.message.split("\n")[0]}`);
  }
  console.log(`${name}: ${Math.round((Date.now() - t0) / 1000)}s`);
}

/** Sits at a table with the most the buy-in allows (the dialog's range pushed to its max). */
/** Stands up (folding first if a hand is on), so the table's one free seat is free again for the next section. */
async function leave(page) {
  const btn = page.getByTestId("leave");
  if (!(await btn.isVisible().catch(() => false))) return;
  await btn.click().catch(() => {});
  const fold = page.getByTestId("leave-fold");
  if (await fold.isVisible({ timeout: 1500 }).catch(() => false)) await fold.click().catch(() => {});
  // A seat left mid-hand stays held until that hand ends (Seat: held-N): wait until it can be sat in again.
  await page.locator("[data-testid^=sit-]").first().waitFor({ timeout: 45_000 }).catch(() => {});
  await page.waitForTimeout(500);
}

async function sit(page, tableId, max = false) {
  await page.goto(`${base}/table/${tableId}?sit=1`);
  const confirm = page.getByTestId("buyin-confirm");
  await confirm.waitFor();
  if (max) {
    await page.getByRole("dialog").locator('input[type="range"]').evaluate((el) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      set.call(el, el.max);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.waitForTimeout(150);
  }
  await confirm.click();
  await page.waitForSelector("[data-testid=table]");
}
const visible = (l) => l.isVisible().catch(() => false);
const boardCount = (p) => p.locator("[data-testid=board] [data-card]").count();

async function checkOrCall(page) {
  const bar = page.getByTestId("action-bar");
  if (!(await visible(bar))) return false;
  const check = bar.getByRole("button", { name: /^(체크|Check)$/ });
  const call = bar.getByRole("button", { name: /^(콜|Call)/ });
  const b = (await visible(check)) ? check : call;
  if ((await visible(b)) && (await b.isEnabled().catch(() => false))) {
    await b.click({ timeout: 2_000 }).catch(() => {});
    return true;
  }
  return false;
}

async function fold(page) {
  const b = page.getByTestId("action-bar").getByRole("button", { name: /^(폴드|Fold)/ });
  if (!(await visible(b)) || !(await b.isEnabled().catch(() => false))) return false;
  await b.click({ timeout: 2_000 }).catch(() => {});
  return true;
}

async function shove(page) {
  const bar = page.getByTestId("action-bar");
  if (!(await visible(bar))) return false;
  const again = /^(한 번 더|Press again)/;
  const press = async (name) => {
    const b = bar.getByRole("button", { name });
    if (!(await visible(b)) || !(await b.isEnabled().catch(() => false))) return false;
    await b.click({ timeout: 2_000 }).catch(() => {});
    return true;
  };
  const toggle = bar.getByTestId("action-dock-toggle");
  if ((await visible(toggle)) && (await toggle.isEnabled().catch(() => false))) {
    await page.waitForTimeout(400);
    await toggle.click({ timeout: 2_000 }).catch(() => {});
    if (await press(/^(최대|Max)$/)) {
      const commit = bar.getByTestId("action-commit");
      await page.waitForTimeout(250);
      await commit.click({ timeout: 2_000 }).catch(() => {});
      await page.waitForTimeout(400); // a sooner press counts as part of the first
      if (again.test((await commit.textContent().catch(() => "")) ?? "")) await commit.click({ timeout: 2_000 }).catch(() => {});
      return true;
    }
  }
  if ((await press(/^(콜|Call)/)) || (await press(/^(올인|All-in)/i))) {
    await page.waitForTimeout(400);
    await press(again);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- guest screens
await section("guest", async () => {
  for (const key of ["360x640", "390x844", "1440x900"]) {
    const p = await newPage(`guest-${key}`, VIEWPORTS[key]);
    for (const [path, name] of [["/login", "login"], ["/register", "register"], ["/trust", "trust"]]) {
      await p.goto(`${base}${path}`);
      await p.waitForTimeout(600);
      await shot(p, `guest-${name}-${key}`);
      await measure(p, `guest-${name}-${key}`);
    }
    await p.context().close();
  }
});

// ---------------------------------------------------------------- desktop account: lobby, dialogs, pages
let d = null;
await section("lobby", async () => {
  d = await signUp("vd", VIEWPORTS["1440x900"]);
  await d.waitForSelector("[data-testid=lobby-table]");
  await d.waitForTimeout(600);
  for (const key of DESKTOPS) {
    await resize(d, key);
    await shot(d, `lobby-${key}`);
    await measure(d, `lobby-${key}`);
  }
  await resize(d, "1440x900");
  // The room list scrolled into view (the list itself, below whatever the lobby puts first).
  await d.getByTestId("lobby-table").first().scrollIntoViewIfNeeded();
  await d.waitForTimeout(300);
  await shot(d, "lobby-rooms-1440x900");
  await d.evaluate(() => scrollTo(0, 0));
  const create = d.getByTestId("room-create-open-wide");
  if (await visible(create)) {
    await create.click();
    await d.waitForTimeout(500);
    await shot(d, "lobby-create-1440x900");
    await d.keyboard.press("Escape");
    await d.waitForTimeout(300);
  }
  await d.getByTestId("settings-open").click();
  await d.waitForTimeout(500);
  await shot(d, "settings-1440x900");
  await d.keyboard.press("Escape");
  for (const [path, name] of [
    ["/me", "me"],
    ["/me/hands", "hands"],
    ["/friends", "friends"],
    ["/messages", "messages"],
    ["/notifications", "notifications"],
    ["/tournaments", "tournaments"],
    ["/leaderboard", "leaderboard"],
    ["/board", "board"],
    ["/academy", "academy"],
    ["/trust", "trust"],
  ]) {
    await d.goto(`${base}${path}`);
    await d.waitForTimeout(900);
    await shot(d, `page-${name}-1440x900`);
    await measure(d, `page-${name}-1440x900`);
  }
});

// ---------------------------------------------------------------- phone account: lobby, dialogs, pages
let m = null;
await section("phone", async () => {
  m = await signUp("vm", VIEWPORTS["390x844"]);
  await m.waitForSelector("[data-testid=lobby-table]");
  await m.waitForTimeout(600);
  for (const key of PHONES) {
    await resize(m, key);
    await shot(m, `lobby-${key}`);
    await measure(m, `lobby-${key}`);
  }
  await resize(m, "390x844");
  await m.getByTestId("lobby-table").first().scrollIntoViewIfNeeded();
  await m.waitForTimeout(300);
  await shot(m, "lobby-rooms-390x844");
  await m.evaluate(() => scrollTo(0, 0));
  const create = m.getByTestId("room-create-open");
  if (await visible(create)) {
    await create.tap();
    await m.waitForTimeout(500);
    await shot(m, "lobby-create-390x844");
    await m.keyboard.press("Escape");
    await m.waitForTimeout(300);
  }
  await m.getByTestId("settings-open").tap();
  await m.waitForTimeout(500);
  await shot(m, "settings-390x844");
  await m.keyboard.press("Escape");
  for (const [path, name] of [["/me", "me"], ["/friends", "friends"], ["/tournaments", "tournaments"], ["/academy", "academy"], ["/messages", "messages"]]) {
    await m.goto(`${base}${path}`);
    await m.waitForTimeout(900);
    await shot(m, `page-${name}-390x844`);
    await measure(m, `page-${name}-390x844`);
  }
  await m.goto(`${base}/`);
  await m.waitForTimeout(600);
});

// High DPR: the same phone lobby drawn at 3x (a fresh context: the scale is the context's).
await section("phone", async () => {
  const p = await signUp("vx", VIEWPORTS["390x844@3"]);
  await p.waitForSelector("[data-testid=lobby-table]");
  await p.waitForTimeout(600);
  await shot(p, "lobby-390x844@3");
  await sit(p, "e2e-bd6");
  await p.getByTestId("action-bar").waitFor({ timeout: 45_000 }).catch(() => {});
  await p.waitForTimeout(700);
  await shot(p, "table6-390x844@3");
  await measure(p, "table6-390x844@3");
  await leave(p);
  await p.context().close();
});

// ---------------------------------------------------------------- table: desktop, 6 seats with bots
await section("table6", async () => {
  d ??= await signUp("vd", VIEWPORTS["1440x900"]);
  await resize(d, "1440x900");
  await sit(d, "e2e-bd6");
  await d.waitForTimeout(1200);
  await shot(d, "table6-waiting-1440x900");
  const myTurn = await d.getByTestId("action-bar").waitFor({ timeout: 45_000 }).then(() => true, () => false);
  await d.waitForTimeout(700);
  for (const key of DESKTOPS) {
    await resize(d, key);
    await shot(d, `table6-turn-${key}`);
    await measure(d, `table6-turn-${key}`);
  }
  await resize(d, "1440x900");
  if (myTurn) {
    const toggle = d.getByTestId("action-dock-toggle");
    if (await visible(toggle)) {
      await toggle.click();
      await d.waitForTimeout(400);
      await shot(d, "table6-slider-1440x900");
      await toggle.click().catch(() => {});
    }
  }
  const seen = new Set();
  for (let i = 0; i < 200 && seen.size < 5; i++) {
    const n = await boardCount(d);
    const street = n >= 5 ? "river" : n === 4 ? "turn" : n === 3 ? "flop" : null;
    if (street && !seen.has(street)) {
      await d.waitForTimeout(650);
      await shot(d, `table6-${street}-1440x900`);
      seen.add(street);
    }
    if (!seen.has("preflop") && n === 0 && (await visible(d.getByTestId("action-bar")))) {
      await shot(d, "table6-preflop-1440x900");
      seen.add("preflop");
    }
    if (!seen.has("result") && (await visible(d.getByTestId("winner-banner")))) {
      await d.waitForTimeout(400);
      await shot(d, "table6-result-1440x900");
      seen.add("result");
    }
    await checkOrCall(d);
    await d.waitForTimeout(400);
  }
  for (const theme of ["emerald", "crimson", "sapphire"]) {
    await d.evaluate((th) => (document.documentElement.dataset.theme = th), theme);
    await d.waitForTimeout(250);
    await shot(d, `table6-theme-${theme}-1440x900`);
  }
  await d.evaluate(() => (document.documentElement.dataset.theme = "royal"));
  await d.evaluate(() => (document.documentElement.dataset.fourColor = "1"));
  await d.waitForTimeout(250);
  await shot(d, "table6-fourcolor-1440x900");
  await d.evaluate(() => delete document.documentElement.dataset.fourColor);
  // The felt and rail at the most a desktop shows, close up (the texture question is answered here).
  const felt = d.getByTestId("felt");
  const box = await felt.boundingBox().catch(() => null);
  if (box) {
    await d.screenshot({ path: `${out}/table6-felt-crop-1440x900.png`, clip: { x: box.x + box.width * 0.3, y: box.y + box.height * 0.05, width: Math.min(420, box.width * 0.4), height: Math.min(260, box.height * 0.4) } });
    shots.push("table6-felt-crop-1440x900");
  }
  await leave(d);
});

// ---------------------------------------------------------------- table: phone, 9 seats with bots
await section("table9", async () => {
  m ??= await signUp("vm", VIEWPORTS["390x844"]);
  await resize(m, "390x844");
  await sit(m, "e2e-bd9");
  await m.getByTestId("action-bar").waitFor({ timeout: 45_000 }).catch(() => {});
  await m.waitForTimeout(700);
  for (const key of PHONES) {
    await resize(m, key);
    await shot(m, `table9-${key}`);
    await measure(m, `table9-${key}`);
  }
  await resize(m, "390x844");
  const toggle = m.getByTestId("action-dock-toggle");
  if ((await visible(toggle)) && (await toggle.isEnabled().catch(() => false))) {
    await m.waitForTimeout(400);
    await toggle.tap();
    await m.waitForTimeout(400);
    await shot(m, "table9-slider-390x844");
    await measure(m, "table9-slider-390x844");
    await toggle.tap().catch(() => {});
  }
  await resize(m, "360x640");
  await m.getByTestId("action-bar").waitFor({ timeout: 45_000 }).catch(() => {});
  await m.waitForTimeout(500);
  await shot(m, "table9-turn-360x640");
  await resize(m, "390x844");
  await leave(m);
});

// ---------------------------------------------------------------- heads-up: normal win, rabbit, all-in, showdown, BIG POT WIN, spectate
await section("duel", async () => {
  const a = await signUp("va", VIEWPORTS["1440x900"]);
  const b = await signUp("vb", VIEWPORTS["390x844"]);
  const id = await a.evaluate(async (name) => {
    const res = await fetch("/api/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, maxSeats: 2, bigBlind: 10, minBuyIn: 100, maxBuyIn: 1000, allowSpectators: true }) });
    return (await res.json()).id;
  }, `Visual ${stamp}`);
  await sit(a, id, true);
  await sit(b, id, true);
  const c = await signUp("vc", VIEWPORTS["1280x720"]);
  await c.goto(`${base}/table/${id}`);
  await c.waitForSelector("[data-testid=table]").catch(() => {});
  const both = [a, b];
  const tag = (p) => (p === a ? "1440x900" : "390x844");
  // Hand 1: whoever acts first folds: a plain WINNER, then the rabbit hunt where it is offered.
  let folded = false;
  for (let i = 0; i < 120 && !folded; i++) {
    for (const p of both) if (!folded && (await fold(p))) folded = true;
    if (!folded) await a.waitForTimeout(300);
  }
  for (let i = 0; i < 30; i++) {
    if (await visible(a.getByTestId("winner-banner"))) break;
    await a.waitForTimeout(150);
  }
  await a.waitForTimeout(350);
  for (const p of both) await shot(p, `duel-win-${tag(p)}`);
  await shot(c, "duel-spectate-win-1280x720");
  for (const p of both) {
    const hunt = p.getByTestId("rabbit-hunt");
    if (await visible(hunt)) {
      await hunt.click().catch(() => {});
      await p.waitForTimeout(1200);
      await shot(p, `duel-rabbit-${tag(p)}`);
      break;
    }
  }
  // Hand 2: both put everything in: the all-in, the showdown and the BIG POT WIN.
  const seen = new Set();
  for (let i = 0; i < 400 && !seen.has("big"); i++) {
    for (const p of both) {
      if (await shove(p)) {
        await p.waitForTimeout(500);
        if (!seen.has("allin")) {
          for (const q of both) await shot(q, `duel-allin-${tag(q)}`);
          await shot(c, "duel-spectate-allin-1280x720");
          seen.add("allin");
        }
      }
    }
    if (!seen.has("showdown") && (await visible(a.getByTestId("showdown-title")))) {
      for (const q of both) await shot(q, `duel-showdown-${tag(q)}`);
      seen.add("showdown");
    }
    if (!seen.has("runout") && seen.has("allin") && (await boardCount(a)) >= 4) {
      await shot(a, "duel-runout-1440x900");
      seen.add("runout");
    }
    const big = a.locator("[data-testid=winner-banner][data-victory]");
    if (seen.has("allin") && (await visible(big))) {
      await a.waitForTimeout(900);
      for (const q of both) await shot(q, `duel-bigpot-${tag(q)}`);
      await shot(c, "duel-spectate-bigpot-1280x720");
      seen.add("big");
    }
    await a.waitForTimeout(120);
  }
  metrics.duel = { seen: [...seen] };
  for (const p of [a, b, c]) await p.context().close();
});

writeFileSync(`${out}/summary.json`, JSON.stringify({ label, base, shots, metrics, errors }, null, 1));
console.log(JSON.stringify({ shots: shots.length, errors: errors.length, overflow: Object.entries(metrics).filter(([, v]) => v.overflowX).map(([k]) => k) }));
await browser.close();
