import { defineConfig } from "@playwright/test";
import process from "node:process";

const baseURL = process.env.KARAOKE_BASE_URL ?? "http://127.0.0.1:8850/karaoke-maker/";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  workers: 1,
  timeout: 45000,
  use: { baseURL, channel: "msedge", headless: true },
  webServer: process.env.KARAOKE_BASE_URL ? undefined : {
    command: "npm run dev",
    url: baseURL,
    reuseExistingServer: true,
    timeout: 30000
  }
});
