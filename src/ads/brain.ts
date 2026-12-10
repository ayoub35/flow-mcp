import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Page } from "playwright-core";
import { getBrowser, HOME_DIR } from "../chrome.js";

// The writer is Claude (the user's call, 2026-11-01: Gemini "is worse than you at scripting ads"), run headless through
// the Claude Code program that ships with the Claude app, on the user's own Claude subscription: no API key. It needs
// one sign-in (`claude /login`). Gemini in the Flow Chrome stays as the fallback when Claude is not available.
function claudeExe(): string | null {
  if (process.env.FLOW_ADS_CLAUDE) return process.env.FLOW_ADS_CLAUDE;
  // The app keeps one folder per version (…/claude-code/<version>/<hash>/claude.exe); take the newest.
  const base = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Claude-Data") : "";
  const found: { v: number[]; file: string }[] = [];
  if (base && existsSync(base)) {
    for (const app of readdirSync(base)) {
      const cc = join(base, app, "claude-code");
      if (!existsSync(cc)) continue;
      for (const ver of readdirSync(cc)) {
        const dir = join(cc, ver);
        for (const hash of existsSync(dir) ? readdirSync(dir) : []) {
          const file = join(dir, hash, "claude.exe");
          if (existsSync(file)) found.push({ v: ver.split(".").map(Number), file });
        }
      }
    }
  }
  found.sort((a, b) => {
    for (let i = 0; i < 3; i++) if ((a.v[i] ?? 0) !== (b.v[i] ?? 0)) return (b.v[i] ?? 0) - (a.v[i] ?? 0);
    return 0;
  });
  return found[0]?.file ?? null;
}

let claudeState: "unknown" | "ready" | "signed-out" | "missing" = "unknown";
export const writerName = () => (claudeState === "ready" ? "Claude" : claudeState === "unknown" ? "Claude (not checked yet)" : "Gemini");
export const writerNote = () =>
  claudeState === "signed-out" ? "Claude is not signed in: run the bundled claude.exe with /login once. Gemini writes until then." : claudeState === "missing" ? "Claude Code was not found on this computer. Gemini writes instead." : "";

function askClaude(prompt: string, timeoutMs: number): Promise<string> {
  const exe = claudeExe();
  if (!exe) {
    claudeState = "missing";
    return Promise.reject(new Error("no claude"));
  }
  // An empty working folder, so no project notes are loaded into the writer's context.
  const cwd = join(HOME_DIR, "writer");
  mkdirSync(cwd, { recursive: true });
  const args = ["-p", "--output-format", "json", "--max-turns", "3"];
  if (process.env.FLOW_ADS_CLAUDE_MODEL) args.push("--model", process.env.FLOW_ADS_CLAUDE_MODEL);
  return new Promise((ok, fail) => {
    const child = spawn(exe, args, { cwd, windowsHide: true });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error(`Claude did not finish within ${Math.round(timeoutMs / 1000)} s.`));
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(out) as { result?: string; is_error?: boolean };
        if (/not logged in|\/login/i.test(r.result ?? "")) {
          claudeState = "signed-out";
          return fail(new Error("Claude is not signed in."));
        }
        if (r.is_error || !r.result) return fail(new Error(`Claude answered with an error: ${(r.result ?? err).slice(0, 300)}`));
        claudeState = "ready";
        ok(r.result);
      } catch {
        fail(new Error(`Claude's answer could not be read: ${(err || out).slice(0, 300)}`));
      }
    });
    // The prompt goes in on stdin: Windows caps a command line at 32k characters and briefs run long.
    child.stdin.end(prompt);
  });
}

// The Ad Studio's writer is Gemini itself, driven in its own window of the Flow Chrome profile: the same Google account
// and subscription as Flow, no API key (the user's call, 2026-11-01: "i dont want to go thru apis"). Selectors mapped
// live on 2026-11-01: textbox "Enter a prompt for Gemini", button "Open mode picker, currently <model>", menuitems
// "3.1 Pro Advanced reasoning" / "3.8 Flash All-around help" / "4 Argon Complex tasks", button "Temporary chat",
// replies in <model-response>, a button labelled "Stop..." while it is still writing.
const GEMINI_URL = "https://gemini.google.com/app?hl=en";

export type BrainModel = "pro" | "flash" | "argon";
const MODEL_ITEM: Record<BrainModel, RegExp> = { pro: /\bPro\b/, flash: /\bFlash(?!-Lite)\b/, argon: /\bArgon\b/ };
const MODEL_LABEL: Record<BrainModel, RegExp> = { pro: /currently Pro/i, flash: /currently Flash$/i, argon: /currently Argon/i };

let chain: Promise<unknown> = Promise.resolve();
// One Gemini window, one question at a time.
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

async function geminiPage(): Promise<Page> {
  const browser = await getBrowser();
  const context = browser.contexts()[0];
  if (!context) throw new Error("The Flow Chrome window has no browser context; restart it.");
  const open = context.pages().find((p) => /^https:\/\/gemini\.google\.com\//.test(p.url()));
  if (open) return open;
  // A window of its own, so the Flow tab stays in front of the user and keeps rendering normally.
  const cdp = await browser.newBrowserCDPSession();
  const appeared = context.waitForEvent("page", { timeout: 20_000 });
  await cdp.send("Target.createTarget", { url: GEMINI_URL, newWindow: true });
  const page = await appeared;
  await page.waitForLoadState("domcontentloaded");
  return page;
}

async function pickModel(page: Page, model: BrainModel): Promise<void> {
  const picker = page.getByRole("button", { name: /Open mode picker/ });
  await picker.waitFor({ timeout: 20_000 });
  if (MODEL_LABEL[model].test((await picker.getAttribute("aria-label")) ?? "")) return;
  await picker.click();
  const item = page.getByRole("menuitem", { name: MODEL_ITEM[model] }).first();
  if (!(await item.count())) {
    await page.keyboard.press("Escape");
    return;
  }
  await item.click();
  await page.waitForTimeout(600);
}

async function reply(page: Page): Promise<{ busy: boolean; text: string; code: string }> {
  return page.evaluate(() => {
    const last = [...document.querySelectorAll("model-response")].pop() as HTMLElement | undefined;
    const busy = Boolean(document.querySelector('button[aria-label^="Stop"]')) || Boolean(document.querySelector("pending-response"));
    if (!last) return { busy, text: "", code: "" };
    const body = (last.querySelector("message-content") as HTMLElement | null) ?? last;
    const code = [...last.querySelectorAll("code-block code, pre code")].map((c) => (c as HTMLElement).innerText).join("\n");
    return { busy, text: body.innerText.replace(/^\s*Gemini said\s*/i, "").trim(), code };
  });
}

export interface AskOptions {
  model?: BrainModel;
  timeoutMs?: number;
}

// Gemini sometimes opens "Gemini is more relevant with location" over the page; Dismiss is the private answer.
async function dismissPrompts(page: Page): Promise<void> {
  const dismiss = page.getByRole("dialog").getByRole("button", { name: "Dismiss" });
  if (await dismiss.count().catch(() => 0)) await dismiss.first().click().catch(() => {});
}

// A picture made by Gemini (Nano Banana) on the user's Google plan, optionally from an attached photo, downloaded full
// size. Mapped live 2026-11-01: the attachment goes into the hidden file field after "Upload & tools" opens (no system
// dialog), a plain "Create an image..." prompt makes the image in ~20-60 s, and each image has "Download full size image".
export function geminiImage(prompt: string, out: string, attach?: string): Promise<string> {
  return serial(async () => {
    const page = await geminiPage();
    await page.goto(GEMINI_URL, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3500);
    if (/accounts\.google\.com/.test(page.url())) throw new Error("Gemini is not signed in in the Flow Chrome window.");
    await dismissPrompts(page);
    if (attach) {
      await page.getByRole("button", { name: "Upload & tools" }).click();
      await page.waitForTimeout(900);
      await page.locator("input[type=file]").last().setInputFiles(attach);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(4000);
    }
    const box = page.getByRole("textbox", { name: /Enter a prompt/ }).first();
    await box.click();
    await page.keyboard.insertText(prompt);
    await page.waitForTimeout(400);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(8000);
    const deadline = Date.now() + 300_000;
    let ready = false;
    while (Date.now() < deadline) {
      const st = await page.evaluate(() => {
        const last = [...document.querySelectorAll("model-response")].pop();
        return {
          busy: Boolean(document.querySelector('button[aria-label^="Stop"]')),
          images: last ? [...last.querySelectorAll("img")].filter((i) => (i as HTMLImageElement).naturalWidth > 300).length : 0,
          text: last ? (last as HTMLElement).innerText.slice(0, 300) : "",
        };
      });
      if (!st.busy && st.images) {
        ready = true;
        break;
      }
      if (!st.busy && st.text && Date.now() > deadline - 210_000) throw new Error(`Gemini made no image: ${st.text}`);
      await page.waitForTimeout(3000);
    }
    if (!ready) throw new Error("Gemini did not finish the image within 5 minutes.");
    const browser = await getBrowser();
    const tmp = resolve(dirname(out), "_gemini-download");
    mkdirSync(tmp, { recursive: true });
    const cdp = await browser.newBrowserCDPSession();
    let done: string | undefined;
    cdp.on("Browser.downloadProgress", (e: { guid: string; state: string }) => {
      if (e.state === "completed") done = e.guid;
      if (e.state === "canceled") done = "canceled";
    });
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: tmp, eventsEnabled: true });
    try {
      const last = page.locator("model-response").last();
      await last.locator("img").first().hover();
      await page.waitForTimeout(600);
      await last.getByRole("button", { name: "Download full size image" }).first().click();
      for (let i = 0; i < 90 && !done; i++) await page.waitForTimeout(1000);
      if (!done || done === "canceled") throw new Error("Gemini's image download never arrived.");
      copyFileSync(resolve(tmp, done), resolve(out));
      return resolve(out);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      await cdp.detach().catch(() => {});
    }
  });
}

async function askOnce(prompt: string, model: BrainModel, timeoutMs: number): Promise<{ text: string; code: string }> {
  const page = await geminiPage();
  await page.goto(GEMINI_URL, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  await dismissPrompts(page);
  if (/accounts\.google\.com/.test(page.url())) {
    throw new Error("Gemini is not signed in in the Flow Chrome window. Sign in there once (the same Google account as Flow).");
  }
  const box = page.getByRole("textbox", { name: /Enter a prompt/ });
  await box.waitFor({ timeout: 30_000 });
  // Temporary chats keep the user's Gemini history clean: every question here is a fresh, one-off chat.
  const temporary = page.getByRole("button", { name: "Temporary chat" });
  if (await temporary.count()) await temporary.click().catch(() => {});
  await pickModel(page, model);
  await box.click();
  await page.keyboard.insertText(prompt);
  await page.waitForTimeout(400);
  await page.keyboard.press("Enter");

  const deadline = Date.now() + timeoutMs;
  let last = "";
  let still = 0;
  await page.waitForTimeout(2500);
  while (Date.now() < deadline) {
    const r = await reply(page);
    if (!r.busy && r.text) {
      // Finished once nothing is streaming and the text has stopped changing for two looks.
      still = r.text === last ? still + 1 : 0;
      if (still >= 2) return r;
    }
    last = r.text;
    await page.waitForTimeout(1000);
  }
  throw new Error(`Gemini did not finish answering within ${Math.round(timeoutMs / 1000)} s.`);
}

const LIMIT = /(reached|hit) (your|the) (limit|usage)|try again later|something went wrong|quota/i;

let claudeLookedAt = 0;

export async function ask(prompt: string, o: AskOptions = {}): Promise<string> {
  // A signed-out Claude is looked at again every few minutes, so signing in takes effect without a restart.
  if (claudeState === "signed-out" && Date.now() - claudeLookedAt > 180_000) claudeState = "unknown";
  if (claudeState !== "signed-out" && claudeState !== "missing") {
    claudeLookedAt = Date.now();
    try {
      return await askClaude(prompt, o.timeoutMs ?? 420_000);
    } catch (err) {
      // A real Claude failure on a signed-in setup is reported; only a missing or signed-out Claude falls back.
      if (claudeState === "ready") throw err;
      if (claudeState === "unknown") claudeState = "signed-out";
    }
  }
  return askGemini(prompt, o);
}

function askGemini(prompt: string, o: AskOptions = {}): Promise<string> {
  return serial(async () => {
    const model = o.model ?? "pro";
    const timeout = o.timeoutMs ?? 300_000;
    let r = await askOnce(prompt, model, timeout);
    // A short refusal about limits on the Pro model is worth one more go on Flash rather than failing the ad.
    if (r.text.length < 400 && LIMIT.test(r.text) && model !== "flash") r = await askOnce(prompt, "flash", timeout);
    return r.code || r.text;
  });
}

function parseJson<T>(raw: string): T {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ?? raw;
  const start = fenced.search(/[[{]/);
  const end = Math.max(fenced.lastIndexOf("}"), fenced.lastIndexOf("]"));
  if (start < 0 || end < start) throw new Error("no JSON in the answer");
  const body = fenced.slice(start, end + 1).replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(body) as T;
}

// Asks for JSON and parses it, asking once more (stricter) when the first answer is not valid JSON.
export async function askJson<T>(prompt: string, o: AskOptions = {}): Promise<T> {
  const rule = "\n\nAnswer with ONLY the JSON, inside one ```json code block. No text before or after it.";
  const first = await ask(prompt + rule, o);
  try {
    return parseJson<T>(first);
  } catch {
    const again = await ask(`${prompt}${rule} Your previous answer was not valid JSON; make sure every string is quoted and escaped.`, o);
    try {
      return parseJson<T>(again);
    } catch (err) {
      throw new Error(`Gemini's answer could not be read as JSON (${err instanceof Error ? err.message : err}). First 200 characters: ${again.slice(0, 200)}`);
    }
  }
}
