// Builds capcut/template.json from two projects saved by CapCut itself: a blank one (just "Create project") and a
// sample with one of everything the export uses (a zoomed clip, a picture, the transitions, a styled caption with its
// animation, library music and a sound effect). Run it again whenever CapCut changes its project format:
//   node scripts/capcut-template.mjs <blank project folder> <sample project folder>
// Machine specifics (the CapCut folder, device ids, the user's own media paths) are taken out.
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join, relative } from "node:path";

const [blank, sample] = process.argv.slice(2);
if (!blank || !sample) throw new Error("usage: node scripts/capcut-template.mjs <blank project> <sample project>");

const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const draft = read(join(sample, "draft_content.json"));
const capcutHome = draft.materials.transitions[0].path.replace(/\/Cache\/effect\/.*$/, "");
const scrub = (o) =>
  JSON.parse(
    JSON.stringify(o)
      .split(capcutHome).join("{CAPCUT}")
      .split(capcutHome.replace(/\//g, "\\\\")).join("{CAPCUT}"),
  );

const m = draft.materials;
const byId = new Map();
for (const [kind, list] of Object.entries(m)) if (Array.isArray(list)) for (const x of list) if (x?.id) byId.set(x.id, { kind, x });
const segments = (type) => draft.tracks.filter((t) => t.type === type).flatMap((t) => t.segments);
const extras = (seg, skip = []) =>
  Object.fromEntries(seg.extra_material_refs.map((r) => byId.get(r)).filter((e) => e && !skip.includes(e.kind)).map((e) => [e.kind, e.x]));

const video = segments("video").find((s) => byId.get(s.material_id).x.type === "video");
const photo = m.videos.find((v) => v.type === "photo");
const text = segments("text")[0];
const popIn = m.material_animations.find((a) => a.animations.length);
const audio = segments("audio");
const music = m.audios.find((a) => a.type === "music");
const sound = m.audios.find((a) => a.type === "sound");

const skeleton = structuredClone(draft);
skeleton.tracks = [];
for (const k of Object.keys(skeleton.materials)) if (Array.isArray(skeleton.materials[k])) skeleton.materials[k] = [];
skeleton.platform = { ...skeleton.platform, device_id: "", hard_disk_id: "", mac_address: "" };
skeleton.last_modified_platform = { ...skeleton.last_modified_platform, device_id: "", hard_disk_id: "", mac_address: "" };

// The blank project's files, with its ids turned into placeholders the writer fills in.
const meta = read(join(blank, "draft_meta_info.json"));
const project = read(join(blank, "Timelines", "project.json"));
const ids = { [project.main_timeline_id]: "{TIMELINE}", [project.id]: "{PROJECT}", [meta.draft_id]: "{DRAFT}" };
const files = {};
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else {
      let rel = relative(blank, full).replace(/\\/g, "/");
      if (/^(draft_content\.json|template-2\.tmp|\.locked)$/.test(rel) || rel.endsWith("/draft_content.json") || rel.endsWith("/template-2.tmp")) continue;
      let body = readFileSync(full, "utf8");
      for (const [id, token] of Object.entries(ids)) {
        rel = rel.split(id).join(token);
        body = body.split(id).join(token);
      }
      if (rel === "draft_meta_info.json") {
        const info = JSON.parse(body);
        Object.assign(info, { draft_fold_path: "{FOLDER}", draft_root_path: "{ROOT}", draft_name: "{NAME}", tm_draft_create: 0, tm_draft_modified: 0, tm_duration: 0 });
        body = JSON.stringify(info);
      }
      files[rel] = rel === "key_value.json" ? "{}" : body;
    }
  }
};
walk(blank);

// The sample's own media and words are not part of the template.
const blankMedia = (x) => ({ ...x, path: "", material_name: "", media_path: "" });
const blankText = (x) => {
  const content = JSON.parse(x.content);
  content.text = "Text";
  for (const s of content.styles) s.range = [0, 4];
  return { ...x, content: JSON.stringify(content), base_content: "", words: { start_time: [], end_time: [], text: [] } };
};

const template = scrub({
  made_with: `CapCut ${draft.platform.app_version} (${draft.platform.os})`,
  draft: skeleton,
  track: { ...draft.tracks[0], id: "", segments: [] },
  video: { material: blankMedia(byId.get(video.material_id).x), segment: video, extras: extras(video, ["transitions"]) },
  photo: { material: blankMedia(photo) },
  text: { material: blankText(m.texts[0]), segment: text, pop_in: popIn },
  audio: { music, sound, segment: audio[0], extras: extras(audio[0]) },
  transitions: Object.fromEntries(m.transitions.map((t) => [t.name, t])),
  files,
});
mkdirSync(new URL("../capcut/", import.meta.url), { recursive: true });
writeFileSync(new URL("../capcut/template.json", import.meta.url), JSON.stringify(template, null, 1));
console.log("capcut/template.json:", Object.keys(template.transitions).join(", "), "|", Object.keys(files).length, "seed files |", template.made_with);
