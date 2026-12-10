import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";

export const FLOW_URL = "https://flow.google.com/";
// Flow's buttons are found by their English names ("Start generation", "Download"...), so Flow has to show in English
// whatever language the Google account uses. `hl=en` on the address does that: `hl=es` turned every label Spanish on
// an English account (2026-10-13), the choice holds through Flow's in-app navigation, and the browser's own language
// changes nothing. It only lasts until the next full page load, so every load adds it and ensureEnglish re-checks.
export const inEnglish = (url: string): string => {
  const u = new URL(url);
  u.searchParams.set("hl", "en");
  return u.toString();
};
const FLOW_HOSTS = /^https:\/\/(flow\.google\.com|labs\.google\/fx)/;
export const HOME_DIR = process.env.FLOW_MCP_HOME ?? join(homedir(), ".flow-mcp");
export const PROFILE_DIR = join(HOME_DIR, "chrome-profile");
export const CDP_PORT = Number(process.env.FLOW_MCP_CDP_PORT ?? 9333);
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;

const CHROME_PATHS = [
  process.env.FLOW_MCP_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  // Windows also installs Chrome here: 32-bit builds, and per-user installs made without admin rights.
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe` : undefined,
].filter((p): p is string => Boolean(p));

let browser: Browser | null = null;

async function cdpUp(): Promise<boolean> {
  try {
    const res = await fetch(`${CDP_URL}/json/version`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

// Real Chrome with a dedicated profile: Google sign-in works normally and the
// session persists, while the user's everyday profile is never touched.
export function chromeExecutable(): string {
  const chromePath = CHROME_PATHS.find((p) => existsSync(p));
  if (!chromePath) throw new Error("Google Chrome not found. Set FLOW_MCP_CHROME to the Chrome executable path.");
  return chromePath;
}

async function launchChrome(): Promise<void> {
  const chromePath = chromeExecutable();
  mkdirSync(PROFILE_DIR, { recursive: true });
  const child = spawn(
    chromePath,
    [
      `--user-data-dir=${PROFILE_DIR}`,
      `--remote-debugging-port=${CDP_PORT}`,
      "--no-first-run",
      "--no-default-browser-check",
      inEnglish(FLOW_URL),
    ],
    { detached: true, stdio: "ignore" },
  );
  child.unref();
  for (let i = 0; i < 40; i++) {
    if (await cdpUp()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Chrome started but CDP port ${CDP_PORT} never came up.`);
}

export async function getBrowser(): Promise<Browser> {
  if (browser?.isConnected()) return browser;
  if (!(await cdpUp())) await launchChrome();
  try {
    browser = await chromium.connectOverCDP(CDP_URL);
  } catch (e) {
    // On a Mac, Chrome keeps running after its last window is closed, and a new CDP connection then fails with
    // "Browser context management is not supported" (seen 2026-12-07 when the Flow window had no tabs left).
    // Opening one tab through DevTools' own endpoint brings a window back; then connect again.
    if (!/context management is not supported/i.test(String(e))) throw e;
    await fetch(`${CDP_URL}/json/new?${inEnglish(FLOW_URL)}`, { method: "PUT" }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 2500));
    browser = await chromium.connectOverCDP(CDP_URL);
  }
  return browser;
}

export async function getFlowPage(): Promise<Page> {
  const b = await getBrowser();
  const context = b.contexts()[0];
  if (!context) throw new Error("Chrome has no browser context; restart the Flow Chrome window.");
  // FLOW_MCP_TAB (part of an address) makes a test copy drive its own tab and never the shared Flow window.
  const only = process.env.FLOW_MCP_TAB;
  const existing = context.pages().find((p) => FLOW_HOSTS.test(p.url()) && (!only || p.url().includes(only)));
  if (only && !existing) throw new Error(`No Flow tab whose address contains "${only}" (FLOW_MCP_TAB).`);
  if (existing) {
    await ensureEnglish(existing);
    return existing;
  }
  const page = await context.newPage();
  await page.goto(inEnglish(FLOW_URL), { waitUntil: "domcontentloaded" });
  await ensureEnglish(page);
  return page;
}

// A plain reload of the Flow tab (in English), as a person would press F5. Used once after an "unusual activity"
// refusal, at the user's request; see JobQueue.
export async function reloadFlowPage(): Promise<void> {
  const page = await getFlowPage();
  await page.goto(inEnglish(page.url()), { waitUntil: "load", timeout: 60_000 });
  await page.waitForTimeout(4000);
  await ensureEnglish(page);
}

// The light "corrupted session" fix, used once after an "unusual activity" refusal instead of a plain reload: clears
// ONLY Flow's own cookies and site storage (flow.google.com, labs.google, the Flow API host) plus the cache, keeps the
// Google account cookies so the user stays signed in, then reopens the same project. Proven 2026-10-30
// (run_veo_loop.sh: 7 clips with 0 manual steps, where a plain reload had not helped). It does not touch reCAPTCHA or
// pacing; the queue still retries a refused job only once and stops on a second refusal.
// Throws when Flow comes back signed out: the user must sign in by hand (`npm run login`).
const FLOW_COOKIE_DOMAINS = /(^|\.)(flow\.google\.com|labs\.google|aisandbox-pa\.googleapis\.com)$/i;
const FLOW_ORIGINS = ["https://flow.google.com", "https://labs.google", "https://aisandbox-pa.googleapis.com"];

export async function softResetFlowSession(): Promise<void> {
  const page = await getFlowPage();
  const project = /\/project\/[^/?#]+/.exec(page.url())?.[0];
  const cdp = await page.context().newCDPSession(page);
  const { cookies } = await cdp.send("Network.getAllCookies");
  for (const c of cookies.filter((c) => FLOW_COOKIE_DOMAINS.test(c.domain.replace(/^\./, "")))) {
    await cdp.send("Network.deleteCookies", { name: c.name, domain: c.domain, path: c.path });
  }
  await cdp.send("Network.clearBrowserCache");
  for (const origin of FLOW_ORIGINS) {
    await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" }).catch(() => {});
  }
  // A minimized or narrow window makes Flow switch to its mobile layout, where a long-press menu swallows clicks.
  const { windowId, bounds } = await cdp.send("Browser.getWindowForTarget");
  if (bounds.windowState !== "normal" || (bounds.width ?? 0) < 1200) {
    if (bounds.windowState !== "normal") await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { width: 1400, height: 1000 } });
  }
  await cdp.detach().catch(() => {});
  await page.goto(inEnglish(new URL(project ?? "/", FLOW_URL).toString()), { waitUntil: "load", timeout: 60_000 });
  await page.waitForTimeout(6000);
  const url = page.url();
  if (!/\/project\//.test(url) || /\/about|accounts\.google\.com/.test(url)) {
    throw new Error(`Flow is signed out after the session reset (${url}). Sign in again with \`npm run login\` and open the project.`);
  }
  await ensureEnglish(page);
  // After the reset Google shows its cookie notice bar (only "Understood", no decline) over the composer. Hide it on
  // screen; never accept anything on the user's behalf.
  await page
    .evaluate(() => document.querySelectorAll<HTMLElement>(".glue-cookie-notification-bar").forEach((b) => (b.style.display = "none")))
    .catch(() => {});
}

// Reloads Flow in English when it is showing in another language (a page the user opened by hand, or Flow redirecting
// to an address without hl). Sign-in pages are left alone.
export async function ensureEnglish(page: Page): Promise<void> {
  if (!/^https:\/\/flow\.google\.com\//.test(page.url())) return;
  const lang = () => page.evaluate(() => document.documentElement.lang).catch(() => "");
  const now = await lang();
  if (!now || /^en\b/i.test(now)) return;
  await page.goto(inEnglish(page.url()), { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.documentElement.lang, null, { timeout: 15_000 }).catch(() => {});
  const after = await lang();
  if (after && !/^en\b/i.test(after)) {
    throw new Error(
      `Flow is showing in "${after}" and would not switch to English. flow-mcp finds Flow's buttons by their English names. ` +
        `Add ?hl=en to the end of Flow's address in the Flow Chrome window, or set your Google account's language to English (myaccount.google.com/language).`,
    );
  }
}
