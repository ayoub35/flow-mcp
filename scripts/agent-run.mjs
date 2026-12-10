// Run flow_agent_images on the freshly built dist (own port, so a running owner's old code is not used):
// FLOW_MCP_PORT=8799 node scripts/agent-run.mjs '<args json>'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const args = JSON.parse(process.argv[2]);
const client = new Client({ name: "agent-run", version: "0" });
await client.connect(new StdioClientTransport({ command: "node", args: ["dist/index.js"], env: process.env }));
const call = async (name, a = {}) => JSON.parse((await client.callTool({ name, arguments: a }, undefined, { timeout: 960_000 })).content[0].text);
const gen = await call("flow_agent_images", args);
console.log("QUEUED", JSON.stringify(gen).slice(0, 300));
let done;
do {
  done = await call("flow_wait", { timeout_seconds: 60 });
  console.log(new Date().toISOString().slice(11, 19), done.jobs.map((j) => `${j.id}:${j.status}${j.progress ? ` ${j.progress}` : ""}`).join("  "));
} while (!done.finished);
console.log("RESULT", JSON.stringify(done.jobs.slice(-1), null, 1));
await client.close();
process.exit(0);
