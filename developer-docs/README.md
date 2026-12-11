# Rivet Developer Docs

[Studio Server releases: deploy, roll back and restore](./studio-server/release.md). Legacy qualification plans are archived.

Maintainer-facing documentation for the current Rivet 2 monorepo.

Start here when changing architecture, runtime behavior, package boundaries, build
contracts, or source layout. User-facing docs live under `packages/docs/docs`.

For a behavior-preserving refactor, start with the
[Refactor Baseline And Verification](./REFACTOR-BASELINE.md). It maps ownership,
observable invariants, regression suites, manual scenarios, and evidence limits.
For the 2026-10-24 editor execution-routing consolidation specifically, use the
[current functional baseline](./EXECUTION-ROUTING-BEHAVIOR-BASELINE.md) before
the [proposed plan](./studio-server/execution-routing-refactoring-plan.md).
For the current editor, Evaluation workspace and Core execution-state owners,
use [Execution And Evaluation Ownership](./EXECUTION-REFACTOR-ACCEPTANCE.md).
Its inheritance matrix describes implemented boundaries, not a proposal to move
execution into another engine or transport manager.
The [documentation audit](./DOCUMENTATION-AUDIT.md) records the dated review
baseline, later source reconciliations and remaining verification obligations;
it is not a certificate that all current runtime/deployment gates passed.

## Core Docs

- [Overview](./OVERVIEW.md)
- [Package Boundaries](./PACKAGES.md)
- [Repo File Tree](./REPO-FILE-TREE.md)
- [Build And CI](./BUILD-AND-CI.md)
- [App Architecture](./APP-ARCHITECTURE.md)
- [GitHub Pages Promo Demo Host](./PROMO-DEMO-HOST.md)
- [Core Engine](./CORE-ENGINE.md)
- [Execution Data Flow](./EXECUTION-DATA-FLOW.md)
- [Execution And Evaluation Ownership](./EXECUTION-REFACTOR-ACCEPTANCE.md)
- [Editor Workspace State](./EDITOR-WORKSPACE-STATE.md)
- [Monaco And Editor Surfaces](./MONACO-EDITOR-SURFACES.md)
- [Canvas Interactions](./CANVAS-INTERACTIONS.md)
- [Execution Identity And Snapshots](./EXECUTION-IDENTITY-AND-SNAPSHOTS.md)
- [Execution Routing: Pre-refactor Functional Baseline](./EXECUTION-ROUTING-BEHAVIOR-BASELINE.md)
- [Run Activity](./RUN-ACTIVITY.md)
- [Hosted And Web App Contracts](./HOSTED-WEB-APP-CONTRACTS.md)
- [Provider-neutral Knowledge Source API](./KNOWLEDGE-SOURCE-API.md)
- [LLM Chat V2 Contract](./LLM-CHAT-V2-CONTRACT.md)
- [LLM Profile Suspension](./LLM-PROFILE-CIRCUIT-BREAKER.md)
- [Evaluations](./EVALUATIONS.md)
- [Building Complex Rivet Projects With An AI Agent](./AI-ASSISTED-PROJECT-AUTHORING.md)
- [Transactional Graph Builder Domain](./GRAPH-BUILDER-DOMAIN.md)
- [Graph Builder Evaluation](./GRAPH-BUILDER-EVALUATION.md)
- [Plugin System](./PLUGIN-SYSTEM.md)
- [Unreachable Graph Detection](./UNREACHABLE-GRAPH-DETECTION.md)

## Studio Server

Studio Server is part of this monorepo: its private workspaces live under
`packages/studio-server-*`, and deployment assets live under `deploy/studio-server/`.
Use the [deployment guide](../deploy/studio-server/README.md) for setup and launch
commands; the guides below describe implementation and verification.

- [Architecture](./studio-server/architecture.md)
- [Repository Structure](./studio-server/repo-structure.md)
- [Development And Verification](./studio-server/development.md)
- [Access And Routing](./studio-server/access-and-routing.md)
- [Shared OAuth Mechanics Refactor And Verification](./studio-server/oauth-mechanics-refactor-plan.md)
- [HTTP Body Admission: Implementation And Validation](./studio-server/http-body-admission-queue-plan.md)
- [Published Endpoint Admission Before Project Preparation](./studio-server/published-endpoint-admission-plan.md)
- [HTTP Call Response Cleanup: Implementation And Validation](./studio-server/http-call-response-cleanup-plan.md)
- [HTTP Callback Capacity And Diagnostics Plan (Proposed)](./studio-server/http-callback-capacity-plan.md)
- [Web-app HTTP Separation Plan](./studio-server/web-app-http-separation-plan.md)
- [Recording HTTP Separation Plan](./studio-server/recording-http-separation-plan.md)
- [Publication HTTP Separation Plan](./studio-server/publication-http-separation-plan.md)
- [Project Publication Review Refactor](./studio-server/project-publication-review-refactor-plan.md)
- [App Settings HTTP Separation Plan](./studio-server/app-settings-http-separation-plan.md)
- [Evaluation HTTP Separation Plan](./studio-server/evaluation-http-separation-plan.md)
- [Hosted Evaluation Persistence Refactor](./studio-server/hosted-evaluation-persistence-refactor-plan.md)
- [Hosted Recording Transition Repair Plan](./studio-server/hosted-recording-transition-repair-plan.md)
- [Bundle Actions Separation Plan](./studio-server/bundle-actions-separation-plan.md)
- [Bundle Merge Controller Refactor And Verification](./studio-server/bundle-merge-controller-refactor-plan.md)
- [Editor Bridge](./studio-server/editor-bridge.md)
- [Workflow Publication](./studio-server/workflow-publication.md)
- [Workflow Events](./studio-server/workflow-events.md)
- [Workflow Events: Implementation And Qualification Plan](./studio-server/workflow-events-plan.md)
- [Combine Events in the Query Builder and Release Qualification](./studio-server/workflow-events-combine-plan.md)
- [Recording Search Performance And Scope](./studio-server/recording-search-performance.md)
- [Run Recordings Controller Refactor And Verification](./studio-server/run-recordings-controller-refactor-plan.md)
- [Scheduled Runs](./studio-server/scheduled-runs.md)
- [Scheduled Runs Controller Refactor And Verification](./studio-server/scheduled-runs-refactor-plan.md)
- [Recording Memory Accounting And Serialization Assessment](./studio-server/recording-memory-and-serialization-plan.md)
- [Current Recording Readiness And Latency Assessment](./studio-server/recording-latency-repair-plan.md)
- [Recording Performance Investigation History](./studio-server/recording-performance-completion-plan.md)
- [Rejected Combined Recording Preparation Assessment](./studio-server/recording-combined-preparation-plan.md)
- [Rejected Recording Encoder Worker Assessment](./studio-server/recording-encoder-worker-plan.md)
- [Runtime Libraries](./studio-server/runtime-libraries.md)
- [Local Metadata SQLite Upgrade And Recovery](./studio-server/local-metadata-upgrade.md)
- [Local Storage Upgrade Screen Refactor Plan](./studio-server/local-storage-upgrade-screen-refactor-plan.md)
- [Restored-Backup Rehearsal](./studio-server/local-metadata-backup-rehearsal.md)
- [VM To Managed PostgreSQL/S3 Migration](./studio-server/vm-to-managed-migration.md)
- [Published Web-App Browser Storage](./studio-server/web-app-browser-storage.md)
- [Deployment Status UI](./studio-server/deployment-status.md)
- [Kubernetes And Operational Gates](./studio-server/kubernetes.md)
- [Mistakes And Misconceptions](./studio-server/mistakes-and-misconceptions.md)

## Refactor Tracking

- [Refactor History](../refactor-history.md)
- [Studio Server Refactor History](./studio-server/refactor-history.md)
- [Monorepo Migration](./studio-server/monorepo-migration.md)
- [Implemented CodeRunner Plan And Measurements](./studio-server/wrapper-managed-code-runner-speed-plan.md)
- [Completed Recording UI Cleanup Plan](./studio-server/recordings-ui-cleanup-plan.md)
- [Historical LOC Reduction Audit](./studio-server/audits/loc-reduction.md)
- [Dated Kubernetes Managed Mode Audit](./studio-server/audits/kubernetes-managed-mode.md)
- [Product Backlog (Proposals)](./studio-server/backlog.md)

History, dated measurements, and proposals explain earlier decisions; they do not
establish current runtime behavior or a passing deployment gate. Source and tests
at the refactor's baseline commit determine what must be preserved. Reconcile a
contradiction in its owning guide instead of silently treating an old plan as a
new requirement. Keep one canonical feature guide and link to it from overview
pages rather than copying another detailed contract into every package guide.

When changing code structure, update the relevant developer doc in the same
change so future maintainers can see the current contract instead of reverse
engineering it from imports.

## Dependency audit follow-up

See [Dependency audit policy and October 2026 triage](DEPENDENCY-AUDIT.md) for the
two tooling-only temporary exceptions, their expiry and verification requirements.
