import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
  server: {
    deps: {
      inline: ["@rabbit-hole/agents", "@rabbit-hole/evidence", "@rabbit-hole/ingest"],
    },
  },
});
