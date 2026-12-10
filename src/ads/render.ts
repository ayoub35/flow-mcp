import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { duration } from "./compose.js";

const run = promisify(execFile);
const FFMPEG = process.env.FLOW_MCP_FFMPEG ?? "ffmpeg";
export const W = 1080;
export const H = 1920;
const FPS = 24;

const ff = async (args: string[], what: string) => {
  try {
    await run(FFMPEG, ["-v", "error", "-y", ...args], { maxBuffer: 32 * 1024 * 1024 });
  } catch (err) {
    const e = err as { stderr?: string };
    throw new Error(`ffmpeg could not ${what}: ${(e.stderr ?? String(err)).slice(-500)}`);
  }
};

const ENCODE = ["-c:v", "libx264", "-crf", "18", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-r", String(FPS), "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"];
const FILL = `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},setsar=1,fps=${FPS}`;

export interface Segment {
  // A stretch of a clip (its own sound kept only when `sound`), or a still that slowly pushes in.
  clip?: string;
  image?: string;
  from?: number;
  // Where the usable part of the clip ends (a Flow Music video ends on its own "Made with" card).
  to?: number;
  seconds: number;
  sound?: boolean;
  // Picture that must stay in time with the song (singing): never slowed, it holds its last frame instead.
  hold?: boolean;
}

async function clipSegment(s: Segment, out: string): Promise<void> {
  const from = Math.max(0, s.from ?? 0);
  const left = Math.max(0.1, (s.to ?? (await duration(s.clip!))) - from);
  // A clip a little short for its line is slowed (up to 1.35x, which reads as deliberate), then holds its last frame.
  const slow = !s.sound && !s.hold && left < s.seconds ? Math.min(1.35, s.seconds / Math.max(0.5, left)) : 1;
  const hold = Math.max(0, s.seconds - left * slow + 0.1);
  const cut = s.to !== undefined ? `trim=duration=${left.toFixed(3)},setpts=PTS-STARTPTS,` : "";
  const vf = `${cut}${slow > 1.001 ? `setpts=${slow.toFixed(3)}*PTS,` : ""}${FILL}${hold > 0.05 ? `,tpad=stop_mode=clone:stop_duration=${hold.toFixed(2)}` : ""}`;
  const audio = s.sound ? ["-map", "0:a?", "-af", "aresample=48000,aformat=channel_layouts=stereo,apad"] : ["-map", "1:a"];
  await ff(
    ["-ss", from.toFixed(3), "-i", s.clip!, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-filter_complex", `[0:v]${vf}[v]`, "-map", "[v]", ...audio, "-t", s.seconds.toFixed(3), ...ENCODE, out],
    "cut a shot",
  );
}

async function stillSegment(s: Segment, out: string): Promise<void> {
  const frames = Math.ceil(s.seconds * FPS);
  // A slow push-in (about 6 % over four seconds) drawn from a picture 1.5x the frame, so it stays sharp and smooth.
  const zoom = `zoompan=z='min(1+0.0006*on,1.2)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${FPS}`;
  await ff(
    [
      "-loop", "1", "-framerate", String(FPS), "-t", s.seconds.toFixed(3), "-i", s.image!,
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
      "-filter_complex", `[0:v]scale=${W * 1.5}:${H * 1.5}:force_original_aspect_ratio=increase,crop=${W * 1.5}:${H * 1.5},${zoom},setsar=1,trim=end_frame=${frames}[v]`,
      "-map", "[v]", "-map", "1:a", "-t", s.seconds.toFixed(3), ...ENCODE, out,
    ],
    "animate a still",
  );
}

// Renders every shot to the same size, rate and sound format, then joins them without re-encoding.
export async function renderSegments(segments: Segment[], out: string, work: string): Promise<{ output: string; starts: number[]; duration: number }> {
  mkdirSync(work, { recursive: true });
  const parts: string[] = [];
  const starts: number[] = [];
  let t = 0;
  for (const [i, s] of segments.entries()) {
    const part = join(work, `seg-${String(i + 1).padStart(3, "0")}.mp4`);
    if (s.clip) await clipSegment(s, part);
    else await stillSegment(s, part);
    parts.push(part);
    starts.push(t);
    t += await duration(part);
  }
  const list = join(work, "segments.txt");
  writeFileSync(list, parts.map((p) => `file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n"));
  await ff(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", out], "join the shots");
  return { output: out, starts, duration: t };
}

// One frame of a clip, filled to the 9:16 frame (the hero frame under a song ad's offer).
export async function frameAt(video: string, at: number, out: string): Promise<string> {
  await ff(["-ss", Math.max(0, at).toFixed(3), "-i", video, "-frames:v", "1", "-vf", FILL, out], "grab a frame");
  return out;
}

// A song ad's sound is the song itself from `from` (just before the first sung word): the edit runs on the song's clock.
export async function songMix(o: { video: string; song: string; out: string; from?: number }): Promise<string> {
  const total = await duration(o.video);
  const fade = Math.max(0, total - 0.6).toFixed(2);
  await ff(
    [
      "-i", o.video, "-i", o.song,
      "-filter_complex", `[1:a]aresample=48000,aformat=channel_layouts=stereo,atrim=${(o.from ?? 0).toFixed(3)}:${((o.from ?? 0) + total).toFixed(3)},asetpts=PTS-STARTPTS,afade=t=out:st=${fade}:d=0.6,loudnorm=I=-14:TP=-1.0:LRA=11[a]`,
      "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", total.toFixed(3), "-movflags", "+faststart", o.out,
    ],
    "lay the song under the picture",
  );
  return o.out;
}

// The final sound: on-camera dialogue and the voiceover together, music ducked under them whenever anyone speaks,
// levelled to -14 LUFS (where Meta, TikTok and YouTube normalise to).
export async function finalMix(o: { video: string; voice?: string; music?: string; out: string }): Promise<string> {
  const total = await duration(o.video);
  const args = ["-i", o.video];
  const f: string[] = ["[0:a]aresample=48000,aformat=channel_layouts=stereo[talk]"];
  let speech = "[talk]";
  let n = 1;
  if (o.voice) {
    args.push("-i", o.voice);
    f.push(`[${n}:a]aresample=48000,aformat=channel_layouts=stereo,apad[vo]`, "[talk][vo]amix=inputs=2:normalize=0:duration=first[speech]");
    speech = "[speech]";
    n++;
  }
  if (o.music) {
    args.push("-stream_loop", "-1", "-i", o.music);
    f.push(
      `${speech}asplit=2[sp][key]`,
      `[${n}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=duration=${total.toFixed(2)},volume=0.32,afade=t=in:d=0.4,afade=t=out:st=${Math.max(0, total - 1.6).toFixed(2)}:d=1.6[mus]`,
      "[mus][key]sidechaincompress=threshold=0.015:ratio=10:attack=15:release=400:makeup=1[duck]",
      "[sp][duck]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-14:TP=-1.0:LRA=11[a]",
    );
  } else {
    f.push(`${speech}loudnorm=I=-14:TP=-1.0:LRA=11[a]`);
  }
  await ff([...args, "-filter_complex", f.join(";"), "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", total.toFixed(3), "-movflags", "+faststart", o.out], "mix the sound");
  return o.out;
}
