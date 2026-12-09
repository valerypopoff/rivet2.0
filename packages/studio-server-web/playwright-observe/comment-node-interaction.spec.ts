import { expect, test, type Locator } from '@playwright/test';
import { CommentNodeImpl } from '@valerypopoff/rivet2-core';
import { authenticateIfNeeded, mockHostedEditorBootstrap, waitForDashboardReady } from './helpers/hostedEditorObserve';
import { seedHostedEditorProject } from './helpers/hostedEditorStorage';

test('Comment bodies pass clicks to the canvas while headers and resize handles remain interactive', async ({
  page,
}) => {
  const comment = CommentNodeImpl.create();
  comment.visualData = { ...comment.visualData, x: 120, y: 120, width: 520 };
  comment.data.height = 360;
  comment.data.text = '**Comment text** with a [link](https://example.com)';
  await seedHostedEditorProject(page, {
    graph: { nodes: [comment] },
    graphId: 'comment-interaction-graph',
    loaded: true,
    projectId: 'comment-interaction-project',
    projectPath: '/workflows/Comment Interaction.rivet-project',
    title: 'Comment Interaction',
  });
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ status: 404, json: { error: 'Isolated Comment interaction fixture' } }),
  );
  await mockHostedEditorBootstrap(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);

  const editor = page.frameLocator('iframe.dashboard-editor-frame');
  const card = editor.locator(`.node[data-nodeid="${comment.id}"]`);
  const header = card.locator('.node-title');
  const body = card.locator('.node-body');
  const palette = editor.getByPlaceholder('Type in node name...');
  const editAction = editor.locator('.context-menu-label-text', { hasText: /^Edit$/ });
  await expect(card).toBeVisible();

  await test.step('Right-clicking markdown and empty body space opens the canvas palette', async () => {
    // Real mouse coordinates exercise hit testing; dispatchEvent would bypass pointer-events.
    for (const target of [body.locator('strong'), body.locator('a'), body]) {
      const box = (await target.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
      await expect(palette).toBeVisible();
      await expect(editAction).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(palette).toBeHidden();
    }
    await expect(card).not.toHaveClass(/selected/);
  });

  await test.step('The header still opens the Comment menu and selects the node', async () => {
    await header.click({ button: 'right', position: { x: 30, y: 15 } });
    await expect(editAction).toBeVisible();
    await expect(palette).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(editAction).toBeHidden();
    // Move with Shift held so the header switches from dragging to selection before the click.
    await page.keyboard.down('Shift');
    await header.hover();
    await header.click();
    await page.keyboard.up('Shift');
    await expect(card).toHaveClass(/selected/);

    const box = (await body.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(card).not.toHaveClass(/selected/);
  });

  const drag = async (target: Locator, dx: number, dy: number) => {
    const box = (await target.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
  };
  const position = () => card.evaluate((element: HTMLElement) => element.style.transform);

  await test.step('Dragging the body pans the canvas without moving the node in the graph', async () => {
    const before = (await card.boundingBox())!;
    const graphPosition = await position();
    await drag(body, 40, 30);
    await expect.poll(async () => (await card.boundingBox())!.x).toBeCloseTo(before.x + 40, 0);
    expect(await position()).toEqual(graphPosition);
  });

  await test.step('The header can still move the node and the corner can still resize it', async () => {
    const before = await position();
    await drag(header, 60, 40);
    await expect.poll(position).not.toEqual(before);
    const size = (await card.boundingBox())!;
    await drag(card.locator('.resize-handle-bottom-right'), 50, 30);
    await expect.poll(async () => (await card.boundingBox())!.width).toBeCloseTo(size.width + 50, 0);
    await expect.poll(async () => (await card.boundingBox())!.height).toBeCloseTo(size.height + 30, 0);
  });
});
