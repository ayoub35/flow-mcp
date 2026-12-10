import { z } from "zod";
import { LocalCore, shapes, type Core } from "../core.js";
import { openProject } from "../flow.js";
import { RemoteCore } from "../remote.js";
import { startServer } from "../server.js";

// The Ad Studio never drives Flow itself. It hands every generation to flow-mcp's one paced queue: the copy running in
// Claude when there is one (over localhost), otherwise its own. Two queues on one Flow tab is how a shot once got made
// and charged twice, so there is only ever one owner.
let core: Core | null = null;
let role: "owner" | "client" = "client";

export async function connect(): Promise<"owner" | "client"> {
  const local = new LocalCore();
  const r = await startServer(local);
  if (r === "none") throw new Error("Port 8787 is used by another program. Set FLOW_MCP_PORT to a free port.");
  core = r === "owner" ? local : new RemoteCore();
  role = r;
  return r;
}

export const coreRole = () => role;

type Method = keyof Core;

const NEEDS_PROJECT = new Set<Method>(["generate", "agent", "character", "continue_shot", "edit"]);

// Flow only generates inside a project. Checked before every batch (the user's call, 2026-11-01: "even if flow isnt
// open on the browser it works"): the status read starts the Flow Chrome and opens a Flow tab when either is closed,
// and when no project is open the Studio opens its own ("Ad Studio", made the first time) so its work never lands in
// the user's other projects. A project the user already has open is left as it is.
async function ensureProject(): Promise<void> {
  const st = await (core!.status({ detailed: false }) as Promise<FlowStatus>);
  if (!st.flow.signedIn) throw new Error(st.flow.hint ?? "Not signed in to Flow. Sign in once in the Flow Chrome window.");
  if (!st.flow.inProject && !st.jobs.some((j) => j.status === "running" || j.status === "queued")) await openProject("Ad Studio");
}

// Validates through the same zod shapes as the MCP tools and the HTTP API, so defaults (max_credits, download,
// retries...) are filled in the same way whichever core answers.
export async function call<T = unknown>(method: Method, args: Record<string, unknown> = {}): Promise<T> {
  if (!core) await connect();
  if (NEEDS_PROJECT.has(method)) await ensureProject();
  const shape = (shapes as Record<string, z.ZodRawShape>)[method];
  const parsed = shape ? z.object(shape).parse(args) : args;
  const run = () => (core![method] as (a: unknown) => Promise<unknown>)(parsed) as Promise<T>;
  try {
    return await run();
  } catch (err) {
    // The Claude app that owned the queue was closed: take over and try once more.
    if (role === "client" && /fetch failed|ECONNREFUSED|socket hang up/i.test(String(err))) {
      await connect();
      return run();
    }
    throw err;
  }
}

export interface JobView {
  id: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  scene: string;
  prompt: string;
  credits?: number;
  progress?: string;
  files: string[];
  note?: string;
  error?: string;
  failed_scenes?: number[];
}

interface WaitOut {
  finished: boolean;
  pacing: string | null;
  jobs: JobView[];
}

// Waits for flow-mcp jobs, reporting each look so the panel can show what is happening (pacing, flags, progress).
export async function waitJobs(ids: string[], onLook?: (jobs: JobView[], pacing: string | null) => void): Promise<JobView[]> {
  for (;;) {
    const out = await call<WaitOut>("wait", { job_ids: ids, timeout_seconds: 10 });
    onLook?.(out.jobs, out.pacing);
    if (out.finished) {
      if (out.jobs.length < ids.length) throw new Error("Some Flow jobs disappeared from the queue (the Flow panel was restarted). Press Retry to carry on.");
      return out.jobs;
    }
  }
}

export interface FlowStatus {
  flow: { signedIn: boolean; inProject: boolean; hint?: string; credits_remaining?: number | string; plan?: string };
  pacing: string | null;
  jobs: JobView[];
}

let lastStatus: { at: number; value: FlowStatus | { error: string } } | null = null;

// Cheap status for the panel's header (no account panel opened), cached for a few seconds.
export async function flowStatus(): Promise<FlowStatus | { error: string }> {
  if (lastStatus && Date.now() - lastStatus.at < 8000) return lastStatus.value;
  const value = await call<FlowStatus>("status", { detailed: false }).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
  lastStatus = { at: Date.now(), value };
  return value;
}

export async function flowCredits(): Promise<FlowStatus | { error: string }> {
  const value = await call<FlowStatus>("status", { detailed: true }).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
  lastStatus = { at: Date.now(), value };
  return value;
}
