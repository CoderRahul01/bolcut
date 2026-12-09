import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const [filename] = process.argv.slice(2);
if (!filename) throw new Error("Pass the filename of a transcribed library video with at least one proposed cut.");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
try {
  const page = await browser.newPage();
  const writes = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/(edits|export)$/.test(new URL(request.url()).pathname)) {
      writes.push(request.url());
    }
  });
  await page.goto(process.env.BOLCUT_URL ?? "http://localhost:3000");
  const planResponse = page.waitForResponse((response) => response.url().endsWith("/plan") && response.ok());
  await page.getByRole("button", { name: `Open ${filename} in the editor`, exact: true }).click();
  const plan = await (await planResponse).json();
  assert.equal(plan.provider, "deterministic");
  await page.getByRole("button", { name: /Review \d+ suggested cuts?/ }).click();
  const boxes = page.getByRole("checkbox", { name: /Remove section/ });
  assert.equal(await boxes.count(), plan.proposedCuts.length);
  for (const [index, cut] of plan.proposedCuts.entries()) {
    assert.equal(await boxes.nth(index).isChecked(), cut.confidence === "high");
  }
  for (const width of [1440, 1024, 768, 390, 375]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Page overflow at ${width}px`);
    await page.getByRole("button", { name: "Preview cut", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("video").waitFor();
    await page.waitForFunction(() => document.querySelector("dialog video")?.readyState >= 2);
    assert.ok(await dialog.locator("video").evaluate((video) => video.duration > 0 && video.videoWidth > 0));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    console.log(`Passed cut preview at ${width}px`);
  }
  await page.getByRole("button", { name: "Discard plan" }).click();
  assert.deepEqual(writes, []);
} finally {
  await browser.close();
}
