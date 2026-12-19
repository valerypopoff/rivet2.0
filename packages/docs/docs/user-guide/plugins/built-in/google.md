---
title: Google plugin
sidebar_label: Google
---

For Gemini, choose Google and the [API key source](../../../getting-started/setup.md)
on [LLM Chat](../../../node-reference/llm-chat.mdx) or its **LLM Profile**.
The plugin is only needed for the legacy chat node.

## Chat (Google) Node

For an existing **Chat (Google, Legacy)** node, install the Google plugin.
It can use `GOOGLE_GENERATIVE_AI_API_KEY` on the
[server](../../server-settings.md#environment-variables) or **Google API Key**
under **Rivet settings → Plugins settings** in the editor.

The plugin's project ID, region and application credentials fields are
deprecated. Existing Vertex AI setups can depend on them. Check the
executor's configuration before removing those settings.
