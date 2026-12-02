import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiOrigin = `http://localhost:${process.env.API_PORT ?? "8787"}`;

const webPort = Number(process.env.E2E_WEB_PORT ?? process.env.WEB_PORT ?? "5173");

export default defineConfig({
  root: new URL(".", import.meta.url).pathname,
  base: "./",
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: webPort,
    strictPort: process.env.PLAYWRIGHT_TEST === "1",
    proxy: {
      "/api": { target: apiOrigin, changeOrigin: false },
      "/fhir": { target: apiOrigin, changeOrigin: false },
      "/terminology": { target: apiOrigin, changeOrigin: false },
    },
  },
  build: { outDir: "dist", sourcemap: false },
});
