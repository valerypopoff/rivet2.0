---
title: Build your first workflow
sidebar_label: First workflow
---

Ask a model to rewrite a sentence. The first step works without an API key,
so you can try the editor before connecting a provider.

## Run a Text node

1. [Create a project](../user-guide/working-with-projects.md#creating-a-project) or select an empty graph in an existing project.
2. Right-click the canvas or press **Space**. Search for **Text** and select it.
3. Click the node's gear. Replace the default text with the sentence below, then click the canvas to close settings.

   ```text
   Rewrite this as a friendly reminder: Your library books are due on Friday.
   ```

4. Click **Run**. The node displays the text exactly as you entered it.

## Ask a model

1. Add [LLM Chat](../node-reference/llm-chat.mdx) to the right of **Text**.
2. Open its settings and [choose a provider, model and API key source](./setup.md#set-up-one-node).
   The next run can incur provider charges.
3. Drag from **Output** on Text to **Prompt** on LLM Chat.

   ```text
   Text                 LLM Chat
     Output ──────────► Prompt
                        Response
   ```

4. Click **Run** again. Inspect **Response** on LLM Chat. You might see
   “Just a reminder to return your books by Friday!”

If you see only the original sentence, check the wire and inspect the chat
node for errors. For an authentication error, verify that your key matches
the selected provider.

## Save and reuse the result

Press **Ctrl+S** or **Cmd+S**. To return the answer to another graph, connect
**Response** to a [Graph Output](../node-reference/graph-output.mdx) named `answer`.

Next, [replace the fixed sentence with an input](../user-guide/variables.md)
or [explore the editor](../user-guide/overview-of-interface.md).
