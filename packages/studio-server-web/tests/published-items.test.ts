import assert from 'node:assert/strict';
import test from 'node:test';
import type { HostedRouteConfig, WorkflowProjectItem } from '../dashboard/types';
import { getPublishedItems, getPublishedRouteLabel } from '../dashboard/publishedItems';
import {
  buildWorkflowPublicationReferences,
  getWorkflowProjectContribution,
  getWorkflowProjectEndpointStatus,
  getWorkflowProjectEndpointSummaryStatus,
  getWorkflowProjectPublicationStatus,
  getWorkflowProjectSummaryStatus,
} from '../dashboard/workflowProjectPublicationStatus';

const routeConfig: HostedRouteConfig = {
  executorWsUrl: '',
  remoteDebuggerDefaultWs: '',
  publishedWorkflowsBasePath: '/workflows/',
  latestWorkflowsBasePath: '/workflows-latest',
  internalPublishedWorkflowsBaseUrl: 'http://execution.test:8181/internal/workflows',
  publishedAppsBasePath: '/apps/',
  latestAppsBasePath: '/apps-latest',
  webAppsAuthMode: 'none',
};

void test('saved reference lists include bundle members, deduplicate targets, and require the current revision', () => {
  for (const status of ['unpublished', 'published', 'unpublished_changes'] as const) {
    const owner = project('owner', 'Owner', { status, endpointName: '', lastPublishedAt: null, publishedWebApps: [] });
    owner.revisionId = 'saved-current';
    owner.bundleId = 'bundle';
    const target = { ...project('target', 'Target', owner.settings), bundleId: 'bundle' };
    const dependency = { projectId: 'target', name: 'Target', relativePath: 'Target.rivet-project' };
    const overview = {
      complete: true,
      endpoints: [],
      bundles: [],
      savedProjects: [
        { projectId: 'owner', revisionId: 'saved-current', complete: true, projects: [dependency, dependency] },
      ],
    };
    assert.deepEqual(
      buildWorkflowPublicationReferences([owner, target], overview, false).savedReferencesByProject.get('owner')
        ?.projects,
      [dependency],
    );
    owner.revisionId = 'replacement';
    assert.equal(
      buildWorkflowPublicationReferences([owner, target], overview, false).savedReferencesByProject.has('owner'),
      false,
    );
  }
});

void test('published apps contribute independently of endpoints and merge reference diagnostics by project', () => {
  const owner = project('app-owner', 'App owner', {
    status: 'unpublished',
    endpointName: '',
    lastPublishedAt: null,
    publishedWebApps: ['app', 'other-app'].map((uiGraphId) => ({
      uiGraphId,
      uiGraphName: uiGraphId,
      slug: uiGraphId,
      publishedAt: '2026-09-15T00:00:00.000Z',
      allowedEmails: [],
    })),
  });
  const target = project('target', 'Target', {
    status: 'unpublished',
    endpointName: '',
    lastPublishedAt: null,
    publishedWebApps: [],
  });
  const dependency = {
    projectId: 'target',
    name: 'Target',
    relativePath: target.relativePath,
    changed: false,
    unavailable: false,
  };
  const overview = {
    complete: true,
    bundles: [],
    endpoints: [],
    webApps: [
      { projectId: owner.id, uiGraphId: 'app', coverage: 'complete' as const, dependencies: [dependency] },
      { projectId: owner.id, uiGraphId: 'other-app', coverage: 'complete' as const, dependencies: [dependency] },
    ],
  };
  let references = buildWorkflowPublicationReferences([owner, target], overview, false);
  assert.equal(getWorkflowProjectContribution(target, references)?.status, 'published');
  assert.equal(getWorkflowProjectSummaryStatus(target, references).text, 'Contributes to published');
  assert.deepEqual(references.callersByDependency.get('target'), new Set([owner.id]));
  assert.equal(getWorkflowProjectPublicationStatus(owner, references), 'published');
  overview.webApps[0]!.dependencies = [{ ...dependency, changed: true, unavailable: true }];
  references = buildWorkflowPublicationReferences([owner, target], overview, false);
  assert.equal(getWorkflowProjectContribution(target, references)?.status, 'changed');
  assert.equal(references.changedByCaller.get(owner.id)?.length, 1);
  assert.equal(getWorkflowProjectPublicationStatus(owner, references), 'unpublished_changes');
  assert.deepEqual(
    getPublishedItems([owner], routeConfig, references).map((item) => [item.label, item.status]),
    [
      ['app', 'unpublished_changes'],
      ['other-app', 'published'],
    ],
  );
  owner.settings.status = 'published';
  owner.settings.endpointName = 'independent-endpoint';
  assert.equal(getWorkflowProjectEndpointStatus(owner, references), 'published');
  assert.equal(getWorkflowProjectEndpointSummaryStatus(owner, references).text, 'Published');
  assert.equal(getWorkflowProjectEndpointSummaryStatus(owner, references).notice, null);
  const endpointChanges = buildWorkflowPublicationReferences(
    [owner, target],
    {
      ...overview,
      endpoints: [{ projectId: owner.id, coverage: 'complete', dependencies: [{ ...dependency, changed: true }] }],
      webApps: overview.webApps.map((app) => ({ ...app, dependencies: [dependency] })),
    },
    false,
  );
  assert.equal(getWorkflowProjectContribution(target, endpointChanges)?.status, 'changed');
  assert.deepEqual(endpointChanges.callersByDependency.get('target'), new Set([owner.id]));
  assert.equal(getWorkflowProjectEndpointStatus(owner, endpointChanges), 'unpublished_changes');
  assert.ok(
    getPublishedItems([owner], routeConfig, endpointChanges)
      .filter((item) => item.kind === 'web-app')
      .every((item) => item.status === 'published'),
  );
  owner.settings.publishedWebApps = [];
  references = buildWorkflowPublicationReferences([owner, target], overview, false);
  assert.equal(
    getWorkflowProjectContribution(target, references),
    null,
    'A stale overview cannot revive an unpublished app.',
  );
  assert.equal(references.callersByDependency.has('target'), false);
});

void test('complete live legacy references do not bypass capture safeguards or warn that consumers are missing', () => {
  const owner = project('legacy-owner', 'Legacy owner', {
    status: 'published',
    endpointName: 'legacy',
    lastPublishedAt: null,
    publishedWebApps: [],
  });
  const dependency = {
    projectId: 'target',
    name: 'Target',
    relativePath: 'target.rivet-project',
    changed: false,
    unavailable: false,
  };
  const endpoint = {
    projectId: owner.id,
    coverage: 'project-only' as const,
    referenceCoverage: 'complete' as const,
    canCaptureRelease: true,
    dependencies: [dependency],
  };
  const overview = { complete: true, bundles: [], endpoints: [endpoint], webApps: [] };
  const references = buildWorkflowPublicationReferences([owner], overview, false);
  assert.equal(references.isContributionListIncomplete('target'), false);
  assert.deepEqual(references.callersByDependency.get('target'), new Set([owner.id]));
  assert.equal(references.markerByProject.get('target'), 'published');
  assert.equal(getWorkflowProjectSummaryStatus(owner, references).notice, 'Update this endpoint to track dependencies');
  assert.equal(references.unverifiedByEndpoint.has(owner.id), true);
  assert.equal(
    buildWorkflowPublicationReferences(
      [owner],
      {
        ...overview,
        endpoints: [{ ...endpoint, referenceCoverage: undefined, dependencies: [] }],
      },
      false,
    ).isContributionListIncomplete('target'),
    true,
  );
  owner.settings.publishedWebApps = [
    {
      uiGraphId: 'app',
      uiGraphName: 'App',
      slug: 'app',
      publishedAt: '',
      allowedEmails: [],
    },
  ];
  assert.equal(
    buildWorkflowPublicationReferences([owner], overview, false).isContributionListIncomplete('target'),
    true,
    'An older API that omits an active app must not advertise a complete consumer list.',
  );
});

void test('consumer-list completeness is scoped to the target without hiding unknown callers or publication limits', () => {
  const owner = project('owner', 'Owner', {
    status: 'published',
    endpointName: 'owner',
    lastPublishedAt: null,
    publishedWebApps: [],
  });
  const appOwner = project('app-owner', 'App owner', {
    status: 'unpublished',
    endpointName: '',
    lastPublishedAt: null,
    publishedWebApps: [{ uiGraphId: 'app', uiGraphName: 'App', slug: 'app', publishedAt: '', allowedEmails: [] }],
  });
  const dependency = { projectId: 'target', name: 'Target', relativePath: null, changed: false, unavailable: false };
  const endpoint = { projectId: owner.id, coverage: 'project-only' as const, dependencies: [dependency] };
  const app = { projectId: appOwner.id, uiGraphId: 'app', coverage: 'complete' as const, dependencies: [] };
  const projects = [owner, appOwner];
  const overview = { complete: false, publicationsComplete: true, bundles: [], endpoints: [endpoint], webApps: [app] };
  const knownCaller = buildWorkflowPublicationReferences(projects, overview, true);
  assert.equal(knownCaller.isContributionListIncomplete('target'), false);
  assert.equal(knownCaller.isContributionListIncomplete('another-target'), true);
  assert.equal(knownCaller.unverifiedByEndpoint.has(owner.id), true, 'Publication verification stays independent.');
  const unknownApp = { ...app, coverage: 'project-only' as const };
  assert.equal(
    buildWorkflowPublicationReferences(
      projects,
      { ...overview, webApps: [unknownApp] },
      true,
    ).isContributionListIncomplete('target'),
    true,
    'An unverified app could add another owning project.',
  );
  assert.equal(
    buildWorkflowPublicationReferences(
      projects,
      {
        ...overview,
        webApps: [{ ...unknownApp, dependencies: [dependency] }],
      },
      true,
    ).isContributionListIncomplete('target'),
    false,
    'Every unverified owner is already a confirmed consumer.',
  );
  for (const publicationsComplete of [false, undefined]) {
    assert.equal(
      buildWorkflowPublicationReferences(
        projects,
        { ...overview, publicationsComplete },
        true,
      ).isContributionListIncomplete('target'),
      true,
      'Truncated or older incomplete responses cannot establish a complete list.',
    );
  }
  assert.equal(
    buildWorkflowPublicationReferences(projects, { ...overview, webApps: [] }, true).isContributionListIncomplete(
      'target',
    ),
    true,
    'A missing active app still invalidates the reported inventory.',
  );
});

void test('unverified apps do not manufacture green markers or endpoint capture advice', () => {
  const owner = project('app-owner', 'App owner', {
    status: 'published',
    endpointName: 'owner',
    lastPublishedAt: null,
    publishedWebApps: [
      { uiGraphId: 'app', uiGraphName: 'App', slug: 'app', publishedAt: '2026-09-15T00:00:00.000Z', allowedEmails: [] },
    ],
  });
  const references = buildWorkflowPublicationReferences(
    [owner],
    {
      complete: false,
      bundles: [],
      endpoints: [{ projectId: owner.id, coverage: 'complete', canCaptureRelease: true, dependencies: [] }],
      webApps: [
        {
          projectId: owner.id,
          uiGraphId: 'app',
          coverage: 'project-only',
          dependencies: [
            { projectId: 'target', name: 'Target', relativePath: null, changed: false, unavailable: false },
          ],
        },
      ],
    },
    true,
  );
  assert.equal(references.markerByProject.size, 0);
  assert.equal(references.isContributionListIncomplete('target'), true);
  assert.equal(getWorkflowProjectSummaryStatus(owner, references).notice, 'Dependencies unverified');
  assert.equal(getWorkflowProjectEndpointStatus(owner, references), 'published');
});

void test('failed or incomplete overview reads leave app-only publications explicitly unverified', () => {
  const owner = project('app-only', 'App only', {
    status: 'unpublished',
    endpointName: '',
    lastPublishedAt: null,
    publishedWebApps: [
      { uiGraphId: 'app', uiGraphName: 'App', slug: 'app', publishedAt: '2026-09-15T00:00:00.000Z', allowedEmails: [] },
    ],
  });
  for (const overview of [undefined, { complete: false, endpoints: [], bundles: [] }]) {
    const references = buildWorkflowPublicationReferences([owner], overview, true);
    assert.equal(references.unverifiedByCaller.has(owner.id), true);
    assert.equal(getWorkflowProjectSummaryStatus(owner, references).notice, 'Dependencies unverified');
    assert.equal(references.markerByProject.size, 0);
    assert.equal(getWorkflowProjectEndpointStatus(owner, references), 'unpublished');
  }
});

void test('a shared dependency can retain both a confirmed edit and an unavailable selection', () => {
  const owner = project('owner', 'Owner', {
    status: 'published',
    endpointName: 'owner',
    lastPublishedAt: null,
    publishedWebApps: [
      { uiGraphId: 'app', uiGraphName: 'App', slug: 'app', publishedAt: '2026-09-15T00:00:00.000Z', allowedEmails: [] },
    ],
  });
  const changed = {
    projectId: 'shared',
    name: 'Shared',
    relativePath: 'shared.rivet-project',
    changed: true,
    unavailable: false,
  };
  const references = buildWorkflowPublicationReferences(
    [owner],
    {
      complete: true,
      bundles: [],
      endpoints: [{ projectId: owner.id, coverage: 'complete', dependencies: [changed] }],
      webApps: [
        {
          projectId: owner.id,
          uiGraphId: 'app',
          coverage: 'complete',
          dependencies: [{ ...changed, unavailable: true }],
        },
      ],
    },
    false,
  );
  assert.equal(references.changedByCaller.get(owner.id)?.length, 1);
  const summary = getWorkflowProjectSummaryStatus(owner, references);
  assert.equal(summary.referenceText, '1 referenced project');
  assert.equal(summary.notice, '1 referenced project is unavailable');
  assert.equal(references.markerByProject.get('shared'), 'changed');
  assert.equal(changed.unavailable, false, 'Aggregation does not mutate endpoint evidence.');
});

void test('one endpoint preserves a changed selection when another selector is unavailable', () => {
  const owner = project('owner', 'Owner', {
    status: 'published',
    endpointName: 'owner',
    lastPublishedAt: null,
    publishedWebApps: [],
  });
  for (const savedRevisionId of ['changed-latest', 'captured-latest', null]) {
    const references = buildWorkflowPublicationReferences(
      [owner],
      {
        complete: true,
        bundles: [],
        endpoints: [
          {
            projectId: owner.id,
            coverage: 'complete',
            dependencies: [
              {
                projectId: 'shared',
                name: 'Shared',
                relativePath: 'shared.rivet-project',
                changed: true,
                unavailable: true,
                revisions: [
                  { selector: 'latest', activeRevisionId: 'captured-latest', savedRevisionId },
                  { selector: 'published', activeRevisionId: 'captured-published', savedRevisionId: null },
                ],
              },
            ],
          },
        ],
      },
      false,
    );
    const expected = savedRevisionId === 'changed-latest' ? '1 referenced project' : null;
    assert.equal(getWorkflowProjectSummaryStatus(owner, references).referenceText, expected);
    assert.equal(getWorkflowProjectEndpointSummaryStatus(owner, references).referenceText, expected);
  }
});

void test('summary text separates saved local changes from distinct changed referenced projects', () => {
  for (const [ownStatus, count, expectedText, expectedReferences] of [
    ['published', 0, 'Published', null],
    ['unpublished_changes', 0, 'Unpublished changes', null],
    ['published', 1, 'Unpublished changes', '1 referenced project'],
    ['published', 3, 'Unpublished changes', '3 referenced projects'],
    ['unpublished_changes', 1, 'Unpublished changes here and', '1 referenced project'],
    ['unpublished_changes', 3, 'Unpublished changes here and', '3 referenced projects'],
  ] as const) {
    const owner = project('owner', 'Owner', {
      status: ownStatus,
      endpointName: 'owner',
      lastPublishedAt: null,
      publishedWebApps: [],
    });
    const references = buildWorkflowPublicationReferences([owner], null, false);
    const dependencies = Array.from({ length: count }, (_, index) => ({
      projectId: `dependency-${index}`,
      name: `Dependency ${index}`,
      relativePath: null,
      changed: true,
      unavailable: false,
    }));
    // Multiple call sites must not inflate the displayed project count.
    references.changedByCaller.set('owner', [...dependencies, ...dependencies]);
    const summary = getWorkflowProjectSummaryStatus(owner, references);
    assert.equal(summary.text, expectedText);
    assert.equal(summary.referenceText, expectedReferences);
    assert.equal(summary.tone, ownStatus === 'published' && count === 0 ? 'published' : 'unpublished_changes');
    assert.equal(owner.settings.status, ownStatus);
  }
});

void test('summary preserves contribution-only, dual-status, and unpublished project states', () => {
  const owner = project('owner', 'Owner', {
    status: 'unpublished',
    endpointName: '',
    lastPublishedAt: null,
    publishedWebApps: [],
  });
  const references = buildWorkflowPublicationReferences([owner], null, false);
  assert.equal(getWorkflowProjectSummaryStatus(owner, references).text, 'Unpublished');
  for (const marker of ['published', 'changed'] as const) {
    references.markerByProject.set('owner', marker);
    const summary = getWorkflowProjectSummaryStatus(owner, references);
    assert.equal(
      summary.text,
      marker === 'published' ? 'Contributes to published' : 'Contributes to unpublished changes',
    );
    assert.equal(summary.contributionOnly, true);
    assert.equal(summary.secondaryContribution, null);
  }
  owner.settings.status = 'published';
  const dual = getWorkflowProjectSummaryStatus(owner, references);
  assert.equal(dual.text, 'Published');
  assert.equal(dual.contributionOnly, false);
  assert.equal(dual.secondaryContribution?.label, 'Contributes to unpublished changes');
});

void test('summary includes owned web-app changes and does not call missing dependencies confirmed edits', () => {
  const owner = project('owner', 'Owner', {
    status: 'published',
    publicationStatus: 'unpublished_changes',
    endpointName: 'owner',
    lastPublishedAt: null,
    publishedWebApps: [],
  });
  const references = buildWorkflowPublicationReferences([owner], null, false);
  const missing = {
    projectId: 'missing',
    name: 'Missing',
    relativePath: null,
    changed: true,
    unavailable: true,
  };
  references.changedByCaller.set('owner', [missing, missing]);
  const local = getWorkflowProjectSummaryStatus(owner, references);
  assert.equal(local.text, 'Unpublished changes');
  assert.equal(local.referenceText, null);
  assert.equal(local.notice, '1 referenced project is unavailable');
  delete owner.settings.publicationStatus;
  const unavailable = getWorkflowProjectSummaryStatus(owner, references);
  assert.equal(unavailable.text, 'Referenced project unavailable');
  assert.equal(unavailable.tone, 'unpublished_changes');
  references.changedByCaller.clear();
  references.unverifiedByCaller.add('owner');
  assert.equal(getWorkflowProjectSummaryStatus(owner, references).notice, 'Dependencies unverified');
  references.canCaptureRelease.add('owner');
  references.unverifiedByEndpoint.add('owner');
  assert.equal(getWorkflowProjectSummaryStatus(owner, references).notice, 'Update this endpoint to track dependencies');
});

void test('endpoint status text can retain its own publication scope independently of web apps', () => {
  const owner = project('owner', 'Owner', {
    status: 'unpublished',
    publicationStatus: 'published',
    endpointName: '',
    lastPublishedAt: null,
    publishedWebApps: [],
  });
  assert.equal(getWorkflowProjectSummaryStatus(owner).text, 'Published');
  assert.equal(getWorkflowProjectSummaryStatus(owner, null, owner.settings.status).text, 'Unpublished');
  owner.settings.status = 'published';
  owner.settings.publicationStatus = 'unpublished_changes';
  const references = buildWorkflowPublicationReferences([owner], null, false);
  references.changedByCaller.set('owner', [
    {
      projectId: 'dependency',
      name: 'Dependency',
      relativePath: null,
      changed: true,
      unavailable: false,
    },
  ]);
  assert.equal(getWorkflowProjectSummaryStatus(owner, references).text, 'Unpublished changes here and');
  assert.equal(getWorkflowProjectSummaryStatus(owner, references, owner.settings.status).text, 'Unpublished changes');
});

void test('published route labels shorten only same-origin routes and preserve encoded paths', () => {
  for (const [route, label] of [
    ['/custom/workflows/test', 'custom/workflows/test'],
    ['/apps/a%20b?mode=view#result', 'apps/a%20b?mode=view#result'],
    ['https://rivet.test/apps/test', 'apps/test'],
    ['http://api/internal/workflows/test', 'http://api/internal/workflows/test'],
    ['//other.test/apps/test', 'https://other.test/apps/test'],
    ['http://[', 'http://['],
  ])
    assert.equal(getPublishedRouteLabel(route!, 'https://rivet.test'), label);
});

function project(id: string, name: string, settings: WorkflowProjectItem['settings']): WorkflowProjectItem {
  return {
    id,
    name,
    fileName: `${name}.rivet-project`,
    relativePath: `${name}.rivet-project`,
    absolutePath: `/workflows/${name}.rivet-project`,
    updatedAt: '2026-09-16T00:00:00.000Z',
    settings,
  };
}

void test('projects share saved dependency status without changing their catalog records or web app status', () => {
  const caller = {
    ...project('caller-path', 'Caller', {
      status: 'published',
      publicationStatus: 'published',
      endpointName: 'caller',
      lastPublishedAt: null,
      publishedWebApps: [
        { uiGraphId: 'app', uiGraphName: 'Console', slug: 'console', publishedAt: '', allowedEmails: [] },
      ],
    }),
    projectMetadataId: 'caller-id',
  };
  const peer = project('peer', 'Peer', {
    status: 'unpublished_changes',
    endpointName: 'peer',
    lastPublishedAt: null,
    publishedWebApps: [],
  });
  const dependency = { projectId: 'shared', name: 'Shared', relativePath: 'shared.rivet-project', unavailable: false };
  const overview = {
    complete: true,
    bundles: [],
    webApps: [{ projectId: 'caller-id', uiGraphId: 'app', coverage: 'complete' as const, dependencies: [] }],
    endpoints: [
      {
        projectId: 'caller-id',
        coverage: 'complete' as const,
        dependencies: [{ ...dependency, changed: true }],
      },
      {
        projectId: 'peer',
        coverage: 'complete' as const,
        dependencies: [
          { ...dependency, changed: false },
          { ...dependency, projectId: 'unchanged', changed: false },
        ],
      },
    ],
  };
  const projects = [caller, peer];
  const references = buildWorkflowPublicationReferences(projects, overview, false);

  assert.equal(getWorkflowProjectEndpointStatus(caller, references), 'unpublished_changes');
  assert.equal(getWorkflowProjectPublicationStatus(caller, references), 'unpublished_changes');
  assert.equal(references.markerByProject.get('shared'), 'changed');
  assert.equal(references.markerByProject.get('unchanged'), 'published');
  assert.deepEqual(references.callersByDependency.get('shared'), new Set(['caller-id', 'peer']));
  assert.deepEqual(references.callersByDependency.get('unchanged'), new Set(['peer']));
  assert.equal(references.isContributionListIncomplete('shared'), false);
  const shared = { ...peer, projectMetadataId: 'shared' };
  assert.deepEqual(getWorkflowProjectContribution(shared, references), {
    status: 'changed',
    label: 'Contributes to unpublished changes',
  });
  assert.equal(getWorkflowProjectPublicationStatus(shared, references), 'unpublished_changes');
  assert.deepEqual(getWorkflowProjectContribution({ ...shared, projectMetadataId: 'unchanged' }, references), {
    status: 'published',
    label: 'Contributes to published',
  });
  assert.equal(getWorkflowProjectContribution(caller, references), null);
  assert.equal(getWorkflowProjectContribution(shared, null), null);
  assert.deepEqual(
    getPublishedItems([caller], routeConfig, references).map((item) => [item.kind, item.status]),
    [
      ['endpoint', 'unpublished_changes'],
      ['web-app', 'published'],
    ],
  );
  assert.equal(caller.settings.status, 'published');
  assert.equal(buildWorkflowPublicationReferences([], overview, false).callersByDependency.size, 0);
  peer.settings.status = 'unpublished';
  assert.deepEqual(
    buildWorkflowPublicationReferences(projects, overview, false).callersByDependency.get('shared'),
    new Set(['caller-id']),
  );
});

void test('lists every published endpoint and web app with its owning project and route', () => {
  const endpointAndApp = project('alpha', 'Alpha', {
    status: 'unpublished_changes',
    publicationStatus: 'unpublished_changes',
    endpointName: 'alpha endpoint',
    lastPublishedAt: '2026-09-15T00:00:00.000Z',
    publishedWebApps: [
      {
        uiGraphId: 'alpha-app',
        uiGraphName: 'Alpha console',
        slug: 'alpha-app',
        publishedAt: '2026-09-15T00:00:00.000Z',
        allowedEmails: [],
        status: 'published',
      },
    ],
  });
  const appOnly = project('beta', 'Beta', {
    status: 'unpublished',
    publicationStatus: 'published',
    endpointName: 'unpublished-endpoint-draft',
    lastPublishedAt: null,
    publishedWebApps: [
      {
        uiGraphId: 'beta-app',
        uiGraphName: 'Beta portal',
        slug: 'beta portal',
        publishedAt: '2026-09-15T00:00:00.000Z',
        allowedEmails: [],
        status: 'unpublished_changes',
      },
    ],
  });

  const items = getPublishedItems([appOnly, endpointAndApp], routeConfig);

  assert.deepEqual(
    items.map((item) => ({
      kind: item.kind,
      label: item.label,
      project: item.project.name,
      route: item.route,
      status: item.status,
    })),
    [
      {
        kind: 'endpoint',
        label: 'alpha endpoint',
        project: 'Alpha',
        route: '/workflows/alpha%20endpoint',
        status: 'unpublished_changes',
      },
      {
        kind: 'web-app',
        label: 'Alpha console',
        project: 'Alpha',
        route: '/apps/alpha-app',
        status: 'published',
      },
      {
        kind: 'web-app',
        label: 'Beta portal',
        project: 'Beta',
        route: '/apps/beta%20portal',
        status: 'unpublished_changes',
      },
    ],
  );
});

void test('omits unpublished endpoint drafts and projects without publications', () => {
  const unpublished = project('draft', 'Draft', {
    status: 'unpublished',
    publicationStatus: 'unpublished',
    endpointName: 'draft-endpoint',
    lastPublishedAt: null,
    publishedWebApps: [],
  });

  assert.deepEqual(getPublishedItems([unpublished], routeConfig), []);
});

void test('aggregate fallback preserves web-app freshness without changing endpoint status', () => {
  for (const status of ['published', 'unpublished_changes', undefined] as const) {
    const appOnly = project('app-only', 'App only', {
      status: 'unpublished',
      endpointName: 'draft',
      lastPublishedAt: null,
      publishedWebApps: [
        {
          uiGraphId: 'app',
          uiGraphName: 'App',
          slug: 'app',
          publishedAt: '2026-09-15T00:00:00.000Z',
          allowedEmails: [],
          status,
        },
      ],
    });
    assert.equal(getWorkflowProjectPublicationStatus(appOnly), status ?? 'published');
    assert.equal(appOnly.settings.status, 'unpublished');
    assert.deepEqual(
      getPublishedItems([appOnly], routeConfig).map((item) => item.kind),
      ['web-app'],
    );
  }
});

void test('treats a published web app from an older tree response as published', () => {
  const legacyTreeProject = project('legacy', 'Legacy', {
    status: 'unpublished',
    endpointName: '',
    lastPublishedAt: null,
    publishedWebApps: [
      {
        uiGraphId: 'legacy-app',
        uiGraphName: 'Legacy app',
        slug: 'legacy-app',
        publishedAt: '2026-09-15T00:00:00.000Z',
        allowedEmails: [],
      },
    ],
  });

  assert.equal(getPublishedItems([legacyTreeProject], routeConfig)[0]?.status, 'published');
});

void test('lists the live endpoint name and private route without changing web app routes', () => {
  const changed = project('private', 'Private', {
    status: 'unpublished_changes',
    endpointName: 'renamed-draft',
    publishedEndpointName: 'still-live',
    endpointAccess: 'internal',
    lastPublishedAt: '2026-09-15T00:00:00.000Z',
    publishedWebApps: [
      {
        uiGraphId: 'app',
        uiGraphName: 'Public app',
        slug: 'public-app',
        publishedAt: '2026-09-15T00:00:00.000Z',
        allowedEmails: [],
        status: 'published',
      },
    ],
  });

  const items = getPublishedItems([changed], routeConfig);
  assert.deepEqual(
    items.map(({ kind, label, route }) => ({ kind, label, route })),
    [
      { kind: 'endpoint', label: 'still-live', route: 'http://execution.test:8181/internal/workflows/still-live' },
      { kind: 'web-app', label: 'Public app', route: '/apps/public-app' },
    ],
  );
});
