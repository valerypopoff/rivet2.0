import type { Request, Response } from 'express';
import { runOutsideAppSettingsSnapshot } from '../../app-settings/settings-repository.js';
import { isServerUiAuthRequestAllowed } from '../../server-ui-auth.js';
import { watchAuthorization } from '../../watch-authorization.js';

/** A normal fully received POST body is not a disconnected response. */
export function ownReferenceRecoveryRequest(
  req: Request,
  res: Response,
  authorized: () => boolean = () => runOutsideAppSettingsSnapshot(() => isServerUiAuthRequestAllowed(req)),
) {
  const controller = new AbortController();
  const abort = () => controller.abort(new Error('Reference inspection cancelled'));
  const closed = () => {
    if (!res.writableEnded) abort();
  };
  req.once('aborted', abort);
  res.once('close', closed);
  const stop = watchAuthorization(authorized, abort);
  if (req.aborted || res.destroyed || !authorized()) abort();
  return {
    signal: controller.signal,
    authorized,
    cleanup() {
      stop();
      req.off('aborted', abort);
      res.off('close', closed);
    },
  };
}
