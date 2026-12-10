import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { voiceTrack, type VoiceLine } from "../assemble.js";
import { burnCaptions, transcribe, type Word } from "../captions.js";
import { askJson, writerName } from "./brain.js";
import { endCard, poster } from "./compose.js";
import { call, waitJobs, type JobView } from "./engine.js";
import { COPY_RULES, POLICY, productBlock, rewriteSafer } from "./images.js";
import { FLOW_VOICES, formatById, styleById } from "./library.js";
import { finalMix, renderSegments, type Segment } from "./render.js";
import { SONG_RUN, SONG_STEPS, sectionCredits, songSections } from "./songs.js";
import { adDir, castLook, load, newId, placeLook, productById, save, type Script, type Shot, type VideoAd, type VideoSettings, type VideoStep } from "./store.js";

const OMNI = "Omni 1.1 Flash";
const VEO = "Veo 3.1 - Lite";
// Flow's quotes (CLAUDE.md, 2026-09/10): Omni 360p 4/5/6/7 and 720p 7/10/12/15 credits for 4/6/8/10 s; Veo 3.1 Lite 10.
const OMNI_360: Record<number, number> = { 4: 4, 6: 5, 8: 6, 10: 7 };
const OMNI_720: Record<number, number> = { 4: 7, 6: 10, 8: 12, 10: 15 };
const VEO_LITE = 10;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
// Omni speaks slowly, about 1.5-2 words a second, and a line that overruns its take is cut off mid-word.
export const takeSeconds = (line: string): 4 | 6 | 8 | 10 => {
  const need = words(line) / 1.7 + 1;
  return need <= 4 ? 4 : need <= 6 ? 6 : need <= 8 ? 8 : 10;
};
const motionSeconds = (shot: Shot): 4 | 6 => (shot.seconds > 4.5 ? 6 : 4);

const project = (ad: VideoAd) => `AdStudio-video-${ad.id}`;

/* ---------------- planning ---------------- */

function scriptPrompt(ad: VideoAd, previous?: Script): string {
  const product = productById(ad.productId);
  const style = styleById(ad.settings.style);
  const format = formatById(ad.settings.format);
  const L = ad.settings.length;
  const budget = Math.round(L * 2.6);
  const shots = Math.round(L / 3.2);
  if (format.id === "song") return songPrompt(ad, previous);
  return `You are the head creative at a top direct-response video agency. Write a ${L}-second vertical (9:16) video ad for Meta and TikTok, as a full script and shot list that our AI production line will film shot by shot.

${productBlock(product)}

BRIEF FROM THE USER: ${ad.brief || "(none: choose the strongest angle yourself)"}

VISUAL STYLE: ${style.name}. ${style.look}
FORMAT: ${format.name}. Structure to follow: ${format.structure}

HOW WE FILM (follow exactly):
- Shot kinds:
  * "talk": a cast member on camera saying their line, lip-synced (the speaker is cast[0] of the shot). Use for confessions, reactions and dialogue between characters.
  * "action": a moving shot of people and places, made from a keyframe; its "line" (if any) is the narrator's voiceover laid over it.
  * "still": a slow push-in on one picture. ONLY for flashbacks and memories, never for the present story.
  * "product": the product itself moving in a real scene (hand, counter, application), exactly like the product photo.
${ad.settings.veo === false ? '- Every shot uses the same model; set "veo": false everywhere.' : '- Set "veo": true on at most 3 shots that need big emotion or a hero moment (tears, a reveal, the product hero), with "why_veo". Everything else uses the calmer default model.'}
- Pacing like an ad, not a film: about ${budget} spoken words in total (2.5-3 words a second), a hook in the first 2 seconds, a cut every 1.5-4 seconds, about ${shots} shots. Most shots carry a line; a few silent beats (seconds 1.5-2.5) for reactions are fine.
- Every line is at most 14 words, sounds spoken (contractions, rhythm), and is said by the narrator unless the shot is "talk".
- Include at least two shots where two cast members are together on screen.
- The narrator is the main character telling her own story (first person). 1-3 more cast members at most.
- Each cast member: a precise, consistent look (age, ethnicity, hair, build, clothing with colours) in the visual style; pick a voice from: ${FLOW_VOICES.map((v) => `${v.name} (${v.gender}, ${v.tone})`).join(", ")}.
- 2-5 places, each with a precise look; every shot names one place.
- "visual" describes exactly what is on screen (who, doing what, expression, props, the product if present). "camera" names the framing and one move (e.g. "close-up, slow push-in").
- Flow's filter refuses bodies shown intimately: everyone stays fully clothed, no close-ups of the chest, skin folds, rashes or intimate areas. Show the problem through objects, gestures, faces and places; product application is shown on a forearm or the back of a hand.
- "on_screen" is optional short text for that moment (max 6 words).
- The film ends on the product shot; an end card with the offer is added automatically after it ("cta").
- music: a prompt for an instrumental bed that fits and builds: name the genre, the instruments, the emotional arc (tension -> relief -> triumph), swells and percussion hits on key lines, "instrumental, no vocals", about ${L} seconds.
- hooks: 3 alternative opening lines for testing (same length as the first line).

${COPY_RULES}
${previous ? `\nTHIS IS A REWRITE of the script below. Keep what works and apply the user's notes exactly.\nUSER NOTES: ${ad.feedback ?? ""}\nPREVIOUS SCRIPT JSON: ${JSON.stringify(previous)}\n` : ""}
Return JSON:
{"title":"...","logline":"...","cast":[{"name":"...","role":"...","look":"...","voice":"<voice name>","narrator":true}],"places":[{"name":"...","look":"..."}],"shots":[{"beat":"<beat name>","kind":"talk|action|still|product","cast":["<names on screen>"],"place":"<place name>","visual":"...","camera":"...","line":"<spoken words or empty>","on_screen":"","veo":false,"why_veo":"","seconds":3}],"music":"...","hooks":["...","...","..."],"cta":{"title":"<offer in max 8 words>","button":"<2-3 words>"},"ad_copy":{"headline":"...","primary_text":"...","description":"..."}}`;
}

// Song ads: the copy is a SONG, sung word for word by Flow Music (Lyria 3 Pro) in exactly the ad's length. Rewritten
// 2026-11-04 after the user rated our songs well below StefanBrain's: full parody songs in his shape (measured on his two
// best, see the song-ad skill's songwriting.md), sized to what Lyria sings cleanly (Song Lab, 2026-11-04).
const SONG_LEVEL = `Two proven song ads at the level to beat (never reuse their lines):
1960s Motown stomper, 124 BPM:
  Oh yeah! Why's that sour smell back one hour after my shower!
  Took a steaming shower at eight A.M. sharp, / Scrubbed with soap right from the start!
  Thought I was clean as a morning in May, / By nine-fifteen, something sour came to play!
  (Tell 'em sister!) It ain't bad hygiene! / (Tell 'em sister!) It's a fungus on the scene!
  Wipe it out with FoldCure! (Fold-Cure!) / Never let a fold rash treat you like a fool!
Late-90s boyband parody, 105 BPM:
  You dusted powder on your chest at eight A.M. / Swore this summer sweat wouldn't happen again
  Was I the only one who felt the burn? / That cornstarch is food for the yeast in your crease
  Tell me why! (My powder turned into dough!) / Tell me why! (My bra wire started to glow!)`;

function songPrompt(ad: VideoAd, previous?: Script): string {
  const product = productById(ad.productId);
  const style = styleById(ad.settings.style);
  const L = ad.settings.length;
  // Lyria fills the length it is given with whatever words it gets: ~2 words a second sang 85 % intelligibly, more got
  // the last section dropped (Song Lab, 2026-11-04).
  const words = Math.round(L * 2);
  const shape =
    L <= 30
      ? '"Hook" (1 line), "Verse" (4 lines), "Pre-Chorus" (2 lines), "Chorus" (3 lines, the last one the call to action)'
      : '"Hook" (1 line), "Verse" (6 lines), "Pre-Chorus" (4 lines), "Chorus" (4 lines), "Final Chorus" (2 lines, ending on the call to action)';
  return `You are the head creative at a top direct-response agency and a hit parody songwriter. Write a ${L}-second vertical (9:16) SONG AD for Meta and TikTok: the ad copy IS the song, performed by a trio (a lead singer and two backup singers) who act out the story.

How we make it: Google's music model sings your exact lyrics in exactly ${L} seconds, then the film is cut on the song's own clock, one story moment per section.

${productBlock(product)}

BRIEF FROM THE USER: ${ad.brief || "(none: choose the strongest angle and genre yourself)"}

VISUAL STYLE: ${style.name}. ${style.look}

THE SONG (the ad wins or loses here):
${SONG_LEVEL}
- Genre: a PARODY of one famous, instantly readable genre and era that fits the buyer's age (40-65: Motown, disco, 80s power pop, 90s boyband or girl group, country).
- song.style describes that sound in full: era and genre, the groove, every instrument, the lead vocal (gender, age, character) and the two backup singers answering in call-and-response. NEVER name real artists or bands: the music model refuses the song. song.bpm: 100-130.
- About ${words} sung words in total (the model sings ~2 words a second; more words get dropped). Sections in this order, each sung once: ${shape}.
- Lines of 7-10 words, rhymed in couplets, natural stress, attitude and contractions ("ain't", "gonna").
- Hook: the buyer's embarrassing private question, shouted or sung on the first beat.
- Verse: one specific, timed, funny ritual in the first person (clock times, objects, places), and the gross detail played for laughs.
- Pre-Chorus: the real reason, with the backups answering in brackets: "(Tell 'em sister!) ...".
- Chorus: the product name shouted and echoed in brackets, the benefit, a punchline. The last line is a sung call to action that matches the offer.

CAST AND LOOK:
- The trio, each with a precise, consistent look (age, ethnicity, hair, build, a signature outfit with colours) in the visual style; one main set (at most one more) with a precise look in "places".
- The product appears in the Chorus sections, held or applied (on a forearm or the back of a hand), exactly like the product photo.
- Everyone stays fully clothed; no close-ups of the chest, skin folds, rashes or intimate areas.

SHOTS JSON: one entry per lyric LINE, in singing order. All lines of a section share the same "beat" (the section name above, each used once) and the same "visual" (the section's one story moment: who does what, with which props and signs, expression, where; written as a picture description). "camera" holds a one-line performance note for the section. "kind" is "action", "veo" false, "seconds" 3.
- hooks: 3 alternative Hook lines for testing.
- An offer card is added automatically at the end ("cta").

${COPY_RULES}
${previous ? `
THIS IS A REWRITE of the script below. Keep what works and apply the user's notes exactly.
USER NOTES: ${ad.feedback ?? ""}
PREVIOUS SCRIPT JSON: ${JSON.stringify(previous)}
` : ""}
Return JSON:
{"title":"...","logline":"...","song":{"title":"...","style":"...","bpm":124},"cast":[{"name":"...","role":"...","look":"...","voice":"Aoede","narrator":true}],"places":[{"name":"...","look":"..."}],"shots":[{"beat":"Verse","kind":"action","cast":["<names on screen>"],"place":"<place name>","visual":"<the section's story moment>","camera":"<performance note>","line":"<one sung lyric line>","on_screen":"","veo":false,"why_veo":"","seconds":3}],"music":"<same as song.style>","hooks":["...","...","..."],"cta":{"title":"<offer in max 8 words>","button":"<2-3 words>"},"ad_copy":{"headline":"...","primary_text":"...","description":"..."}}`;
}

function tidy(script: Script, settings?: VideoSettings): Script {
  const allowVeo = settings?.veo !== false;
  const sung = settings?.format === "song";
  if (sung) {
    const bpm = Number(script.song?.bpm);
    script.song = {
      title: (script.song?.title || script.title || "Song ad").slice(0, 70),
      style: script.song?.style || script.music || "catchy upbeat pop, warm female lead. Every section is sung exactly once, in order, with no repeats; no intro.",
      bpm: bpm >= 70 && bpm <= 180 ? Math.round(bpm) : 124,
    };
  } else delete script.song;
  const names = new Set(script.cast.map((c) => c.name));
  if (!script.cast.some((c) => c.narrator) && script.cast[0]) script.cast[0].narrator = true;
  const voices = new Set(FLOW_VOICES.map((v) => v.name));
  for (const c of script.cast) if (!voices.has(c.voice)) c.voice = "Aoede";
  let veo = 0;
  script.shots = script.shots.map((s, i) => {
    const kind = (["talk", "action", "still", "product"] as const).includes(s.kind) ? s.kind : "action";
    const cast = (s.cast ?? []).filter((n) => names.has(n));
    const shot: Shot = {
      ...s,
      id: `s${String(i + 1).padStart(2, "0")}`,
      kind: kind === "talk" && (!cast.length || sung) ? "action" : kind,
      cast,
      line: (s.line ?? "").trim(),
      seconds: Math.min(6, Math.max(1.5, Number(s.seconds) || 3)),
      veo: !sung && allowVeo && Boolean(s.veo) && kind !== "talk" && kind !== "still" && veo < 3,
      beat: (s.beat ?? "").trim() || `S${i + 1}`,
    };
    if (shot.veo) veo++;
    return shot;
  });
  script.hooks ??= [];
  script.cta ??= { title: "Try it today", button: "Shop now" };
  return script;
}

export function estimate(script: Script): VideoAd["estimate"] {
  const lines: { what: string; credits: number }[] = [];
  const sung = Boolean(script.song);
  if (sung) {
    // A song ad spends Flow Music credits only: one music-video section per beat, plus a few for the song.
    for (const sec of songSections(script)) {
      const words = sec.shots.reduce((n, s) => n + s.line.split(/\s+/).filter(Boolean).length, 0);
      const seconds = words / 1.6 + 1;
      lines.push({ what: `${sec.beat}: music-video section (~${Math.round(Math.max(10, seconds))} s)`, credits: sectionCredits(seconds) });
    }
    lines.push({ what: "The sung song", credits: 5 });
    lines.push({ what: "Cast and section pictures (Gemini, your plan)", credits: 0 });
    return { credits: 0, music: lines.reduce((n, l) => n + l.credits, 0), lines };
  }
  for (const s of script.shots) {
    if (!sung && s.kind === "talk") lines.push({ what: `${s.id} talking take (${takeSeconds(s.line || "...")} s, 720p)`, credits: OMNI_720[takeSeconds(s.line || "...")] });
    else if (!sung && s.line) lines.push({ what: `${s.id} voiceover take (${takeSeconds(s.line)} s, sound only)`, credits: OMNI_360[takeSeconds(s.line)] });
    if (s.kind === "action" || s.kind === "product") {
      lines.push(s.veo ? { what: `${s.id} motion, Veo 3.1 Lite`, credits: VEO_LITE } : { what: `${s.id} motion (${motionSeconds(s)} s)`, credits: OMNI_720[motionSeconds(s)] });
    }
  }
  lines.push({ what: sung ? "Cast portraits, keyframes, the sung song (Flow Music)" : "Cast portraits, keyframes, music", credits: 0 });
  return { credits: lines.reduce((n, l) => n + l.credits, 0), lines };
}

async function writeScript(ad: VideoAd, previous?: Script): Promise<void> {
  ad.status = "planning";
  ad.progress = `${writerName().split(" ")[0]} is ${previous ? "rewriting" : "writing"} the script…`;
  ad.error = undefined;
  save();
  try {
    const script = tidy(await askJson<Script>(scriptPrompt(ad, previous), { timeoutMs: 420_000 }), ad.settings);
    if (!script.shots?.length) throw new Error("The script came back with no shots.");
    ad.script = script;
    ad.estimate = estimate(script);
    ad.status = "review";
    ad.progress = undefined;
  } catch (err) {
    ad.status = previous ? "review" : "failed";
    ad.error = err instanceof Error ? err.message : String(err);
    ad.progress = undefined;
  }
  save();
}

export function planVideo(input: { brief: string; productId?: string; settings: VideoSettings }): VideoAd {
  const ad: VideoAd = { id: newId(), brief: input.brief, productId: input.productId, settings: input.settings, status: "planning", made: {}, createdAt: Date.now() };
  load().videos.unshift(ad);
  save();
  void writeScript(ad);
  return ad;
}

export function reviseVideo(id: string, feedback: string): VideoAd {
  const ad = find(id);
  if (ad.status !== "review" && ad.status !== "failed") throw new Error("Only a script waiting for review can be rewritten.");
  ad.feedback = feedback;
  void writeScript(ad, ad.script);
  return ad;
}

// The user's own edits to lines, kinds and Veo picks, straight from the review screen.
export function editScript(id: string, script: Script): VideoAd {
  const ad = find(id);
  if (ad.status !== "review") throw new Error("The script can only be edited before production starts.");
  ad.script = tidy(script, ad.settings);
  ad.estimate = estimate(ad.script);
  save();
  return ad;
}

function find(id: string): VideoAd {
  const ad = load().videos.find((v) => v.id === id);
  if (!ad) throw new Error("That video no longer exists.");
  return ad;
}

/* ---------------- production ---------------- */

// The paid takes run right after casting, before the day's free images: on a heavy day Flow refuses video long after
// images still work, so clips go first (CLAUDE.md, 2026-10-26).
const STEPS: VideoStep[] = ["cast", "voice", "keyframes", "motion", "music", "edit", "captions"];
const running = new Set<string>();

// Runs scenes through Flow's queue. Anything refused on policy grounds is rewritten by Gemini and tried once more,
// so one touchy shot never stops a whole ad.
async function generate(ad: VideoAd, scenes: Record<string, unknown>[], label: string, retry = true): Promise<JobView[]> {
  const out = await call<{ jobs: JobView[] }>("generate", { project: project(ad), scenes });
  const jobs = await waitJobs(
    out.jobs.map((j) => j.id),
    (jobs, pacing) => {
      const done = jobs.filter((j) => j.status === "done").length;
      ad.progress = `${label}: ${done}/${jobs.length}${pacing ? ` · ${pacing}` : ""}`;
      save();
    },
  );
  ad.credits_spent = (ad.credits_spent ?? 0) + jobs.reduce((n, j) => n + (j.credits ?? 0), 0);
  save();
  const refused = jobs.map((j, i) => ({ j, i })).filter(({ j }) => j.status !== "done" && POLICY.test(j.error ?? ""));
  if (!retry || !refused.length) return jobs;
  ad.progress = `Flow refused ${refused.length} shot(s); ${writerName().split(" ")[0]} is rewriting them more tastefully`;
  save();
  const safer = await rewriteSafer(refused.map(({ i }) => String(scenes[i].prompt))).catch(() => null);
  if (!safer) return jobs;
  const again = await generate(ad, refused.map(({ i }, k) => ({ ...scenes[i], prompt: safer[k] })), `${label} (rewritten)`, false);
  refused.forEach(({ i }, k) => (jobs[i] = again[k]));
  return jobs;
}

const firstFile = (j: JobView | undefined, re: RegExp) => j?.files.find((f) => re.test(f));
const IMG = /\.(png|jpe?g|webp)$/i;
const VID = /\.(mp4|webm|mov)$/i;

async function stepCast(ad: VideoAd): Promise<void> {
  const script = ad.script!;
  const style = styleById(ad.settings.style);
  ad.made.portraits ??= {};
  ad.made.cast ??= {};
  const todo = script.cast.filter((c) => !ad.made.portraits![c.name]);
  if (todo.length) {
    // Portraits on Nano Banana Pro: weak references carried into every clip of an earlier ad (2026-10-29).
    const jobs = await generate(
      ad,
      todo.map((c) => ({
        type: "image",
        model: "Nano Banana Pro",
        aspect_ratio: "3:4",
        max_credits: 0,
        prompt: `${style.look} Character reference portrait of ${c.name}, ${c.look}. Waist-up, facing the camera, relaxed natural expression, plain softly lit background, the whole outfit visible.`,
      })),
      "Drawing the cast",
    );
    jobs.forEach((j, i) => {
      const file = firstFile(j, IMG);
      if (!file) throw new Error(`The portrait of ${todo[i].name} failed: ${j.error ?? "no picture"}`);
      const keep = join(adDir(ad), `cast-${todo[i].name.replace(/[^\w-]+/g, "_")}${file.slice(file.lastIndexOf("."))}`);
      copyFileSync(file, keep);
      ad.made.portraits![todo[i].name] = keep;
    });
    save();
  }
  // Flow characters give the talking takes their voice and lock the face. One at a time: Flow's character page is
  // driven directly, not through the queue.
  for (const c of script.cast) {
    if (ad.made.cast[c.name]) continue;
    ad.progress = `Casting ${c.name} in Flow`;
    save();
    const flowName = `${c.name} ${ad.id.slice(0, 4)}`.slice(0, 60);
    await call("character", { name: flowName, image: ad.made.portraits[c.name], voice: c.voice, personality: c.role });
    ad.made.cast[c.name] = flowName;
    save();
  }
}

async function stepKeyframes(ad: VideoAd): Promise<void> {
  const script = ad.script!;
  const style = styleById(ad.settings.style);
  const product = productById(ad.productId);
  ad.made.keyframes ??= {};
  const need = script.shots.filter((s) => s.kind !== "talk" && !ad.made.keyframes![s.id]);
  if (!need.length) return;
  const refs: { image: string; name: string }[] = script.cast.map((c) => ({ image: ad.made.portraits![c.name], name: c.name }));
  const photo = product?.photos.find((p) => existsSync(p));
  if (photo) refs.push({ image: photo, name: "the product" });
  const scenes = need.map(
    (s) =>
      `${s.visual} Setting: ${placeLook(script, s.place)}. ${castLook(script, s.cast)} Framing: ${s.camera}. ${s.kind === "product" && photo ? "The product looks exactly like the product reference: same shape, label and colours. " : ""}${style.look}`,
  );
  const sceneRefs = need.map((s) => [...s.cast, ...(photo && (s.kind === "product" || /product|tube|bottle|jar|pack/i.test(s.visual)) ? ["the product"] : [])]);
  ad.progress = `Drawing ${need.length} keyframes`;
  save();
  // One agent batch draws every keyframe at once, on-model with the cast portraits (free, about a minute).
  const out = await call<{ jobs: JobView[] }>("agent", { project: project(ad), scenes, aspect_ratio: "9:16", references: refs.slice(0, 10), scene_references: sceneRefs });
  let [job] = await waitJobs([out.jobs[0].id], (_, pacing) => {
    ad.progress = `Drawing ${need.length} keyframes${pacing ? ` · ${pacing}` : ""}`;
    save();
  });
  const base = Number(job.scene.match(/\d+/)?.[0] ?? 1);
  const take = (j: JobView) => {
    for (const f of j.files.filter((x) => IMG.test(x))) {
      const n = Number(f.match(/scene-(\d+)/)?.[1] ?? NaN) - base;
      if (need[n]) ad.made.keyframes![need[n].id] = f;
    }
  };
  take(job);
  if (job.failed_scenes?.length) {
    const again = await call<{ jobs: JobView[] }>("retry", { job_ids: [job.id] });
    [job] = await waitJobs(again.jobs.map((j) => j.id));
    take(job);
  }
  // Anything the agent still missed is drawn on its own with the composer.
  const missing = need.filter((s) => !ad.made.keyframes![s.id]);
  if (missing.length) {
    const jobs = await generate(
      ad,
      missing.map((s) => ({
        type: "image",
        aspect_ratio: "9:16",
        max_credits: 0,
        prompt: scenes[need.indexOf(s)],
        reference_images: [...s.cast.map((n) => ad.made.portraits![n]), ...(photo ? [photo] : [])].slice(0, 3),
      })),
      "Redrawing missed keyframes",
    );
    jobs.forEach((j, i) => {
      const f = firstFile(j, IMG);
      if (f) ad.made.keyframes![missing[i].id] = f;
    });
  }
  const still = need.filter((s) => !ad.made.keyframes![s.id]);
  if (still.length) throw new Error(`Flow could not draw keyframes for ${still.map((s) => s.id).join(", ")}. Press Retry.`);
  save();
}

async function stepVoice(ad: VideoAd): Promise<void> {
  const script = ad.script!;
  const style = styleById(ad.settings.style);
  const narrator = script.cast.find((c) => c.narrator) ?? script.cast[0];
  ad.made.takes ??= {};
  const need = script.shots.filter((s) => (s.kind === "talk" || s.line) && !ad.made.takes![s.id]);
  if (!need.length) return;
  const scenes = need.map((s) => {
    const speaker = s.kind === "talk" ? script.cast.find((c) => c.name === s.cast[0])! : narrator;
    const line = s.line || "…";
    const asset = `asset:${ad.made.cast![speaker.name]}`;
    if (s.kind === "talk") {
      const others = s.cast.slice(1).map((n) => `asset:${ad.made.cast![n]}`);
      return {
        type: "video",
        model: OMNI,
        resolution: "720p",
        duration: takeSeconds(line),
        aspect_ratio: "9:16",
        max_credits: 16,
        reference_images: [asset, ...others].slice(0, 3),
        prompt: `${s.visual} Setting: ${placeLook(script, s.place)}. Framing: ${s.camera}. ${speaker.name} says these exact words and nothing else, in one natural breath with no pauses: "${line}" Nobody else speaks. ${style.look}`,
      };
    }
    // Voiceover: a cheap 360p take of the narrator; only its sound is used.
    return {
      type: "video",
      model: OMNI,
      resolution: "360p",
      duration: takeSeconds(line),
      aspect_ratio: "9:16",
      max_credits: 8,
      reference_images: [asset],
      prompt: `Close-up of ${speaker.name} talking quietly to the camera in a calm, plain room. ${speaker.name} says these exact words and nothing else, in one natural breath with no pauses, with real feeling: "${line}" Nobody else speaks, no music.`,
    };
  });
  const jobs = await generate(ad, scenes, "Recording voices");
  jobs.forEach((j, i) => {
    const f = firstFile(j, VID);
    if (f) ad.made.takes![need[i].id] = f;
  });
  const failed = need.filter((s) => !ad.made.takes![s.id]);
  save();
  if (failed.length) throw new Error(`${failed.length} voice take(s) failed (${failed.map((s) => s.id).join(", ")}): ${jobs.find((j) => j.error)?.error ?? "Flow returned no clip"}. Press Retry.`);
}

async function stepMotion(ad: VideoAd): Promise<void> {
  const script = ad.script!;
  const style = styleById(ad.settings.style);
  ad.made.clips ??= {};
  const need = script.shots.filter((s) => (s.kind === "action" || s.kind === "product") && !ad.made.clips![s.id]);
  if (!need.length) return;
  const scenes = need.map((s) => ({
    type: "video",
    model: s.veo ? VEO : OMNI,
    ...(s.veo ? {} : { resolution: "720p", duration: motionSeconds(s) }),
    aspect_ratio: "9:16",
    max_credits: 12,
    first_frame: ad.made.keyframes![s.id],
    prompt: `${s.visual} Camera: ${s.camera}. Nobody speaks, no dialogue, no text on screen. Nobody else enters the frame. ${style.look}`,
  }));
  const jobs = await generate(ad, scenes, "Animating shots");
  jobs.forEach((j, i) => {
    const f = firstFile(j, VID);
    if (f) ad.made.clips![need[i].id] = f;
  });
  save();
  const failed = need.filter((s) => !ad.made.clips![s.id]);
  // A shot whose motion failed still has its keyframe, so the film can go on with a push-in there instead of stopping.
  if (failed.length) ad.progress = `${failed.length} shot(s) fell back to a still: ${failed.map((s) => s.id).join(", ")}`;
}

async function stepMusic(ad: VideoAd): Promise<void> {
  if (!ad.settings.music || (ad.made.music && existsSync(ad.made.music))) return;
  ad.progress = "Composing the music in Flow Music";
  save();
  try {
    const out = await call<{ file: string }>("music", { prompt: ad.script!.music, project: project(ad), name: "music", format: "wav" });
    ad.made.music = out.file;
  } catch (err) {
    // An ad without a bed is still an ad; the panel says why it is missing.
    ad.progress = `No music this time (${err instanceof Error ? err.message : err})`;
  }
  save();
}

interface Timed {
  shot: Shot;
  seconds: number;
  span?: { file: string; from: number; to: number; words: Word[] };
}

// Finds where the line really is inside its take: the takes run 4-10 s with room around the words.
async function lineSpan(file: string, line: string): Promise<{ from: number; to: number; words: Word[] }> {
  const t = await transcribe(file, "en").catch(() => null);
  const ws = t?.words ?? [];
  if (!ws.length) return { from: 0, to: Math.min(words(line) / 2.6 + 0.6, 10), words: [] };
  return { from: Math.max(0, ws[0].start - 0.08), to: ws[ws.length - 1].end + 0.15, words: ws };
}

async function stepEdit(ad: VideoAd): Promise<void> {
  const script = ad.script!;
  const dir = adDir(ad);
  ad.progress = "Timing every line";
  save();
  const timed: Timed[] = [];
  for (const shot of script.shots) {
    const take = ad.made.takes?.[shot.id];
    if (take && (shot.kind === "talk" || shot.line)) {
      const span = await lineSpan(take, shot.line);
      timed.push({ shot, seconds: Math.max(1.2, span.to - span.from + 0.12), span: { file: take, ...span } });
    } else {
      timed.push({ shot, seconds: shot.seconds });
    }
  }
  const segments: Segment[] = timed.map(({ shot, seconds, span }) => {
    if (shot.kind === "talk" && span) return { clip: span.file, from: span.from, seconds, sound: true };
    const clip = ad.made.clips?.[shot.id];
    if (clip) return { clip, from: 0.25, seconds };
    return { image: ad.made.keyframes![shot.id], seconds };
  });
  const product = productById(ad.productId);
  const card = await endCard({ photo: product?.photos.find((p) => existsSync(p)), title: script.cta.title, button: script.cta.button, out: join(dir, "endcard.png") });
  segments.push({ image: card, seconds: 2.6 });

  ad.progress = `Editing ${segments.length} shots`;
  save();
  const cut = await renderSegments(segments, join(dir, "cut.mp4"), join(dir, "work"));
  // Voiceover lines land on their own shot's first frame; on-camera lines are already in the cut.
  const lines: VoiceLine[] = [];
  const captionWords: Word[] = [];
  timed.forEach(({ shot, seconds, span }, i) => {
    if (!span) return;
    const at = cut.starts[i];
    if (shot.kind !== "talk") lines.push({ file: span.file, from: span.from, to: span.to, at: at + 0.05, max_seconds: seconds });
    for (const w of span.words) captionWords.push({ text: w.text, start: at + (w.start - span.from) + (shot.kind === "talk" ? 0 : 0.05), end: at + (w.end - span.from) + (shot.kind === "talk" ? 0 : 0.05) });
  });
  const voice = lines.length ? (await voiceTrack(lines, join(dir, "voice.wav"))).file : undefined;
  ad.progress = "Mixing voice and music";
  save();
  ad.made.raw = await finalMix({ video: cut.output, voice, music: ad.made.music, out: join(dir, `${ad.id}-clean.mp4`) });
  ad.clean = ad.made.raw;
  ad.duration = cut.duration;
  ad.words = captionWords.map((w) => ({ text: w.text, start: Number(w.start.toFixed(3)), end: Number(w.end.toFixed(3)) }));
  save();
}

async function stepCaptions(ad: VideoAd): Promise<void> {
  const dir = adDir(ad);
  const clean = ad.made.raw!;
  if (!ad.settings.captions) {
    ad.final = clean;
  } else {
    ad.progress = "Burning captions";
    save();
    const text = ad.script!.shots.map((s) => s.line).filter(Boolean).join("\n");
    const out = await burnCaptions(clean, { style: "bold", position: 66, size: "medium", language: "en", words: ad.words?.length ? ad.words : undefined, text }, join(dir, `${ad.id}.mp4`));
    ad.final = out.output;
  }
  ad.poster = await poster(ad.final, join(dir, "poster.jpg"));
  save();
}

const RUN: Partial<Record<VideoStep, (ad: VideoAd) => Promise<void>>> = {
  cast: stepCast,
  keyframes: stepKeyframes,
  voice: stepVoice,
  motion: stepMotion,
  music: stepMusic,
  edit: stepEdit,
  captions: stepCaptions,
};

// Runs (or resumes) production. Every step skips what it already made, so Retry never pays twice.
export function produceVideo(id: string): VideoAd {
  const ad = find(id);
  if (!ad.script) throw new Error("There is no script to produce yet.");
  if (running.has(id)) return ad;
  running.add(id);
  ad.status = "producing";
  ad.error = undefined;
  ad.scheduledAt = undefined;
  save();
  void (async () => {
    try {
      // A song ad is sung and filmed in Flow Music (songs.ts); every other ad is filmed shot by shot in Flow.
      const sung = Boolean(ad.script!.song);
      for (const step of sung ? SONG_STEPS : STEPS) {
        ad.step = step;
        save();
        // Finished parts are skipped; the edit and captions are rebuilt from the made parts every time.
        await (sung ? SONG_RUN : RUN)[step]!(ad);
      }
      ad.status = "done";
      ad.progress = undefined;
    } catch (err) {
      ad.status = "failed";
      ad.error = err instanceof Error ? err.message : String(err);
    } finally {
      running.delete(id);
      save();
    }
  })();
  return ad;
}

// Production can wait for a time of the user's choosing (after Flow's "unusual activity" flag only a new day helps).
// The time is kept with the ad, so it also fires when the Studio is started after it has passed.
export function scheduleVideo(id: string, at: number | null): VideoAd {
  const ad = find(id);
  if (!ad.script) throw new Error("There is no script to produce yet.");
  if (ad.status === "producing") throw new Error("This video is already being made.");
  ad.scheduledAt = at ?? undefined;
  save();
  return ad;
}

export function startDueVideos(): void {
  for (const ad of load().videos) {
    if (ad.scheduledAt && ad.scheduledAt <= Date.now() && ad.status !== "producing" && ad.status !== "done") {
      ad.scheduledAt = undefined;
      produceVideo(ad.id);
    }
  }
}

// After a restart, anything that was mid-production is shown as paused with a Resume button instead of "producing".
export function markInterrupted(): void {
  for (const ad of load().videos) {
    if (ad.status === "producing" || ad.status === "planning") {
      ad.status = ad.script ? "paused" : "failed";
      ad.error = ad.script ? "The Ad Studio was closed while this was being made. Press Resume to carry on where it stopped." : "The Ad Studio was closed while the script was being written. Try again.";
    }
  }
  for (const run of load().runs) {
    if (run.status === "planning" || run.status === "generating") {
      run.status = run.creatives.some((c) => c.status === "done") ? "done" : "failed";
      for (const c of run.creatives) if (c.status === "queued" || c.status === "making") Object.assign(c, { status: "failed", error: "Interrupted: the Ad Studio was closed." });
    }
  }
  save();
}
