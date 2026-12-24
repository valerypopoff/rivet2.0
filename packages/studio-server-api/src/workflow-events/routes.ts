import { readWorkflowEventPage } from './node-reader.js';
import { comparisonSources, parseComparison, readSavedWorkflowEventQueries } from './saved-queries.js';
import { EventQueryError, nodeQueryRequestLimit } from './query-definition.js';
import { dashboardCatalog, previewSelection, readDashboard } from './dashboard.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { COMBINE_QUALIFIED } from './combine-release.js';
import { createHttpError } from '../utils/httpError.js';
import { Router, json } from 'express';
import { isTrustedExecutorRequest, isTrustedProxyRequest } from '../auth.js';
import { createServerWorkflowEventService, getWorkflowEventStore } from './runtime.js';
import { recordStudioMetrics } from '../metrics.js';
import { readLiveWorkflowEventSettings } from './settings.js';

/** Mount only behind the control-plane operator authentication boundary. */
export function createWorkflowEventsRouter(readStore = getWorkflowEventStore, combineEnabled = COMBINE_QUALIFIED) {
  const router = Router();
  router.get('/capabilities', (_req, res) => {
    const settings = readLiveWorkflowEventSettings();
    res.set('Cache-Control', 'no-store').json({
      protocol: 1,
      canRecord: settings.enabled,
      canBrowse: true,
      canAnalyze: true,
      canUseVariables: true,
      canSplitByTime: true,
      canCompareQueries: true,
      ...(combineEnabled ? { canCombine: true } : {}),
      retentionDays: settings.retentionDays,
    });
  });
  router.get(
    '/dashboard',
    asyncHandler(async (_req, res) => {
      res.set('Cache-Control', 'no-store').json(await dashboardCatalog(combineEnabled));
    }),
  );
  for (const operation of ['query', 'fields', 'dashboard'] as const)
    router.post(`/${operation}`, json({ limit: '64kb', strict: true }), (req, res, next) => {
      const controller = new AbortController();
      const abort = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', abort);
      Promise.resolve()
        .then(async () => {
          const combine = req.body?.mode === 'combine';
          if (!combineEnabled && combine) throw createHttpError(400, 'Combine events is unavailable on this server.');
          const store = readStore();
          const verifyAvailable = () => {
            if (readStore() !== store) throw createHttpError(503, 'Workflow event storage changed.');
          };
          if (operation === 'dashboard')
            return readDashboard(previewSelection(req.body), store, controller.signal, verifyAvailable, combineEnabled);
          if (operation === 'query' && req.body?.mode === 'analytics')
            return store.analyze(req.body, controller.signal, verifyAvailable);
          if (operation === 'query' && req.body?.mode === 'compare') {
            const comparison = parseComparison(req.body);
            const { queries } = await readSavedWorkflowEventQueries();
            return store.compare(
              await comparisonSources(comparison, queries, combineEnabled),
              controller.signal,
              verifyAvailable,
            );
          }
          if (combine) {
            return operation === 'query'
              ? store.combine(req.body, controller.signal, verifyAvailable)
              : store.combineFields(req.body, controller.signal, verifyAvailable);
          }
          return store[operation](req.body, controller.signal, verifyAvailable);
        })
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
  router.post(
    '/query',
    json({ limit: nodeQueryRequestLimit, strict: true }),
    asyncHandler(async (req, res) => {
      const controller = new AbortController();
      res.once('close', () => controller.abort());
      res.set('Cache-Control', 'no-store');
      try {
        const page = await readWorkflowEventPage(req.body, controller.signal);
        if (!controller.signal.aborted) res.json(page);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (!(error instanceof EventQueryError)) throw error;
        res.status(error.status).json({ message: error.message });
      }
    }),
  );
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
