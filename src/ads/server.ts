import { randomBytes } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { getFlowPage, HOME_DIR } from "../chrome.js";
import { OUTPUT_ROOT } from "../core.js";
import { askJson, writerName, writerNote } from "./brain.js";
import { coreRole, flowCredits, flowStatus } from "./engine.js";
import { moreLike, retryFailed, retypeset, startRun } from "./images.js";
import { CAPTION_STYLES, STATIC_FORMATS, VIDEO_FORMATS, VIDEO_STYLES } from "./library.js";
import { ADS_ROOT, load, newId, save, type ImageRun, type Product, type VideoSettings } from "./store.js";
import { editScript, planVideo, produceVideo, reviseVideo, scheduleVideo } from "./videos.js";

export const ADS_PORT = Number(process.env.FLOW_ADS_PORT ?? 8790);
const PAGE = fileURLToPath(new URL("../../studio/ads.html", import.meta.url));
const UPLOADS = join(ADS_ROOT, "uploads");
const MIME: Record<string, string> = {
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4",
};

const json = (res: ServerResponse, code: number, data: unknown) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
};

function body(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        fail(new Error("That file is too large."));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks)));
    req.on("error", fail);
  });
}

const inside = (file: string, dir: string) => resolve(file).startsWith(resolve(dir) + sep);

function sendFile(req: IncomingMessage, res: ServerResponse, file: string, download: boolean) {
  if (!(inside(file, OUTPUT_ROOT) || inside(file, ADS_ROOT)) || !existsSync(file)) return json(res, 404, { error: "Not found." });
  const { size } = statSync(file);
  const headers: Record<string, string | number> = { "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream", "accept-ranges": "bytes", "cache-control": "private, max-age=3600" };
  if (download) headers["content-disposition"] = `attachment; filename="${basename(file).replace(/"/g, "")}"`;
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, "content-length": size });
  createReadStream(file).pipe(res);
}

// "Fill from link": the page's own picture (og:image) for the product photo, Gemini for the words.
const UA = { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130 Safari/537.36" };
const stripTags = (html: string) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

async function research(url: string): Promise<Partial<Product>> {
  if (!/^https?:\/\//i.test(url)) throw new Error("Paste the full link, starting with https://");
  const html = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20_000) })
    .then((r) => r.text())
    .catch(() => "");
  // Shopify stores publish the product itself at <product url>.js: title, description, prices and every photo.
  const shop = /\/products\//.test(url)
    ? ((await fetch(`${url.split(/[?#]/)[0]}.js`, { headers: UA, signal: AbortSignal.timeout(15_000) })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)) as { title?: string; description?: string; price?: number; compare_at_price?: number | null; images?: string[] } | null)
    : null;
  const og = html.match(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)/i)?.[1] ?? html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image/i)?.[1];
  const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? html;
  const shopText = shop ? `SHOPIFY PRODUCT DATA: title ${shop.title}; price ${shop.price ? (shop.price / 100).toFixed(2) : "?"}${shop.compare_at_price ? ` (was ${(shop.compare_at_price / 100).toFixed(2)})` : ""}; description: ${stripTags(shop.description ?? "")}\n` : "";
  const text = (shopText + stripTags(main)).slice(0, 16_000);
  const info = await askJson<{ name: string; description: string; facts: string; audience: string; offer: string }>(
    `Read this product page and fill in a product sheet for an ad team. Only write what the page itself says or clearly shows; never add claims.
URL: ${url}
PAGE TEXT: ${text || "(could not fetch it: open the URL yourself)"}

Leave a field as an empty string "" when the page does not say it; never write "not provided".
Return JSON: {"name":"<product name>","description":"<what it is and how it is used, 1-2 sentences>","facts":"<every claim, ingredient, number, guarantee and customer review on the page, one per line, reviews word for word in quotes>","audience":"<who it is for, from the page>","offer":"<price, bundles, discounts, guarantee, shipping>"}`,
    { timeoutMs: 240_000 },
  );
  const photos: string[] = [];
  const sources = [...(shop?.images ?? []).slice(0, 3), ...(shop?.images?.length ? [] : og ? [og] : [])];
  for (const src of sources) {
    try {
      const img = await fetch(new URL(src.startsWith("//") ? `https:${src}` : src, url), { signal: AbortSignal.timeout(20_000) });
      const type = img.headers.get("content-type") ?? "";
      if (img.ok && /image\//.test(type)) {
        const file = join(UPLOADS, `${newId()}-product.${/png/.test(type) ? "png" : /webp/.test(type) ? "webp" : "jpg"}`);
        writeFileSync(file, Buffer.from(await img.arrayBuffer()));
        photos.push(file);
      }
    } catch {
      // No picture is fine; the user can drop one in.
    }
  }
  const blank = (s: unknown) => (typeof s === "string" && !/^\s*(not (provided|stated|mentioned|specified)|n\/a|none|unknown)\b/i.test(s) ? s.trim() : "");
  return { name: blank(info.name) || shop?.title, description: blank(info.description), facts: blank(info.facts), audience: blank(info.audience), offer: blank(info.offer), url, photos };
}

// What the panel draws from: everything, with paths the panel can fetch.
function state() {
  const db = load();
  return {
    products: db.products,
    runs: db.runs.slice(0, 80),
    videos: db.videos.slice(0, 60),
    library: { static: STATIC_FORMATS, captions: CAPTION_STYLES, styles: VIDEO_STYLES, formats: VIDEO_FORMATS },
    engine: coreRole(),
    writer: writerName(),
    writerNote: writerNote(),
    root: ADS_ROOT,
  };
}

type Handler = (a: Record<string, unknown>) => Promise<unknown> | unknown;

const routes: Record<string, Handler> = {
  state: () => state(),
  flow: () => flowStatus(),
  credits: () => flowCredits(),
  "flow/open": async () => {
    const page = await getFlowPage();
    await page.bringToFront();
    return { ok: true };
  },
  "products/save": (a) => {
    const db = load();
    const p = a as unknown as Product;
    if (!String(p.name ?? "").trim()) throw new Error("Give the product a name.");
    const existing = db.products.find((x) => x.id === p.id);
    const clean: Product = {
      id: existing?.id ?? newId(),
      name: String(p.name).trim(),
      url: p.url ? String(p.url).trim() : undefined,
      description: String(p.description ?? ""),
      facts: String(p.facts ?? ""),
      audience: String(p.audience ?? ""),
      offer: String(p.offer ?? ""),
      voc: String(p.voc ?? ""),
      photos: (Array.isArray(p.photos) ? p.photos : []).filter((f): f is string => typeof f === "string" && existsSync(f)),
      createdAt: existing?.createdAt ?? Date.now(),
    };
    if (existing) Object.assign(existing, clean);
    else db.products.unshift(clean);
    save();
    return clean;
  },
  "products/delete": (a) => {
    const db = load();
    db.products = db.products.filter((p) => p.id !== a.id);
    save();
    return { ok: true };
  },
  "products/research": (a) => research(String(a.url ?? "")),
  "images/run": (a) =>
    startRun({
      brief: String(a.brief ?? ""),
      productId: a.productId ? String(a.productId) : undefined,
      ratio: (["1:1", "4:5", "9:16"].includes(String(a.ratio)) ? a.ratio : "4:5") as ImageRun["ratio"],
      count: Math.min(12, Math.max(1, Number(a.count) || 4)),
      formats: Array.isArray(a.formats) ? (a.formats as string[]) : [],
      model: (["Nano Banana 2.1", "Nano Banana Pro"].includes(String(a.model)) ? a.model : "auto") as ImageRun["model"],
    }),
  "images/more": (a) => moreLike(String(a.runId), String(a.creativeId), Math.min(4, Math.max(1, Number(a.count) || 2))),
  "images/retype": (a) => retypeset(String(a.runId), String(a.creativeId), (a.lines as string[]).map(String).filter(Boolean), a.cta ? String(a.cta) : undefined),
  "images/retry": (a) => retryFailed(String(a.runId)),
  "images/save": (a) => {
    const c = load().runs.find((r) => r.id === a.runId)?.creatives.find((x) => x.id === a.creativeId);
    if (c) c.saved = Boolean(a.saved);
    save();
    return { ok: true };
  },
  "images/delete": (a) => {
    const db = load();
    const run = db.runs.find((r) => r.id === a.runId);
    if (run && a.creativeId) run.creatives = run.creatives.filter((c) => c.id !== a.creativeId);
    if (run && (!a.creativeId || !run.creatives.length)) db.runs = db.runs.filter((r) => r !== run);
    save();
    return { ok: true };
  },
  "videos/plan": (a) => {
    const s = (a.settings ?? {}) as Partial<VideoSettings>;
    return planVideo({
      brief: String(a.brief ?? ""),
      productId: a.productId ? String(a.productId) : undefined,
      settings: {
        length: ([30, 60, 90].includes(Number(s.length)) ? Number(s.length) : 30) as VideoSettings["length"],
        style: String(s.style ?? "realism"),
        format: String(s.format ?? "problem_solution"),
        captions: s.captions !== false,
        music: s.music !== false,
        veo: s.veo !== false,
        songMode: s.songMode === "story" ? "story" : "sing",
      },
    });
  },
  "videos/revise": (a) => reviseVideo(String(a.id), String(a.feedback ?? "")),
  "videos/edit": (a) => editScript(String(a.id), a.script as never),
  "videos/produce": (a) => produceVideo(String(a.id)),
  "videos/schedule": (a) => scheduleVideo(String(a.id), a.at === null ? null : Number(a.at)),
  "videos/save": (a) => {
    const v = load().videos.find((x) => x.id === a.id);
    if (v) v.saved = Boolean(a.saved);
    save();
    return { ok: true };
  },
  "videos/delete": (a) => {
    const db = load();
    const v = db.videos.find((x) => x.id === a.id);
    if (v?.status === "producing") throw new Error("This video is being made right now; wait for it to finish or fail first.");
    db.videos = db.videos.filter((x) => x.id !== a.id);
    save();
    return { ok: true };
  },
};

export async function startAdsServer(): Promise<string | null> {
  mkdirSync(UPLOADS, { recursive: true });
  // Kept across restarts, so a page left open keeps working when the Studio is started again.
  const tokenFile = join(HOME_DIR, "ads-token");
  const token = existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : randomBytes(24).toString("hex");
  mkdirSync(HOME_DIR, { recursive: true });
  writeFileSync(tokenFile, token, { mode: 0o600 });
  const hosts = new Set([`127.0.0.1:${ADS_PORT}`, `localhost:${ADS_PORT}`]);
  const server = createServer(async (req, res) => {
    try {
      if (!hosts.has(req.headers.host ?? "")) return json(res, 403, { error: "Bad host." });
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      if (req.method === "GET" && url.pathname === "/api/health") return json(res, 200, { name: "ad-studio" });
      if (url.pathname === "/favicon.ico") return void res.writeHead(204).end();
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(readFileSync(PAGE, "utf8").replace("__ADS_TOKEN__", token));
      }
      if ((req.headers["x-ads-token"] ?? url.searchParams.get("token")) !== token) return json(res, 401, { error: "Reload the page." });
      if (req.method === "GET" && (url.pathname === "/media" || url.pathname === "/download")) {
        return sendFile(req, res, url.searchParams.get("path") ?? "", url.pathname === "/download");
      }
      if (req.method === "POST" && url.pathname === "/api/upload") {
        const name = basename(url.searchParams.get("name") ?? "upload").replace(/[^\w.-]+/g, "_").slice(-60);
        const file = join(UPLOADS, `${newId()}-${name}`);
        writeFileSync(file, await body(req, 40 * 1024 * 1024));
        return json(res, 200, { path: file });
      }
      const route = url.pathname.replace(/^\/api\//, "");
      if (req.method === "POST" && routes[route]) {
        const raw = (await body(req, 2 * 1024 * 1024)).toString() || "{}";
        return json(res, 200, (await routes[route](JSON.parse(raw) as Record<string, unknown>)) ?? { ok: true });
      }
      json(res, 404, { error: "Not found." });
    } catch (err) {
      console.error(new Date().toISOString(), req.url, err instanceof Error ? err.message : err);
      json(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  });
  const ok = await new Promise<boolean>((done) => {
    server.once("error", () => done(false));
    server.listen(ADS_PORT, "127.0.0.1", () => done(true));
  });
  return ok ? `http://127.0.0.1:${ADS_PORT}` : null;
}
