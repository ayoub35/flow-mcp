import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { Word } from "./captions.js";
import type { Entrance, PlacedShot } from "./cutlist.js";
import { FFMPEG_HINT, IS_WIN } from "./platform.js";

// Writes a cut list as a CapCut project, so an editor opens the film already cut, framed, captioned, with transitions,
// music and whooshes from CapCut's own library, and finishes it in CapCut. The project format is not documented: every
// piece is cloned from capcut/template.json, which scripts/capcut-template.mjs builds from projects CapCut saved itself
// (CapCut 9.6, 2026-10-26). Learned while mapping it:
// - CapCut 9.6 keeps the timeline twice, in the project folder and in Timelines/<timeline id>/; both must be written.
// - A clip's position is in half-canvas units (UI X 270 on a 1080 canvas moved the picture 135 px); +y is up.
// - Captions are text whose "content" holds style ranges, so the word being said gets its own colour range.
// - A transition hangs on the clip BEFORE the cut (its extra_material_refs).

const run = promisify(execFile);
const FFMPEG = process.env.FLOW_MCP_FFMPEG ?? "ffmpeg";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export function capcutDrafts(): string {
  if (process.env.FLOW_MCP_CAPCUT_DRAFTS) return process.env.FLOW_MCP_CAPCUT_DRAFTS;
  const base = IS_WIN ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "CapCut") : join(homedir(), "Movies", "CapCut");
  return join(base, "User Data", "Projects", "com.lveditor.draft");
}

function loadTemplate(drafts: string): Json {
  const file = join(dirname(fileURLToPath(import.meta.url)), "..", "capcut", "template.json");
  if (!existsSync(file)) throw new Error("capcut/template.json is missing; rebuild it with scripts/capcut-template.mjs.");
  const home = dirname(dirname(drafts)).replace(/\\/g, "/");
  return JSON.parse(readFileSync(file, "utf8").split("{CAPCUT}").join(home));
}

const uid = () => randomUUID().toUpperCase();
const us = (s: number) => Math.round(s * 1_000_000);
const clone = <T>(x: T): T => structuredClone(x);
const rgb = (hex: string) => [1, 3, 5].map((i) => Number((parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4)));
// CapCut reads a caption's colours and opacities only as decimals: written as 1 and [1,1,1] (what JSON.stringify gives)
// the words were invisible and the font showed as "System". Ranges and sizes stay whole numbers, as CapCut writes them.
const decimals = (content: string) =>
  content
    .replace(/"alpha":(-?\d+)(?=[,}])/g, '"alpha":$1.0')
    .replace(/"color":\[([^\]]*)\]/g, (_, list: string) => `"color":[${list.split(",").map((n) => (/^-?\d+$/.test(n) ? `${n}.0` : n)).join(",")}]`);

// One caption on screen: its words, which one is being said, and where it sits (0-100 down the frame).
export interface CaptionState {
  words: string[];
  active: number;
  from: number;
  to: number;
  first: boolean;
  position: number;
}

// Pages of timed words (captionPages) -> one state per spoken word, timed the way burnCaptions times them.
export function captionStates(
  pages: Word[][],
  o: { position: number; moves?: { from: number; to: number; position: number }[]; capitals?: boolean },
): CaptionState[] {
  const shown = (t: string) => (o.capitals ? t.toUpperCase().replace(/[.,;:]+$/, "") : t);
  const states: CaptionState[] = [];
  let clock = 0;
  pages.forEach((p, pi) => {
    const next = pages[pi + 1]?.[0].start;
    let end = p[p.length - 1].end + 0.25;
    if (next !== undefined) end = next - end < 0.5 ? next : Math.min(end, next);
    const words = p.map((w) => shown(w.text));
    p.forEach((w, i) => {
      const from = Math.max(i === 0 ? p[0].start : w.start, clock);
      const to = i < p.length - 1 ? p[i + 1].start : end;
      if (to - from < 0.02) return;
      const position = o.moves?.find((m) => from >= m.from && from < m.to)?.position ?? o.position;
      states.push({ words, active: i, from, to, first: i === 0, position });
      clock = to;
    });
  });
  return states;
}

export interface CapCutOptions {
  name: string;
  shots: PlacedShot[];
  captions?: CaptionState[];
  // The word being said (default lime); everything else is white with a black outline.
  highlight?: string;
  // The library track saved in the template, under the whole film (0-1; 0.1 is -20 dB). 0 leaves it out.
  music_volume?: number;
  // A library whoosh under every flash and zoom entrance.
  whoosh?: boolean;
}

// Which CapCut library transition each entrance becomes; flashes alternate so two in a row do not look the same.
const TRANSITIONS: Record<Exclude<Entrance, "cut">, string[]> = { flash: ["Flash Zoom", "White Flash"], zoom: ["Pull in"], fade: ["Black Fade"] };

export async function writeCapCut(o: CapCutOptions): Promise<{ folder: string; name: string; duration: number; notes: string[] }> {
  const drafts = capcutDrafts();
  if (!existsSync(drafts)) throw new Error(`CapCut's projects folder was not found (${drafts}). Open CapCut once, or set FLOW_MCP_CAPCUT_DRAFTS.`);
  const T = loadTemplate(drafts);
  const notes: string[] = [];
  // Library pieces live in CapCut's own download cache, so a CapCut that has never used them (a teammate's PC) lacks
  // the files. Not tested on such a PC: CapCut may fetch them by id or may show a plain font / straight cut.
  const font = JSON.parse(T.text.material.content).styles[0].font?.path as string | undefined;
  if (font && !existsSync(font)) notes.push(`CapCut on this computer has not downloaded the caption font (${basename(font)}); pick Montserrat Black once in CapCut's Text panel.`);
  const missing = Object.values(T.transitions as Record<string, Json>).filter((t) => !existsSync(t.path)).map((t) => t.name);
  if (missing.length) notes.push(`CapCut on this computer has not downloaded these transitions yet: ${missing.join(", ")}; open each once in CapCut's Transitions panel.`);
  const W = 1080;
  const H = 1920;

  let name = o.name.replace(/[<>:"/\\|?*]+/g, " ").trim() || "flow-mcp cut";
  for (let i = 2; existsSync(join(drafts, name)); i++) name = `${o.name.trim()} ${i}`;
  const folder = join(drafts, name);
  mkdirSync(join(folder, "flow-media"), { recursive: true });

  const timeline = uid();
  const draft = clone(T.draft);
  const mats = draft.materials;
  const add = (kind: string, x: Json): string => {
    const item = { ...clone(x), id: uid() };
    mats[kind].push(item);
    return item.id;
  };
  const track = (type: string) => ({ ...clone(T.track), id: uid(), type, segments: [] as Json[] });
  const last = o.shots[o.shots.length - 1];
  const total = last.start + last.length;

  // Pictures: clips, stills and plain cards (drawn once as a PNG of that colour). Times are counted in whole
  // microseconds end to end: rounding each shot on its own let neighbours overlap by 1 us.
  const video = track("video");
  const used: Record<string, number> = {};
  let cursor = 0;
  for (const [i, s] of o.shots.entries()) {
    let file = s.clip ?? s.image;
    if (!file) {
      file = join(folder, "flow-media", `card-${i + 1}.png`);
      await run(FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${(s.color ?? "#000000").replace("#", "0x")}:s=${W}x${H}`, "-frames:v", "1", file]).catch((err: NodeJS.ErrnoException) => {
        throw new Error(err.code === "ENOENT" ? `ffmpeg is not installed (${FFMPEG_HINT}).` : `Could not draw card ${i + 1}: ${err.message}`);
      });
    }
    const material = clone(s.clip ? T.video.material : T.photo.material);
    Object.assign(material, {
      id: uid(),
      path: file.replace(/\\/g, "/"),
      material_name: basename(file),
      duration: s.clip ? us(s.duration ?? s.from + s.length) : 10_800_000_000,
      width: s.width ?? W,
      height: s.height ?? H,
      has_audio: Boolean(s.clip && s.hasAudio),
    });
    mats.videos.push(material);
    const refs = Object.entries(T.video.extras as Record<string, Json>).map(([kind, x]) => add(kind, x));
    const next = o.shots[i + 1];
    if (next?.enter && next.enter !== "cut") {
      const choices = TRANSITIONS[next.enter];
      const pick = choices[(used[next.enter] = (used[next.enter] ?? -1) + 1) % choices.length];
      const t = T.transitions[pick];
      if (t) {
        const seconds = Math.min(pick === "Flash Zoom" ? 0.6 : 0.5, s.length / 2, next.length / 2);
        refs.splice(2, 0, add("transitions", { ...t, duration: us(seconds) }));
      } else notes.push(`The template has no "${pick}" transition; that cut was left straight.`);
    }
    const seg = clone(T.video.segment);
    const z = Math.max(1, s.zoom ?? 1);
    const [fx, fy] = s.focus ?? [0.5, 0.5];
    const room = z - 1;
    Object.assign(seg, {
      id: uid(),
      material_id: material.id,
      extra_material_refs: refs,
      source_timerange: { start: us(s.clip ? s.from : 0), duration: us(s.length) },
      target_timerange: { start: cursor, duration: us(s.length) },
      volume: 1,
      last_nonzero_volume: 1,
    });
    seg.clip = {
      ...seg.clip,
      scale: { x: z, y: z },
      // Half-canvas units, +y up: aim the zoom at the focus point without showing an edge.
      transform: { x: Math.max(-room, Math.min(room, (0.5 - fx) * 2 * z)), y: Math.max(-room, Math.min(room, (fy - 0.5) * 2 * z)) },
    };
    video.segments.push(seg);
    cursor += us(s.length);
  }

  // Words: captions (one text per spoken word, the word lit) plus the words on cards and stills.
  const base = JSON.parse(T.text.material.content).styles[0];
  const style = (color: string, range: [number, number], size: number) => ({
    ...clone(base),
    fill: { alpha: 1, content: { render_type: "solid", solid: { alpha: 1, color: rgb(color) } } },
    range,
    size,
    strokes: [{ alpha: 1, content: { render_type: "solid", solid: { alpha: 1, color: [0, 0, 0] } }, width: 0.08 }],
  });
  const textAt = (words: string[], active: number, from: number, to: number, position: number, size: number, pop: boolean) => {
    const text = words.join(" ");
    const styles: Json[] = [];
    let at = 0;
    words.forEach((w, i) => {
      const end = at + w.length + (i < words.length - 1 ? 1 : 0);
      const color = i === active ? (o.highlight ?? "#A6E22E") : "#FFFFFF";
      const prev = styles[styles.length - 1];
      if (prev && prev.color === color) prev.range[1] = end;
      else styles.push({ color, range: [at, end] });
      at = end;
    });
    const material = clone(T.text.material);
    Object.assign(material, {
      id: uid(),
      content: decimals(JSON.stringify({ styles: styles.map((s) => style(s.color, s.range, size)), text })),
      font_size: size,
      text_color: "#FFFFFF",
      border_color: "#000000",
      border_width: 0.08,
    });
    mats.texts.push(material);
    const anim = pop ? { ...clone(T.text.pop_in), animations: T.text.pop_in.animations.map((a: Json) => ({ ...a, duration: Math.min(us(0.2), us(to - from)) })) } : T.video.extras.material_animations;
    const seg = clone(T.text.segment);
    Object.assign(seg, {
      id: uid(),
      material_id: material.id,
      extra_material_refs: [add("material_animations", anim)],
      target_timerange: { start: us(from), duration: us(to) - us(from) },
    });
    if (seg.source_timerange) seg.source_timerange = { start: 0, duration: us(to) - us(from) };
    seg.clip = { ...seg.clip, transform: { x: 0, y: (0.5 - position / 100) * 2 } };
    return seg;
  };
  const text = track("text");
  for (const c of o.captions ?? []) text.segments.push(textAt(c.words, c.active, c.from, c.to, c.position, 12, c.first));
  // A track never holds two things at once (CapCut crashed on an end card whose title and button shared one), so
  // titles, notes and buttons each get a track of their own.
  const cardTracks = { title: track("text"), note: track("text"), button: track("text") };
  for (const s of o.shots) {
    if (s.clip) continue;
    const end = s.start + s.length;
    if (s.title) cardTracks.title.segments.push(textAt(s.title.split(/\s+/), -1, s.start, end, s.image ? 16 : 50, 13, true));
    if (s.note) cardTracks.note.segments.push(textAt(s.note.split(/\s+/), -1, s.start, end, 26, 8, false));
    if (s.button) cardTracks.button.segments.push(textAt(s.button.split(/\s+/), -1, s.start, end, 86, 10, true));
  }

  // Sound: the library music under everything, and a whoosh into every flash and zoom.
  const audioSeg = (material: Json, start: number, seconds: number, volume: number) => {
    const seg = clone(T.audio.segment);
    Object.assign(seg, {
      id: uid(),
      material_id: material.id,
      source_timerange: { start: 0, duration: us(seconds) },
      target_timerange: { start: us(start), duration: us(seconds) },
      volume,
      last_nonzero_volume: volume,
      extra_material_refs: Object.entries(T.audio.extras as Record<string, Json>).map(([kind, x]) => add(kind, x)),
    });
    return seg;
  };
  const tracks = [video, text, ...Object.values(cardTracks).filter((t) => t.segments.length)];
  const volume = o.music_volume ?? 0.1;
  if (volume > 0) {
    if (existsSync(T.audio.music.path)) {
      const music = { ...clone(T.audio.music), id: uid() };
      mats.audios.push(music);
      const bed = track("audio");
      bed.segments.push(audioSeg(music, 0, Math.min(total, music.duration / 1_000_000), volume));
      tracks.push(bed);
    } else notes.push(`The music ("${T.audio.music.name}") is not downloaded in CapCut on this computer, so the project has no music; add a track in CapCut.`);
  }
  if (o.whoosh !== false && existsSync(T.audio.sound.path)) {
    const sound = { ...clone(T.audio.sound), id: uid() };
    mats.audios.push(sound);
    const sfx = track("audio");
    for (const s of o.shots.slice(1)) {
      if (s.enter !== "flash" && s.enter !== "zoom") continue;
      sfx.segments.push(audioSeg(sound, Math.max(0, s.start - 0.3), Math.min(1.2, sound.duration / 1_000_000), 0.7));
    }
    if (sfx.segments.length) tracks.push(sfx);
  }

  // Every track draws on its own layer, numbered as CapCut numbers them: track_render_index is the track's place, and
  // each text track takes the next text layer from 14000. Left at the template's values, all text tracks shared one
  // layer and the captions did not show at all, while a single-track test of the same captions did.
  let textLayer = 14000;
  tracks.forEach((t, place) => {
    const layer = t.type === "text" ? textLayer++ : 0;
    for (const seg of t.segments) Object.assign(seg, { track_render_index: place, render_index: layer });
  });
  Object.assign(draft, { id: timeline, duration: cursor, fps: 30, tracks });
  draft.canvas_config = { ...draft.canvas_config, ratio: "original", width: W, height: H };

  // The project's own files: CapCut's blank project with new ids, then the timeline in both places it is read from.
  const now = Date.now();
  const ids: Record<string, string> = { "{TIMELINE}": timeline, "{PROJECT}": uid(), "{DRAFT}": uid() };
  const fill = (s: string) => Object.entries(ids).reduce((acc, [k, v]) => acc.split(k).join(v), s);
  for (const [rel, body] of Object.entries(T.files as Record<string, string>)) {
    const target = join(folder, fill(rel));
    mkdirSync(dirname(target), { recursive: true });
    let out = fill(body);
    if (rel === "draft_meta_info.json") {
      const info = JSON.parse(out);
      Object.assign(info, {
        draft_fold_path: folder.replace(/\\/g, "/"),
        draft_root_path: IS_WIN ? drafts.replace(/\//g, "\\") : drafts,
        draft_name: name,
        tm_draft_create: now * 1000,
        tm_draft_modified: now * 1000,
        tm_duration: us(total),
      });
      out = JSON.stringify(info);
    }
    writeFileSync(target, out);
  }
  const content = JSON.stringify(draft);
  for (const dir of [folder, join(folder, "Timelines", timeline)]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "draft_content.json"), content);
    writeFileSync(join(dir, "template-2.tmp"), content);
  }
  return { folder, name, duration: Number(total.toFixed(3)), notes };
}
