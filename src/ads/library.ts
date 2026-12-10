// The Ad Studio's presets. Each entry is a recipe the brain follows, not a template the user fills in.
//
// Static ads come in two kinds (the user's rules, Oct 2026):
// - "native": a full-bleed candid photo with the product in the scene, generated WITHOUT text, and short caption-style
//   lines typeset here in code, so every word is exact and the type is polished (no outlined meme text).
// - "designed": a layout the image model draws whole (infographic, notes screenshot, study page), text included, in a
//   named type style, on Nano Banana 2.1, which renders text best.

export type CaptionStyle = "tiktok" | "story" | "dtc" | "editorial";

export interface StaticFormat {
  id: string;
  name: string;
  kind: "native" | "designed";
  blurb: string;
  // What the picture is and how it is laid out; the brain turns this into the image prompt.
  recipe: string;
  caption?: CaptionStyle;
  // Only offered when the product facts back it (no invented reviews, studies or experts).
  needs?: "reviews" | "study" | "before_after";
}

export const STATIC_FORMATS: StaticFormat[] = [
  {
    id: "ugc_moment",
    name: "Her moment",
    kind: "native",
    caption: "tiktok",
    blurb: "Candid phone photo of the exact moment the problem hits, product in the scene",
    recipe:
      "Candid smartphone photo, as if taken by a friend or a self-timer: the avatar in the real place where the problem happens (bathroom mirror, car, kitchen, bedroom), natural light, slight grain, real skin and clutter, nothing staged. The product sits naturally in the scene (in her hand, on the counter). No text, logos or UI anywhere in the picture.",
  },
  {
    id: "mirror_selfie",
    name: "Mirror selfie",
    kind: "native",
    caption: "story",
    blurb: "Phone mirror selfie with an Instagram-story caption and a sticker CTA",
    recipe:
      "Authentic phone mirror selfie in a lived-in bathroom or bedroom, the phone partly covering the face, morning light, the product on the shelf or in the other hand. Real body, real skin texture, no retouching. No text in the picture.",
  },
  {
    id: "product_in_life",
    name: "Product in life",
    kind: "native",
    caption: "dtc",
    blurb: "Clean, bright lifestyle shot of the product where it is used, with a crisp DTC caption",
    recipe:
      "Bright, premium lifestyle photo: the product exactly as in the reference, placed where it is really used (bathroom counter, nightstand, gym bag), soft daylight, shallow depth of field, calm tidy colours that let the product stand out. Leave open space in the upper third for text. No text in the picture.",
  },
  {
    id: "problem_closeup",
    name: "Problem close-up",
    kind: "native",
    caption: "tiktok",
    blurb: "Tight, relatable close-up of the problem (tasteful), big question as the hook",
    recipe:
      "Tight, relatable close-up photo of the problem in daily life, tasteful and non-graphic (clothing, a gesture, a wince, a tell-tale object), phone-camera realism, natural light. The product can appear at the edge of the frame. No text in the picture.",
  },
  {
    id: "editorial_flatlay",
    name: "Stat flat-lay",
    kind: "native",
    caption: "editorial",
    blurb: "Overhead editorial flat-lay that turns one surprising number into a picture",
    recipe:
      "Overhead editorial still life on a textured surface (linen, oak, marble) that makes one surprising fact visible as a physical metaphor, plus the product placed exactly as in the reference. Magazine lighting, soft shadows, generous negative space at the top for a headline. No text in the picture.",
  },
  {
    id: "notes_app",
    name: "Notes screenshot",
    kind: "designed",
    blurb: "iPhone Notes screenshot: a short, honest list in her own words",
    recipe:
      "A clean iPhone Notes app screenshot in dark or light mode: a short bold title line, then 4-6 short list lines in plain everyday words, ending with the product as the step that worked. Real Notes typography (SF Pro), status bar at the top, no ad UI, no 'Sponsored', no buttons. Optionally a small photo of the product attached at the bottom of the note.",
  },
  {
    id: "text_thread",
    name: "Text thread",
    kind: "designed",
    blurb: "iMessage conversation between two friends about the problem and the fix",
    recipe:
      "An iPhone iMessage screenshot: 5-8 short bubbles between two friends (grey incoming, blue outgoing) that move from the problem to the product, casual words, maybe one photo bubble showing the product. Real iOS typography. No ad UI, no 'Sponsored'.",
  },
  {
    id: "mechanism_infographic",
    name: "How it works",
    kind: "designed",
    blurb: "Simple numbered infographic of the mechanism, product at the centre",
    recipe:
      "Premium medical-editorial infographic on an off-white background: a clean illustration of where the problem happens and 3-5 numbered steps showing what the product does, short labels in a bold geometric sans, the product rendered exactly as in the reference. Plenty of white space, one accent colour from the product packaging.",
  },
  {
    id: "us_vs_them",
    name: "Us vs them",
    kind: "designed",
    blurb: "Two-column comparison: the product vs what she already tried",
    recipe:
      "A crisp two-column comparison card: the product (photo exactly as in the reference) against the usual alternatives she already tried, 4-5 rows of short claims with green checks and grey crosses, bold sans headline on top. Only claims supported by the product facts.",
  },
  {
    id: "checklist",
    name: "Signs checklist",
    kind: "designed",
    blurb: "\"If this is you...\" checklist with ticks, product as the answer",
    recipe:
      "A clean checklist card: a headline like 'Signs you…', 4-6 relatable signs with hand-drawn style ticks, and the product (exactly as in the reference) at the bottom as the answer, warm neutral palette, bold sans type.",
  },
  {
    id: "study_page",
    name: "Study highlight",
    kind: "designed",
    needs: "study",
    blurb: "Printed study page with one highlighted line, product on the desk",
    recipe:
      "A photo of a printed page on a desk with one key sentence marked in yellow highlighter, reading glasses and the product (exactly as in the reference) beside it, soft window light. The highlighted sentence must be one the product facts actually support.",
  },
  {
    id: "review_card",
    name: "Real review",
    kind: "designed",
    needs: "reviews",
    blurb: "A real customer review as a clean card over a lifestyle photo",
    recipe:
      "A clean review card (five stars, the review text in quotes, first name and initial) floating over a soft lifestyle photo with the product. Use ONLY a review quoted in the product facts, word for word.",
  },
];

export const CAPTION_STYLES: Record<CaptionStyle, { name: string; blurb: string }> = {
  tiktok: { name: "TikTok boxes", blurb: "Black bold sans on white rounded boxes, one box per line" },
  story: { name: "IG story", blurb: "White rounded sans with a soft shadow, plus a sticker pill for the CTA" },
  dtc: { name: "Clean DTC", blurb: "Bold geometric sans on a soft gradient, white card for the body line" },
  editorial: { name: "Editorial", blurb: "Navy serif headline on a cream band, small sans subline" },
};

export interface VideoStyle {
  id: string;
  name: string;
  blurb: string;
  // Appended to every keyframe and clip prompt so the whole ad keeps one look.
  look: string;
}

export const VIDEO_STYLES: VideoStyle[] = [
  {
    id: "realism",
    name: "Realism",
    blurb: "Looks like real phone footage of real people",
    look: "Photorealistic smartphone footage, natural available light, real skin texture and imperfect homes, handheld feel, 9:16 vertical, no film grain filters, no text on screen.",
  },
  {
    id: "cinematic",
    name: "Cinematic",
    blurb: "Film-like drama: shallow depth of field, moody light",
    look: "Photorealistic cinematic look, 35mm film feel, shallow depth of field, motivated moody lighting, rich colour grade, 9:16 vertical, no text on screen.",
  },
  {
    id: "documentary",
    name: "Documentary",
    blurb: "Observational, honest, slightly desaturated",
    look: "Photorealistic documentary style, observational handheld camera, natural light, slightly desaturated honest colours, 9:16 vertical, no text on screen.",
  },
  {
    id: "pixar",
    name: "3D animated",
    blurb: "Feature-film 3D animation, warm and expressive",
    look: "High-end 3D animated feature film style, expressive stylised characters with big eyes, soft global illumination, warm saturated colours, detailed sets, 9:16 vertical, no text on screen. Every shot keeps this exact 3D animated look; never photoreal.",
  },
  {
    id: "claymation",
    name: "Claymation",
    blurb: "Handmade stop-motion clay, fingerprints and all",
    look: "Stop-motion claymation style, handmade plasticine characters and sets with visible fingerprints, miniature practical lighting, 9:16 vertical, no text on screen. Every shot keeps this exact clay look.",
  },
  {
    id: "cartoon",
    name: "2D cartoon",
    blurb: "Clean modern 2D animation",
    look: "Clean modern 2D cartoon animation, bold outlines, flat colours with soft shading, expressive faces, 9:16 vertical, no text on screen. Every shot keeps this exact 2D look.",
  },
];

export interface VideoFormat {
  id: string;
  name: string;
  blurb: string;
  // The beat structure the script follows.
  structure: string;
}

export const VIDEO_FORMATS: VideoFormat[] = [
  {
    id: "problem_solution",
    name: "Problem → Solution",
    blurb: "Her moment, the real reason, the fix, proof, offer",
    structure:
      "1 Hook (0-3 s): her most humiliating or relatable moment, said in her words. 2 The struggle: what she tried and why it failed. 3 The real reason (the mechanism, said simply, as an 'aha'). 4 The product as the obvious answer, how it is used. 5 Proof as small concrete milestones (day 1, day 3, week 2). 6 Payoff: the moment she gets her life back. 7 Offer and call to action.",
  },
  {
    id: "conflict_story",
    name: "Conflict story",
    blurb: "Starts in the middle of drama, then flashes back",
    structure:
      "1 Conflict hook: open in the middle of an emotional clash (a family member's remark, a partner noticing), stakes first, product unnamed. 2 Flashback: the secret identity she lived in for years and her private rituals. 3 A high-stakes event she cannot hide from. 4 A trusted peer explains the real reason. 5 Day-by-day milestones. 6 Public vindication at the event. 7 Offer and guarantee.",
  },
  {
    id: "testimonial",
    name: "UGC testimonial",
    blurb: "One person talking to camera, cut with what she describes",
    structure:
      "Mostly one person talking straight to camera like a TikTok review, cut with short inserts of what she describes. 1 Pattern-break hook line. 2 Her before, specific. 3 What she tried. 4 Finding the product and why it is different. 5 Her results with specifics. 6 Who it is for, and the call to action.",
  },
  {
    id: "expert",
    name: "Expert explains",
    blurb: "A nurse/pharmacist/coach explains the mechanism",
    structure:
      "A relatable expert (a nurse, pharmacist or coach, never a named real doctor) talks to camera. 1 Myth-busting hook. 2 Why the usual fixes fail. 3 The mechanism in one picture. 4 What to look for, and the product as the example. 5 How to use it. 6 Call to action.",
  },
  {
    id: "before_after",
    name: "Day 1 → Day 30",
    blurb: "A diary of small, believable milestones",
    structure:
      "A video diary. 1 Day 1 hook: the low point. 2 Why she is trying this. 3 Day 3, day 7, day 14, day 30 milestones, each a concrete sensory change shown on screen. 4 The life moment it unlocked. 5 Call to action.",
  },
  {
    id: "song",
    name: "Song ad",
    blurb: "The copy is a parody song sung by a trio, cut on the song's own clock",
    structure:
      "A parody song whose lyrics ARE the ad: 1 Hook: her embarrassing question, from the first beat. 2 Verse: one timed, funny ritual. 3 Pre-chorus: the real reason, with call-and-response. 4 Chorus: the product name echoed, the benefit, a punchline, the sung call to action. Every section is sung once and shows one story moment.",
  },
  {
    id: "skit",
    name: "Two-person skit",
    blurb: "Funny, fast scene between two characters",
    structure:
      "A fast, funny scene between two characters with dense back-and-forth dialogue: one has the problem, the other has the product. Setup, escalation, a reveal of the product, a punchline, and a last line with the call to action.",
  },
];

export const styleById = (id?: string) => VIDEO_STYLES.find((s) => s.id === id) ?? VIDEO_STYLES[0];
export const formatById = (id?: string) => VIDEO_FORMATS.find((f) => f.id === id) ?? VIDEO_FORMATS[0];
export const staticById = (id: string) => STATIC_FORMATS.find((f) => f.id === id);

// Flow's stock voices for characters (same set as AI Studio's).
export const FLOW_VOICES = [
  { name: "Aoede", gender: "female", tone: "breezy" },
  { name: "Autonoe", gender: "female", tone: "bright" },
  { name: "Callirrhoe", gender: "female", tone: "easy-going" },
  { name: "Despina", gender: "female", tone: "smooth" },
  { name: "Erinome", gender: "female", tone: "clear" },
  { name: "Gacrux", gender: "female", tone: "mature" },
  { name: "Achernar", gender: "female", tone: "soft" },
  { name: "Charon", gender: "male", tone: "informative" },
  { name: "Achird", gender: "male", tone: "friendly" },
  { name: "Algenib", gender: "male", tone: "gravelly" },
  { name: "Algieba", gender: "male", tone: "easy-going" },
  { name: "Alnilam", gender: "male", tone: "firm" },
  { name: "Enceladus", gender: "male", tone: "breathy" },
  { name: "Fenrir", gender: "male", tone: "excitable" },
];
