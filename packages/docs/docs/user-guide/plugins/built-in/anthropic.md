---
title: Anthropic plugin
sidebar_label: Anthropic
---

For Claude, choose Anthropic and the [API key source](../../../getting-started/setup.md)
on [LLM Chat](../../../node-reference/llm-chat.mdx) or its **LLM Profile**.
The plugin is only needed for the legacy chat node.

## Chat (Anthropic) Node

If you open an existing **Chat (Anthropic, Legacy)** graph, install Anthropic
under **Rivet settings → Plugins**. The legacy node can use `ANTHROPIC_API_KEY`
on the [server](../../server-settings.md#environment-variables) or **Anthropic API Key**
under **Plugins settings** in the editor.

When moving a graph to LLM Chat, connect the prompt and system instructions,
then compare a representative response before replacing the old node.
