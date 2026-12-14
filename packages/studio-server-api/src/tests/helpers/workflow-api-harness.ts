import http from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response as ExpressResponse, Router } from 'express';

import { sendRejectedBodyResponse } from '../../middleware/body-admission.js';
import { createRequestCorrelationMiddleware } from '../../request-correlation.js';
import type { createWorkflowExecutionRouters } from '../../routes/workflows/execution.js';
import { listenTestServer } from './http-server-harness.js';
import { withScopedEnv } from './runtime-library-harness.js';

type WorkflowExecutionServerHarnessOptions = ReturnType<typeof createWorkflowExecutionRouters> & {
  initializeWorkflowStorage: () => Promise<void>;
  workflowsRouter: Router;
};

type WorkflowExecutionServerUrls = {
  apiBaseUrl: string;
  publishedBaseUrl: string;
  latestBaseUrl: string;
};

function attachJsonFallbackHandlers(app: express.Express) {
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use((err: Error, req: Request, res: ExpressResponse, _next: NextFunction) => {
    const code = (err as { code?: unknown }).code;
    const send = () =>
      res.status((err as { status?: number }).status ?? 500).json({
        error: err.message,
        ...(code ? { code: String(code) } : {}),
      });
    if ((err as { closeConnection?: boolean }).closeConnection || !res.shouldKeepAlive) {
      sendRejectedBodyResponse(req, res, send);
    } else send();
  });
}

export function withEnvOverride(name: string, value: string | undefined, run: () => Promise<void>) {
  return withScopedEnv([name], { [name]: value }, run);
}

export function createWorkflowExecutionServerHarness(options: WorkflowExecutionServerHarnessOptions) {
  return async function withWorkflowExecutionServer(run: (urls: WorkflowExecutionServerUrls) => Promise<void>) {
    await options.initializeWorkflowStorage();

    const app = express();
    app.use(createRequestCorrelationMiddleware());
    app.use('/api/workflows', options.workflowsRouter);
    app.use('/workflows', options.publishedWorkflowsRouter);
    app.use('/internal/workflows', options.internalPublishedWorkflowsRouter);
    app.use('/workflows-latest', options.latestWorkflowsRouter);
    app.use('/internal/workflows-latest', options.internalLatestWorkflowsRouter);
    attachJsonFallbackHandlers(app);

    const listener = await listenTestServer(http.createServer(app));
    try {
      await run({
        apiBaseUrl: `${listener.baseUrl}/api/workflows`,
        publishedBaseUrl: `${listener.baseUrl}/workflows`,
        latestBaseUrl: `${listener.baseUrl}/workflows-latest`,
      });
    } finally {
      await listener.close();
    }
  };
}
