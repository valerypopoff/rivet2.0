---
title: Hugging Face plugin
sidebar_label: Hugging Face
---

[Install Hugging Face](../../plugins.md). For server runs, provide
[`HUGGING_FACE_ACCESS_TOKEN`](../../server-settings.md#environment-variables).
For the editor, you can also set **Hugging Face Access Token** under
**Rivet settings → Plugins settings**.

## Generate an image

1. Add **Text-to-Image (Hugging Face)** and choose an image generation model.
2. Connect a Text node to **Prompt**. Start with a short description and
   the default dimensions.
3. Run the graph and inspect **Output**. Adjust **Width**, **Height** or
   **Negative Prompt** if the model supports them.

For an existing **Chat (Hugging Face, Legacy)** node, check that the selected
model or endpoint supports text generation and that your token has access.
The node returns generated text on **Output**.
