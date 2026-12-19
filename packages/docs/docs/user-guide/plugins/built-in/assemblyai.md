---
title: AssemblyAI plugin
sidebar_label: AssemblyAI
---

[Install the plugin](../../plugins.md). For server runs, provide
[`ASSEMBLYAI_API_KEY`](../../server-settings.md#environment-variables).
For the editor, you can also set **AssemblyAI API Key** in **Rivet settings →
Plugins settings**. Use audio you have permission to send to the service.

## Transcribe Audio Node

Connect audio data or a supported URL to **Audio**. Run the graph and inspect
**Transcript text** for the words, **Transcript ID** to reuse the transcription,
or **Transcript object** for the full result.

## LeMUR nodes

Supply transcript IDs or input text, then select the task you need.

### LeMUR Summary Node

Use the summary node for a concise account of a recording.

### LeMUR Q&A {#lemur-qa}

Supply questions about the transcript to extract specific answers.

### LeMUR Custom Task {#lemur-custom-task}

Provide instructions for your own analysis, such as grouping feedback by topic.

### LeMUR Action Items {#lemur-action-items}

Use this node to extract follow-up tasks from a meeting.
