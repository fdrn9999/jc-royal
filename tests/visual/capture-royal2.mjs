// Visual grounding for the JC-ROYAL 2.0 client pass: drives the real app (the e2e server: real workerd, built web app,
// bot tables from tests/e2e/server.mjs) and saves the same set of screens every run, so a "before" and an "after" run
// can be laid side by side. Nothing here asserts; the e2e suite does that. JPEG to keep the sets small.
//
// Usage: node tests/visual/capture-royal2.mjs <label> [baseUrl]
//   label: a folder under tests/visual/out-royal2/ (e.g. before, after)
//   baseUrl: default http://127.0.0.1:8798 (node tests/e2e/server.mjs)
//   ONLY=guest,lobby,table6,table9,table2 (env, comma-separated): shoot only those sections while iterating.
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";

const label = process.argv[2] ?? "run";
const base = process.argv[3] ?? "http://127.0.0.1:8798";
const out = `tests/visual/out-royal2/${label}`;
mkdirSync(out, { recursive: true });
const stamp = Date.now().toString(36).slice(-5);
const PASSWORD = "Password123!";
const browser = await chromium.launch({
  channel: process.env.PW_CHANNEL ?? "chrome",
});
const errors = [];
const shots = [];
const metrics = {};
const only = process.env.ONLY?.split(",");
const want = (k) => !only || only.includes(k);

const VIEWPORTS = {
  "320x568": { width: 320, height: 568, mobile: true },
  "375x667": { width: 375, height: 667, mobile: true },
  "390x844": { width: 390, height: 844, mobile: true },
  "430x932": { width: 430, height: 932, mobile: true },
  "768x1024": { width: 768, height: 1024, mobile: true },
  "844x390": { width: 844, height: 390, mobile: true },
  "1280x720": { width: 1280, height: 720 },
  "1366x768": { width: 1366, height: 768 },
  "1920x1080": { width: 1920, height: 1080 },
  "2560x1440": { width: 2560, height: 1440 },
};
const ctxOpts = (vp) => ({
  viewport: { width: vp.width, height: vp.height },
  deviceScaleFactor: 1,
  ...(vp.mobile ? { isMobile: true, hasTouch: true } : {}),
});

function watch(page, name) {
  page.on(
    "console",
    (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`),
  );
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
}

async function shot(page, name) {
  const file = `${out}/${name}.jpg`;
  await page.screenshot({
    path: file,
    type: "jpeg",
    quality: 72,
    fullPage: false,
  });
  shots.push(name);
}

/** The layout's own numbers for this screen: horizontal overflow, CLS so far, smallest tap target among visible buttons. */
async function measure(page, name) {
  metrics[name] = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const buttons = Array.from(
      document.querySelectorAll(
        "button, a[href], [role=button], input, select",
      ),
    )
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(
        ({ r }) =>
          r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight,
      );
    // Name each small target, so a count is never dismissed without knowing what it is.
    const small = buttons
      .filter(({ r }) => Math.min(r.width, r.height) < 24)
      .map(({ el, r }) =>
        [
          el.tagName.toLowerCase(),
          el.getAttribute("data-testid") ?? "",
          (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 24),
          `${Math.round(r.width)}x${Math.round(r.height)}`,
        ].join("|"),
      );
    return {
      overflowX: document.documentElement.scrollWidth > vw + 1,
      tapTargets: buttons.length,
      under24px: small.length,
      under24pxWho: small,
      cls: Math.round((window.__cls ?? 0) * 1000) / 1000,
    };
  });
}

async function signUp(name, vp) {
  const ctx = await browser.newContext(ctxOpts(vp));
  await ctx.addInitScript(() => {
    window.__cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries())
          if (!e.hadRecentInput) window.__cls += e.value;
      }).observe({ type: "layout-shift", buffered: true });
    } catch {}
  });
  const page = await ctx.newPage();
  watch(page, name);
  const local = `${name}${stamp}`;
  await page.goto(`${base}/register`);
  await page.getByLabel(/이메일 아이디|Email name/).fill(local);
  await page
    .getByLabel(/이메일 도메인|Email domain/)
    .selectOption("__custom__");
  await page.getByLabel(/도메인 직접 입력|^Domain$/).fill("visual.dev");
  await page
    .getByRole("button", { name: /^(인증번호 받기|Send code)$/ })
    .click();
  const code = ((await page.getByTestId("dev-code").textContent()) ?? "").match(
    /\d{6}/,
  )[0];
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

// ---------------------------------------------------------------- guest screens
if (want("guest")) {
  for (const key of ["390x844", "1366x768"]) {
    const ctx = await browser.newContext(ctxOpts(VIEWPORTS[key]));
    const p = await ctx.newPage();
    watch(p, `guest-${key}`);
    await p.goto(`${base}/login`);
    await p.waitForTimeout(500);
    await shot(p, `guest-login-${key}`);
    await p.goto(`${base}/register`);
    await p.waitForTimeout(500);
    await shot(p, `guest-register-${key}`);
    await p.goto(`${base}/trust`);
    await p.waitForTimeout(600);
    await shot(p, `guest-trust-${key}`);
    await ctx.close();
  }
}

// ---------------------------------------------------------------- lobby + pages (desktop account)
const d =
  want("lobby") || want("table6")
    ? await signUp("vd", VIEWPORTS["1366x768"])
    : null;
if (want("lobby")) {
  await d.waitForSelector("[data-testid=lobby-table]");
  await d.waitForTimeout(500);
  for (const key of ["1280x720", "1366x768", "1920x1080", "2560x1440"]) {
    await resize(d, key);
    await shot(d, `lobby-${key}`);
    await measure(d, `lobby-${key}`);
  }
  await resize(d, "1366x768");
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
    ["/academy/gto", "gto"],
  ]) {
    await d.goto(`${base}${path}`);
    await d.waitForTimeout(900);
    await shot(d, `page-${name}-1366x768`);
  }
}

// ---------------------------------------------------------------- lobby (phone account)
const m =
  want("lobby") || want("table9")
    ? await signUp("vm", VIEWPORTS["390x844"])
    : null;
if (want("lobby")) {
  await m.waitForSelector("[data-testid=lobby-table]");
  await m.waitForTimeout(500);
  for (const key of [
    "320x568",
    "375x667",
    "390x844",
    "430x932",
    "768x1024",
    "844x390",
  ]) {
    await resize(m, key);
    await shot(m, `lobby-${key}`);
    await measure(m, `lobby-${key}`);
  }
  await resize(m, "390x844");
  for (const [path, name] of [
    ["/me", "me"],
    ["/friends", "friends"],
    ["/tournaments", "tournaments"],
    ["/academy", "academy"],
  ]) {
    await m.goto(`${base}${path}`);
    await m.waitForTimeout(900);
    await shot(m, `page-${name}-390x844`);
  }
}

// ---------------------------------------------------------------- table: desktop, 6 seats with bots
async function sit(page, tableId) {
  await page.goto(`${base}/table/${tableId}?sit=1`);
  await page.getByTestId("buyin-confirm").click();
  await page.waitForSelector("[data-testid=table]");
}
const boardCount = (p) => p.locator("[data-testid=board] [data-card]").count();

if (want("table6")) {
  await sit(d, "e2e-bd6");
  await d.waitForTimeout(1200);
  await shot(d, "table6-seated-1366x768");
  // Wait for my turn (bots fill and deal).
  const myTurn = await d
    .getByTestId("action-bar")
    .waitFor({ timeout: 45_000 })
    .then(
      () => true,
      () => false,
    );
  await d.waitForTimeout(700);
  for (const key of ["1280x720", "1366x768", "1920x1080", "2560x1440"]) {
    await resize(d, key);
    await shot(d, `table6-turn-${key}`);
    await measure(d, `table6-turn-${key}`);
  }
  await resize(d, "1366x768");
  if (myTurn) {
    const toggle = d.getByTestId("action-dock-toggle");
    if (await toggle.isVisible().catch(() => false)) {
      await toggle.click();
      await d.waitForTimeout(400);
      await shot(d, "table6-raise-panel-1366x768");
      await toggle.click().catch(() => {});
    }
  }
  // Keep playing check/call, catching the streets and the result as they come.
  const seen = new Set();
  for (let i = 0; i < 160 && seen.size < 4; i++) {
    const n = await boardCount(d);
    const street =
      n >= 5 ? "river" : n === 4 ? "turn" : n === 3 ? "flop" : null;
    if (street && !seen.has(street)) {
      await d.waitForTimeout(650);
      await shot(d, `table6-street-${street}-1366x768`);
      seen.add(street);
    }
    if (
      !seen.has("result") &&
      (await d
        .locator(".jc-win-banner")
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      await d.waitForTimeout(400);
      await shot(d, "table6-result-1366x768");
      seen.add("result");
    }
    const bar = d.getByTestId("action-bar");
    if (await bar.isVisible().catch(() => false)) {
      const check = bar.getByRole("button", { name: /^(체크|Check)$/ });
      const call = bar.getByRole("button", { name: /^(콜|Call)/ });
      const b = (await check.isVisible().catch(() => false)) ? check : call;
      if (
        (await b.isVisible().catch(() => false)) &&
        (await b.isEnabled().catch(() => false))
      )
        await b.click().catch(() => {});
    }
    await d.waitForTimeout(400);
  }
  for (const theme of ["emerald", "crimson", "sapphire"]) {
    await d.evaluate(
      (th) => (document.documentElement.dataset.theme = th),
      theme,
    );
    await d.waitForTimeout(250);
    await shot(d, `table6-theme-${theme}-1366x768`);
  }
  await d.evaluate(() => (document.documentElement.dataset.theme = "royal"));
  await d.evaluate(() => (document.documentElement.dataset.fourColor = "1"));
  await d.waitForTimeout(250);
  await shot(d, "table6-fourcolor-1366x768");
  await d.evaluate(() => delete document.documentElement.dataset.fourColor);
}

// ---------------------------------------------------------------- table: phone, 9 seats with bots
if (want("table9")) {
  await sit(m, "e2e-bd9");
  await m
    .getByTestId("action-bar")
    .waitFor({ timeout: 45_000 })
    .catch(() => {});
  await m.waitForTimeout(700);
  for (const key of [
    "320x568",
    "375x667",
    "390x844",
    "430x932",
    "768x1024",
    "844x390",
  ]) {
    await resize(m, key);
    await shot(m, `table9-${key}`);
    await measure(m, `table9-${key}`);
  }
  await resize(m, "390x844");
}

// ---------------------------------------------------------------- table: 2 seats, desktop
if (want("table2")) {
  const h = await signUp("vh", VIEWPORTS["1366x768"]);
  await sit(h, "e2e-bd2");
  await h
    .getByTestId("action-bar")
    .waitFor({ timeout: 45_000 })
    .catch(() => {});
  await h.waitForTimeout(700);
  await shot(h, "table2-turn-1366x768");
}

writeFileSync(
  `${out}/summary.json`,
  JSON.stringify({ label, base, shots, metrics, errors }, null, 1),
);
console.log(
  JSON.stringify({
    shots: shots.length,
    errors: errors.length,
    overflow: Object.entries(metrics)
      .filter(([, v]) => v.overflowX)
      .map(([k]) => k),
  }),
);
await browser.close();
