import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `npm run dev` proxies the API to a running `anchor dashboard` (default port 3100).
const api = process.env.ANCHOR_API ?? "http://127.0.0.1:3100";

export default defineConfig({
  // GitHub Pages serves the preview from /Anchor/; the server build stays at /.
  base: process.env.VITE_BASE ?? "/",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { outDir: "../dist/dashboard", emptyOutDir: true },
  server: { proxy: { "/api": api } },
});
