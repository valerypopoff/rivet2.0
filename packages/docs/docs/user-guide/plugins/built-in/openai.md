---
title: OpenAI plugin
sidebar_label: OpenAI
---

Use [LLM Chat](../../../node-reference/llm-chat.mdx) for a prompt or conversation.
Choose OpenAI and the [API key source](../../../getting-started/setup.md) on
the node or its **LLM Profile**. You can use LLM Chat without installing this plugin.

Install the **OpenAI** plugin when a project needs OpenAI-specific operations
such as listing or uploading files. These nodes can use `OPENAI_API_KEY`
on the [server](../../server-settings.md#environment-variables).

Existing projects can also contain assistant and thread nodes. Verify that the
corresponding API is available to your account before using those operations.

Check the resource ID and account before running a graph that deletes a remote
resource. Undoing a graph edit won't restore deleted provider data.
