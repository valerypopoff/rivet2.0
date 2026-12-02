import { Router, json } from 'express';
import { isTrustedExecutorRequest, isTrustedProxyRequest } from '../auth.js';
import { createServerWorkflowEventService, getWorkflowEventStore } from './runtime.js';
import { recordStudioMetrics } from '../metrics.js';
import { readLiveWorkflowEventSettings } from './settings.js';

/** Mount only behind the control-plane operator authentication boundary. */
export function createWorkflowEventsRouter(readStore = getWorkflowEventStore) {
  const router = Router();
  router.get('/capabilities', (_req, res) => {
    const settings = readLiveWorkflowEventSettings();
    res.set('Cache-Control', 'no-store').json({
      protocol: 1,
      canRecord: settings.enabled,
      canBrowse: true,
      retentionDays: settings.retentionDays,
    });
  });
  for (const operation of ['query', 'fields'] as const)
    router.post(`/${operation}`, json({ limit: '64kb', strict: true }), (req, res, next) => {
      const controller = new AbortController();
      const abort = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', abort);
      Promise.resolve()
        .then(async () => await readStore()[operation](req.body, controller.signal))
        .then((data) => {
          recordStudioMetrics((m) => m.recordWorkflowEventQuery(controller.signal.aborted ? 'cancelled' : 'completed'));
          if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(data);
        })
        .catch((error) => {
          recordStudioMetrics((m) => m.recordWorkflowEventQuery(controller.signal.aborted ? 'cancelled' : 'failed'));
          if (!controller.signal.aborted) next(error);
        })
        .finally(() => res.removeListener('close', abort));
    });
  return router;
}

/** Service authentication is checked before parsing any event data. */
export function createInternalWorkflowEventsRouter(append = createServerWorkflowEventService('editor-server').append) {
  const router = Router();
  router.use((req, res, next) => {
    if (!isTrustedExecutorRequest(req) || !isTrustedProxyRequest(req)) {
      res.sendStatus(403);
      return;
    }
    next();
  });
  router.post('/complete', json({ limit: '16kb', strict: true }), (req, res, next) => {
    const owner = new AbortController();
    const closed = () => {
      if (!res.writableEnded) owner.abort();
    };
    res.once('close', closed);
    void Promise.resolve()
      .then(() => getWorkflowEventStore().completeRun(req.body, 'editor-server', owner.signal))
      .then(() => {
        if (!owner.signal.aborted) res.set('Cache-Control', 'no-store').status(204).end();
      })
      .catch(next)
      .finally(() => res.removeListener('close', closed));
  });
  router.post('/', json({ limit: '256kb', strict: true }), (req, res, next) => {
    if (req.aborted) return;
    const owner = new AbortController();
    const closed = () => {
      if (!res.writableEnded) owner.abort();
    };
    res.once('close', closed);
    const remaining = Number(req.get('x-rivet-event-timeout-ms') ?? 2500);
    void append(req.body, Number.isFinite(remaining) ? Math.max(1, Math.min(3000, remaining)) : 1, owner.signal)
      .then((result) => {
        if (!owner.signal.aborted) res.set('Cache-Control', 'no-store').json(result);
      })
      .catch(next)
      .finally(() => res.removeListener('close', closed));
  });
  return router;
}
