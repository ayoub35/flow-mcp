#!/usr/bin/env node
// Ad Studio: one brief in, finished image and video ads out, made in Google Flow on the user's own subscription.
import { connect } from "./ads/engine.js";
import { ADS_PORT, startAdsServer } from "./ads/server.js";
import { markInterrupted, startDueVideos } from "./ads/videos.js";
import { openUrl } from "./platform.js";

const url = `http://127.0.0.1:${ADS_PORT}`;
const already = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) })
  .then((r) => r.json() as Promise<{ name?: string }>)
  .catch(() => null);
if (already?.name === "ad-studio") {
  console.log(`Ad Studio is already running at ${url}`);
  openUrl(url);
  process.exit(0);
}

const role = await connect();
markInterrupted();
const served = await startAdsServer();
if (!served) {
  console.error(`Port ${ADS_PORT} is used by another program. Set FLOW_ADS_PORT to a free port.`);
  process.exit(1);
}
console.log(`Ad Studio running at ${served} (Ctrl+C to stop)`);
// Scheduled productions start on time, or at once when the Studio is opened after their time has passed.
startDueVideos();
setInterval(startDueVideos, 30_000);
console.log(role === "owner" ? "It drives Flow itself (no Claude session holds the Flow queue)." : "It sends work to the Flow queue already running in Claude.");
if (!process.env.FLOW_ADS_NO_OPEN) openUrl(served);
