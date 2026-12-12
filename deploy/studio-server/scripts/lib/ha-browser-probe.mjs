import assert from 'node:assert/strict';
import { pollManagedStagingReadiness } from './staging-readiness-poll.mjs';

// Shared Playwright actions for the hosted editor and recording browser.
export async function ensureHaBrowserActionsVisible(page, { remaining } = {}) {
  if (!remaining)
    return pollManagedStagingReadiness(
      (budget) => ensureHaBrowserActionsVisible(page, { remaining: budget }).then(() => true),
      { timeoutMs: 90_000, intervalMs: 1, timeoutMessage: 'Browser action readiness deadline expired' },
    );
  await page.getByRole('button', { name: 'Run recordings', exact: true }).waitFor({ timeout: remaining() });
  remaining();
  const statistics = page.getByRole('button', { name: 'Run statistics', exact: true });
  const visible = await statistics.isVisible();
  remaining();
  if (!visible) {
    await page.getByRole('button', { name: 'Show all actions', exact: true }).click({ timeout: remaining() });
    remaining(); // The expansion action is never retried.
  }
  await statistics.waitFor({ timeout: remaining() });
  remaining();
}

/** Retained fixtures live in their owned root folder. Closed tree folders do
 * not render their project rows; use the normal UI expansion before opening. */
export async function revealHaFixtureFolder(page, folder, expect) {
  if (!folder) return;
  assert.ok(folder.relativePath && !folder.relativePath.includes('/'));
  const row = page.locator('.folder-row').filter({ has: page.getByText(folder.relativePath, { exact: true }) });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  if ((await row.getAttribute('aria-expanded')) === 'false') await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
}

/** The global first page is continuously displaced by the traffic proof. Use
 * the real workflow selector, including in a retained predecessor/oldest UI. */
export async function selectHaBrowserRecordingWorkflow(page, workflowName, expect) {
  const modal = page.getByTestId('run-recordings-modal');
  await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
  await page
    .locator('.run-recordings-select__option')
    .filter({
      has: page.getByText(workflowName, { exact: true }),
    })
    .click();
  await expect(modal.locator('.run-recordings-workflow-name')).toHaveText(workflowName);
}

/** Retained browsers may still have sidebar Save; current browsers put it in
 * the project's context menu. Open that menu only when actually saving, so it
 * cannot intercept the paused-run/continuity proof's editor interactions. */
export async function saveHaBrowserProject(page, projectName, expect) {
  const save = page.locator('.active-project-save-button');
  if (!(await save.isVisible())) {
    const row = page.locator('.project-row').filter({ hasText: projectName });
    await expect(row).toHaveCount(1);
    const box = await row.boundingBox();
    assert.ok(box, 'the retained project must be visible before opening its actions');
    await row.click({ button: 'right', position: { x: box.width - 2, y: box.height / 2 } });
    await expect(save).toBeVisible();
  }
  await save.click();
  const menu = page.locator('.workflow-project-context-menu-with-summary');
  if (await menu.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  }
}

/** One deliberate reload after the old run, durable recording and edit save
 * have been verified. Reopen through the normal UI, never a hidden Run API. */
export async function reloadSavedHaBrowserProject(page, projectName, expect, folder) {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await ensureHaBrowserActionsVisible(page);
  const refreshedBuild = await page.locator('meta[name="rivet-web-build"]').getAttribute('content', { timeout: 30000 });
  assert.match(refreshedBuild ?? '', /^[a-f0-9]{64}$/);
  const iframe = page.frameLocator('iframe');
  await iframe
    .locator(`meta[name="rivet-web-build"][content="${refreshedBuild}"]`)
    .waitFor({ state: 'attached', timeout: 30000 });
  await revealHaFixtureFolder(page, folder, expect);
  await page.locator('.project-row').filter({ hasText: projectName }).dblclick();
  return refreshedBuild;
}
