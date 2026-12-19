import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Request, Response } from 'express';

import { createOAuthCookie, readOAuthCookie, readSignedOAuthPayload, signOAuthPayload } from './oauth-browser-state.js';
import type { WebAppOAuthSession } from './web-app-oauth.js';

const VERIFIER = '__Host-rivet_web_app_verifier_';
const POPUP = '__Host-rivet_web_app_popup_';
const SESSION = '__Host-rivet_web_app_session';
const RESULT_LIFETIME_SECONDS = 120;
const MAX_PENDING = 4;
const CHALLENGE = /^[\w-]{43}$/;

export type Login = {
  challenge: string;
  shared: boolean;
};

type EmbedResult = Login & {
  session: WebAppOAuthSession;
  expiresAt: number;
};

function partitionedCookie(name: string, value: string, lifetime: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${lifetime}`;
}

function popupCookie(name: string, value: string, lifetime: number): string {
  return createOAuthCookie(name, value, lifetime, 'Secure');
}

// First-party popups share a cookie jar even when their openers do not.
// Scope temporary cookies to the attempt and bound abandoned attempts.
function pendingCookies(req: Request, prefix: string): string[] {
  return (req.get('cookie') ?? '')
    .split(';')
    .map((pair) => pair.trim().split('=', 1)[0]!)
    .filter((name) => name.startsWith(prefix) && CHALLENGE.test(name.slice(prefix.length)));
}

function startAttempt(
  req: Request,
  prefix: typeof VERIFIER | typeof POPUP,
  challenge: string,
  value: string,
  lifetime: number,
): string[] {
  const name = prefix + challenge;
  const cookie = prefix === VERIFIER ? partitionedCookie : popupCookie;
  const pending = pendingCookies(req, prefix).filter((other) => other !== name);
  return [
    ...pending.slice(0, Math.max(0, pending.length + 1 - MAX_PENDING)).map((other) => cookie(other, '', 0)),
    cookie(name, value, lifetime),
  ];
}

// Keep the transferable result and the partitioned session incompatible with
// each other and with the ordinary visitor, state and operator cookies.
function secretFor(getSecret: () => string, purpose: 'result' | 'session') {
  return () =>
    createHmac('sha256', getSecret())
      .update('web-app-embed:' + purpose)
      .digest('base64url');
}

function challengeFor(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

function readChallenge(req: Request): string | null {
  const challenge = req.query.challenge;
  return typeof challenge === 'string' && CHALLENGE.test(challenge) ? challenge : null;
}

export function prepareLogin(req: Request, res: Response, lifetime: number): void {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = challengeFor(verifier);
  res.setHeader('Set-Cookie', startAttempt(req, VERIFIER, challenge, verifier, lifetime));
  res.json({ challenge });
}

export function readLogin(req: Request): Login | null {
  const challenge = readChallenge(req);
  if (!challenge) return null;
  // A top-level popup can see the verifier for a same-site iframe, or
  // when an older browser ignores Partitioned. Never issue SameSite=None
  // for a cookie jar shared with the top-level app.
  const verifier = readOAuthCookie(req, VERIFIER + challenge);
  return { challenge, shared: !!verifier && challengeFor(verifier) === challenge };
}

export function createStateCookies(req: Request, login: Login, state: string, lifetime: number): string[] {
  return startAttempt(req, POPUP, login.challenge, state, lifetime);
}

export function readPopupCookie(req: Request, challenge: string) {
  const name = POPUP + challenge;
  return { value: readOAuthCookie(req, name), clear: popupCookie(name, '', 0) };
}

export function hasPendingPopup(req: Request): boolean {
  return pendingCookies(req, POPUP).length > 0;
}

export function createResultCookie(login: Login, session: WebAppOAuthSession, getSecret: () => string): string {
  const result: EmbedResult = {
    ...login,
    session,
    expiresAt: Math.min(session.expiresAt, Date.now() + RESULT_LIFETIME_SECONDS * 1000),
  };
  // Replace this popup's state, keeping the same short-lived cookie slot.
  return popupCookie(
    POPUP + login.challenge,
    signOAuthPayload(result, secretFor(getSecret, 'result')),
    RESULT_LIFETIME_SECONDS,
  );
}

// Called by the popup only when it has an opener to notify. An identity
// provider can sever window.opener, so a fresh same-origin popup may claim
// the short-lived result after the user returns to the initiating frame.
export function claimResult(req: Request, res: Response, getSecret: () => string): void {
  const challenge = readChallenge(req);
  if (!challenge) {
    res.sendStatus(400);
    return;
  }
  const { value, clear } = readPopupCookie(req, challenge);
  if (readSignedOAuthPayload<EmbedResult>(value, secretFor(getSecret, 'result'))?.challenge !== challenge) {
    // An early Finish must leave the original callback's state intact.
    const pending = readSignedOAuthPayload<{ expiresAt: number; embed?: Login }>(value, getSecret);
    res.sendStatus(pending?.embed?.challenge === challenge ? 409 : 401);
    return;
  }
  res.setHeader('Set-Cookie', clear);
  res.json({ result: value });
}

export function redeemResult(
  req: Request,
  res: Response,
  getSecret: () => string,
  settingsVersion: string,
  createSharedCookie: (session: WebAppOAuthSession, lifetime: number) => string,
): void {
  const token = req.body?.result;
  const result = readSignedOAuthPayload<EmbedResult>(
    typeof token === 'string' ? token : null,
    secretFor(getSecret, 'result'),
  );
  const verifier = result && readOAuthCookie(req, VERIFIER + result.challenge);
  if (
    !verifier ||
    !result ||
    req.body?.challenge !== result.challenge ||
    challengeFor(verifier) !== result.challenge ||
    result.session.settingsVersion !== settingsVersion ||
    result.session.expiresAt <= Date.now()
  ) {
    res.sendStatus(401);
    return;
  }
  const lifetime = Math.ceil((result.session.expiresAt - Date.now()) / 1000);
  const cookie = result.shared
    ? createSharedCookie(result.session, lifetime)
    : partitionedCookie(SESSION, signOAuthPayload(result.session, secretFor(getSecret, 'session')), lifetime);
  res.setHeader('Set-Cookie', [partitionedCookie(VERIFIER + result.challenge, '', 0), cookie]);
  res.sendStatus(204);
}

export function readSession(req: IncomingMessage, getSecret: () => string): WebAppOAuthSession | null {
  return readSignedOAuthPayload<WebAppOAuthSession>(readOAuthCookie(req, SESSION), secretFor(getSecret, 'session'));
}

export function clearCookies(req: Request): string[] {
  const names = pendingCookies(req, VERIFIER);
  if (readOAuthCookie(req, SESSION)) names.push(SESSION);
  return names.map((name) => partitionedCookie(name, '', 0));
}
