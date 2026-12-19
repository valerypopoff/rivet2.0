---
title: Install and manage plugins
sidebar_label: Manage plugins
---

**LLM Chat** and **Decision AI run** are built in. [Choose the provider and
API key source](../getting-started/setup.md) on the node or its profile.
Install a [plugin](./plugins/built-in/all.md) for additional operations such
as transcribing audio or connecting a vector store.

## Install a plugin

1. Open **Menu → Rivet settings → Plugins**.
2. Find the plugin in the catalog and choose **Add**. For a package outside
   the catalog, clear the search, choose **NPM Plugin → Add** and enter the
   package name and optionally a version.
3. Return to the graph and look for the plugin's nodes in the add menu. Some
   plugins add a service or export action instead.

Install only packages you trust. They can run code in your environment.

## Plugin settings

Open **Rivet settings → Plugins settings** in the editor for plugin-specific
credentials and options. For a published workflow, check that the plugin
can also access its credentials on the server. For example, the AssemblyAI
plugin can read the [server variable](./server-settings.md#environment-variables)
`ASSEMBLYAI_API_KEY`.

## Project plugin declarations

In the editor, **Project settings → Plugins** lists the dependencies Rivet
derives from the project's nodes. Save after adding or removing plugin nodes.
For a package from npm, test it where you plan to run it. Installing it in
the editor alone doesn't guarantee it's available to published workflows.

## Missing plugins

When you open a project that needs an uninstalled plugin, review the prompt.
Install the missing dependencies you trust or close the prompt and replace
their nodes. Opening a file alone doesn't install packages.

## Removing plugins

If a project should stop depending on a plugin, remove or replace its nodes
and save. Removing the plugin under **Plugins** affects every project in the
app and leaves the project files unchanged.

To develop your own nodes, see [Create a plugin](./plugins/creating-plugins.md).
