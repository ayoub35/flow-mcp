import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { promisify } from "node:util";
import { drawPicture } from "../captions.js";
import type { CaptionStyle } from "./library.js";

const run = promisify(execFile);
const FFMPEG = process.env.FLOW_MCP_FFMPEG ?? "ffmpeg";
const FFPROBE = process.env.FLOW_MCP_FFPROBE ?? "ffprobe";

export const RATIO_SIZE: Record<string, [number, number]> = { "1:1": [1080, 1080], "4:5": [1080, 1350], "9:16": [1080, 1920] };
// Flow has no 4:5, so feed ads are drawn 3:4 and trimmed 4 % top and bottom.
export const FLOW_RATIO: Record<string, "1:1" | "3:4" | "9:16"> = { "1:1": "1:1", "4:5": "3:4", "9:16": "9:16" };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const dataUrl = (file: string) => {
  const ext = extname(file).slice(1).toLowerCase();
  return `data:image/${ext === "jpg" ? "jpeg" : ext};base64,${readFileSync(file).toString("base64")}`;
};

const FONTS =
  '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>' +
  '<link href="https://fonts.googleapis.com/css2?family=Inter:wght@500;600;700;800;900&family=DM+Serif+Display&display=block" rel="stylesheet">';

// The caption layer of a native ad, in one of the four type styles the user approved (Oct 2026). Text sits inside the
// safe area: Stories and Reels cover the top 14 % and the bottom 20 % of a 9:16 frame with their own UI.
function captionLayer(style: CaptionStyle, lines: string[], cta: string | undefined, W: number, H: number): string {
  const u = W / 100;
  const tall = H / W > 1.6;
  const top = tall ? H * 0.15 : H * 0.07;
  const bottom = tall ? H * 0.22 : H * 0.07;
  const [hook, ...rest] = lines;
  switch (style) {
    case "tiktok":
      return `<style>
.cap{position:absolute;left:${6 * u}px;right:${6 * u}px;top:${top}px;text-align:center;font:800 ${4.9 * u}px/1.5 Inter,Arial,sans-serif;letter-spacing:-.01em}
.cap span{background:#fff;color:#111;padding:${0.35 * u}px ${1.6 * u}px;border-radius:${1.1 * u}px;box-decoration-break:clone;-webkit-box-decoration-break:clone}
.sub{margin-top:${1.8 * u}px;font-size:${3.9 * u}px;font-weight:700}
.cta{position:absolute;left:0;right:0;bottom:${bottom}px;text-align:center;font:800 ${4.2 * u}px/1.4 Inter,Arial,sans-serif}
.cta span{background:#111;color:#fff;padding:${0.6 * u}px ${2.4 * u}px;border-radius:${1.4 * u}px}
</style>
<div class="cap"><span>${esc(hook ?? "")}</span>${rest.map((l) => `<div class="sub"><span>${esc(l)}</span></div>`).join("")}</div>
${cta ? `<div class="cta"><span>${esc(cta)}</span></div>` : ""}`;
    case "story":
      return `<style>
.cap{position:absolute;left:${7 * u}px;right:${12 * u}px;top:${top}px;color:#fff;font:700 ${6 * u}px/1.22 Inter,Arial,sans-serif;letter-spacing:-.015em;text-shadow:0 ${0.3 * u}px ${2.4 * u}px rgba(0,0,0,.55),0 0 ${0.6 * u}px rgba(0,0,0,.25)}
.sub{margin-top:${2.4 * u}px;font-size:${4.3 * u}px;font-weight:600;line-height:1.3}
.cta{position:absolute;left:50%;transform:translateX(-50%) rotate(-2deg);bottom:${bottom + 2 * u}px;background:#fff;color:#111;font:800 ${4 * u}px/1 Inter,Arial,sans-serif;padding:${2 * u}px ${3.6 * u}px;border-radius:${10 * u}px;box-shadow:0 ${0.8 * u}px ${3 * u}px rgba(0,0,0,.3);white-space:nowrap}
.cta b{display:inline-block;margin-left:${1.4 * u}px;color:#e3365e}
</style>
<div class="cap">${esc(hook ?? "")}${rest.map((l) => `<div class="sub">${esc(l)}</div>`).join("")}</div>
${cta ? `<div class="cta">${esc(cta)}<b>&rarr;</b></div>` : ""}`;
    case "dtc":
      return `<style>
.fade{position:absolute;left:0;right:0;top:0;height:${H * 0.48}px;background:linear-gradient(180deg,rgba(255,255,255,.92) 0%,rgba(255,255,255,.75) 45%,rgba(255,255,255,0) 100%)}
.cap{position:absolute;left:${7 * u}px;right:${9 * u}px;top:${top}px;color:#111;font:800 ${6.6 * u}px/1.08 Inter,Arial,sans-serif;letter-spacing:-.03em}
.card{display:inline-block;margin-top:${3 * u}px;background:#fff;color:#222;font:600 ${3.9 * u}px/1.35 Inter,Arial,sans-serif;letter-spacing:-.005em;padding:${2.2 * u}px ${3 * u}px;border-radius:${2.4 * u}px;box-shadow:0 ${0.6 * u}px ${2.6 * u}px rgba(0,0,0,.12)}
.cta{position:absolute;left:${7 * u}px;bottom:${bottom}px;background:#111;color:#fff;font:700 ${3.8 * u}px/1 Inter,Arial,sans-serif;padding:${2.3 * u}px ${3.6 * u}px;border-radius:${10 * u}px}
</style>
<div class="fade"></div>
<div class="cap">${esc(hook ?? "")}${rest.length ? `<br><span class="card">${rest.map(esc).join("<br>")}</span>` : ""}</div>
${cta ? `<div class="cta">${esc(cta)} &rarr;</div>` : ""}`;
    case "editorial":
      return `<style>
.band{position:absolute;left:0;right:0;top:0;padding:${(tall ? top : 5.5 * u)}px ${7 * u}px ${5 * u}px;background:#f4eee3;color:#14213d}
.h{font:400 ${7.4 * u}px/1.04 "DM Serif Display",Georgia,serif;letter-spacing:-.01em}
.s{margin-top:${2.2 * u}px;font:600 ${3.3 * u}px/1.35 Inter,Arial,sans-serif;color:#3d4a66}
.cta{position:absolute;right:${6 * u}px;bottom:${bottom}px;background:#14213d;color:#f4eee3;font:700 ${3.4 * u}px/1 Inter,Arial,sans-serif;padding:${2.2 * u}px ${3.4 * u}px;border-radius:${1 * u}px;letter-spacing:.02em}
</style>
<div class="band"><div class="h">${esc(hook ?? "")}</div>${rest.length ? `<div class="s">${rest.map(esc).join(" ")}</div>` : ""}</div>
${cta ? `<div class="cta">${esc(cta)}</div>` : ""}`;
  }
}

// Puts a generated picture into the ad's exact frame (cover-fit) and, for native ads, typesets the caption on it.
export async function composeAd(o: { photo: string; ratio: string; out: string; style?: CaptionStyle; lines?: string[]; cta?: string }): Promise<string> {
  const [W, H] = RATIO_SIZE[o.ratio] ?? RATIO_SIZE["4:5"];
  const layer = o.style && o.lines?.length ? captionLayer(o.style, o.lines, o.cta, W, H) : "";
  const html = `<!doctype html><html><head><meta charset="utf-8">${FONTS}<style>
html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#000}
.bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
</style></head><body><img class="bg" src="${dataUrl(o.photo)}">${layer}</body></html>`;
  return drawPicture(W, H, html, o.out);
}

// The last card of a video ad: the product on a soft backdrop, the offer line and a button.
export async function endCard(o: { photo?: string; title: string; button: string; out: string; W?: number; H?: number }): Promise<string> {
  const W = o.W ?? 1080;
  const H = o.H ?? 1920;
  const u = W / 100;
  const html = `<!doctype html><html><head><meta charset="utf-8">${FONTS}<style>
html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:radial-gradient(120% 80% at 50% 40%,#ffffff 0%,#eef0f3 60%,#dfe3e8 100%);font-family:Inter,Arial,sans-serif}
.p{position:absolute;left:50%;top:${H * 0.2}px;transform:translateX(-50%);width:${W * 0.74}px;height:${H * 0.42}px;object-fit:contain;filter:drop-shadow(0 ${2 * u}px ${4 * u}px rgba(0,0,0,.18))}
.t{position:absolute;left:${8 * u}px;right:${8 * u}px;top:${H * 0.66}px;text-align:center;color:#111;font:800 ${7 * u}px/1.08 Inter,Arial,sans-serif;letter-spacing:-.03em}
.b{position:absolute;left:50%;transform:translateX(-50%);top:${H * 0.8}px;background:#111;color:#fff;font:700 ${4.6 * u}px/1 Inter,Arial,sans-serif;padding:${3 * u}px ${7 * u}px;border-radius:${12 * u}px;white-space:nowrap}
</style></head><body>${o.photo ? `<img class="p" src="${dataUrl(o.photo)}">` : ""}<div class="t">${esc(o.title)}</div><div class="b">${esc(o.button)} &rarr;</div></body></html>`;
  return drawPicture(W, H, html, o.out);
}

// A song ad's offer: set on the film's own hero frame (the product in the cast's hands), white type, a white button.
export async function offerCard(o: { frame: string; title: string; button: string; out: string }): Promise<string> {
  const W = 1080;
  const H = 1920;
  const u = W / 100;
  const html = `<!doctype html><html><head><meta charset="utf-8">${FONTS}<style>
html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#000 url(${dataUrl(o.frame)}) center/cover;font-family:Inter,Arial,sans-serif}
.g{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.45) 0%,rgba(0,0,0,0) 38%,rgba(0,0,0,0) 62%,rgba(0,0,0,.4) 100%)}
.t{position:absolute;left:${7 * u}px;right:${7 * u}px;top:${H * 0.16}px;text-align:center;color:#fff;font:800 ${8.4 * u}px/1.05 Inter,Arial,sans-serif;letter-spacing:-.03em;text-shadow:0 ${0.6 * u}px ${2.8 * u}px rgba(0,0,0,.55)}
.b{position:absolute;left:50%;transform:translateX(-50%);bottom:${H * 0.17}px;background:#fff;color:#111;font:800 ${5 * u}px/1 Inter,Arial,sans-serif;padding:${3.1 * u}px ${6.6 * u}px;border-radius:${9 * u}px;white-space:nowrap;box-shadow:0 ${u}px ${3.6 * u}px rgba(0,0,0,.35)}
</style></head><body><div class="g"></div><div class="t">${esc(o.title)}</div><div class="b">${esc(o.button)} &rarr;</div></body></html>`;
  return drawPicture(W, H, html, o.out);
}

export async function duration(file: string): Promise<number> {
  const { stdout } = await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  return Number(stdout.trim());
}

export async function poster(video: string, out: string, at = 0.6): Promise<string> {
  await run(FFMPEG, ["-v", "error", "-y", "-ss", String(at), "-i", video, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "3", out]);
  return out;
}
