# How Rivet fits together

A project describes graphs, their inputs and outputs, and the resources those
graphs use. [Core](CORE-ENGINE.md) defines their meaning. The host decides how
to load a project, supply credentials and platform services, start runs and
present results. Start with the [guide index](README.md) for a particular task
or [package reference](PACKAGES.md) for public entrypoints.

## Follow a change through the system

1. **Authoring.** The [editor](APP-ARCHITECTURE.md) edits the selected graph.
   Workspace state also includes open tabs, selection, viewports and unsaved
   changes. Use the [workspace transitions](EDITOR-WORKSPACE-STATE.md) to capture
   the current document before switching or saving.
2. **Persistence.** [Serialization](CORE-ENGINE.md#serialization) separates
   project content, attached data and runtime state. A portable
   [bundle](studio-server/project-bundles.md) can include multiple projects
   and their dependencies. A server publication pins the executable content
   according to the [publication contract](studio-server/workflow-publication.md).
3. **Execution.** The host prepares a registry, settings, project references
   and the requested graph. Core's `GraphProcessor` schedules the work. A
   result can be ready while asynchronous work still owns resources. See
   [execution coordination](EXECUTION-COORDINATION.md) for cancellation and
   physical completion.
4. **Observation.** Live events, [recordings](EXECUTION-DATA-FLOW.md#recording-and-replay)
   and [Run Activity](RUN-ACTIVITY.md) can describe the same run in different
   views. Keep run identity separate from the tab or graph currently displayed.

## Choose the host

| Surface | Execution and integration |
| --- | --- |
| Editor in Browser mode | The editor runs Core in process. Preserve browser event delivery and rendering yields. |
| Desktop in Node mode | Tauri starts the App Executor sidecar. The editor coordinates requests and observes events over the debugger transport. |
| Hosted editor | Studio Server embeds the same editor through [RivetAppHost](HOSTED-WEB-APP-CONTRACTS.md). The [editor bridge](studio-server/editor-bridge.md) owns wrapper integration and the server supplies the hosted executor. |
| Node integrations and CLI | The [Node package](PACKAGES.md) supplies processor defaults, loaders and a reusable runner. |
| Studio Server endpoints and web apps | The [API](studio-server/architecture.md) resolves the route and policy, admits the run and records it. A published web app presents a UI graph to visitors. |

For a node change, first test its Core behavior. Then check the applicable
editor, programmatic and hosted paths using the [verification matrix](REFACTOR-BASELINE.md).
Build and release scopes are described in [Build and CI](BUILD-AND-CI.md).
