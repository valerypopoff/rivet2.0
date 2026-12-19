---
title: Connect a model provider
sidebar_label: Model setup
---

Choose the provider, model and API key source in the node that calls the model.
For several nodes that share the same setup, configure a profile once.

## Set up one node

1. Add [LLM Chat](../node-reference/llm-chat.mdx) to your graph and open its settings.
2. Leave **Configuration** on **Inline**. Choose a provider and a model your account can use.
3. Under **API key source**, choose how the node gets the key.
   - **Configured key** uses a key available where the workflow runs. For example, if your server provides `OPENAI_API_KEY`, choose OpenAI and leave the default variable name. For a different name, enter it under **API key environment variable**.
   - **Input port** adds an **API Key** input. Connect a string containing the provider key to that port.

For [Decision AI run](../node-reference/classifier-evaluate.mdx), choose **Automatic**
for a key available to the executor or **Input port** to supply it through a wire.

To use a [server variable](../user-guide/server-settings.md#environment-variables),
select **Node** beside **Run**. Enter only the variable **name** in the node.
Keep the actual key out of prompts and Text nodes. They can appear in shared
project files and recordings.

## Reuse a profile

On a configured **LLM Chat** node, choose **Export LLM settings to profile node**.
Rivet creates and connects an [LLM Profile](../node-reference/llm-profile.mdx).
On another LLM Chat node, select **From profile** and connect the same profile
to **LLM Profiles**.

For decisions, use **Export Decision AI settings to profile node** and connect
the [Decision AI Profile](../node-reference/classifier-profile.mdx) to
**Decision AI Profiles** on each **Decision AI run** node.

Profile outputs can contain the resolved key. Connect them only to the
intended nodes and check recordings before sharing them.

[Try the setup in your first workflow](./first-ai-agent.md#ask-a-model).
