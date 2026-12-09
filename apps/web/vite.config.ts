import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiOrigin = `http://localhost:${process.env.API_PORT ?? "8787"}`;

const webPort = Number(process.env.E2E_WEB_PORT ?? process.env.WEB_PORT ?? "5173");

const proxy = {
  "/api": { target: apiOrigin, changeOrigin: false },
  "/fhir": { target: apiOrigin, changeOrigin: false },
  "/terminology": { target: apiOrigin, changeOrigin: false },
};

export default defineConfig({
  root: new URL(".", import.meta.url).pathname,
  // Absolute asset URLs for the web: with "./", a deep link or refresh on a nested route such as
  // /areas/patients requested /areas/assets/index-*.js, received index.html from the SPA fallback,
  // and rendered a blank page. The Capacitor shell loads from the file system and needs "./".
  base: process.env.CAPACITOR_BUILD === "1" ? "./" : "/",
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: webPort,
    strictPort: process.env.PLAYWRIGHT_TEST === "1",
    proxy,
  },
  // E2E serves the production build (what users get) through `vite preview` with the same API proxy.
  preview: { host: "127.0.0.1", port: webPort, strictPort: process.env.PLAYWRIGHT_TEST === "1", proxy },
  // Pages load lazily. Without scanning them up front, the first visit to a page whose imports were
  // not yet pre-bundled makes the dev server re-optimise and reload mid-navigation, leaving the
  // Suspense fallback ("Loading workspace…") on screen. Scan every page when the server starts.
  optimizeDeps: { entries: ["index.html", "src/pages/**/*.tsx", "src/components/**/*.tsx"] },
  build: { outDir: "dist", sourcemap: false },
});
