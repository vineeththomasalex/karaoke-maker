import { defineConfig } from "vite";

export default defineConfig({
  base: "/karaoke-maker/",
  server: { host: "127.0.0.1", port: 8850, strictPort: true },
  worker: { format: "es" },
  build: { target: "es2022", sourcemap: false }
});
