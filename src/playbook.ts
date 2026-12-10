// Guidance handed to the calling model through flow_status, so it plans scenes that Flow can actually run.
export const PLAYBOOK = {
  workflow: [
    "Call flow_status first. If it returns a hint, relay it to the user and stop.",
    "Plan the whole piece as scenes of one shot each, then send them in ONE flow_generate call so file numbering and chaining work.",
    "Tell the user the expected credit total before queueing anything that costs credits.",
    "Call flow_wait repeatedly until finished is true; scenes run one at a time, with 25-35 s between images and 25-70 s between videos.",
    "For 5 or more images use flow_agent_images: Flow's own agent renders the whole batch in parallel (about 3-4 min for 20). It rewords prompts, so on-image text such as ad headlines can drift: use flow_generate when the words must be exact. For two takes of one prompt set variants: 2 rather than repeating the scene.",
    "To put the spoken words on screen: FIRST call flow_transcribe on the film (with `language`), show the user the words, flag anything that looks misheard (names especially, and words run together), propose the fixes, and wait for the user to confirm or correct them. Only then call flow_captions once, passing the agreed words as `text` (style bold for short-form, clean for subtitles).",
    "For music under an ad, use flow_music (Google Flow Music): ask for an instrumental bed, the mood and how it builds, and about how long the ad runs; it downloads a WAV to mix under the voice.",
    "To edit an ad from clips, use flow_cut: trim every shot to its spoken part, split a clip around a dead pause and zoom the second half to hide the jump, flash into and out of a flashback, zoom into a product reveal, fade around a title card. Call it with output words first and get the caption words approved, then make output video (finished MP4), capcut (a project an editor finishes in CapCut) or both. Move captions up (captions.moves) wherever a product is held in the lower half of the frame.",
    "If an image batch finishes with \"still failed: scene ...\" in its note, call flow_retry with its job id: only those images are made again, under their own scene numbers.",
    "No call blocks for more than about 45 s. A reply with still_working and a task_id means Flow is still busy with it: pass the task_id to flow_wait, and never repeat the call.",
  ],
  models: {
    "Omni 1.1 Flash": "7 credits at 4s, 12 at 8s (720p). Supports duration 4/6/8/10 and 360p/720p. Best default for drafts and frame-to-frame transitions.",
    "Veo 3.1 - Lite": "10 credits, fixed 8s.",
    "Veo 3.1 - Fast": "20 credits, fixed 8s.",
    "Veo 3.1 - Quality": "100 credits, fixed 8s. Needs max_credits raised explicitly.",
    "Nano Banana (newest, 2.1 today)": "Images, 0 credits; picked automatically for images. Use it to make keyframes and product stills before spending on video. Pro and 2 Lite are also 0 credits, when named.",
  },
  prompt_order: "subject and action -> shot size and camera move -> location -> visual style -> lighting -> sound/dialogue",
  prompt_rules: [
    "Write prompts in English, one continuous shot per scene, one camera move per scene.",
    "Name the camera behaviour explicitly (static locked-off, slow push-in, orbit, crane up, handheld).",
    "Repeat the full description of a recurring character or product in every scene; Flow has no memory between scenes.",
    "Put spoken lines in quotes and say who speaks; keep a line short enough for the clip length.",
    "For 9:16 social video set aspect_ratio on every scene.",
  ],
  continuity: [
    "chain_previous: true starts a scene on the last frame of the scene before it, giving one continuous take across clips.",
    "first_frame + last_frame makes Flow animate between two stills; generate both stills as free images first for controlled transitions.",
    "reference_images (max 3) keep a product or person consistent without fixing the first frame.",
  ],
};
