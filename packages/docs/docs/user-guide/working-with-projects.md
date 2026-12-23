---
title: Work with projects
sidebar_label: Projects
---

A project groups graphs, library nodes, web apps and settings. In Studio Server,
the project library holds your saved drafts and published versions. You can
work in the browser whether the server runs on localhost or on a shared host.

## Creating a project

1. In the Studio Server sidebar, choose a folder. If the library is empty,
   select **+ New folder** and name it.
2. Right-click the folder, choose **New project** and enter a name.
3. Open the empty **Main Graph** or [add another graph](./working-with-graphs.md).

To experiment in the desktop app, choose **Menu → New project** and name it
in **Project settings** above the graph tree.

## Opening a project

<span id="studio-server-project-tabs">Click a project in the server sidebar to preview it.</span>
The next preview can replace it. Double-click, edit, run or save to keep the
tab open. Selecting an open project returns to its existing tab with your edits.

### Moving between Studio Server and desktop

- **To Studio Server**, right-click a folder, choose **Upload project** and
  select a `.rivet-project` file. Open the uploaded project and test it before publishing.
- **To desktop**, right-click a server project and choose **Download project**.
  In the desktop app, choose **Menu → Open project** or press **Ctrl+O** or **Cmd+O**.

**Upload project** reads just the project file. Desktop [datasets](./features/data-studio.md)
live in a separate `.rivet-data` file. To transfer linked server projects
with their datasets, [use a bundle](./project-bundles.md).

## Saving a project

Press **Ctrl+S** or **Cmd+S** to update the server draft. A dot on the tab
means you still have unsaved edits. [Publishing an endpoint](./workflow-endpoints.md) and
[publishing a web app](./rivet-web-apps.md#publishing-on-rivet-studio-server)
are separate actions.

To try a change in a separate project, save first and choose **Duplicate**
from the project's right-click menu. On desktop, use **Menu → Save project as...**
to create another file.

### Automatic browser recovery

Rivet periodically saves a local recovery copy. It belongs to this browser.
Save to the server to share changes or protect them before clearing browser data.

If the workspace fails to load, use **Retry loading**. If offered,
**Recover workspace** lets you select a retained checkpoint. Restoring it
replaces the current workspace. Save any work you still have open first.

## Project settings

Studio Server has two places to manage a project.

- **In the editor**, open **Project settings** above the graph tree. Under
  **General**, choose the **Main Graph** for an endpoint or [schedule](./scheduled-runs.md).
  Under **Plugins**, check which [plugins](./plugins.md) your nodes require.
- **In the server sidebar**, right-click the project and click the gear
  for **Project settings**. Publish the [endpoint](./workflow-endpoints.md)
  or [web apps](./rivet-web-apps.md#publishing-on-rivet-studio-server) here.

### Comparing projects

Open the project you want to edit. In the Studio Server sidebar, right-click
another project and choose **Compare opened project with this one**. For a
project with unpublished endpoint changes, right-click the open project itself
and choose **Compare to the published version**.

On desktop, choose **Project settings → Other → Compare to an older version**
and select the older `.rivet-project` file.

Green marks additions, amber marks changes, and red outlines or dashed wires
mark removals. Open a changed node's comparison to see both versions side by side.

Moving a node without changing its settings doesn't count as a logic change.
Exit comparison from the banner when finished. This comparison is temporary.

## Project status and relationships in Studio Server

Right-click a project to see its summary. **API** copies its endpoint URL.
**APP** opens its web app. A filled indicator describes this project's publication.
A hollow one means it contributes to another publication.

- **Contributes to N projects** lists published endpoints or apps that depend
  on this project, directly or indirectly.
- **References N projects** lists the projects this saved draft calls directly.
- **Changes in referenced projects** helps you decide what to review before updating a publication.

**Contributes to** and **References** group projects by bundle. Your project's
bundle appears first if it has matches. Projects outside a bundle appear under
**Unbundled projects**. The numbers on the switcher count individual projects.

## Studio Server bundles

[Create a bundle](./project-bundles.md) to work on related projects together.

- **In Studio Server**, <span id="exploring-a-bundles-project-connections">[inspect connections](./project-bundles.md#exploring-a-bundles-project-connections)</span>,
  <span id="trying-changes-without-replacing-the-original">[try changes on a copy](./project-bundles.md#trying-changes-without-replacing-the-original)</span>
  or <span id="comparing-studio-server-bundles">[compare two bundles](./project-bundles.md#comparing-studio-server-bundles)</span>.
- **For desktop editing**, <span id="downloading-a-studio-server-bundle-for-local-editing-and-execution">[download](./project-bundles.md#downloading-a-studio-server-bundle-for-local-editing-and-execution)</span>
  and <span id="opening-and-running-a-bundle-in-desktop-rivet">[open the bundle](./project-bundles.md#opening-and-running-a-bundle-in-desktop-rivet)</span>,
  <span id="follow-a-bundle-run-across-editor-tabs">[follow a run across tabs](./project-bundles.md#follow-a-bundle-run-across-editor-tabs)</span>
  then <span id="uploading-your-edited-bundle-back-to-studio-server">[upload your edits to Studio Server](./project-bundles.md#uploading-your-edited-bundle-back-to-studio-server)</span>.

## Delete a project

In Studio Server, back up the project and unpublish its endpoint and web apps.
Deletion permanently removes datasets, publication history and run recordings.

Open **Project settings → Danger zone** from the server sidebar to review direct callers, their paths
and the versions they use. Retry incomplete checks. The warning doesn't prevent
deletion. Check indirect references, unsaved edits and schedules separately.
