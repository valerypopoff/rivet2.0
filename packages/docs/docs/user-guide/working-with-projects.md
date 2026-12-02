---
title: 'Working with Projects'
---

A Rivet project contains a set of graphs. These graphs can call each other by using a [Subgraph Node](../node-reference/subgraph). Any graph can call any other graph in the project (including itself).

Projects can also contain project-level resources such as the Node library and [Rivet web apps](./rivet-web-apps). Web apps are declarative UI screens that can call ordinary graphs in the same project.

## Creating a Project

To create a new project, choose **New Project** in the top-bar **Menu** dropdown. This will create a new blank project with one empty graph named **Main graph**. The new project is unsaved by default.

## Project Settings

Use **Project settings** at the top of the graph tree panel to give your project a new name and optionally a description. This is simply metadata and does not affect the execution of the project.

The Main Graph setting controls where Rivet starts its unreachable-graph analysis. A graph that is called by a Button or Chat in a web app also counts as reachable, along with the graphs it calls. Rivet also checks enabled Tool-to-**Delegate Tool Call** paths across the project: manual delegation uses its configured handler, while Auto delegate uses the matching name of a connected Tool with a stored name. Graphs that are reachable from none of those paths can show a broken-thread icon in the graph tree. To hide those markers, turn off **Show unreachable graph indicators** in **Rivet settings** > **Graphs**.

### Comparing Projects

Use **Project settings** -> **Compare to an older version** to compare the currently opened project with another `.rivet-project` file. This is useful when you have a newer copy of a project open and want to see what changed since an older version.

After you choose the older project file, the current project stays open and enters compare mode. The open project is treated as the current version, and the selected file is treated as the previous version. Rivet compares all graphs in the two projects, including subgraphs. It also compares project-level library nodes and Rivet web apps.

Compare mode highlights changes in the graph tree and on the canvas:

- green marks graphs, nodes, and connections that exist only in the current project
- amber marks graphs or nodes that exist in both projects but changed
- red ghost graph rows mark graphs that existed in the previous project but are missing from the current project
- red ghost nodes and dashed red connections mark nodes and connections that existed in the previous project but are missing from the current graph

The compare banner shows what changed in the whole project and in the currently opened graph. Categories with no changes are hidden, so the summary only mentions what matters. If nothing changed, the line says **No changes**.

For the whole project, the summary can include changed graphs, nodes, library nodes, web apps, and connections. For the currently opened graph, the summary includes only node and connection changes because the graph context is already known.

Node counts only include current non-comment nodes that are new or whose own configuration changed. If a node is merely connected to a new or changed wire, the wire is highlighted but the node is not counted or framed as changed. Comment nodes are ignored because they are canvas annotations.

Changed nodes are shown with a yellow highlight. New nodes are shown with a green highlight. If a node is marked as changed, click the compare-details button in the node header to inspect the node config side by side. The modal shows only the attributes that changed, with the previous value on the left and the current value on the right. Removed text is highlighted in red, current text is highlighted in green, and long values show matching markers near the scrollbar so changes outside the visible area are easier to find.

Some visual-only edits are intentionally ignored. Moving nodes around the canvas, changing their stacking order, and rearranging Subgraph port order do not count as node config changes.

Compare mode is temporary editor state. It is not saved to the project file and does not change how the project runs. Use the compare banner or **Stop comparing** in Project settings to exit compare mode.

## Saving a Project

Press **Ctrl+S** or **Cmd+S** to save the project, or choose **Save Project** in the top-bar **Menu** dropdown. This will save the project to the file system. If the project has not been saved before, you will be prompted to choose a location to save the project.

You can press **Ctrl+Shift+S** or **Cmd+Shift+S** (or choose **Save Project As**) to save the project to a new location.

In Studio Server, Save writes through the server rather than asking for a local file destination. The tab's dirty dot tracks unsaved project changes. A failed server save leaves the project dirty; edits made while a save is pending remain unsaved after that earlier save completes. Browser recovery is separate from Save and does not publish an endpoint or save a new server version.

## Downloading a Studio Server bundle for local editing and execution

Right-click an actual bundle folder in the server's project tree and choose **Bundle actions → Download bundle**.
For ordinary folders, use **Convert to bundle** first. Projects retain
**Download project** for a single-file download; they no longer offer Download bundle.
The dialog is titled **Download bundle "Bundle name"**. Under **Versions for all
projects**, choose **Saved latest** or **Published if available (saved latest if no
published version)**, then click **Download bundle**. Rivet prepares the archive
and starts the download automatically. The version choice stays visible after
downloading; there is no separate Prepare action.

Each new **Download bundle** request creates a fresh archive. Save your changes
and download again with **Saved latest** to include them. The published option
uses each project's published version when one exists and its latest saved
version otherwise. Preparation can continue after you dismiss the dialog;
reopening it lets you follow the same pending operation. If a download is
interrupted, use the browser's resume controls while that archive is available.

The ZIP includes all bundle members (even disconnected projects), their folder layout,
empty folders, recursively called external dependency snapshots and matching datasets, with
one selected version per project. This selection overrides individual Subgraph
version choices only inside the bundle; it does not change the server project.
An incompatible target graph interface fails export rather than removing wires.
Unsaved editor edits are excluded. Extract the whole ZIP and use
[`loadProjectBundle`](../api-reference/node/loadProjectBundle) to run it with the
Node package. Simply placing individual project files next to each other does not
provide the required version mapping.

Configure API credentials, external plugins, services, Code-node npm dependencies
and local file paths separately. Project/dataset content may contain sensitive
values; inspect the bundle before sharing it. **Download project** still downloads
only one `.rivet-project` file.

### Opening and running a bundle in desktop Rivet

Extract the complete ZIP, then use **Open Project** to open `rivet-bundle.json`.
Use an updated Rivet Desktop version that supports bundle loader capability 4.
Rivet opens the included projects in separate tabs and selects an initial project;
this is not an entry-project designation. Run any member's graphs as needed.
Already-open projects at those same paths keep their unsaved edits and datasets.
Opening a declared `.rivet-project` inside the bundle's `projects/` directory
opens just that member, while retaining its bundle dependency mapping.
Projects opened through the manifest retain that mapping when switching tabs
and running, even when the manifest declares nested project folders. If the
bundle is moved, reopen `rivet-bundle.json` at its new location before running.

Run the entry project in **Browser** or desktop **Node** mode. Dependency dataflow
appears in the matching project tabs, including tabs that are not selected.
Run controls and errors remain owned by the entry project's run. External debugger
mode does not resolve local bundles.

The entry project uses its current editor content and datasets. Other projects
are read from their saved bundle files for each run, so save edits in dependency
tabs before running the caller. You can edit and save extracted files without
recalculating checksums. Saves update the project and its data sidecar, not the
manifest. New exports already declare empty dataset sidecars, so adding the first
dataset works without updating the manifest. Adding projects or changing bundle
membership requires updating the manifest or exporting a new bundle. Renaming an existing Graph Input or Graph
Output preserves its connections and updates the caller's visible port label,
including cross-project calls. Removing or replacing the node, changing its type,
or creating a conflicting port ID requires reviewing the caller before running.

Keep the directory structure when moving the bundle. Existing older bundles with
multiple versions of one project cannot open all versions as desktop tabs;
re-export with a bundle-wide version choice, or open an individual member.

### Uploading your edited bundle back to Studio Server

Save all changed projects in Desktop. In Studio Server, choose **Upload bundle**
at the library root or an ordinary folder outside a bundle, then select the extracted folder or
a newly zipped copy of its complete contents. Rivet creates a new unpublished
bundle with fresh project IDs, preserved member subfolders and remapped internal
references. The original server bundle is never overwritten. Publish the new
projects explicitly when ready; endpoints and schedules are not activated by upload.

Included snapshots of projects outside the original bundle are imported into a
separate neighboring **dependencies** folder, with calls redirected to those fresh
copies. They do not silently become bundle members. Move them into the bundle
afterward if that is what you want. Upload outside existing bundles: bundles cannot
nest. Keep downloaded files under the 64 MiB ZIP/decoded-content and 100 MiB JSON
request limits; large Desktop edits can exceed them.

## Opening a Project

### Studio Server bundles

Create an ordinary folder with **+ New folder** (or use an existing folder), arrange
its projects, then right-click the folder and choose **Convert to bundle**.
A bundle is an explicit group of projects, not a graph entry point.
All projects underneath it, including ordinary subfolders and disconnected
experiments, are members. Bundles cannot contain other bundles. There is no separate
**New bundle** action. **Upload bundle** is hidden on bundles and
their subfolders; **Upload project** is still available.

Subgraph calls into a bundle are limited to members of that same bundle. Use
**Same bundle** in the Subgraph node's **Graph source** selector. **Other projects**
continues to offer ordinary projects, which remain reusable from everywhere.
References into other bundles fail explicitly; moving or converting projects does
not silently rewrite existing calls. Bundles still have no entry project, and any
published member may expose its own endpoint.

**Duplicate bundle** immediately copies every member's latest saved version,
preserving internal references between the copies. There is no dialog. The copy
appears alongside the original as `Name copy`, `Name copy 2`, and so on.
Save edits first if you want them included: unsaved editor changes are never
saved automatically or copied, and remain untouched in the original tabs.
References outside the bundle, credentials and external services stay shared;
duplication does not create an isolated server environment. Copies are unpublished;
endpoint routes, schedules and run history are not activated/copied. Progress and
completion appear in the UI. Bundle conversion and duplication controls are disabled
until the current operation finishes. Definition-review warnings show a count and
short example without blocking the copy. If an error occurs after a connection loss, refresh
the tree and check for the copy before trying again. If copying succeeded but the
project list could not refresh, Rivet keeps the current list visible and tells you
the copy was created. Refresh the list to see it instead of duplicating again.
The operation is limited to 256 projects, 512 folders and 64 MiB of saved contents.

Moving projects across the bundle boundary changes membership, not references.
Rivet updates that membership immediately after a successful folder move, even
if refreshing the project list temporarily fails. Opened projects follow the new
Remote Debugger group without discarding unsaved content.
Renaming/moving the whole bundle preserves membership. **Convert to ordinary folder**
removes grouping without deleting projects or changing publications.
**Delete bundle** removes the whole bundle, including its projects and subfolders.
In the confirmation popup, select/copy the displayed bundle name if needed and
type or paste it exactly to enable deletion. This cannot be undone and closes
opened member tabs, discarding their unsaved edits. Shared projects outside the
bundle are not deleted. Unpublish member workflow endpoints and web apps first;
otherwise deletion is rejected without deleting any members. Ordinary folders
still must be empty to delete. Release/merge-back remains project-owned.
If conversion completes but the project list cannot refresh, the old list stays
visible and a warning confirms conversion succeeded. Refresh the list before
trying another conversion; the old icon does not mean the conversion failed.

Opened members share Remote Debugger controls; cross-references outside the bundle
do not extend that session. Existing folders are never converted automatically.
This feature requires PostgreSQL/S3 Studio Server storage.

#### Trying changes without replacing the original

1. Save the member projects you want to copy, then right-click the bundle and choose **Bundle actions → Duplicate bundle**.
2. Wait for the saved-version copy to appear alongside the original. Rename or move it afterward if needed.
3. Edit and test the copied projects. Their internal calls target the copies, not the original bundle.
4. Publish projects explicitly when ready. Duplication does not switch an existing endpoint, merge changes back, or replace the original projects.

A copy is not a sandbox for external side effects: credentials, ordinary external
projects, API calls and external databases can still be shared. Review these
before testing against live services. If an operation loses its response, refresh
the tree before retrying; it may already have created the copy.

To open a project, choose **Open Project** in the top-bar **Menu** dropdown or press **Ctrl+O**/**Cmd+O**. This will open a file dialog where you can choose a project to open. The project will be loaded into Rivet as the current project.

### Comparing Studio Server bundles

Use bundle comparison to review a tested copy against its original, or compare
any two bundles. On a PostgreSQL/S3 Studio Server that supports this feature:

1. Right-click the bundle you want to edit and choose **Bundle actions → Compare with another bundle…**.
2. Choose the **Older bundle**. The clicked bundle starts as **Newer**; use **Swap** to reverse the roles.
3. Review **Match projects**. Rivet suggests counterparts by unique paths inside the bundles, then project names. Correct renamed or ambiguous matches, or choose **No corresponding project**. Each Newer project can match only one Older project. Unmatched Newer projects appear in the list below.
4. Choose **Compare bundles**. The project tree shows just those two bundles. Click either project in a matched pair to open its comparison in the editor.

The **Newer** project is editable and saveable normally, including edits that
were already unsaved when comparison started. **Older** uses a captured saved
version; unsaved edits in an Older tab are excluded. Duplicate bundles have fresh
project IDs, so review the suggested matches rather than treating them as proof
that projects are related. The comparison uses your confirmed correspondence to
ignore copied internal project IDs without rewriting the projects' references.

Graph, node and connection changes use the [usual project comparison](#comparing-projects).
A Newer-only project compares against an empty Older project and stays editable.
An Older-only project opens for read-only inspection. Removed graphs also remain
read-only; inspecting them does not restore them to Newer.

The comparison sidebar has only **Exit comparison**. To change the matches,
swap roles or capture newer saved Older versions, exit and start a new comparison.
Swap is available in the setup modal. Unsaved edits stay in their original
project tabs. If bundle membership or locations change, start a new comparison
to review the matches again. An unavailable project reports the problem in its
row; other pairs remain usable.

Switching between open Newer member tabs follows their comparisons. Go to
subgraph and **Page Up**/**Page Down** retain normal graph-history behavior.
Closing any or all project tabs or opening an unrelated project keeps the two
bundles in the tree. Click a project there to reopen its comparison. Only
**Exit comparison**, in the Server tree or editor, restores the normal tree;
real tabs and edits stay intact. Reloading just the editor keeps the bundle tree
but does not reopen a pair automatically. Reloading the whole page ends this
temporary mode. Comparing bundles does not merge, publish or run them.

### Project status and relationships in Studio Server

Right-click a project to see its summary. The colored status strip opens the
project's server settings. An **API** line copies the full endpoint URL and shows
a notification; an **APP** line opens that published web app. These lines appear
only when the corresponding publication exists.

Filled green/yellow indicators describe the project's own publication. Hollow
green means **Contributes to published**; hollow yellow means **Contributes to
unpublished changes**. Contributions include published endpoints and web apps.
A project can have both its own publication and a contribution status; its own
publication determines the summary's main color. The status text distinguishes
changes in this project from changes only in its dependencies. Select the
referenced-project count in that status to open **Changes in referenced projects**.

When nonzero, the summary also shows two links:

- **Contributes to N projects** lists projects whose published endpoints or web
  apps use this project, directly or through other projects. Each project is
  counted once even if several publications use it.
- **References N projects** lists this project's direct references in **Saved
  latest**, including unpublished work and projects in the same bundle.

Both links open **Project name: project relationships**, with the corresponding
**Contributes to / References** option selected. The References view separates
**In the same bundle** from **External references**. Use **Open project** to inspect
a listed project's current editable version.

### Exploring a bundle's project connections

Right-click a bundle and choose **Bundle actions → Project connections**, the
last item in that submenu. Clicking **N external references** below a bundle's
name opens the same diagram.

The map groups **Bundle projects** separately from **External projects** and shows
publication status on each project. Arrows point from a project to the project it
directly references in **Saved latest**. Following several arrows reveals an
indirect dependency; Rivet does not add an extra arrow just because that indirect
path exists. External projects are the bundle's dependencies, including projects
used by those dependencies. Other projects that merely use the same shared
library stay outside the map. Unconnected bundle members remain visible too.

Hover or focus a project to highlight its immediate connections. External cards
include their paths. Select a project card to open it in the editor. This is a map
of saved project relationships, not a replay of one published release.
The modal grows to fit wide diagrams when screen space is available. It stays
within the screen; larger diagrams scroll inside it.

When automatic inspection is enabled on the server, opening an incomplete map can
check missing metadata from saved project revisions. Map warnings concern the
bundle and its dependencies. For detailed project/node diagnostics and an explicit
**Check again** action, use the **Project relationships** modal's **Reference
details**. **Open project** lets you investigate a reported project or node.
Missing project content or a lost library definition cannot be invented, so a
remaining warning should be investigated rather than treated as zero references.

### Studio Server project tabs

In Studio Server's project tree, a single click opens a preview tab. Double-clicking, editing, saving or running the project makes that tab persistent. Opening a different clean preview can replace the previous preview; dirty work is not silently discarded. Clicking or double-clicking an already-open project activates its existing tab without reloading its content or clearing unsaved changes. Switching A → B → A preserves each project's edits and dirty indicator.

Folding or unfolding folders, including the selected project's parent, and clicking whitespace in the tree keep the selected project and its details. Clicking another project changes selection; activating an editor tab also updates the matching tree selection. Node settings follow the active project, even for duplicated projects with matching graph/node IDs.

If the selected project is hidden inside collapsed folders, the outermost collapsed folder is highlighted at half the hover strength. Expand it to follow the highlight down to the project.

### Automatic browser recovery

The editor checkpoints the workspace in the background and normally restores its latest committed checkpoint after reload. Healthy or pending recovery does not show a popup. Separate browser tabs have independent recovery writers; recovery is local to that browser and is not a server backup or cross-device sync.

Transient recovery failures retry automatically. If unsaved work cannot be protected, the editor asks you to save before closing or reloading; a browser unload warning may also appear. Successfully saved server projects remain saved even if browser recovery fails. If startup cannot restore a previous workspace, use **Retry loading** or, when offered, **Recover workspace** to choose a retained checkpoint. Choosing another checkpoint replaces the current workspace, so review the confirmation before proceeding. Recovery cannot promise to preserve edits after an uncommitted write, unavailable browser storage or a browser crash.
