import { serve } from "@hono/node-server";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openStore } from "@rabbit-hole/evidence";
import { createApp } from "./app.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env["RABBIT_DATA_DIR"] ?? path.join(here, "../../../data"));
mkdirSync(dataDir, { recursive: true });

const store = openStore({
  dbPath: path.join(dataDir, "ledger.sqlite"),
  blobDir: path.join(dataDir, "blobs"),
});

const port = Number(process.env["PORT"] ?? 8787);
const app = createApp(store);

serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, (info) => {
  console.log(`RABBIT//HOLE ledger http://${info.address}:${info.port}`);
});
