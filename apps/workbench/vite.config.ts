import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // The object form, not the string shorthand: the shorthand sets changeOrigin, which rewrites
      // Host to the target. The ledger refuses a request whose Origin is not the Host it was
      // addressed to, so the page's own Host has to reach it unchanged.
      "/api": { target: "http://127.0.0.1:8787", changeOrigin: false },
    },
  },
});
