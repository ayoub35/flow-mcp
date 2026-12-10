import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";

import { drawPicture, transcribe, type Word } from "./captions.js";
import { FFMPEG_HINT } from "./platform.js";

// A cut list is the film as a list of shots: a stretch of a clip, a still, or a plain card with words on it. The same
// list renders a finished video here (renderCut) and becomes a CapCut project an editor can finish (capcut.ts), so both
// come out with the same cuts and timings. Built 2026-10-26, when the user wanted the two compared on one ad.

const run = promisify(execFile);
const FFMPEG = process.env.FLOW_MCP_FFMPEG ?? "ffmpeg";
const FFPROBE = process.env.FLOW_MCP_FFPROBE ?? "ffprobe";
const BIG = { maxBuffer: 64 * 1024 * 1024 };
type RunError = NodeJS.ErrnoException & { stderr?: string };
// x264 sizes its frame buffers by thread count: one per core failed with "malloc of size 4612516 failed" on a PC whose
// full C: drive kept the page file from growing (2026-11-04). The caption burner uses the same cap.
const THREADS = String(Math.max(2, Math.min(8, cpus().length - 1)));

// How a shot comes in. A straight cut is right between lines of dialogue; the others mark a change of scene.
export type Entrance = "cut" | "flash" | "zoom" | "fade";

export interface Shot {
  clip?: string;
  from?: number;
  to?: number;
  image?: string;
  color?: string;
  seconds?: number;
  title?: string;
  note?: string;
  button?: string;
  // 1 = as shot; 1.2 punches in 20 %, aimed at focus (0-1 across, 0-1 down; the middle by default).
  zoom?: number;
  focus?: [number, number];
  enter?: Entrance;
}

export interface PlacedShot extends Shot {
  from: number;
  start: number;
  length: number;
  hasAudio: boolean;
  width?: number;
  height?: number;
  // The whole clip's length (seconds), which a CapCut project records alongside the stretch used.
  duration?: number;
}

async function probe(file: string): Promise<{ duration: number; hasAudio: boolean; width?: number; height?: number }> {
  const { stdout } = await run(FFPROBE, ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", file]).catch((err: RunError) => {
    throw new Error(err.code === "ENOENT" ? `ffmpeg is not installed (${FFMPEG_HINT}).` : `"${file}" isn't a playable video or picture.`);
  });
  const data = JSON.parse(stdout) as { streams: { codec_type: string; width?: number; height?: number }[]; format: { duration?: string } };
  const video = data.streams.find((s) => s.codec_type === "video");
  return { duration: Number(data.format.duration ?? 0), hasAudio: data.streams.some((s) => s.codec_type === "audio"), width: video?.width, height: video?.height };
}

// Lays the shots end to end. Every boundary sits on a frame, so picture and sound cannot drift apart over the cut.
export async function placeShots(shots: Shot[], fps = 24): Promise<PlacedShot[]> {
  if (!shots.length) throw new Error("The cut list has no shots.");
  const snap = (t: number) => Math.round(t * fps) / fps;
  const placed: PlacedShot[] = [];
  let start = 0;
  for (const [i, s] of shots.entries()) {
    const source = s.clip ?? s.image;
    if (!source && !s.color) throw new Error(`Shot ${i + 1} needs a clip, an image or a color.`);
    if (source && !existsSync(source)) throw new Error(`Shot ${i + 1}: file not found: ${source}`);
    let from = 0;
    let length: number;
    let hasAudio = false;
    let size: { width?: number; height?: number; duration?: number } = {};
    if (s.clip) {
      const info = await probe(s.clip);
      from = snap(Math.max(0, s.from ?? 0));
      length = snap(Math.min(info.duration, s.to ?? info.duration) - from);
      hasAudio = info.hasAudio;
      size = { width: info.width, height: info.height, duration: info.duration };
    } else {
      length = snap(s.seconds ?? 2);
      if (s.image) {
        const info = await probe(s.image);
        size = { width: info.width, height: info.height };
      }
    }
    if (!(length > 0)) throw new Error(`Shot ${i + 1} has no length (from ${s.from ?? 0} to ${s.to ?? "the end"}).`);
    placed.push({ ...s, ...size, from, start: Number(start.toFixed(4)), length, hasAudio });
    start += length;
  }
  return placed;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const dataUrl = (file: string) => {
  const ext = extname(file).slice(1).toLowerCase();
  return `data:image/${ext === "jpg" ? "jpeg" : ext};base64,${readFileSync(file).toString("base64")}`;
};

// A card or still with its words drawn on it. Words over a picture sit at the top and the button at the bottom, so the
// middle stays clear for whatever the picture shows; a plain card centres its title.
export function cardHtml(s: Shot, width: number, height: number): string {
  const u = width / 100;
  const background = s.image ? `#000 url(${dataUrl(s.image)}) center/cover no-repeat` : (s.color ?? "#000");
  const lines = (t: string) => esc(t).replace(/\n/g, "<br>");
  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{margin:0;box-sizing:border-box}
body{width:${width}px;height:${height}px;background:${background};display:flex;flex-direction:column;align-items:center;
justify-content:${s.image ? "space-between" : "center"};padding:${height * 0.11}px ${u * 7}px ${height * 0.09}px;text-align:center;
font-family:"Arial Black","Segoe UI Black","Helvetica Neue",Arial,sans-serif;color:#fff;text-wrap:balance}
.t{font-size:${u * (s.image ? 8.2 : 7)}px;line-height:1.08;letter-spacing:.01em;text-shadow:0 ${u * 0.4}px ${u * 1.6}px rgba(0,0,0,.65)}
.n{margin-top:${u * 2.4}px;font:700 ${u * 4.6}px/1.2 "Segoe UI","Helvetica Neue",Arial,sans-serif;text-shadow:0 ${u * 0.3}px ${u * 1.2}px rgba(0,0,0,.7)}
.b{font-size:${u * 5.2}px;background:#fff;color:#111;border-radius:${u * 9}px;padding:${u * 2.6}px ${u * 7}px;box-shadow:0 ${u * 0.8}px ${u * 3}px rgba(0,0,0,.45)}
</style></head><body><div>${s.title ? `<div class="t">${lines(s.title)}</div>` : ""}${s.note ? `<div class="n">${lines(s.note)}</div>` : ""}</div>
${s.button ? `<div class="b">${lines(s.button)}</div>` : "<div></div>"}</body></html>`;
}

// Fill the frame (crop, never letterbox), then punch in on the focus point. A "zoom" entrance starts 30 % closer and
// settles in 0.3 s; it is drawn by zoompan on a picture twice the size, which keeps the quick move smooth.
function framing(s: PlacedShot, W: number, H: number, fps: number): string {
  const cover = `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},setsar=1`;
  const z = Math.max(1, s.zoom ?? 1);
  const [fx, fy] = s.focus ?? [0.5, 0.5];
  if (s.enter === "zoom") {
    const n = Math.max(2, Math.round(0.3 * fps));
    return (
      `${cover},scale=${W * 2}:${H * 2}:flags=lanczos,` +
      `zoompan=z='${z}*(1+0.3*pow(max(0,1-on/${n}),2))':x='max(0,min(iw-iw/zoom,${fx}*iw-iw/zoom/2))':y='max(0,min(ih-ih/zoom,${fy}*ih-ih/zoom/2))':d=1:s=${W}x${H}:fps=${fps},setsar=1`
    );
  }
  if (z < 1.001) return cover;
  const w2 = Math.ceil((W * z) / 2) * 2;
  const h2 = Math.ceil((H * z) / 2) * 2;
  const x = Math.round(Math.min(w2 - W, Math.max(0, fx * w2 - W / 2)));
  const y = Math.round(Math.min(h2 - H, Math.max(0, fy * h2 - H / 2)));
  return `${cover},scale=${w2}:${h2}:flags=lanczos,crop=${W}:${H}:${x}:${y}`;
}

const entrance = (e?: Entrance) => (e === "flash" ? ",fade=t=in:st=0:d=0.16:color=white" : e === "fade" ? ",fade=t=in:st=0:d=0.3" : "");

export interface CutOptions {
  width?: number;
  height?: number;
  fps?: number;
  // A soft whoosh under every flash and zoom entrance, made here from filtered noise (no sound files needed).
  whoosh?: boolean;
  // A song as the sound of the whole cut, from `from` seconds into it; the clips' own sound only at clip_volume.
  soundtrack?: { file: string; from?: number; clip_volume?: number };
}

// Renders the cut list into one finished video: each shot trimmed, framed and brought in as asked, cards drawn by
// Chrome, the sound clicked-free at every cut and levelled for social (-14 LUFS).
export async function renderCut(shots: Shot[], output: string, o: CutOptions = {}): Promise<{ output: string; duration: number; shots: PlacedShot[] }> {
  const W = o.width ?? 1080;
  const H = o.height ?? 1920;
  const fps = o.fps ?? 24;
  const placed = await placeShots(shots, fps);
  const work = mkdtempSync(join(tmpdir(), "flow-cut-"));
  try {
    const args = ["-v", "error", "-y"];
    const filters: string[] = [];
    for (const [i, s] of placed.entries()) {
      if (s.clip) {
        args.push("-i", s.clip);
        filters.push(`[${i}:v]trim=start=${s.from}:duration=${s.length},setpts=PTS-STARTPTS,fps=${fps},${framing(s, W, H, fps)}${entrance(s.enter)},setpts=PTS-STARTPTS,trim=duration=${s.length},format=yuv420p[v${i}]`);
        filters.push(
          s.hasAudio
            ? `[${i}:a]atrim=start=${s.from}:duration=${s.length},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,afade=t=in:d=0.012,afade=t=out:st=${Math.max(0, s.length - 0.02).toFixed(3)}:d=0.02[a${i}]`
            : `anullsrc=r=48000:cl=stereo,atrim=duration=${s.length}[a${i}]`,
        );
      } else {
        const words = s.title || s.note || s.button;
        const still = s.image && !words ? s.image : await drawPicture(W, H, cardHtml(s, W, H), join(work, `card-${i + 1}.png`));
        args.push("-loop", "1", "-framerate", String(fps), "-t", String(s.length), "-i", still);
        filters.push(`[${i}:v]fps=${fps},${framing(s, W, H, fps)}${entrance(s.enter)},setpts=PTS-STARTPTS,trim=duration=${s.length},format=yuv420p[v${i}]`);
        filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${s.length}[a${i}]`);
      }
    }
    filters.push(`${placed.map((_, i) => `[v${i}][a${i}]`).join("")}concat=n=${placed.length}:v=1:a=1[v][dialog]`);
    // A song cut (song and music-video ads): the song is the sound and the shots play on its clock, so it is laid
    // from its own `from` for exactly the cut's length, fading out on the last 0.6 s.
    let base = "[dialog]";
    const st = o.soundtrack;
    if (st) {
      const end = placed[placed.length - 1];
      const total = end.start + end.length;
      args.push("-i", st.file);
      filters.push(
        `[${placed.length}:a]atrim=start=${(st.from ?? 0).toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,apad,atrim=duration=${total.toFixed(3)},afade=t=out:st=${Math.max(0, total - 0.6).toFixed(3)}:d=0.6[song]`,
      );
      // An unused [dialog] stops the render ("unconnected output"), so silent clips are sunk rather than dropped.
      filters.push(st.clip_volume ? `[dialog]volume=${st.clip_volume}[dlg];[song][dlg]amix=inputs=2:duration=first:normalize=0[st]` : "[dialog]anullsink;[song]anull[st]");
      base = "[st]";
    }

    const hits = o.whoosh === false ? [] : placed.filter((s, i) => i > 0 && (s.enter === "flash" || s.enter === "zoom")).map((s) => Math.max(0, s.start - 0.22));
    hits.forEach((t, k) => {
      const ms = Math.round(t * 1000);
      filters.push(
        `anoisesrc=d=0.5:c=pink:r=48000:a=0.5,highpass=f=300,lowpass=f=4500,afade=t=in:d=0.24:curve=qsin,afade=t=out:st=0.24:d=0.26:curve=qsin,volume=0.45,aformat=channel_layouts=stereo,adelay=${ms}|${ms}[w${k}]`,
      );
    });
    // amix with a single input stops the whole render ("Invalid argument"), so a cut with no whoosh skips it.
    const mixed = hits.length ? `${base}${hits.map((_, k) => `[w${k}]`).join("")}amix=inputs=${hits.length + 1}:duration=first:dropout_transition=0:normalize=0,` : base;
    filters.push(`${mixed}loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[a]`);
    args.push(
      "-filter_complex", filters.join(";"),
      "-map", "[v]", "-map", "[a]",
      "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-threads", THREADS, "-pix_fmt", "yuv420p", "-r", String(fps),
      "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
      output,
    );
    await run(FFMPEG, args, BIG).catch((err: RunError) => {
      if (err.code === "ENOENT") throw new Error(`ffmpeg is not installed (${FFMPEG_HINT}).`);
      // The tail of ffmpeg's output is mostly threads shutting down; the whole log is kept next to the output instead.
      const log = output.replace(/\.\w+$/, "") + ".ffmpeg.log";
      writeFileSync(log, `${args.join(" ")}\n\n${err.stderr ?? err.message}`);
      const cause = String(err.stderr ?? "").split("\n").find((l) => /error|invalid|failed|no such|cannot/i.test(l) && !/Task finished|Terminating thread/i.test(l));
      throw new Error(`ffmpeg could not render the cut: ${cause?.trim() ?? "see the log"} (full log: ${log})`);
    });
    const last = placed[placed.length - 1];
    return { output, duration: Number((last.start + last.length).toFixed(3)), shots: placed };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// Where the sound in a shot starts: the first 50 ms louder than 20 dB under the shot's loudest moment (and above
// -40 dB), so tap water or room tone before a line does not count as speech.
async function soundOnset(wav: string, work: string): Promise<number> {
  const out = "rms.txt";
  await run(FFMPEG, ["-v", "error", "-y", "-i", wav, "-af", `asetnsamples=n=800,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=${out}`, "-f", "null", "-"], { ...BIG, cwd: work });
  const levels = readFileSync(join(work, out), "utf8")
    .split("\n")
    .filter((l) => l.includes("RMS_level="))
    .map((l) => Number(l.split("=")[1]) || -120);
  const loudest = Math.max(...levels);
  const i = levels.findIndex((db) => db > Math.max(-40, loudest - 20));
  return i <= 0 ? 0 : i * 0.05;
}

// The cut's words, timed on the cut's own clock. Each shot is transcribed on its own: one pass over a whole 50 s ad
// put "And they taste like" all at 15.36 s and blurred the brand name into the next word.
// The sung words of a song cut, on the cut's clock: the song is heard once (transcripts are cached) and every word
// from `from` to the cut's end is shifted to where it plays.
export async function songWords(file: string, from: number, duration: number, language = "en"): Promise<Word[]> {
  const heard = await transcribe(file, language);
  return heard.words
    .filter((w) => w.start >= from - 0.05 && w.start < from + duration)
    .map((w) => ({ ...w, start: Math.max(0, w.start - from), end: Math.max(0, w.end - from) }));
}

export async function cutWords(placed: PlacedShot[], language = "en"): Promise<Word[]> {
  const work = mkdtempSync(join(tmpdir(), "flow-cutwords-"));
  try {
    const words: Word[] = [];
    for (const [i, s] of placed.entries()) {
      if (!s.clip || !s.hasAudio) continue;
      const wav = join(work, `shot-${i + 1}.wav`);
      await run(FFMPEG, ["-v", "error", "-y", "-ss", String(s.from), "-t", String(s.length), "-i", s.clip, "-vn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav], BIG);
      const heard = await transcribe(wav, language).catch((err: Error) => {
        if (/No speech was heard/.test(err.message)) return null;
        throw err;
      });
      // whisper pins the first word to 0 when a shot opens on silence ("Three seconds" came up 0.7 s before Bella said
      // it), so words placed before the sound starts are spread from the onset to the next word instead.
      const onset = await soundOnset(wav, work);
      const heardWords = heard?.words ?? [];
      const early = heardWords.findIndex((w) => w.start >= onset);
      const k = early === -1 ? heardWords.length : early;
      const next = heardWords[k]?.start ?? onset + 0.3 * k;
      for (let j = 0; j < k; j++) {
        const start = onset + (j * (next - onset)) / k;
        heardWords[j] = { ...heardWords[j], start, end: Math.max(heardWords[j].end, start + 0.08) };
      }
      // whisper's times swing with where the audio starts (a window 17 ms later moved "Link's" by 0.6 s), and both ways
      // of listening only ever err early: a short window squeezes the words toward its start, a whole clip pins its
      // first word to 0. So each word takes the later of its time here and its time in the whole clip.
      const whole = (await transcribe(s.clip, language).catch(() => null))?.words.filter((w) => w.start >= s.from - 0.5 && w.start < s.from + s.length) ?? [];
      let m = 0;
      heardWords.forEach((w, i) => {
        for (let n = m; n < Math.min(whole.length, m + 3); n++) {
          if (bare(whole[n].text) !== bare(w.text)) continue;
          const at = whole[n].start - s.from;
          if (at > w.start && at < s.length) heardWords[i] = { ...w, start: at, end: Math.max(w.end, at + 0.08) };
          m = n + 1;
          break;
        }
        if (i > 0 && heardWords[i].start < heardWords[i - 1].start + 0.04) heardWords[i] = { ...heardWords[i], start: heardWords[i - 1].start + 0.04 };
      });
      for (const w of heardWords) {
        if (w.start >= s.length - 0.05) continue;
        words.push({ text: w.text, start: Number((s.start + w.start).toFixed(3)), end: Number((s.start + Math.min(w.end, s.length)).toFixed(3)) });
      }
    }
    return words;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
