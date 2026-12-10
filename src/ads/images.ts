import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { askJson, writerName } from "./brain.js";
import { composeAd, FLOW_RATIO } from "./compose.js";
import { call, waitJobs, type JobView } from "./engine.js";
import { STATIC_FORMATS, staticById } from "./library.js";
import { ADS_ROOT, load, newId, productById, save, type Concept, type Creative, type ImageRun, type Product } from "./store.js";

export function productBlock(p?: Product): string {
  if (!p) return "PRODUCT: none chosen. Write about the brief only and do not invent a brand name.";
  return [
    `PRODUCT: ${p.name}${p.url ? ` (${p.url})` : ""}`,
    `WHAT IT IS: ${p.description || "(not given)"}`,
    `FACTS AND CLAIMS THE ADS MAY USE (nothing outside this list): ${p.facts || "(none given: stay to plain, non-medical benefits)"}`,
    `AUDIENCE: ${p.audience || "(not given)"}`,
    `OFFER: ${p.offer || "(not given: no prices or discounts)"}`,
    `CUSTOMER WORDS (how buyers describe the problem, their rituals and worst moments; use as hook language, rewritten in the avatar's own voice, never presented as a quote or review): ${p.voc || "(none given: imagine specific, realistic rituals and moments)"}`,
  ].join("\n");
}

// The rules every static concept is held to (the user's own feedback, Oct 2026).
export const COPY_RULES = `COPY RULES (hard):
- Each ad is one chain: her real moment in her own words -> the real reason it keeps happening -> the product as the obvious answer. No line may contradict another line, the picture or the product.
- The hook is a SCENE, not a summary: a specific ritual, object, time or place she would recognise instantly ("I kept a folded paper towel under my bra every summer"), never a category word like "discomfort", "friction" or "skin issues".
- Specific beats vague. Short. Read every line aloud: it must sound like a person texting a friend, not an ad. No ad-speak ("game-changer", "say goodbye to", "revolutionary").
- Claims: only what the FACTS list says, in its strength. No intensifiers or promises it does not make ("instantly", "forever", "cure", "never again", "no more X") unless the FACTS say exactly that.
- Never invent studies, doctors, experts, reviews, numbers or awards.
- Meta policy: no "you/your" + personal attribute or condition ("your rash", "your weight"); use first person or statements. No before/after body shaming. No fake platform UI ("Sponsored", "Learn more", play buttons, close X).
- No invented product names; call the product by its name.
- Every ad in the set takes a DIFFERENT angle (a different moment, reason or desire), and the picture must show what the headline says.`;

function conceptPrompt(run: ImageRun, product: Product | undefined, formats: string[]): string {
  const list = STATIC_FORMATS.filter((f) => formats.includes(f.id))
    .map((f) => `- ${f.id} (${f.kind}${f.caption ? `, caption style ${f.caption}` : ""}): ${f.recipe}`)
    .join("\n");
  return `You are a senior direct-response creative strategist making Meta static image ads that convert cold traffic. Write ${run.count} ad concepts.
Before writing, decide ${run.count} clearly different avatars or moments (a different situation, age, trigger or desire each), then write one ad per moment.

${productBlock(product)}

BRIEF FROM THE USER: ${run.brief || "(none: pick the strongest angles yourself)"}

AD FORMATS TO USE (spread the ${run.count} ads across them; use each at most twice unless there are fewer formats than ads):
${list}

FORMAT KINDS:
- native: the image is a PHOTO WITH NO TEXT AT ALL. Our software typesets the caption lines on it afterwards, so "lines" holds 1-3 caption lines (the first is the hook, max ~9 words; the others max ~12 words) and "cta" a 2-4 word sticker (e.g. "Try it tonight"). image_prompt must describe the photo only and end with "No text, letters, logos or captions anywhere in the image."
- designed: the image model draws the whole layout including text. Put every word that must appear, in quotes, inside image_prompt, with the type style ("bold geometric sans like Inter", "iOS SF Pro"). Keep text short and big. Also list those exact words in "lines". Add: "No outlined text, no meme font, no extra words, no platform UI."

${COPY_RULES}

IMAGE SAFETY: Flow's image filter refuses bodies shown in intimate ways. Everyone stays fully clothed (no bare chest, no underwear-only, no close-ups of skin folds, rashes or intimate areas). Tell the moment through objects, gestures, faces and places (a paper towel on the bathroom counter, a hand pausing at a bra strap over a T-shirt, a wince in the car mirror).

IMAGE PROMPTS: write each image_prompt as a rich, concrete English description (80-160 words): subject, the avatar's age/look/clothes, place, action, the product placement ("the product exactly as in the reference photo: same shape, label and colours"), camera and lens feel, light, mood. Aspect ratio ${run.ratio}${run.ratio === "4:5" ? " (drawn 3:4; keep anything important away from the top and bottom 6%)" : ""}${run.ratio === "9:16" ? " (keep faces and product in the middle 60% of the height)" : ""}.

AD COPY (Meta fields, for each concept): headline (max 40 characters), primary_text (3-6 short lines, hook first, plain words, one line per idea, ends with a soft call to action), description (max 30 characters).

Return JSON: {"concepts":[{"format":"<format id>","angle":"<the angle in 5-8 words>","lines":["..."],"cta":"...","image_prompt":"...","headline":"...","primary_text":"...","description":"..."}]}`;
}

function pickFormats(run: ImageRun, product?: Product): string[] {
  const facts = (product?.facts ?? "").toLowerCase();
  const allowed = STATIC_FORMATS.filter((f) => {
    if (f.needs === "reviews") return /review|★|stars|"[^"]{20,}"/.test(facts);
    if (f.needs === "study") return /study|trial|journal|research/.test(facts);
    return true;
  }).map((f) => f.id);
  const chosen = run.formats.filter((id) => allowed.includes(id));
  return chosen.length ? chosen : allowed;
}

const modelFor = (run: ImageRun, kind: "native" | "designed") =>
  run.model !== "auto" ? run.model : kind === "native" ? "Nano Banana Pro" : "Nano Banana 2.1";

export function runDir(run: ImageRun): string {
  const dir = join(ADS_ROOT, "images", run.id);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export const POLICY = /policy|might violate|safety/i;

// Prompts Flow refused on policy grounds, rewritten by Gemini to show the same moment tastefully. Quoted words (on-image
// text, spoken lines) stay exactly as they were.
export async function rewriteSafer(prompts: string[]): Promise<string[]> {
  const out = await askJson<{ prompts: string[] }>(
    `Google Flow's filter refused these ad prompts ("This generation might violate our policies"). Rewrite each one so it passes while keeping the ad's idea, the place, the mood, the people and the product placement: everyone fully clothed, no focus on the chest, groin, skin folds, rashes or underwear, no nudity or medical close-ups of skin. Show the moment through objects, gestures, facial expressions and the setting instead. Keep the same length and keep every quoted text and every spoken line word for word.
PROMPTS:
${prompts.map((p, i) => `${i + 1}. ${p}`).join("\n")}

Return JSON: {"prompts":["<rewrite of 1>", "..."]}`,
  );
  return prompts.map((p, i) => out.prompts?.[i] || p);
}

async function saferPrompts(creatives: Creative[]): Promise<void> {
  const rewritten = await rewriteSafer(creatives.map((c) => c.concept.image_prompt));
  creatives.forEach((c, i) => (c.concept.image_prompt = rewritten[i]));
}

// Generates (or re-generates) the given creatives in Flow, then finishes each one: trims it to the ad's frame and, for
// native ads, typesets its caption. Anything refused on policy grounds is rewritten and tried once more.
async function render(run: ImageRun, creatives: Creative[], attempt = 0): Promise<void> {
  await renderOnce(run, creatives);
  const refused = creatives.filter((c) => c.status === "failed" && POLICY.test(c.error ?? ""));
  if (!refused.length || attempt > 0) return;
  run.note = `Flow refused ${refused.length}; ${writerName().split(" ")[0]} is rewriting ${refused.length > 1 ? "them" : "it"} more tastefully…`;
  for (const c of refused) c.status = "queued";
  save();
  await saferPrompts(refused).catch(() => {});
  await render(run, refused, attempt + 1);
}

async function renderOnce(run: ImageRun, creatives: Creative[]): Promise<void> {
  const product = productById(run.productId);
  const refs = (product?.photos ?? []).filter((p) => existsSync(p)).slice(0, 2);
  const out = await call<{ jobs: JobView[] }>("generate", {
    project: `AdStudio-images-${run.id}`,
    scenes: creatives.map((c) => {
      const f = staticById(c.concept.format);
      return {
        type: "image",
        prompt: c.concept.image_prompt,
        model: modelFor(run, f?.kind ?? "native"),
        aspect_ratio: FLOW_RATIO[run.ratio],
        reference_images: refs.length ? refs : undefined,
        max_credits: 0,
      };
    }),
  });
  out.jobs.forEach((j, i) => {
    creatives[i].job = j.id;
    creatives[i].status = "queued";
  });
  save();
  const dir = runDir(run);
  const finished = new Set<string>();
  const finish = async (c: Creative, j: JobView) => {
    if (finished.has(j.id)) return;
    finished.add(j.id);
    const still = j.files.find((f) => /\.(png|jpe?g|webp)$/i.test(f));
    if (j.status !== "done" || !still) {
      c.status = "failed";
      c.error = j.error ?? "Flow returned no picture.";
      return;
    }
    try {
      const f = staticById(c.concept.format);
      const photo = join(dir, `${c.id}-photo${still.slice(still.lastIndexOf("."))}`);
      copyFileSync(still, photo);
      c.photo = photo;
      c.file = await composeAd({
        photo,
        ratio: run.ratio,
        out: join(dir, `${c.id}.png`),
        style: f?.kind === "native" ? f.caption : undefined,
        lines: c.concept.lines,
        cta: c.concept.cta,
      });
      c.status = "done";
      c.error = undefined;
    } catch (err) {
      c.status = "failed";
      c.error = err instanceof Error ? err.message : String(err);
    }
  };
  await waitJobs(
    creatives.map((c) => c.job!),
    (jobs, pacing) => {
      run.note = pacing ?? undefined;
      for (const j of jobs) {
        const c = creatives.find((x) => x.job === j.id);
        if (!c) continue;
        if (j.status === "running") c.status = "making";
        if (j.status === "done" || j.status === "failed" || j.status === "cancelled") void finish(c, j).then(save);
      }
      save();
    },
  ).then(async (jobs) => {
    for (const j of jobs) {
      const c = creatives.find((x) => x.job === j.id);
      if (c) await finish(c, j);
    }
  });
}

export async function startRun(input: Pick<ImageRun, "brief" | "productId" | "ratio" | "count" | "formats" | "model">): Promise<ImageRun> {
  const run: ImageRun = { ...input, id: newId(), status: "planning", creatives: [], createdAt: Date.now() };
  load().runs.unshift(run);
  save();
  void (async () => {
    try {
      const product = productById(run.productId);
      run.note = `${writerName().split(" ")[0]} is writing the concepts…`;
      save();
      const { concepts } = await askJson<{ concepts: Concept[] }>(conceptPrompt(run, product, pickFormats(run, product)));
      if (!concepts?.length) throw new Error("The writer returned no concepts.");
      run.creatives = concepts.slice(0, run.count).map((concept) => ({
        id: newId(),
        status: "queued",
        concept: { ...concept, format: staticById(concept.format) ? concept.format : "ugc_moment", lines: concept.lines ?? [] },
      }));
      run.status = "generating";
      run.note = undefined;
      save();
      await render(run, run.creatives);
      run.status = run.creatives.some((c) => c.status === "done") ? "done" : "failed";
      if (run.status === "failed") run.error = run.creatives.find((c) => c.error)?.error ?? "No ad came out.";
    } catch (err) {
      run.status = "failed";
      run.error = err instanceof Error ? err.message : String(err);
    }
    run.note = undefined;
    save();
  })();
  return run;
}

// More of the same: new takes of one concept (same prompt, fresh draw) added to its run.
export async function moreLike(runId: string, creativeId: string, count = 2): Promise<ImageRun> {
  const run = load().runs.find((r) => r.id === runId);
  const base = run?.creatives.find((c) => c.id === creativeId);
  if (!run || !base) throw new Error("That ad no longer exists.");
  const fresh: Creative[] = Array.from({ length: count }, () => ({ id: newId(), status: "queued", concept: { ...base.concept } }));
  const at = run.creatives.indexOf(base) + 1;
  run.creatives.splice(at, 0, ...fresh);
  run.status = "generating";
  save();
  void render(run, fresh)
    .catch((err) => {
      for (const c of fresh) if (c.status !== "done") Object.assign(c, { status: "failed", error: String(err) });
    })
    .finally(() => {
      run.status = run.creatives.some((c) => c.status === "done") ? "done" : "failed";
      save();
    });
  return run;
}

// Re-typesets a native ad after its caption lines were edited in the panel. Free and instant: the photo is reused.
export async function retypeset(runId: string, creativeId: string, lines: string[], cta?: string): Promise<Creative> {
  const run = load().runs.find((r) => r.id === runId);
  const c = run?.creatives.find((x) => x.id === creativeId);
  if (!run || !c?.photo) throw new Error("That ad has no photo to set new words on.");
  const f = staticById(c.concept.format);
  if (f?.kind !== "native") throw new Error("Only photo ads with typeset captions can be re-worded; designed ads draw their own text.");
  c.concept.lines = lines;
  c.concept.cta = cta;
  c.file = await composeAd({ photo: c.photo, ratio: run.ratio, out: join(runDir(run), `${c.id}-${Date.now().toString(36)}.png`), style: f.caption, lines, cta });
  save();
  return c;
}

export async function retryFailed(runId: string): Promise<ImageRun> {
  const run = load().runs.find((r) => r.id === runId);
  if (!run) throw new Error("That run no longer exists.");
  const failed = run.creatives.filter((c) => c.status === "failed");
  if (!failed.length) throw new Error("Nothing failed in this run.");
  run.status = "generating";
  run.error = undefined;
  // Ones Flow refused on policy grounds would only be refused again: Gemini rewrites them first.
  const refused = failed.filter((c) => POLICY.test(c.error ?? ""));
  for (const c of failed) Object.assign(c, { status: "queued", error: undefined });
  save();
  void (refused.length ? saferPrompts(refused).catch(() => {}) : Promise.resolve())
    .then(() => render(run, failed, refused.length ? 1 : 0))
    .finally(() => {
      run.status = run.creatives.some((c) => c.status === "done") ? "done" : "failed";
      save();
    });
  return run;
}
