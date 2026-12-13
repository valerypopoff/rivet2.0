import http from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response as ExpressResponse, Router } from 'express';

import type { WebAppActionWebSocketRuntime } from '../../web-app-action-websocket.js';

import { createRequestCorrelationMiddleware } from '../../request-correlation.js';
import { listenTestServer } from './http-server-harness.js';
import { sendRejectedBodyResponse } from '../../middleware/body-admission.js';

type WorkflowExecutionServerHarnessOptions = {
  initializeWorkflowStorage: () => Promise<void>;
  workflowsRouter: Router;
  initializeWebAppActionWebSockets?: (server: http.Server) => Promise<WebAppActionWebSocketRuntime>;
  latestWebAppsRouter?: Router;
  publishedWebAppsRouter?: Router;
  publishedWorkflowsRouter: Router;
  internalPublishedWorkflowsRouter?: Router;
  latestWorkflowsRouter: Router;
  internalLatestWorkflowsRouter?: Router;
};

type WorkflowExecutionServerUrls = {
  server: http.Server;
  apiBaseUrl: string;
  publishedBaseUrl: string;
  internalPublishedBaseUrl: string;
  webAppsBaseUrl: string;
  latestWebAppsBaseUrl: string;
  latestBaseUrl: string;
  internalLatestBaseUrl: string;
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

export async function withEnvOverride(name: string, value: string | undefined, run: () => Promise<void>) {
  const previousValue = process.env[name];

  if (value == null) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }

  try {
    await run();
  } finally {
    if (previousValue == null) {
      delete process.env[name];
    } else {
      process.env[name] = previousValue;
    }
  }
}

export function createWorkflowExecutionServerHarness(options: WorkflowExecutionServerHarnessOptions) {
  return async function withWorkflowExecutionServer(run: (urls: WorkflowExecutionServerUrls) => Promise<void>) {
    await options.initializeWorkflowStorage();

    const app = express();
    app.use(createRequestCorrelationMiddleware());
    app.use('/api/workflows', options.workflowsRouter);
    app.use('/workflows', options.publishedWorkflowsRouter);
    if (options.internalPublishedWorkflowsRouter)
      app.use('/internal/workflows', options.internalPublishedWorkflowsRouter);
    if (options.publishedWebAppsRouter) {
      app.use('/apps', options.publishedWebAppsRouter);
    }
    if (options.latestWebAppsRouter) {
      app.use('/apps-latest', options.latestWebAppsRouter);
    }
    app.use('/workflows-latest', options.latestWorkflowsRouter);
    if (options.internalLatestWorkflowsRouter)
      app.use('/internal/workflows-latest', options.internalLatestWorkflowsRouter);
    attachJsonFallbackHandlers(app);

    const server = http.createServer(app);
    const webAppActionWebSockets = await options.initializeWebAppActionWebSockets?.(server);
    const listener = await listenTestServer(server);

    try {
      await run({
        server,
        apiBaseUrl: `${listener.baseUrl}/api/workflows`,
        publishedBaseUrl: `${listener.baseUrl}/workflows`,
        internalPublishedBaseUrl: `${listener.baseUrl}/internal/workflows`,
        webAppsBaseUrl: `${listener.baseUrl}/apps`,
        latestWebAppsBaseUrl: `${listener.baseUrl}/apps-latest`,
        latestBaseUrl: `${listener.baseUrl}/workflows-latest`,
        internalLatestBaseUrl: `${listener.baseUrl}/internal/workflows-latest`,
      });
    } finally {
      await webAppActionWebSockets?.dispose({ interrupt: true });
      await listener.close();
    }
  };
}
