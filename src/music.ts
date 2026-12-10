import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Page } from "playwright-core";
import { getBrowser } from "./chrome.js";

// Google Flow Music (flowmusic.app, Lyria 3.5) - reached from Flow's Tools page - makes background music for an ad.
// Mapped live 2026-10-26 on a signed-in account: a chat ("Chat message" textbox, "Send message"); while it works a
// "Stop generating" button shows; the finished song is a card whose buttons are named "<verb> <song title>" (Play,
// Like, "More options for <title>"). Its menu: Remix, Details, Download (submenu: Download video, Get stems, M4A, MP3,
// WAV), Share..., Add to..., Split stems, Report, Delete. The Download submenu closes if the pointer cuts the corner,
// so the pointer slides straight across into it. A 2:56 instrumental took about 30 s to appear and came down as a
// 48 kHz stereo WAV. Signing in (and the account it creates) is the user's to do; this only drives a signed-in tab.
const HOME = "https://www.flowmusic.app/?hl=en";

async function musicTab(): Promise<Page> {
  const browser = await getBrowser();
  const context = browser.contexts()[0];
  if (!context) throw new Error("Chrome has no browser context; restart the Flow Chrome window.");
  return context.pages().find((p) => p.url().includes("flowmusic.app")) ?? (await context.newPage());
}

const songTitles = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("main button[aria-label^='More options for ']")].map((b) => b.getAttribute("aria-label")!.slice("More options for ".length)),
  );

export type MusicFormat = "wav" | "mp3" | "m4a";

export async function makeMusic(prompt: string, outDir: string, name: string, format: MusicFormat = "wav"): Promise<{ title: string; file: string }> {
  const page = await musicTab();
  await page.goto(HOME, { waitUntil: "load", timeout: 60_000 });
  await page.waitForTimeout(3000);
  if (await page.getByRole("button", { name: "Log in", exact: true }).isVisible().catch(() => false)) {
    throw new Error("Flow Music is not signed in. Open flowmusic.app in the Flow Chrome window and log in with your Google account, then try again.");
  }
  const box = page.getByRole("textbox", { name: "Chat message" }).or(page.locator("textarea")).first();
  await box.click();
  await box.fill(prompt);
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Send message" }).click();

  // The song card shows up while the producer is still talking; wait for both the card and the end of the reply.
  const deadline = Date.now() + 6 * 60_000;
  let title: string | undefined;
  while (Date.now() < deadline) {
    await page.waitForTimeout(3000);
    title ??= (await songTitles(page))[0];
    const busy = await page.getByRole("button", { name: "Stop generating" }).isVisible().catch(() => false);
    if (title && !busy) break;
  }
  if (!title) throw new Error("Flow Music did not produce a song within 6 minutes. Its chat may have asked a question instead; look at the Flow Music tab.");
  await page.waitForTimeout(5000);
  return { title, file: await downloadSong(page, title, outDir, name, format) };
}

const onFlowMusic = (page: Page) => {
  const host = new URL(page.url()).host;
  if (host !== "www.flowmusic.app") throw new Error(`The Flow Music tab is on ${host}, not Flow Music; nothing was done there.`);
};

async function settle(page: Page, maxMs = 240_000): Promise<void> {
  await page.waitForTimeout(4000);
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline && (await page.getByRole("button", { name: "Stop generating" }).isVisible().catch(() => false))) await page.waitForTimeout(2000);
  await page.waitForTimeout(1500);
  onFlowMusic(page);
}

// A song that sings these exact lyrics, through the COMPOSE panel rather than the chat (mapped live 2026-11-01): textbox
// "Lyrics", "Sound description", switch "Toggle advanced sound mode" -> textboxes "Auto" in the order BPM, Length,
// Seed, Model ("Lyria 3.5" flagship / "Lyria 3 Pro" legacy, a menu under the button named after the current model),
// Details -> title, "Generate". 5 credits a song on either model. Tested 2026-11-04 on one brief and lyric (Song Lab):
// without Length Lyria stretched 60 s of lyrics to 134-151 s with long instrumental breaks; with Length 60 the song came
// out 59-62 s. Lyria fills the Length with whatever words it gets: ~120 words sang 85 % intelligibly, ~140 dropped the
// last section. Lyria 3 Pro sang 81-85 % of the words; Lyria 3.5 52 %, and 1 % with Length set. Real artist names in
// the sound description make it fail ("Something went wrong").
export type SongModel = "Lyria 3.5" | "Lyria 3 Pro";

export async function composeSong(
  o: { title: string; lyrics: string; sound: string; bpm?: number; seconds?: number; model?: SongModel },
  outDir: string,
  name: string,
): Promise<{ title: string; file: string }> {
  const page = await musicTab();
  await page.goto("https://www.flowmusic.app/session?hl=en", { waitUntil: "load", timeout: 60_000 });
  await page.waitForTimeout(4000);
  if (await page.getByRole("button", { name: "Log in", exact: true }).isVisible().catch(() => false)) {
    throw new Error("Flow Music is not signed in. Open flowmusic.app in the Flow Chrome window and log in with your Google account, then try again.");
  }
  onFlowMusic(page);
  const lyrics = page.getByRole("textbox", { name: "Lyrics" });
  // A closed panel stays in the page, 0 px wide past the right edge, so isVisible() calls it open and the next field
  // (BPM) never appears (2026-11-04, a fresh tab). The toggle's own data-state is its tooltip's, not the panel's.
  const panelOpen = async () => {
    const box = await lyrics.boundingBox().catch(() => null);
    return Boolean(box && box.width > 10 && box.x < (await page.evaluate(() => innerWidth)));
  };
  if (!(await panelOpen())) {
    await page.getByRole("button", { name: "Toggle compose panel" }).click();
    // It slides in; 1.5 s was sometimes too early (a "Grant access to your Google One subscription" banner on top).
    for (let i = 0; i < 20 && !(await panelOpen()); i++) await page.waitForTimeout(250);
    if (!(await panelOpen())) throw new Error("Flow Music's Compose panel did not open.");
  }
  await lyrics.fill(o.lyrics);
  await page.getByRole("textbox", { name: "Sound description" }).fill(o.sound);
  if (o.bpm || o.seconds || o.model) {
    const adv = page.getByRole("switch", { name: "Toggle advanced sound mode" });
    if ((await adv.getAttribute("aria-checked")) !== "true") {
      await adv.click();
      await page.waitForTimeout(1000);
    }
    if (o.bpm) await page.getByRole("textbox", { name: "Auto" }).nth(0).fill(String(o.bpm));
    // Length is the second "Auto" box (BPM, Length, Seed); it reads after BPM has been filled, so it is found again.
    if (o.seconds) await page.locator("label", { hasText: /^Length$/ }).locator("xpath=following::input[1]").first().fill(String(o.seconds));
    if (o.model) {
      const current = page.getByRole("button", { name: /^Lyria / }).first();
      if ((await current.innerText()).trim() !== o.model) {
        await current.click();
        await page.waitForTimeout(800);
        // "Lyria 3.5 Top performing, flagship model" / "Lyria 3 Pro Legacy model": the name, then a word break.
        await page.getByRole("menuitem", { name: new RegExp(`^${o.model.replace(/\./g, "\\.")}\\b`) }).first().click();
        await page.waitForTimeout(800);
        if ((await current.innerText()).trim() !== o.model) throw new Error(`Flow Music did not switch the model to ${o.model}.`);
      }
    }
  }
  const details = page.getByRole("button", { name: "Expand Details section" });
  if (await details.count()) {
    await details.click();
    await page.waitForTimeout(800);
  }
  await page.locator("text=Add title (optional)").locator("xpath=following::input[1] | following::textarea[1]").first().fill(o.title);
  await page.waitForTimeout(500);
  onFlowMusic(page);
  await page.getByRole("button", { name: "Generate", exact: true }).first().click();
  // A refused song shows 'Creating "<title>"' for a moment, then a toast "Something went wrong ... try again later"
  // (2026-11-04: a sound description naming real artists, Aretha Franklin / The Supremes). Nothing is charged.
  const failed = async () =>
    (await page.locator("[role=status], [role=alert], [data-sonner-toast]").allInnerTexts().catch(() => [] as string[])).find((t) => /something went wrong|try again later|not allowed|violat/i.test(t));
  for (let i = 0; i < 16; i++) {
    const why = await failed();
    if (why) throw new Error(`Flow Music refused the song: "${why.replace(/\s+/g, " ").trim()}". Real artist names in the sound description cause this; describe the sound instead.`);
    await page.waitForTimeout(250);
  }
  const deadline = Date.now() + 6 * 60_000;
  while (Date.now() < deadline) {
    const text = await page.locator("body").innerText().catch(() => "");
    if (!text.includes(`Creating "${o.title}"`)) break;
    await page.waitForTimeout(3000);
  }
  const why = await failed();
  if (why) throw new Error(`Flow Music did not make the song: "${why.replace(/\s+/g, " ").trim()}".`);
  await page.waitForTimeout(3000);
  return { title: o.title, file: await downloadSong(page, o.title, outDir, name, "wav") };
}

// A music video for a song in the library, through the Producer chat (mapped live 2026-11-01): "New music video" ->
// pick the track -> a subject image (the cast and the product; with it the cast and the tube stayed identical in every
// shot, without it the tube was invented) and the direction -> a proposal card with "Estimated credits" and a confirm
// suggestion -> "Your music video is ready" with Share / Download. It follows the cast, the look and the mood, NOT a
// shot list: performance only. The file ends with a ~3 s "Made with Google Flow Music" card that the caller trims.
export async function makeMusicVideo(
  o: { song: string; subject?: string; direction: string; maxCredits: number; portion?: string; onConfirmed?: (session: string, credits: number) => void },
  outDir: string,
  name: string,
  onProgress?: (note: string) => void,
): Promise<{ file: string; credits: number; session: string }> {
  const page = await musicTab();
  const send = async (text: string, image?: string) => {
    if (image) {
      const chooser = page.waitForEvent("filechooser", { timeout: 15_000 });
      await page.getByRole("button", { name: "Add audio or image" }).click();
      await page.waitForTimeout(700);
      await page.getByRole("menuitem", { name: /^Image/ }).first().click();
      await (await chooser).setFiles(image);
      await page.waitForTimeout(3500);
    }
    const box = page.getByRole("textbox", { name: "Chat message" });
    await box.click();
    await box.fill(text);
    await page.waitForTimeout(400);
    await page.getByRole("button", { name: "Send message" }).click();
    await settle(page);
  };
  await page.goto("https://www.flowmusic.app/library/videos?hl=en", { waitUntil: "load", timeout: 60_000 });
  await page.waitForTimeout(3500);
  onFlowMusic(page);
  await page.getByRole("button", { name: "New music video" }).click();
  await settle(page);
  const session = page.url();
  onProgress?.("Picking the song in Flow Music");
  await send(o.song);
  onProgress?.("Giving Flow Music the cast and the direction");
  await send(`${o.direction}\n\nDo not display lyrics on screen. Vertical 9:16. ${o.portion ? `Only use the portion of the song from ${o.portion}.` : "Use the whole song."} Show me the proposal card.`, o.subject);
  const card = (await page.locator("main").innerText()).replace(/\s+/g, " ");
  const credits = Number(card.match(/Estimated credits\s*([\d,]+)/i)?.[1]?.replace(/,/g, "") ?? NaN);
  if (!Number.isFinite(credits)) throw new Error("Flow Music did not show a proposal card with a credit estimate; look at the Flow Music tab.");
  // The card's own quote is the guard: nothing is generated over the limit the user approved.
  if (credits > o.maxCredits) throw new Error(`Flow Music quoted ${credits} credits for the music video, over the approved ${o.maxCredits}. Nothing was generated.`);
  // The suggestion that confirms reads differently each time ("Looks great, generate it", "Generate the video now"...).
  // Never the Compose panel's own "Generate", which would make a new song.
  const confirm = page
    .getByRole("button", { name: /generat\w*\b.*\b(video|it)\b/i })
    .filter({ hasNotText: /^(Generate|Generate music video)$/ })
    .last();
  await confirm.click();
  // Paid from here on: the caller keeps the chat's address so a restart picks the video up instead of paying again.
  o.onConfirmed?.(session, credits);
  await settle(page);
  onProgress?.(`Flow Music is rendering the music video (${credits} credits)`);
  await waitReady(page, onProgress);
  return { file: await downloadVideo(page, session, outDir, name), credits, session };
}

async function waitReady(page: Page, onProgress?: (note: string) => void): Promise<void> {
  const deadline = Date.now() + 25 * 60_000;
  while (Date.now() < deadline) {
    const text = (await page.locator("main").innerText().catch(() => "")).replace(/\s+/g, " ");
    if (/music video is ready/i.test(text)) return;
    const pct = text.match(/(\d{1,3})%(?!.*\d%)/)?.[1];
    if (pct) onProgress?.(`Flow Music is rendering the music video: ${pct}%`);
    await page.waitForTimeout(10_000);
  }
  throw new Error("Flow Music did not finish the music video within 25 minutes; it keeps rendering in its chat.");
}

// A music video already paid for in an earlier run (its Producer chat address): waits for it there and downloads it.
export async function resumeMusicVideo(session: string, outDir: string, name: string, onProgress?: (note: string) => void): Promise<string> {
  const page = await musicTab();
  await page.goto(session, { waitUntil: "load", timeout: 60_000 });
  await page.waitForTimeout(4000);
  onFlowMusic(page);
  onProgress?.("Picking up the music video Flow Music was rendering");
  await waitReady(page, onProgress);
  return downloadVideo(page, session, outDir, name);
}

async function downloadVideo(page: Page, session: string, outDir: string, name: string): Promise<string> {
  if (!page.url().startsWith(session.split("?")[0])) {
    await page.goto(session, { waitUntil: "load", timeout: 60_000 });
    await page.waitForTimeout(4000);
  }
  for (let i = 0; i < 20 && !(await page.getByText("Download", { exact: true }).count()); i++) {
    await page.mouse.wheel(0, 4000);
    await page.waitForTimeout(1000);
  }
  return captureDownload(page, async () => page.getByText("Download", { exact: true }).last().click(), outDir, `${name}.mp4`);
}

// Chrome writes into a folder of ours and reports the guid it finished. The folder must be a real Windows path:
// a forward-slash path made Chrome cancel every download right after the last byte (2026-11-01).
async function captureDownload(page: Page, start: () => Promise<unknown>, outDir: string, fileName: string): Promise<string> {
  const browser = await getBrowser();
  const tmp = resolve(outDir, "_music-download");
  mkdirSync(tmp, { recursive: true });
  const cdp = await browser.newBrowserCDPSession();
  let done: string | undefined;
  cdp.on("Browser.downloadProgress", (e: { guid: string; state: string }) => {
    if (e.state === "completed") done = e.guid;
    if (e.state === "canceled") done = "canceled";
  });
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: tmp, eventsEnabled: true });
  try {
    await start();
    const deadline = Date.now() + 3 * 60_000;
    while (!done && Date.now() < deadline) await page.waitForTimeout(1000);
    if (!done || done === "canceled") throw new Error(`The download of ${fileName} never arrived.`);
    const target = resolve(outDir, fileName);
    copyFileSync(resolve(tmp, done), target);
    return target;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    await cdp.detach().catch(() => {});
  }
}

// Chrome is pointed at a folder of ours for the download (browser-wide, like the Flow downloads), and the file is
// picked up by the guid Chrome reports when it completes.
export async function downloadSong(page: Page, title: string, outDir: string, name: string, format: MusicFormat = "wav"): Promise<string> {
  // A new song's card is not always inside <main> on the session page; the song library always lists it.
  if (!(await page.locator("main").getByRole("button", { name: `More options for ${title}` }).count())) {
    await page.goto("https://www.flowmusic.app/library/my-songs?hl=en", { waitUntil: "load", timeout: 60_000 });
    await page.waitForTimeout(4000);
  }
  const browser = await getBrowser();
  const tmp = resolve(outDir, "_music-download");
  mkdirSync(tmp, { recursive: true });
  const cdp = await browser.newBrowserCDPSession();
  let done: string | undefined;
  cdp.on("Browser.downloadProgress", (e: { guid: string; state: string }) => {
    if (e.state === "completed") done = e.guid;
    if (e.state === "canceled") done = "canceled";
  });
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: tmp, eventsEnabled: true });
  try {
    await page.keyboard.press("Escape").catch(() => {});
    const more = page.getByRole("button", { name: `More options for ${title}` }).first();
    await more.scrollIntoViewIfNeeded();
    await more.click();
    await page.waitForTimeout(900);
    const dl = page.getByRole("menuitem", { name: /^download$/i }).first();
    const d = await dl.boundingBox();
    if (!d) throw new Error("Flow Music's song menu has no Download item.");
    await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2);
    await page.waitForTimeout(900);
    const item = page.getByRole("menuitem", { name: format.toUpperCase(), exact: true }).first();
    const f = await item.boundingBox();
    if (!f) throw new Error(`Flow Music's Download menu has no ${format.toUpperCase()} option.`);
    await page.mouse.move(f.x + 10, d.y + d.height / 2, { steps: 8 });
    await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2, { steps: 8 });
    await page.mouse.down();
    await page.mouse.up();
    const deadline = Date.now() + 3 * 60_000;
    while (!done && Date.now() < deadline) await page.waitForTimeout(1000);
    if (!done || done === "canceled") throw new Error(`The ${format.toUpperCase()} download of "${title}" never arrived.`);
    const target = join(outDir, `${name}.${format}`);
    copyFileSync(join(tmp, done), target);
    return target;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    await cdp.detach().catch(() => {});
  }
}
