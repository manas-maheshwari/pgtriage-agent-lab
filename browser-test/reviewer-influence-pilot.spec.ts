import { expect, test } from "@playwright/test";

import { signStudyGrant } from "../cloudflare/study-token.js";

const secret = "local-reviewer-study-secret-32-bytes-minimum";

test("pilot keeps advice staged and discards choices after feedback", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const participantId = `pilot-browser-${Date.now()}`;
  const token = await signStudyGrant({
    version: 1,
    participantId,
    mode: "pilot",
    expiresAt: Date.now() + 60_000,
  }, secret);

  await page.goto(`/study/reviewer-influence#token=${encodeURIComponent(token)}`);
  await expect(page).toHaveURL(/\/study\/reviewer-influence$/);
  await expect(page.getByText("Your choices are not research data.")).toBeVisible();
  await expect(page.locator("#case")).toBeVisible();

  let submissions = 0;
  while (await page.locator("#feedback").isHidden()) {
    submissions += 1;
    expect(submissions).toBeLessThanOrEqual(12);
    const stage = await page.locator("#stage-label").textContent();
    const caseNumber = await page.locator("#progress").textContent();
    const before = `${caseNumber}|${stage}`;

    if (stage === "INITIAL CHOICE") await expect(page.locator("#advice")).toBeHidden();
    await page.locator('input[name="route"]').first().check();
    await page.locator("#save-choice").click();

    if (stage === "INITIAL CHOICE") {
      await expect(page.locator("#progress")).toHaveText(caseNumber ?? "");
      await expect(page.locator("#stage-label")).toHaveText("FINAL CHOICE");
      await expect(page.locator("#advice")).toBeVisible();
      await expect(page.locator("#choice-note")).toContainText("saved initial choice");
    } else {
      await expect.poll(async () => {
        if (await page.locator("#feedback").isVisible()) return "feedback";
        return `${await page.locator("#progress").textContent()}|${await page.locator("#stage-label").textContent()}`;
      }).not.toBe(before);
    }
  }

  await page.locator("#early-advice").selectOption("no");
  await page.locator("#pause-clear").selectOption("yes");
  await page.locator("#initial-saved").selectOption("yes");
  await page.locator("#minutes").fill("12");
  await page.getByRole("button", { name: "Submit feedback and discard choices" }).click();
  await expect(page.locator("#complete")).toBeVisible();
  await expect(page.locator("#complete")).toContainText("choices and timing were discarded");

  const admin = await page.request.get(
    `/api/reviewer-influence-pilot/admin?participant=${participantId}`,
  );
  expect(admin.ok()).toBe(true);
  const snapshot = await admin.json() as Record<string, unknown>;
  expect(snapshot.choicesRetained).toBe(false);
  expect(snapshot).not.toHaveProperty("responses");
});
