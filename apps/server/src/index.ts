import { serve } from "@hono/node-server";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fabricFromEnv, searchFromEnv } from "@rabbit-hole/agents";
import { openStore } from "@rabbit-hole/evidence";
import { createApp, runDueFrontiers } from "./app.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env["RABBIT_DATA_DIR"] ?? path.join(here, "../../../data"));
mkdirSync(dataDir, { recursive: true });

const store = openStore({
  dbPath: path.join(dataDir, "ledger.sqlite"),
  blobDir: path.join(dataDir, "blobs"),
});

const port = Number(process.env["PORT"] ?? 8787);
const { router: model, notes: modelNotes } = await fabricFromEnv();
const webSearch = searchFromEnv();
const toolOptions = { allowPrivateFetch: process.env["RABBIT_FETCH_ALLOW_PRIVATE"] === "1", search: webSearch.search };
// Golden-set runs get a throwaway ledger each; nothing they do touches the real data directory.
const openScratchStore = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rabbit-golden-"));
  return openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
};
const app = createApp(store, { model, modelNotes, toolOptions, searchDetail: webSearch.detail, openScratchStore });

serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, (info) => {
  const lanes = model ? [...new Set(model.lanes.map((lane) => `${lane.tier}=${lane.model.id}`))].join(" ") : "none";
  console.log(`RABBIT//HOLE ledger http://${info.address}:${info.port} lanes: ${lanes}`);
  for (const note of modelNotes) console.warn(`Model lane warning: ${note}`);
  console.log(webSearch.detail);
});

// The Frontier tick. Set RABBIT_FRONTIER_TICK_MS=0 to disable scheduled autonomy.
const tickMs = Number(process.env["RABBIT_FRONTIER_TICK_MS"] ?? 60_000);
if (tickMs > 0) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const ran = await runDueFrontiers(store, model, toolOptions);
      if (ran.length > 0) console.log(`Frontier ran for ${ran.length} investigation${ran.length === 1 ? "" : "s"}.`);
    } catch (error) {
      console.error("Frontier tick failed:", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  setInterval(() => void tick(), tickMs).unref();
}
