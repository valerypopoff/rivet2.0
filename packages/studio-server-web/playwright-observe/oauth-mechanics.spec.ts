import { expect, test, type Page } from '@playwright/test';
import { startOAuthHttpFixture, type OAuthStatus } from '../../studio-server-api/src/tests/helpers/oauth-http-fixture';

// Headless Chromium hides scrollbars by default, including custom-width ones.
test.use({
  launchOptions: async ({ launchOptions }, use) => {
    await use({ ...launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] });
  },
});

let fixture: Awaited<ReturnType<typeof startOAuthHttpFixture>>;
test.beforeAll(async () => {
  fixture = await startOAuthHttpFixture();
});
test.beforeEach(async () => {
  await fixture.command('reset');
});
test.afterAll(async () => {
  await fixture?.close();
});

async function signIn(page: Page, link: 'Sign in UI' | 'Sign in', email: string) {
  await page.getByRole('link', { name: link, exact: true }).click();
  await completeProvider(page, email);
}

test('Sign out keeps equal insets as the app scrollbar appears and disappears', async ({ page }) => {
  await page.goto(fixture.baseUrl + '/fixture/app');
  await signIn(page, 'Sign in', 'visitor@example.test');
  const link = page.getByRole('link', { name: 'Sign out', exact: true });
  await page.addStyleTag({
    content: `
      #app::-webkit-scrollbar { width: 18px; }
      @media (min-width: 818px) { #app h1 { height: 200vh; } }
    `,
  });
  // At 818px, the scrollbar takes up the entire increase in viewport width.
  for (const width of [800, 818, 850, 800]) {
    await page.setViewportSize({ width, height: 500 });
    await page.locator('#app').evaluate((root) => (root.scrollTop = root.scrollHeight));
    await expect
      .poll(() =>
        link.evaluate((el) => {
          const root = document.getElementById('app')!;
          const { top, right } = el.getBoundingClientRect();
          return [top, root.clientWidth - right, root.offsetWidth - root.clientWidth];
        }),
      )
      .toEqual([12, 12, width >= 818 ? 18 : 0]);
  }
});

test('UI and visitor sign-ins enforce separate email lists and sign out independently', async ({ page, context }) => {
  const app = fixture.baseUrl + '/fixture/app';
  const ui = fixture.baseUrl + '/fixture/ui';
  const status = async (): Promise<OAuthStatus> => (await page.request.get(fixture.baseUrl + '/fixture/status')).json();
  await page.goto(app);
  await signIn(page, 'Sign in', 'admin@example.test');
  const denied = page.getByRole('heading', { name: 'Web app access denied' });
  await expect(denied).toBeVisible();

  await page.goto(ui);
  await signIn(page, 'Sign in UI', 'denied@example.test');
  await expect(page).toHaveURL(/auth_error=oauth_forbidden$/);
  await expect(page.getByRole('heading', { name: 'UI denied' })).toBeVisible();
  await signIn(page, 'Sign in UI', 'admin@example.test');
  await expect(page.getByRole('heading', { name: 'UI protected' })).toBeVisible();
  expect(await status()).toMatchObject({ uiAllowed: true, visitorEmail: 'admin@example.test', visitorAllowed: false });

  await page.goto(app);
  await expect(denied).toBeVisible();
  await page.getByRole('link', { name: 'Sign out and choose another account' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in required' })).toBeVisible();
  expect(await status()).toEqual({
    uiEmail: 'admin@example.test',
    uiAllowed: true,
    visitorEmail: null,
    visitorAllowed: false,
  });
  await signIn(page, 'Sign in', 'visitor@example.test');
  await expect(page.getByRole('heading', { name: 'Private app' })).toBeVisible();
  const visitor = (await context.cookies()).find((cookie) => cookie.name === 'rivet_web_app_oauth_session');
  expect(visitor).toMatchObject({ httpOnly: true, sameSite: 'Lax' });

  await page.goto(ui);
  await context.addCookies([{ name: 'rivet_ui_token', value: 'obsolete-key-session', url: fixture.baseUrl }]);
  await page.getByRole('link', { name: 'Sign out UI', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'UI denied' })).toBeVisible();
  expect(await status()).toEqual({
    uiEmail: null,
    uiAllowed: false,
    visitorEmail: 'visitor@example.test',
    visitorAllowed: true,
  });
  const cookies = await context.cookies();
  expect(cookies.some((cookie) => cookie.name === 'rivet_ui_token' || cookie.name === 'rivet_ui_oauth_session')).toBe(
    false,
  );
  expect(cookies.find((cookie) => cookie.name === 'rivet_web_app_oauth_session')?.value).toBe(visitor?.value);
});

async function openEmbeddedApp(
  page: Page,
  {
    sameSite = false,
    sandbox,
  }: {
    sameSite?: boolean;
    sandbox?: 'popup' | 'blocked';
  } = {},
) {
  const host = new URL('/fixture/parent', fixture.baseUrl);
  if (sandbox) host.searchParams.set('sandbox', sandbox);
  if (!sameSite) {
    host.hostname = 'localhost';
    const client = await page.context().newCDPSession(page);
    await client.send('Network.enable');
    await client.send('Network.setCookieControls', {
      enableThirdPartyCookieRestriction: true,
      disableThirdPartyCookieMetadata: true,
      disableThirdPartyCookieHeuristics: true,
    });
  }
  await page.goto(host.href);
  const app = page.frameLocator('iframe');
  await expect(app.getByRole('heading', { name: 'Sign in required' })).toBeVisible();
  return app;
}

async function openProvider(page: Page) {
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.frameLocator('iframe').getByRole('link', { name: 'Sign in', exact: true }).click(),
  ]);
  await popup.getByRole('textbox', { name: 'Email' }).waitFor();
  return popup;
}

async function completeProvider(popup: Page, email: string) {
  await popup.getByRole('textbox', { name: 'Email' }).fill(email);
  await popup.getByRole('button', { name: 'Continue' }).click();
}

async function signInEmbedded(page: Page, email: string, selectAccount = false) {
  const popup = await openProvider(page);
  expect(new URL(popup.url()).searchParams.get('prompt')).toBe(selectAccount ? 'select_account' : null);
  await completeProvider(popup, email);
}

test('Local dummy checks allowed emails on the dev server and signs in through a cross-site popup', async ({ page }) => {
  await fixture.command('configure', { provider: 'dummy', dummyEmail: 'visitor@example.test' });
  await page.goto(fixture.baseUrl + '/fixture/app');
  await signIn(page, 'Sign in', 'outsider@example.test');
  await expect(page.getByRole('heading', { name: 'Web app access denied' })).toBeVisible();

  const app = await openEmbeddedApp(page);
  const popup = await openProvider(page);
  await expect(popup.getByRole('heading', { name: 'Dummy OAuth sign in' })).toBeVisible();
  await expect(popup.getByRole('textbox', { name: 'Email' })).toHaveValue('visitor@example.test');
  await popup.getByRole('button', { name: 'Continue' }).click();
  await expect(app.getByRole('heading', { name: 'Private app' })).toBeVisible();
});

test('cross-site web app sign-in survives reload, checks allowed emails and isolates the direct session', async ({
  page,
}) => {
  const app = await openEmbeddedApp(page);
  const parent = page.url();
  await signInEmbedded(page, 'outsider@example.test');
  await expect(app.getByRole('heading', { name: 'Web app access denied' })).toBeVisible();
  await app.getByRole('link', { name: 'Sign out and choose another account' }).click();
  await signInEmbedded(page, 'Visitor@example.test', true);
  const allowed = app.getByRole('heading', { name: 'Private app' });
  await expect(allowed).toBeVisible();
  expect(page.url()).toBe(parent);
  expect(await allowed.evaluate((node) => node.ownerDocument.URL)).toBe(
    fixture.baseUrl + '/fixture/app?storageScope=story-42',
  );
  const cookies = await page.context().cookies();
  expect(cookies.find((cookie) => cookie.name === '__Host-rivet_web_app_session')).toMatchObject({
    secure: true,
    httpOnly: true,
    sameSite: 'None',
    partitionKey: 'http://localhost',
  });
  expect(cookies.some((cookie) => cookie.name === 'rivet_web_app_oauth_session')).toBe(false);
  await page.reload();
  await expect(allowed).toBeVisible();
  const direct = await page.context().newPage();
  const local = await openEmbeddedApp(direct, { sameSite: true });
  await signInEmbedded(direct, 'visitor@example.test');
  await expect(local.getByRole('heading', { name: 'Private app' })).toBeVisible();
  expect(
    (await page.context().cookies()).find((cookie) => cookie.name === 'rivet_web_app_oauth_session'),
  ).toMatchObject({ httpOnly: true, sameSite: 'Lax' });
  await direct.goto(fixture.baseUrl + '/fixture/app');
  await expect(direct.getByRole('heading', { name: 'Private app' })).toBeVisible();
  await app.getByRole('link', { name: 'Sign out' }).click();
  await expect(app.getByRole('heading', { name: 'Sign in required' })).toBeVisible();
  expect((await page.context().cookies()).some((cookie) => cookie.name === '__Host-rivet_web_app_session')).toBe(false);
  await direct.reload();
  await expect(direct.getByRole('heading', { name: 'Private app' })).toBeVisible();
  await direct.close();
});

test('disconnected popups finish in the initiating frame even after an early retry and another login', async ({
  page,
}) => {
  const second = await page.context().newPage();
  const embedded = await openEmbeddedApp(page, { sandbox: 'popup' });
  const local = await openEmbeddedApp(second, { sameSite: true });
  await fixture.command('behavior', { isolateOpener: true });
  const visitor = await openProvider(page);
  await embedded.getByRole('link', { name: 'Finish sign-in' }).click();
  await expect(embedded.getByRole('status')).toContainText('Finish in the provider window first');
  const outsider = await openProvider(second);
  for (const [popup, email] of [
    [visitor, 'visitor@example.test'],
    [outsider, 'other@example.test'],
  ] as const) {
    await completeProvider(popup, email);
    await expect(popup.getByRole('status')).toContainText('Finish sign-in');
    await popup.close();
  }
  await embedded.getByRole('link', { name: 'Finish sign-in' }).click();
  await expect(embedded.getByRole('heading', { name: 'Private app' })).toBeVisible();
  await local.getByRole('link', { name: 'Finish sign-in' }).click();
  await expect(local.getByRole('heading', { name: 'Web app access denied' })).toBeVisible();
  await expect(local.getByText(/other@example.test/)).toBeVisible();
  await second.close();
});

test('signing out cancels another in-flight sign-in under the same parent site', async ({ page }) => {
  const second = await page.context().newPage();
  const app = await openEmbeddedApp(page);
  const other = await openEmbeddedApp(second);
  const pending = await openProvider(second);
  await signInEmbedded(page, 'visitor@example.test');
  const verifiers = async () =>
    (await page.context().cookies()).filter((cookie) => cookie.name.startsWith('__Host-rivet_web_app_verifier_'));
  await expect(app.getByRole('heading', { name: 'Private app' })).toBeVisible();
  expect(await verifiers()).toHaveLength(1);
  await app.getByRole('link', { name: 'Sign out' }).click();
  await expect(app.getByRole('heading', { name: 'Sign in required' })).toBeVisible();
  expect(await verifiers()).toHaveLength(0);
  await completeProvider(pending, 'visitor@example.test');
  await expect(other.getByRole('status')).toContainText('Sign-in could not finish');
  await second.close();
});

test('a discarded session cookie offers a direct visit without looping', async ({ page }) => {
  const app = await openEmbeddedApp(page);
  // Simulate a successful response whose Set-Cookie never reached storage.
  await page.route('**/apps/auth/embed/session', (route) => route.fulfill({ status: 204 }));
  await signInEmbedded(page, 'visitor@example.test');
  await expect(app.getByRole('status')).toContainText('browser blocked the embedded session');
  const [tab] = await Promise.all([
    page.waitForEvent('popup'),
    app.getByRole('link', { name: 'Open in new tab' }).click(),
  ]);
  await expect(tab).toHaveURL(fixture.baseUrl + '/fixture/app?storageScope=story-42');
  await expect(tab.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(tab.getByRole('link', { name: 'Open in new tab' })).toHaveCount(0);
  expect(await tab.evaluate(() => window.opener === null)).toBe(true);
  await tab.close();
});

test('a blocked popup keeps the user on the parent page with an alternate app link', async ({ page }) => {
  const app = await openEmbeddedApp(page, { sandbox: 'blocked' });
  const parent = page.url();
  await app.getByRole('link', { name: 'Sign in', exact: true }).click();
  await expect(app.getByRole('status')).toContainText('Allow popups');
  await expect(app.getByRole('link', { name: 'Open in new tab' })).toHaveAttribute(
    'href',
    fixture.baseUrl + '/fixture/app?storageScope=story-42',
  );
  expect(page.url()).toBe(parent);
});

test('failed and abandoned popup attempts can be retried without accepting a parent message', async ({ page }) => {
  const app = await openEmbeddedApp(page);
  await fixture.command('behavior', { missingEmail: true });
  await signInEmbedded(page, 'visitor@example.test');
  await expect(app.getByRole('status')).toContainText('Sign-in could not finish');
  await fixture.command('behavior', {});
  const popup = await openProvider(page);
  const redemptions: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/apps/auth/embed/session') redemptions.push(request.url());
  });
  await page.evaluate(() => {
    const iframe = document.querySelector('iframe')!;
    iframe.contentWindow!.postMessage({ type: 'rivet.embed.login', result: 'untrusted' }, new URL(iframe.src).origin);
  });
  await popup.close();
  await expect(app.getByRole('link', { name: 'Finish sign-in' })).toBeVisible();
  await app.getByRole('button', { name: 'Start over' }).click();
  await signInEmbedded(page, 'visitor@example.test');
  await expect(app.getByRole('heading', { name: 'Private app' })).toBeVisible();
  expect(redemptions).toHaveLength(1);
});
