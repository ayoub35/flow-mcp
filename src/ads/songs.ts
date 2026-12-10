import { existsSync } from "node:fs";
import { join } from "node:path";
import { alignText, burnCaptions, transcribe, type Word } from "../captions.js";
import { composeSong, makeMusicVideo, resumeMusicVideo } from "../music.js";
import { geminiImage, writerName } from "./brain.js";
import { duration, offerCard, poster } from "./compose.js";
import { rewriteSafer } from "./images.js";
import { styleById } from "./library.js";
import { frameAt, renderSegments, songMix, type Segment } from "./render.js";
import { adDir, castLook, placeLook, productById, save, type Script, type Shot, type VideoAd, type VideoStep } from "./store.js";

// Song ads (built 2026-11-02 on the tests of 2026-11-01): Claude's lyrics are sung by Flow Music, the song is filmed by
// Flow Music's music-video producer from pictures Gemini draws, and the film is cut on the song's own clock. Only Flow
// Music credits are spent; Flow itself (and its "unusual activity" limit) is never touched.

// Song-ad sections: consecutive shots (lyric lines) that share a beat, in order.
export function songSections(script: Script): { beat: string; shots: Shot[] }[] {
  const out: { beat: string; shots: Shot[] }[] = [];
  for (const s of script.shots) {
    const last = out[out.length - 1];
    if (last && last.beat === s.beat) last.shots.push(s);
    else out.push({ beat: s.beat, shots: [s] });
  }
  return out;
}

// Flow Music bills a music video at about 12.5 credits a second with a 10 s minimum (measured 2026-11-01).
export const sectionCredits = (seconds: number) => Math.ceil(Math.max(10, seconds) * 12.5);

// Every Flow Music video ends on a ~3 s "Made with Google Flow Music" card.
const OUTRO = 3.2;
const FULL = "Full song";

const story = (ad: VideoAd) => ad.settings.songMode === "story";
const sung = (line: string) => line.replace(/[()]/g, "").trim();
const count = (line: string) => sung(line).split(/\s+/).filter(Boolean).length;
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
// Lyria's own section tags; the beat names stay ours.
const tag = (i: number, n: number) => (i === n - 1 ? "Chorus" : i === n - 2 && n > 2 ? "Pre-Chorus" : `Verse ${i + 1}`);

// One Flow Music tab: two song ads never drive it at once.
let musicLine: Promise<unknown> = Promise.resolve();
function onMusicTab<T>(job: () => Promise<T>): Promise<T> {
  const next = musicLine.then(job, job);
  musicLine = next.catch(() => {});
  return next;
}

// A Gemini picture; one that Gemini refuses or fails is rewritten more tastefully and drawn once more.
async function picture(ad: VideoAd, prompt: string, out: string, attach?: string): Promise<string> {
  try {
    return await geminiImage(prompt, out, attach);
  } catch (err) {
    ad.progress = `Gemini did not draw it (${err instanceof Error ? err.message : err}); ${writerName().split(" ")[0]} is rewriting the picture`;
    save();
    const [safer] = await rewriteSafer([prompt]).catch(() => [""]);
    if (!safer) throw err;
    return geminiImage(safer, out, attach);
  }
}

const showsProduct = (ad: VideoAd, visual: string) => {
  const name = productById(ad.productId)?.name?.toLowerCase();
  return /product|tube|bottle|jar|cream|pack|box|bag/i.test(visual) || Boolean(name && visual.toLowerCase().includes(name));
};

/* ---------------- steps ---------------- */

// The cast with the real product: the one subject picture every section is drawn from, so faces, outfits and the
// pack stay identical (with it the tube stayed exact in every shot; without it Flow Music invented one).
async function stepCast(ad: VideoAd): Promise<void> {
  if (ad.made.castImage && existsSync(ad.made.castImage)) return;
  const script = ad.script!;
  const style = styleById(ad.settings.style);
  const photo = productById(ad.productId)?.photos.find((p) => existsSync(p));
  const lead = script.cast.find((c) => c.narrator) ?? script.cast[0];
  const set = script.places[0];
  ad.progress = "Gemini is drawing the cast with the product";
  save();
  ad.made.castImage = await picture(
    ad,
    `Create an image, vertical 9:16: ${style.look} The cast of a music video standing together and facing the camera, faces, hairstyles and whole outfits clearly visible, warm natural expressions. ${script.cast.map((c) => `${c.name} (${c.role}): ${c.look}.`).join(" ")}${set ? ` Setting: ${set.look}.` : ""}${photo && lead ? ` ${lead.name} holds up the product from the attached photo beside their face, exactly as it is: same shape, label, colours and text.` : ""} Everyone fully clothed. No captions or text other than the product's own label.`,
    join(adDir(ad), "cast.png"),
    photo,
  );
  save();
}

// One picture of each section's story moment, drawn from the cast picture. Flow Music films the picture it is given
// (a text shot list was ignored twice), so this is what makes each ~10 s of the film show what its lines sing.
async function stepPictures(ad: VideoAd): Promise<void> {
  if (story(ad)) return;
  const script = ad.script!;
  const style = styleById(ad.settings.style);
  ad.made.pictures ??= {};
  const secs = songSections(script);
  for (const [i, sec] of secs.entries()) {
    const have = ad.made.pictures[sec.beat];
    if (have && existsSync(have)) continue;
    const s = sec.shots[0];
    const who = s.cast.length ? s.cast : script.cast.map((c) => c.name);
    ad.progress = `Gemini is drawing section ${i + 1} of ${secs.length}: ${sec.beat}`;
    save();
    ad.made.pictures[sec.beat] = await picture(
      ad,
      `Create an image, vertical 9:16: a frame from a music video. ${s.visual} Setting: ${placeLook(script, s.place)}. The people are exactly the ones in the attached picture, with identical faces, hairstyles, body shapes and outfits: ${castLook(script, who)}${showsProduct(ad, s.visual) ? " The product looks exactly like the one in the attached picture: same shape, label and colours." : ""} The moment of the lyric: "${sec.shots.map((x) => sung(x.line)).join(" / ")}". ${style.look} Everyone fully clothed. No text, captions or lyrics anywhere in the picture.`,
      join(adDir(ad), `section-${i + 1}.png`),
      ad.made.castImage,
    );
    save();
  }
}

// The song, sung from the exact lyrics, then every line timed in it by listening to it.
async function stepSong(ad: VideoAd): Promise<void> {
  const script = ad.script!;
  const song = script.song!;
  const dir = adDir(ad);
  if (!ad.made.song || !existsSync(ad.made.song)) {
    const secs = songSections(script);
    // Section names are Lyria's own tags (Hook, Verse, Pre-Chorus, Chorus...); older scripts' "S1 ..." names get numbered ones.
    const lyrics = secs.map((sec, i) => `[${/^S\d/.test(sec.beat) ? tag(i, secs.length) : sec.beat}]\n${sec.shots.map((s) => s.line).join("\n")}`).join("\n\n");
    // Its own title, so the music-video producer picks this take and never an older song of the same name.
    const title = `${song.title} ${ad.id.slice(0, 4)}`.slice(0, 80);
    const sound = /sung exactly once/i.test(song.style)
      ? song.style
      : `${song.style} No intro: the first word is sung on beat one. Every section is sung exactly once, in order, with no repeats and no extra lines; it ends right after the last line.`;
    ad.progress = "Flow Music is singing the lyrics";
    save();
    // Lyria 3 Pro with the length set: the only setup that sang the whole lyric in the ad's time (Song Lab, 2026-11-04).
    const out = await onMusicTab(() => composeSong({ title, lyrics, sound, bpm: song.bpm, seconds: ad.settings.length, model: "Lyria 3 Pro" }, dir, "song"));
    ad.made.song = out.file;
    ad.made.songTitle = out.title;
    ad.made.lyricTimes = undefined;
    save();
  }
  if (ad.made.lyricTimes && ad.made.lyricWords?.length && ad.made.songEnd) return;
  ad.progress = "Timing every sung line";
  save();
  const heard = await transcribe(ad.made.song, "en");
  const lines = script.shots.map((s) => sung(s.line));
  // A song that skipped or garbled the lyrics is not worth filming: sing it again instead.
  const known = new Set(heard.words.map((w) => norm(w.text)));
  const tokens = lines.join(" ").split(/\s+/).filter(Boolean);
  const caught = tokens.filter((t) => known.has(norm(t))).length / Math.max(1, tokens.length);
  if (caught < 0.5) {
    ad.made.song = undefined;
    save();
    throw new Error(`Flow Music's take did not sing the lyrics clearly (only ${Math.round(caught * 100)} % of the words were heard). Press Retry to sing it again (a few credits).`);
  }
  const words = alignText(heard.words, lines.join("\n"), "en");
  const times: Record<string, { start: number; end: number }> = {};
  let k = 0;
  for (const s of script.shots) {
    const ws = words.slice(k, k + count(s.line));
    k += count(s.line);
    if (ws.length) times[s.id] = { start: ws[0].start, end: ws[ws.length - 1].end };
  }
  const first = times[script.shots[0].id];
  const last = times[script.shots[script.shots.length - 1].id];
  ad.made.songStart = Number(Math.max(0, (first?.start ?? 0) - 0.35).toFixed(2));
  ad.made.songEnd = Number(Math.min(await duration(ad.made.song), (last?.end ?? 0) + 1.8).toFixed(2));
  ad.made.lyricTimes = times;
  ad.made.lyricWords = words
    .filter((w) => w.start < ad.made.songEnd!)
    .map((w) => ({ text: w.text, start: Number(w.start.toFixed(3)), end: Number(w.end.toFixed(3)), ...(w.br ? { br: true } : {}) }));
  save();
}

interface Window {
  beat: string;
  shots: Shot[];
  start: number;
  end: number;
}

// Whole seconds (Flow Music takes the portion as m:ss); each section starts just before its first sung word.
function windows(ad: VideoAd): Window[] {
  const script = ad.script!;
  const end = Math.ceil(ad.made.songEnd!);
  const begin = Math.floor(ad.made.songStart ?? 0);
  if (story(ad)) return [{ beat: FULL, shots: script.shots, start: begin, end }];
  const secs = songSections(script);
  const times = ad.made.lyricTimes!;
  let starts = secs.map((s, i) => (i === 0 ? begin : Math.max(begin, Math.floor((times[s.shots[0].id]?.start ?? 0) - 0.3))));
  // Timing that makes no sense (a line heard in the wrong place) falls back to even sections.
  if (starts.some((t, i) => i > 0 && t - starts[i - 1] < 4) || end - starts[starts.length - 1] < 4) starts = secs.map((_, i) => begin + Math.round((i * (end - begin)) / secs.length));
  return secs.map((s, i) => ({ ...s, start: starts[i], end: i < secs.length - 1 ? starts[i + 1] : end }));
}

function sectionDirection(ad: VideoAd, w: Window): string {
  const script = ad.script!;
  const s = w.shots[0];
  const lead = script.cast.find((c) => c.narrator) ?? script.cast[0];
  return `The attached picture is the SUBJECT image: keep the exact same faces, hairstyles, outfits and identity of every character${showsProduct(ad, s.visual) ? ", and the product exactly as it is," : ""} in every shot without any changes, in the picture's exact visual style. The scene: ${s.visual} Performance: ${s.camera}. ${lead?.name ?? "The lead"} sings these lines straight to camera, lips in sync with the lead vocal: "${w.shots.map((x) => sung(x.line)).join(" / ")}". Realistic expressions, smooth movement, camera moves on the beat. Everyone stays fully clothed.`;
}

// The single-take version, after the prompt people suggested to the user (2026-11-02): the whole song from the cast
// picture, the story told through acting, nobody lip-syncing.
function storyDirection(ad: VideoAd): string {
  const script = ad.script!;
  const style = styleById(ad.settings.style);
  const beats = songSections(script)
    .map((sec) => `"${sung(sec.shots[0].line)}…": ${sec.shots[0].visual.slice(0, 260)}`)
    .join("\n");
  return `Creative direction: generate the visuals according to every lyric, emotion, mood and timing of this song, as one story: ${script.logline} Keep the exact same faces, hairstyles, outfits and identity of the people in the uploaded image in all scenes without any changes, and the product exactly as it is. Realistic expressions, smooth movement, emotional acting, cinematic camera shots, visuals matching the lyrics and the beat.
Subject and style: use the uploaded image as the main character reference and preserve the exact same look throughout. ${style.look}
Story beats, in order:
${beats}
Lip-sync rule: strictly no lip-sync. Nobody moves their lips in sync with the audio; the characters stay naturally silent and tell the story through actions, body language, facial expressions and cinematic movement. Everyone stays fully clothed.`;
}

// Where the song is at the video's first frame: the median gap between words heard in the video and the same words
// in the song. Falls back to the section's own start (what the portion asked for).
export async function lineUp(video: string, start: number, words: Word[]): Promise<number> {
  const heard = (await transcribe(video, "en").catch(() => null))?.words ?? [];
  const gaps: number[] = [];
  for (const h of heard) {
    const t = norm(h.text);
    if (t.length < 3) continue;
    const near = words.filter((w) => norm(w.text) === t && Math.abs(w.start - (start + h.start)) < 4);
    if (!near.length) continue;
    const best = near.reduce((b, w) => (Math.abs(w.start - start - h.start) < Math.abs(b.start - start - h.start) ? w : b));
    gaps.push(best.start - h.start);
  }
  if (gaps.length < 2) return start;
  gaps.sort((a, b) => a - b);
  return Number(gaps[Math.floor(gaps.length / 2)].toFixed(3));
}

// One Flow Music music video per section (or one for the whole song), one at a time. The proposal card's quote is
// checked against the approved estimate before anything is paid, and a paid section survives a restart.
async function stepSections(ad: VideoAd): Promise<void> {
  const dir = adDir(ad);
  const ws = windows(ad);
  const total = ws.reduce((n, w) => n + sectionCredits(w.end - w.start), 0);
  const approved = ad.estimate?.music ?? 0;
  if (total > approved * 1.15 + 15) {
    ad.estimate = {
      credits: 0,
      music: total,
      lines: ws.map((w) => ({ what: `${w.beat}: music-video section (${w.end - w.start} s)`, credits: sectionCredits(w.end - w.start) })),
    };
    save();
    throw new Error(`The sung song came out ${Math.round(ad.made.songEnd! - (ad.made.songStart ?? 0))} s long, so filming it costs about ${total} Flow Music credits instead of the ${approved} approved. Nothing was spent on video yet. Press Resume to go ahead at ${total}.`);
  }
  ad.made.sections ??= {};
  ad.made.rendering ??= {};
  for (const [i, w] of ws.entries()) {
    const done = ad.made.sections[w.beat];
    if (done && existsSync(done.file)) continue;
    const name = `section-${i + 1}`;
    const label = ws.length > 1 ? `Section ${i + 1} of ${ws.length} (${w.beat})` : "The music video";
    const progress = (note: string) => {
      ad.progress = `${label}: ${note}`;
      save();
    };
    const paid = ad.made.rendering[w.beat];
    let file: string;
    let credits: number;
    if (paid) {
      file = await onMusicTab(() => resumeMusicVideo(paid.session, dir, name, progress));
      credits = paid.credits;
    } else {
      progress("setting it up in Flow Music");
      const out = await onMusicTab(() =>
        makeMusicVideo(
          {
            song: ad.made.songTitle!,
            subject: story(ad) ? ad.made.castImage : ad.made.pictures?.[w.beat],
            portion: `${clock(w.start)} to ${clock(w.end)}`,
            direction: story(ad) ? storyDirection(ad) : sectionDirection(ad, w),
            maxCredits: sectionCredits(w.end - w.start + 1),
            onConfirmed: (session, quoted) => {
              ad.made.rendering![w.beat] = { session, credits: quoted };
              ad.music_credits_spent = (ad.music_credits_spent ?? 0) + quoted;
              save();
            },
          },
          dir,
          name,
          progress,
        ),
      );
      file = out.file;
      credits = out.credits;
    }
    progress("lining it up with the song");
    const offset = await lineUp(file, w.start, ad.made.lyricWords ?? []);
    ad.made.sections[w.beat] = { file, start: w.start, end: w.end, offset, credits };
    delete ad.made.rendering[w.beat];
    save();
  }
}

// The film on the song's clock: each section video placed where its stretch of the song plays, then the offer set on
// the last frame for the sung call to action, the song itself as the sound.
async function stepEdit(ad: VideoAd): Promise<void> {
  const script = ad.script!;
  const dir = adDir(ad);
  const end = ad.made.songEnd!;
  const start = ad.made.songStart ?? 0;
  const secs = windows(ad).map((w) => ad.made.sections?.[w.beat]);
  if (secs.some((s) => !s || !existsSync(s.file))) throw new Error("A section video is missing. Press Retry.");
  const parts = secs as NonNullable<(typeof secs)[number]>[];
  const cta = ad.made.lyricTimes?.[script.shots[script.shots.length - 1].id];
  // The offer comes up on the sung call to action and stays to the end: 2.2-4 s.
  const cardAt = Math.min(end - 2.2, Math.max(end - 4, cta ? cta.start - 0.1 : end - 3));
  const segments: Segment[] = [];
  for (const [i, sec] of parts.entries()) {
    const from = i === 0 ? start : sec.start;
    const to = Math.min(i < parts.length - 1 ? parts[i + 1].start : cardAt, cardAt);
    if (to - from < 0.2) continue;
    const usable = (await duration(sec.file)) - OUTRO;
    segments.push({ clip: sec.file, from: Math.max(0, from - sec.offset), to: usable, seconds: to - from, hold: true });
  }
  const last = [...parts].reverse().find((p) => p.start < cardAt) ?? parts[parts.length - 1];
  const at = Math.min(Math.max(0, cardAt - last.offset), (await duration(last.file)) - OUTRO - 0.1);
  const frame = await frameAt(last.file, at, join(dir, "hero.png"));
  const card = await offerCard({ frame, title: script.cta.title, button: script.cta.button, out: join(dir, "offer.png") });
  segments.push({ image: card, seconds: end - cardAt });
  ad.progress = `Cutting ${parts.length} section${parts.length > 1 ? "s" : ""} on the song`;
  save();
  const cut = await renderSegments(segments, join(dir, "cut.mp4"), join(dir, "work"));
  ad.progress = "Laying the song under the picture";
  save();
  ad.made.raw = await songMix({ video: cut.output, song: ad.made.song!, from: start, out: join(dir, `${ad.id}-clean.mp4`) });
  ad.clean = ad.made.raw;
  ad.duration = cut.duration;
  // Karaoke captions on the song's own word times, spelled as the lyrics; the offer card stays clean.
  ad.words = (ad.made.lyricWords ?? [])
    .filter((w) => w.start >= start && w.start < cardAt - 0.1)
    .map((w) => ({ ...w, start: Number((w.start - start).toFixed(3)), end: Number((w.end - start).toFixed(3)) }));
  save();
}

async function stepCaptions(ad: VideoAd): Promise<void> {
  const dir = adDir(ad);
  if (!ad.settings.captions || !ad.words?.length) {
    ad.final = ad.made.raw;
  } else {
    ad.progress = "Burning karaoke captions";
    save();
    // Lower than a talking ad's captions (74 % down): the singers' faces sit in the middle of the frame.
    ad.final = (await burnCaptions(ad.made.raw!, { style: "bold", position: 74, size: "medium", language: "en", words: ad.words }, join(dir, `${ad.id}.mp4`))).output;
  }
  ad.poster = await poster(ad.final!, join(dir, "poster.jpg"), 1.2);
  save();
}

// Free pictures first (Gemini), then the song (a few credits), then the paid sections.
export const SONG_STEPS: VideoStep[] = ["cast", "pictures", "song", "sections", "edit", "captions"];
export const SONG_RUN: Partial<Record<VideoStep, (ad: VideoAd) => Promise<void>>> = {
  cast: stepCast,
  pictures: stepPictures,
  song: stepSong,
  sections: stepSections,
  edit: stepEdit,
  captions: stepCaptions,
};
