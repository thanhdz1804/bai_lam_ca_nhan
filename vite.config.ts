import http from "http";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",
  server: {
    host: "localhost",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:18421",
        changeOrigin: true,
        agent: new http.Agent({ keepAlive: true }),
      },
    },
  },
  preview: {
    host: "localhost",
    port: 5174,
    proxy: {},
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
