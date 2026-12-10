import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUTPUT_ROOT } from "../core.js";

// Everything the Ad Studio makes sits in the user's films folder, under "Ad Studio", next to the rest of their Flow work.
export const ADS_ROOT = join(OUTPUT_ROOT, "Ad Studio");
const DB_FILE = join(ADS_ROOT, "studio.json");

export const newId = () => randomBytes(5).toString("hex");

export interface Product {
  id: string;
  name: string;
  url?: string;
  description: string;
  // Claims the ads may make, reviews that may be quoted, offer and price. Nothing outside this is allowed in an ad.
  facts: string;
  audience: string;
  offer: string;
  // How buyers really talk about the problem: their rituals, phrases and worst moments (hook language, never quoted
  // as a testimonial).
  voc?: string;
  photos: string[];
  createdAt: number;
}

export interface Concept {
  format: string;
  angle: string;
  // Native ads: the caption lines typeset on the photo (first is the hook). Designed ads: the text the model draws.
  lines: string[];
  cta?: string;
  image_prompt: string;
  headline: string;
  primary_text: string;
  description: string;
}

export interface Creative {
  id: string;
  status: "queued" | "making" | "done" | "failed";
  concept: Concept;
  // The finished ad, and for native ads the text-free photo it was set on.
  file?: string;
  photo?: string;
  job?: string;
  error?: string;
  saved?: boolean;
}

export interface ImageRun {
  id: string;
  brief: string;
  productId?: string;
  ratio: "1:1" | "4:5" | "9:16";
  count: number;
  formats: string[];
  model: "auto" | "Nano Banana 2.1" | "Nano Banana Pro";
  status: "planning" | "generating" | "done" | "failed";
  note?: string;
  error?: string;
  creatives: Creative[];
  createdAt: number;
}

export type ShotKind = "talk" | "action" | "still" | "product";

export interface Shot {
  id: string;
  beat: string;
  kind: ShotKind;
  // Who appears, by cast name; the first is the one who speaks in a talk shot.
  cast: string[];
  place: string;
  visual: string;
  camera: string;
  // Spoken words over this shot: the speaker's own words in a talk shot, the narrator's voiceover otherwise.
  line: string;
  on_screen?: string;
  // Veo 3.1 Lite instead of Omni for a big emotional or hero moment (the user's call, 2026-10-29).
  veo?: boolean;
  why_veo?: string;
  seconds: number;
}

export interface CastMember {
  name: string;
  role: string;
  look: string;
  voice: string;
  narrator?: boolean;
}

export interface Script {
  title: string;
  logline: string;
  cast: CastMember[];
  places: { name: string; look: string }[];
  shots: Shot[];
  music: string;
  // Song ads only: every shot's line is sung by Flow Music in this genre and voice. Shots that share a `beat` form one
  // ~10 s section, filmed as one Flow Music music-video section from a picture of that section's moment (its `visual`).
  song?: { title: string; style: string; bpm?: number };
  hooks: string[];
  cta: { title: string; button: string };
  ad_copy: { headline: string; primary_text: string; description: string };
}

export const placeLook = (script: Script, name: string) => script.places.find((p) => p.name === name)?.look ?? name;

export const castLook = (script: Script, names: string[]) =>
  names
    .map((n) => script.cast.find((c) => c.name === n))
    .filter(Boolean)
    .map((c) => `${c!.name}: ${c!.look}`)
    .join(" ");

export interface VideoSettings {
  length: 30 | 60 | 90;
  style: string;
  format: string;
  captions: boolean;
  music: boolean;
  // Veo 3.1 Lite on the few hero shots Gemini marks; off means Omni 1.1 Flash for everything.
  veo?: boolean;
  // Song ads: "sing" = one picture per ~10 s section, the cast sings to camera in sync; "story" = the whole song in one
  // Flow Music take from the cast picture, cinematic and silent (no lip-sync), as people suggested to the user 2026-11-02.
  songMode?: "sing" | "story";
}

export type VideoStep = "cast" | "song" | "pictures" | "sections" | "keyframes" | "voice" | "motion" | "music" | "edit" | "captions";

export interface VideoAd {
  id: string;
  brief: string;
  productId?: string;
  settings: VideoSettings;
  status: "planning" | "review" | "producing" | "done" | "failed" | "paused";
  step?: VideoStep;
  progress?: string;
  error?: string;
  feedback?: string;
  script?: Script;
  // `credits` are Flow credits; `music` are Flow Music credits (song ads), a separate balance.
  estimate?: { credits: number; music?: number; lines: { what: string; credits: number }[] };
  // What each finished step produced, so a restart or a retry carries on instead of paying twice.
  made: {
    cast?: Record<string, string>;
    portraits?: Record<string, string>;
    keyframes?: Record<string, string>;
    takes?: Record<string, string>;
    clips?: Record<string, string>;
    jobs?: Record<string, string>;
    music?: string;
    raw?: string;
    // Song ads: the sung song (its title in the Flow Music library), and where each shot's lyric line sits in it (seconds).
    song?: string;
    songTitle?: string;
    // Lyria sometimes opens on an instrumental intro despite "no intro": the ad starts just before the first sung word.
    songStart?: number;
    songEnd?: number;
    lyricTimes?: Record<string, { start: number; end: number }>;
    lyricWords?: { text: string; start: number; end: number; br?: boolean }[];
    // The cast-and-product picture, one picture per section (by beat) and the section videos with their place in the song.
    castImage?: string;
    pictures?: Record<string, string>;
    // `offset`: the song time at the section video's first frame.
    sections?: Record<string, { file: string; start: number; end: number; offset: number; credits: number }>;
    // Sections Flow Music was paid for but had not delivered when the run stopped: their Producer chat, to pick up.
    rendering?: Record<string, { session: string; credits: number }>;
  };
  music_credits_spent?: number;
  final?: string;
  clean?: string;
  poster?: string;
  // Every spoken word with its time in the edit, so captions never have to listen to the mixed film again.
  words?: { text: string; start: number; end: number; br?: boolean }[];
  duration?: number;
  credits_spent?: number;
  // When production starts by itself (ms since epoch), e.g. the morning after Flow flagged the account.
  scheduledAt?: number;
  saved?: boolean;
  createdAt: number;
}

export interface Db {
  products: Product[];
  runs: ImageRun[];
  videos: VideoAd[];
}

let db: Db | null = null;
let timer: NodeJS.Timeout | null = null;

export function load(): Db {
  if (db) return db;
  mkdirSync(ADS_ROOT, { recursive: true });
  db = existsSync(DB_FILE) ? (JSON.parse(readFileSync(DB_FILE, "utf8")) as Db) : { products: [], runs: [], videos: [] };
  db.products ??= [];
  db.runs ??= [];
  db.videos ??= [];
  return db;
}

// Written through a temp file and a rename, so a crash mid-write never leaves a half file behind.
export function saveNow(): void {
  if (!db) return;
  const tmp = `${DB_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(db, null, 1));
  renameSync(tmp, DB_FILE);
}

export function save(): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    saveNow();
  }, 250);
}

export const productById = (id?: string) => (id ? load().products.find((p) => p.id === id) : undefined);

export const adDir = (ad: VideoAd) => {
  const dir = join(ADS_ROOT, "videos", ad.id);
  mkdirSync(dir, { recursive: true });
  return dir;
};
