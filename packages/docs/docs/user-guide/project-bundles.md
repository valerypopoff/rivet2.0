---
title: Work with project bundles
sidebar_label: Project bundles
---

A Studio Server bundle groups projects that you want to copy, test, debug or
download together. Each project keeps its own graphs and publications.

## Create a bundle

1. Put the projects in an ordinary folder. Subfolders are included.
2. Right-click the folder and choose **Convert to bundle**. Bundles cannot nest.
3. In a [Subgraph](./subgraphs.md), choose **Same bundle** for a member or
   **Other projects** for an ordinary project outside the bundle.

Only members can call projects inside their bundle. Moving a project changes
membership without rewriting references. Check callers before moving it.

### Exploring a bundle's project connections

Right-click the bundle and choose **Bundle actions → Project connections**.
Arrows lead from caller to dependency. Hover over a project to highlight
its neighbors or select it to open it. Check external dependencies and
any incomplete inspection warnings before changing shared projects.

## Trying changes without replacing the original

Save all members and choose **Bundle actions → Duplicate bundle**. The copy
contains the latest saved drafts with new project IDs and internal references
to the copies. Publish members individually when ready.

**External calls can still affect real data.** Before testing a copy, check
shared projects, credentials, services and databases.

## Comparing Studio Server bundles

1. Right-click the bundle you want to edit and choose **Bundle actions → Compare with another bundle…**.
2. Select the **Older bundle**. Use **Swap** if the editable bundle isn't **Newer**.
3. Review **Match projects**. Correct ambiguous matches or choose **No corresponding project**.
4. Choose **Compare bundles** and open a pair. Read the [project comparison](./working-with-projects.md#comparing-projects) and edit the newer side.

The older side uses saved versions captured when you started. Choose
**Exit comparison** and start again to refresh those versions or change matches.

## Downloading a Studio Server bundle for local editing and execution

Save your work. Right-click the bundle and choose **Bundle actions → Download bundle**.
Choose one version policy for all projects.

- **Saved latest** includes your most recent saves.
- **Published if available** uses the published version of each project and
  falls back to its saved draft.

Select **Download bundle**. The ZIP includes the folder structure, members,
datasets and snapshots of required external projects. The single version
choice overrides individual Subgraph selections in the download. If the
selected version lacks a compatible graph, review the references before retrying.

Treat project content and datasets as sensitive. If an AI node or profile
uses a [named key](../getting-started/setup.md), supply it on the machine
running the downloaded project. Server environment variables stay on the
server. Check local plugins, packages, services and file paths too.

### Opening and running a bundle in desktop Rivet

Extract the entire ZIP. Choose **Menu → Open project** and select
`rivet-bundle.json`. Keep the directory structure intact. The manifest tells
Rivet how the projects refer to each other.

Run any member using Browser or Node. The caller uses its open editor content.
Dependencies use saved bundle files, so **save dependency edits first**.
For application code, see [loadProjectBundle](../api-reference/node/loadProjectBundle).

### Follow a bundle run across editor tabs

Open the member tabs before starting a run. Switch tabs to inspect outputs
as each project is called. Run controls stay with the caller. A tab already
running a graph, showing a replay or observing a debugger keeps its own view.
Reopened tabs join on the next run. See also [Remote debugging](./remote-debugging.md#following-calls-across-project-tabs).

### Uploading your edited bundle back to Studio Server

Save all edited files on desktop. In Studio Server, right-click the library
root or a folder outside any bundle and choose **Upload bundle**. Select the extracted folder or a ZIP with
the manifest and datasets. The ZIP and decoded contents must fit within
64 MiB. Large edits can also exceed the 100 MiB JSON request limit.

Uploading creates a new unpublished bundle with fresh IDs. External snapshots
go into a neighboring **dependencies** folder. Calls point to the imported
drafts. Review disabled nodes, templates and saved variants for external
references. Set up schedules and publish explicitly.

If the connection drops, refresh the tree before retrying. A second successful
upload creates another copy. For an older bundle with multiple versions of
one project, download it again with a single version policy.

## Remove a bundle

Use **Convert to ordinary folder** to keep the projects. **Delete bundle**
permanently removes all members and subfolders, including unsaved edits in open
member tabs. Back up and unpublish the members before confirming deletion.
