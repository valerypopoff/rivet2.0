# Rivet developer guides

Start with [Contributing](../CONTRIBUTING.md) for setup, tests and pull requests.
The [user documentation](../packages/docs/docs/) covers product features.

## Studio Server

| Task | Guides |
| --- | --- |
| Run a server | [Installation](../deploy/studio-server/README.md) · [Supported stack](studio-server/server-stack.md) · [Move an existing installation](studio-server/server-stack.md#upgrading-older-installations) |
| Change the server | [Repository structure](studio-server/repo-structure.md) · [Architecture](studio-server/architecture.md) · [Development and tests](studio-server/development.md) |
| Ship a release | [Release and recovery](studio-server/release.md) · [Build selection](studio-server/ci-performance.md) · [Container security](studio-server/container-security.md) |
| Manage a cluster | [Kubernetes](studio-server/kubernetes.md) · [External storage](studio-server/external-storage-deployment.md) · [Capacity](studio-server/resource-sizing.md) · [Autoscaling](studio-server/runtime-autoscaling.md) |
| Diagnose an installation | [Deployment status](studio-server/deployment-status.md) · [Resource monitoring](studio-server/resource-monitoring.md) · [Routes and authentication](studio-server/access-and-routing.md) · [Trusted clients](studio-server/trusted-clients.md) |
| Edit and publish | [Editor bridge](studio-server/editor-bridge.md) · [Project bundles](studio-server/project-bundles.md) · [Publication](studio-server/workflow-publication.md) · [Project connections](studio-server/bundle-project-connections-layout.md) |
| Run workflows | [Runtime libraries](studio-server/runtime-libraries.md) · [Worker pools](studio-server/adaptive-execution-pools.md) · [Scheduled runs](studio-server/scheduled-runs.md) · [Web app storage](studio-server/web-app-browser-storage.md) |
| Inspect results | [Workflow events](studio-server/workflow-events.md) · [Recording durability](studio-server/recording-durability.md) · [Recording search](studio-server/recording-search-performance.md) |

## Shared engine and desktop

- [Overview](OVERVIEW.md), [repository layout](REPO-FILE-TREE.md) and [package boundaries](PACKAGES.md)
- [Build, test and publish](BUILD-AND-CI.md) and [dependency audits](DEPENDENCY-AUDIT.md)
- [Desktop architecture](APP-ARCHITECTURE.md), [editor state](EDITOR-WORKSPACE-STATE.md), [canvas](CANVAS-INTERACTIONS.md) and [Monaco](MONACO-EDITOR-SURFACES.md)
- [Core engine](CORE-ENGINE.md), [plugins](PLUGIN-SYSTEM.md), [execution coordination](EXECUTION-COORDINATION.md), [data flow](EXECUTION-DATA-FLOW.md) and [run activity](RUN-ACTIVITY.md)
- [Evaluations](EVALUATIONS.md), [classifier nodes](CLASSIFIER-NODES.md), [LLM Chat](LLM-CHAT-V2-CONTRACT.md) and [profile circuit breakers](LLM-PROFILE-CIRCUIT-BREAKER.md)
- [AI-assisted authoring](AI-ASSISTED-PROJECT-AUTHORING.md), [Graph Builder](GRAPH-BUILDER-DOMAIN.md) and [evaluation](GRAPH-BUILDER-EVALUATION.md)
- [Refactor checks](REFACTOR-BASELINE.md) and [execution ownership](EXECUTION-REFACTOR-ACCEPTANCE.md)

Keep implementation details beside their owning feature. The [backlog](studio-server/backlog.md)
tracks open questions. Use Git history for earlier designs, release notes and investigations.
