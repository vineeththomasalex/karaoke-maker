import { chromium } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";

const browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--disable-gpu"] });
try {
  const page = await browser.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  await page.goto("http://127.0.0.1:8850/karaoke-maker/probe.html");
  await page.waitForFunction(() => typeof window.runModelProbe === "function");
  const result = await page.evaluate(() => window.runModelProbe());
  await mkdir("probe-results", { recursive: true });
  await writeFile("probe-results/model-probe.json", JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
