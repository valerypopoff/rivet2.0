import { performance } from 'node:perf_hooks';
import { getPublicEndpointLookups } from './public-endpoint-lookups.js';
import type { AcceptedWork, ProcessRetirement } from '../../studio-server-shared/process-retirement.js';
import type { PublishedExecutionPolicySnapshot } from '../../studio-server-shared/app-settings-types.js';
import { createRequestWorkBarrier } from './request-work.js';
import { createProcessRetirementRouter } from './process-retirement-http.js';
import { isLatestDebuggerRelayReady } from './latestWorkflowRemoteDebugger.js';
import { getHaControlPlaneMode, getHaRuntimeContract, ownsMaintenance } from './ha-control-plane.js';
import { projectBundleJobs } from './routes/workflows/project-bundle-jobs.js';
import {
  requireHousekeepingIncarnation,
  closeHousekeepingAdmission,
  getHousekeepingAdmissionState,
} from './housekeeping-owner.js';
import { asyncHandler } from './utils/asyncHandler.js';
import { createWorkflowExecutionRouters, type WorkflowEndpointSessionFactory } from './routes/workflows/execution.js';
import { createWebAppRouters } from './routes/workflows/web-app-http.js';
import type { HostedExecutionRuntime } from './hosted-execution/runtime.js';
import { getLocalMetadataServingSelection } from './local-metadata/serving-selection.js';
import { localUpgradeFailure } from './local-metadata/upgrade-diagnostics.js';

import express, {
  type Express,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
  type Router as ExpressRouter,
} from 'express';
import cors from 'cors';

import { nativeRouter } from './routes/native.js';
import { shellRouter } from './routes/shell.js';
import { pluginsRouter } from './routes/plugins.js';
import { projectsRouter } from './routes/projects.js';
import {
  internalLatestWorkflowsRouter,
  internalPublishedWorkflowsRouter,
  latestWebAppsRouter,
  latestWorkflowsRouter,
  publishedWebAppsRouter,
  publishedWorkflowsRouter,
  workflowsRouter,
} from './routes/workflows/index.js';
import { configRouter } from './routes/config.js';
import { appSettingsRouter } from './routes/app-settings.js';
import { uiAuthRouter } from './routes/ui-auth.js';
import { webAppOAuthRouter } from './web-app-oauth.js';
import { runtimeLibrariesRouter } from './routes/runtime-libraries.js';
import { createDeploymentStatusRouter } from './routes/deployment-status.js';
import { createResourceHistoryRouter, createResourceReportRouter } from './resource-monitoring/routes.js';
import { getDeploymentTopology } from './deployment-status.js';
import {
  getLatestWebAppsBasePath,
  getLatestWorkflowsBasePath,
  getPublishedWebAppsBasePath,
  getPublishedWorkflowsBasePath,
} from './workflowEndpointPaths.js';
import { getWorkflowStorageBackendMode } from './routes/workflows/storage-config.js';
import { requireAuth, requireOperatorAuth } from './middleware/auth.js';
import { createProxySettingsSnapshot } from './proxy-settings-snapshot.js';
import { isTrustedExecutorRequest, isTrustedProxyRequest } from './auth.js';
import { readDeploymentStorageRuntimeSettingsSync } from './deployment-storage-settings.js';
import { nodeExecutorProxySettingsRepository } from './node-executor-proxy-settings.js';
import {
  getApiRuntimeProfile,
  isControlPlaneApiProfile,
  isExecutionOnlyApiProfile,
  isPublishedExecutionApiProfile,
  type ApiRuntimeProfile,
} from './runtime-profile.js';
import type { RuntimeHealthReader } from './runtime-health.js';
import { captureAppSettingsSnapshot } from './middleware/app-settings-snapshot.js';
import { vmMigrationRequestBarrier } from './vm-migration-maintenance.js';
import { releaseMaintenanceBarrier } from './release-maintenance.js';
import {
  getLegacyRestoreService,
  legacyRestoreRequestBarrier,
  isLegacyRestorePaused,
  isLegacyRestoreWarmup,
} from './legacy-restore/service.js';
import { legacyRestoreRouter } from './legacy-restore/router.js';
import { sendRejectedBodyResponse, getHttpBodyAdmissionSnapshot } from './middleware/body-admission.js';
import { getManagedPostgresPoolMetrics } from './managed-postgres-pool.js';
import { getStudioMetrics, type MetricsHttpRoute, type StudioMetrics } from './metrics.js';
import { getExecutionTransportReservedBytes } from './hosted-execution/message-sender.js';
import { getWorkflowExecutionRecordingPersistenceMetrics } from './routes/workflows/recordings.js';
import {
  createRequestCorrelationMiddleware,
  getRequestCorrelationId,
  RIVET_CORRELATION_HEADER,
} from './request-correlation.js';

type RuntimeExpressRouter = {
  handle: (req: Request, res: Response, next: NextFunction) => void;
};

type ApiAppOptions = {
  executionRuntime?: HostedExecutionRuntime;
  workflowSessionFactory?: WorkflowEndpointSessionFactory;
  health?: RuntimeHealthReader;
  metrics?: StudioMetrics;
  requestWork?: AcceptedWork;
  retirement?: {
    owner: ProcessRetirement;
    token: string;
    readAdmission?: () => PublishedExecutionPolicySnapshot | undefined;
  };
};

function matchesPath(pathname: string, basePath: string): boolean {
  return pathname === basePath || pathname.startsWith(`${basePath}/`);
}

function getMetricsHttpRoute(req: Request): MetricsHttpRoute {
  const pathname = req.path.replace(/\/+$/, '') || '/';
  if (matchesPath(pathname, getPublishedWorkflowsBasePath())) return 'published_workflow';
  if (matchesPath(pathname, getPublishedWebAppsBasePath())) return 'published_web_app';
  if (matchesPath(pathname, getLatestWorkflowsBasePath())) return 'latest_workflow';
  if (matchesPath(pathname, getLatestWebAppsBasePath())) return 'latest_web_app';
  if (matchesPath(pathname, '/internal/workflows') || matchesPath(pathname, '/internal/workflows-latest'))
    return 'internal_workflow';
  if (matchesPath(pathname, '/api')) return 'api';
  return 'other';
}

function createMetricsRequestObserver(metrics: StudioMetrics): RequestHandler {
  return (req, res, next) => {
    if (!metrics.enabled) {
      next();
      return;
    }

    const startedAt = performance.now();
    const route = getMetricsHttpRoute(req);
    res.once('finish', () => {
      metrics.observeHttpRequest({
        durationMs: performance.now() - startedAt,
        method: req.method,
        route,
        status: res.statusCode,
      });
    });
    next();
  };
}

function collectMetricsSnapshot(collect: () => void): void {
  try {
    collect();
  } catch {
    // Scrapes can race a subsystem starting or stopping. Keep every remaining
    // process-local metric available and never surface dependency details.
  }
}

function sendMetrics(
  metrics: StudioMetrics,
  health: RuntimeHealthReader,
  res: Response,
  runtime?: HostedExecutionRuntime,
): void {
  collectMetricsSnapshot(() => metrics.setRuntimeHealth(health.getLiveness(), health.getReadiness()));
  collectMetricsSnapshot(() => metrics.setPostgresPool(getManagedPostgresPoolMetrics()));
  collectMetricsSnapshot(() => metrics.setEndpointLookupState(getPublicEndpointLookups().snapshot));
  collectMetricsSnapshot(() =>
    metrics.setWorkflowRecordingPersistence(getWorkflowExecutionRecordingPersistenceMetrics()),
  );
  collectMetricsSnapshot(() => metrics.setHttpBodyAdmission(getHttpBodyAdmissionSnapshot()));
  collectMetricsSnapshot(() => {
    for (const { pool, stats } of runtime?.snapshot() ?? []) metrics.setHostedExecutionPool(pool, stats);
    metrics.setHostedExecutionTransport(getExecutionTransportReservedBytes());
  });

  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.status(200).send(metrics.render());
}
export function getApiErrorResponse(err: Error): { status: number; body: { error: string; code?: string } } {
  const status = (err as { status?: number }).status ?? 500;
  const expose = Boolean((err as { expose?: boolean }).expose);
  const code = (err as { code?: unknown }).code;

  return {
    status,
    body: {
      error: status >= 500 && !expose ? 'Internal server error' : err.message,
      ...(code ? { code: String(code) } : {}),
    },
  };
}

function normalizeOrigin(value: string | undefined | null): string | null {
  if (!value) {
    return null;
  }

  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function getFirstHeaderValue(value: string | undefined): string {
  return value?.split(',')[0]?.trim() ?? '';
}

function getPublicRequestOrigin(req: Request): string | null {
  const shouldTrustForwardedHeaders = isTrustedProxyRequest(req);
  const protocol = shouldTrustForwardedHeaders
    ? getFirstHeaderValue(req.get('x-forwarded-proto')).toLowerCase() || req.protocol || 'http'
    : req.protocol || 'http';
  const host = shouldTrustForwardedHeaders
    ? getFirstHeaderValue(req.get('x-forwarded-host')) || req.get('host') || ''
    : req.get('host') || '';
  return normalizeOrigin(host ? `${protocol}://${host}` : null);
}

function getConfiguredCorsAllowedOrigins(): Set<string> {
  const origins = new Set<string>();
  for (const value of (process.env.RIVET_CORS_ALLOWED_ORIGINS ?? '').split(',')) {
    const origin = normalizeOrigin(value.trim());
    if (origin) {
      origins.add(origin);
    }
  }

  return origins;
}

export function isCorsOriginAllowed(req: Request, origin: string | undefined): boolean {
  const normalizedOrigin = normalizeOrigin(origin);
  if (!normalizedOrigin) {
    return false;
  }

  if (normalizedOrigin === getPublicRequestOrigin(req)) {
    return true;
  }

  return getConfiguredCorsAllowedOrigins().has(normalizedOrigin);
}

function createCorsOptions(req: Request) {
  const origin = req.get('origin');
  return {
    credentials: true,
    origin: origin && isCorsOriginAllowed(req, origin) ? origin : false,
    optionsSuccessStatus: 204,
    exposedHeaders: [RIVET_CORRELATION_HEADER],
  };
}

export function getApiRouteExposureMatrix(profile = getApiRuntimeProfile()): string[] {
  const surfaces: string[] = [];
  const publishedAppsBasePath = getPublishedWebAppsBasePath();
  const latestAppsBasePath = getLatestWebAppsBasePath();
  const publishedWorkflowsBasePath = getPublishedWorkflowsBasePath();
  const latestWorkflowsBasePath = getLatestWorkflowsBasePath();

  if (isControlPlaneApiProfile(profile)) {
    surfaces.push(
      '/ui-auth',
      '/ui-auth/check',
      '/ui-auth/prompt',
      '/ui-auth/oauth/*',
      `${publishedAppsBasePath}/auth/callback`,
      `${publishedAppsBasePath}/auth/dummy`,
      `${publishedAppsBasePath}/auth/logout`,
      `${latestWorkflowsBasePath}/:endpointName`,
      '/internal/workflows-latest/:endpointName',
      `${latestAppsBasePath}/:slug`,
      `${latestAppsBasePath}/:slug/actions/ws`,
      '/api/native/*',
      '/api/shell/*',
      '/api/plugins/*',
      '/api/projects/*',
      '/api/workflows/*',
      '/api/runtime-libraries/*',
      '/api/deployment-status/*',
      '/api/app-settings/*',
      '/api/legacy-restore/*',
      '/api/config*',
      '/internal/app-settings/proxy-config',
    );
  }

  if (isPublishedExecutionApiProfile(profile)) {
    surfaces.push(
      `${publishedAppsBasePath}/auth/callback`,
      `${publishedAppsBasePath}/auth/dummy`,
      `${publishedAppsBasePath}/auth/logout`,
      `${publishedWorkflowsBasePath}/:endpointName`,
      `${publishedAppsBasePath}/:slug`,
      `${publishedAppsBasePath}/:slug/actions/ws`,
      '/internal/workflows/:endpointName',
    );
  }

  if (!isControlPlaneApiProfile(profile) && isPublishedExecutionApiProfile(profile))
    surfaces.push('/internal/app-settings/proxy-config');
  return [...new Set(surfaces)];
}

export function assertApiRuntimeProfileStartupPreconditions(profile = getApiRuntimeProfile()): void {
  // Validate topology during startup rather than deferring a deployment typo
  // until an operator happens to open Settings -> Deployment.
  getDeploymentTopology();
  getHaControlPlaneMode();

  if (isExecutionOnlyApiProfile(profile) && getWorkflowStorageBackendMode() !== 'managed') {
    throw new Error(`RIVET_API_PROFILE=${profile} requires Settings -> Storage to use Object storage`);
  }
}

function dispatchDynamicBasePath(getBasePath: () => string, router: ExpressRouter): RequestHandler {
  const runtimeRouter = router as unknown as RuntimeExpressRouter;

  return (req, res, next) => {
    const basePath = getBasePath();
    const requestPath = req.path;

    if (requestPath !== basePath && !requestPath.startsWith(`${basePath}/`)) {
      next();
      return;
    }

    const originalUrl = req.url;
    const queryIndex = originalUrl.indexOf('?');
    const pathOnly = queryIndex >= 0 ? originalUrl.slice(0, queryIndex) : originalUrl;
    const query = queryIndex >= 0 ? originalUrl.slice(queryIndex) : '';
    const trimmedPath = pathOnly.slice(basePath.length) || '/';
    req.url = `${trimmedPath}${query}`;

    runtimeRouter.handle(req, res, (error?: unknown) => {
      req.url = originalUrl;
      next(error);
    });
  };
}

function mountControlPlaneRoutes(
  app: Express,
  profile: ApiRuntimeProfile,
  health: RuntimeHealthReader,
  executionRouters?: ReturnType<typeof createWorkflowExecutionRouters>,
  webAppRouters?: ReturnType<typeof createWebAppRouters>,
): void {
  app.use('/internal/resource-monitoring', createResourceReportRouter());
  app.get('/internal/executor-runtime-config', (req, res) => {
    const address = req.socket.remoteAddress;
    if (
      (process.env.RIVET_DEPLOYMENT_TOPOLOGY !== 'replicated' && !getLocalMetadataServingSelection()) ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address ?? '') ||
      !isTrustedProxyRequest(req) ||
      !isTrustedExecutorRequest(req)
    ) {
      res.sendStatus(403);
      return;
    }
    res.set('Cache-Control', 'no-store');
    const storage = readDeploymentStorageRuntimeSettingsSync();
    const proxy = nodeExecutorProxySettingsRepository.readSync().value;
    const local = getLocalMetadataServingSelection();
    if (local) {
      res.json({
        protocolVersion: 2,
        generationId: local.generationId,
        runtimeCacheRoot: local.runtimeCacheRoot,
        proxy: { httpProxy: proxy.httpProxy, httpsProxy: proxy.httpsProxy, noProxy: proxy.noProxy },
      });
      return;
    }
    res.json({
      protocolVersion: 1,
      storage: {
        storageMode: storage.storageMode,
        databaseMode: storage.databaseMode,
        databaseSslMode: storage.databaseSslMode,
        databaseConnectionString: storage.databaseConnectionString,
        objectStorageBucket: storage.objectStorageBucket,
        objectStorageEndpoint: storage.objectStorageEndpoint,
        objectStorageRegion: storage.objectStorageRegion,
        objectStorageForcePathStyle: storage.objectStorageForcePathStyle,
        storageAccessKeyId: storage.storageAccessKeyId,
        storageAccessKey: storage.storageAccessKey,
      },
      proxy: {
        httpProxy: proxy.httpProxy,
        httpsProxy: proxy.httpsProxy,
        noProxy: proxy.noProxy,
      },
    });
  });
  app.use('/', uiAuthRouter);
  app.use(
    dispatchDynamicBasePath(
      getLatestWorkflowsBasePath,
      executionRouters?.latestWorkflowsRouter ?? latestWorkflowsRouter,
    ),
  );
  app.use(
    '/internal/workflows-latest',
    executionRouters?.internalLatestWorkflowsRouter ?? internalLatestWorkflowsRouter,
  );
  app.use(dispatchDynamicBasePath(getLatestWebAppsBasePath, webAppRouters?.latestWebAppsRouter ?? latestWebAppsRouter));
  // Authenticate the control-plane boundary before individual routers parse
  // their own request bodies. Unknown routes and unsupported methods never
  // enter a body parser.
  app.use('/api', requireOperatorAuth);
  app.use('/api/native', nativeRouter);
  app.use('/api/shell', shellRouter);
  app.use('/api/plugins', pluginsRouter);
  app.use('/api/projects', projectsRouter);
  app.use('/api/workflows', workflowsRouter);
  app.use('/api/runtime-libraries', runtimeLibrariesRouter);
  app.use('/api/deployment-status/resources', createResourceHistoryRouter());
  app.use(
    '/api/deployment-status',
    createDeploymentStatusRouter(profile, () => {
      const snapshot = health.getReadiness();
      const maintenance = isLegacyRestorePaused();
      const peers = isLatestDebuggerRelayReady();
      return {
        ready: snapshot.ok && !maintenance && peers,
        state: maintenance ? 'maintenance' : snapshot.state,
        checkedAt: snapshot.checkedAt,
        ...(maintenance || !peers || snapshot.code
          ? { code: maintenance ? 'restore_maintenance' : !peers ? 'ha_debugger_peers_unavailable' : snapshot.code }
          : {}),
      };
    }),
  );
  app.use('/api/app-settings', appSettingsRouter);
  app.use('/api/legacy-restore', legacyRestoreRouter);
  app.use('/api', configRouter);
}

function mountPublishedExecutionRoutes(
  app: Express,
  executionRouters?: ReturnType<typeof createWorkflowExecutionRouters>,
  webAppRouters?: ReturnType<typeof createWebAppRouters>,
): void {
  app.use(
    dispatchDynamicBasePath(
      getPublishedWorkflowsBasePath,
      executionRouters?.publishedWorkflowsRouter ?? publishedWorkflowsRouter,
    ),
  );
  app.use(
    dispatchDynamicBasePath(
      getPublishedWebAppsBasePath,
      webAppRouters?.publishedWebAppsRouter ?? publishedWebAppsRouter,
    ),
  );
  app.use(
    '/internal/workflows',
    executionRouters?.internalPublishedWorkflowsRouter ?? internalPublishedWorkflowsRouter,
  );
}

export function createApiApp(profile = getApiRuntimeProfile(), options: ApiAppOptions = {}): Express {
  const app = express();
  const metrics = options.metrics ?? getStudioMetrics();
  const sessionFactory = options.executionRuntime?.sessionFactory ?? options.workflowSessionFactory;
  const executionRouters = sessionFactory ? createWorkflowExecutionRouters(sessionFactory) : undefined;
  const webAppRouters = options.executionRuntime ? createWebAppRouters(options.executionRuntime) : undefined;

  const fallbackHealth: RuntimeHealthReader = {
    getLiveness: () => ({ ok: true, profile, state: 'ready', checkedAt: null, checks: [] }),
    getReadiness: () => ({ ok: true, profile, state: 'ready', checkedAt: null, checks: [] }),
  };
  const health = options.health ?? fallbackHealth;
  const sendHealth = (snapshot: ReturnType<RuntimeHealthReader['getLiveness']>, res: Response): void => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(snapshot.ok ? 200 : 503).json(snapshot);
  };

  app.use(
    cors((req, callback) => {
      callback(null, createCorsOptions(req));
    }),
  );
  app.use(createRequestCorrelationMiddleware());

  if (metrics.enabled) {
    app.get('/metrics', (_req, res) => sendMetrics(metrics, health, res, options.executionRuntime));
  }

  app.get('/healthz', (_req, res) => {
    const snapshot = health.getLiveness();
    res.setHeader('Cache-Control', 'no-store');
    res.status(snapshot.ok ? 200 : 503).json({ ok: snapshot.ok });
  });
  app.get('/livez', (_req, res) => {
    if (isLegacyRestorePaused() && !isLegacyRestoreWarmup()) {
      res.json({ ok: true, restoreMaintenance: true, restoreWarmup: false });
      return;
    }
    sendHealth(health.getLiveness(), res);
  });
  app.get('/readyz', (_req, res) => {
    if (isLegacyRestorePaused()) {
      if (!isLegacyRestoreWarmup()) res.json({ ok: true, restoreMaintenance: true, restoreWarmup: false });
      else {
        const snapshot = health.getReadiness();
        res.status(snapshot.ok ? 200 : 503).json({ ...snapshot, restoreMaintenance: true, restoreWarmup: true });
      }
      return;
    }
    if (!isLatestDebuggerRelayReady()) {
      res.status(503).json({ ok: false, code: 'ha_debugger_peers_unavailable' });
      return;
    }
    sendHealth(health.getReadiness(), res);
  });

  // Do not count platform probes or Prometheus scrapes as application traffic.
  if (options.retirement)
    app.use(
      '/internal/process-retirement',
      createProcessRetirementRouter(
        options.retirement.owner,
        options.retirement.token,
        options.retirement.readAdmission,
      ),
    );
  if (options.requestWork) app.use(createRequestWorkBarrier(options.requestWork));
  if (process.env.RIVET_HA_CONTROL_PLANE_MODE === 'singleton-overlap' && process.env.RIVET_HA_MAINTENANCE === '1') {
    app.use(
      '/internal/housekeeping/handover',
      requireAuth,
      requireHousekeepingIncarnation,
      asyncHandler(async (req, res) => {
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) {
          res.sendStatus(403);
          return;
        }
        const id = req.get('x-rivet-housekeeping-operation') ?? '';
        if (req.headers.origin || !/^[a-f0-9-]{36}$/.test(id)) {
          res.sendStatus(403);
          return;
        }
        const service = getLegacyRestoreService();
        const restart = req.get('x-rivet-housekeeping-restore-restart') === '1';
        if (restart && req.method !== 'GET') {
          res.sendStatus(405);
          return;
        }
        if (req.method === 'POST') {
          service.beginHousekeepingHandover(id);
          closeHousekeepingAdmission();
        } else if (req.method !== 'GET') {
          res.sendStatus(405);
          return;
        }
        let idle = true;
        try {
          if (restart) await service.assertMayRestart();
          else await service.assertMayRetire();
        } catch {
          idle = false;
        }
        res.set('Cache-Control', 'no-store').json({ protocol: 1, operationId: id, idle });
      }),
    );
  }
  app.use(createMetricsRequestObserver(metrics));

  app.use(vmMigrationRequestBarrier);
  app.use(releaseMaintenanceBarrier);
  app.use(legacyRestoreRequestBarrier);

  app.use(captureAppSettingsSnapshot);

  if (process.env.RIVET_HA_CONTROL_PLANE_MODE && profile !== 'evaluation') {
    app.get(
      '/internal/ha/runtime-contract',
      requireAuth,
      asyncHandler(async (_req, res) => {
        let maintenanceIdle = false;
        let maintenanceReady = false;
        if (ownsMaintenance() && ['control', 'combined'].includes(profile)) {
          try {
            const restore = getLegacyRestoreService();
            maintenanceReady = true;
            await restore.assertMayRetire();
            await projectBundleJobs.assertMayTransfer();
            maintenanceIdle = true;
          } catch {
            /* Busy or uncertain work must block serial bridge adoption. */
          }
        }
        res.set('Cache-Control', 'no-store').json({
          ...getHaRuntimeContract(profile),
          maintenanceIdle,
          maintenanceReady,
          ...(process.env.RIVET_HA_CONTROL_PLANE_MODE === 'singleton-overlap' &&
          process.env.RIVET_HA_MAINTENANCE === '1'
            ? { housekeepingAdmission: getHousekeepingAdmissionState() }
            : {}),
        });
      }),
    );
  }

  // Non-secret, revisioned routing projection. Execution must cold-start without
  // the developer API; this is not an administrative/settings write surface.
  if (isControlPlaneApiProfile(profile) || isPublishedExecutionApiProfile(profile)) {
    app.get('/internal/app-settings/proxy-config', requireAuth, (_req, res) => {
      res.set('Cache-Control', 'no-store');
      res.json(createProxySettingsSnapshot());
    });
  }

  if (isControlPlaneApiProfile(profile) || profile === 'execution') {
    app.use(dispatchDynamicBasePath(getPublishedWebAppsBasePath, webAppOAuthRouter));
  }

  if (isControlPlaneApiProfile(profile)) {
    mountControlPlaneRoutes(app, profile, health, executionRouters, webAppRouters);
  }

  if (isPublishedExecutionApiProfile(profile)) {
    mountPublishedExecutionRoutes(app, executionRouters, webAppRouters);
  }

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
    // A receive deadline may already have sent 408 before a body reader rejects.
    // Let an ended response flush; abort a partial response without writing twice.
    if (res.headersSent) {
      if (!res.writableEnded) res.destroy();
      return;
    }
    const response = getApiErrorResponse(err);
    if (response.status >= 500) {
      if (
        matchesPath(req.path, '/api/app-settings/local-upgrade') ||
        matchesPath(req.path, '/api/app-settings/vm-migration') ||
        matchesPath(req.path, '/api/legacy-restore')
      ) {
        // Parsers and storage drivers may embed source values, SQL or provider
        // credentials in errors. Keep operator diagnostics in fixed vocabulary
        // even when failure happens before the durable copy job starts.
        const code = localUpgradeFailure('preflight', err).code;
        response.body = {
          error: 'Storage operation failed. Check source integrity and reload status before retrying.',
          code,
        };
        console.error('[' + getRequestCorrelationId(req) + '] Storage operator API error:', { code });
      } else {
        console.error('[' + getRequestCorrelationId(req) + '] Unhandled API error:', err);
      }
    }
    const retryAfterSeconds = (err as { retryAfterSeconds?: unknown }).retryAfterSeconds;
    if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds)) {
      res.setHeader('Retry-After', String(Math.max(0, Math.ceil(retryAfterSeconds))));
    }
    const send = () => {
      res.status(response.status).json(response.body);
    };
    if ((err as { closeConnection?: unknown }).closeConnection === true || !res.shouldKeepAlive) {
      sendRejectedBodyResponse(req, res, send);
    } else send();
  });

  return app;
}
