---
title: Search your documents
sidebar_label: Knowledge sources
---

Use a knowledge source to find relevant passages in a document collection
before asking a model to answer a question. For example, sync a handbook once,
then search it for each new employee question.

## Configure named stores

Install the provider [plugin](./plugins.md), then open **Project settings →
Knowledge stores**. Add a named connection, enter the provider settings and
test it. See [Pinecone setup](./plugins/built-in/pinecone.md) for an example.

The project saves the connection details. A key entered for the connection
stays in the editor's local settings. Check the store credentials on the
server before publishing. The [model's API key](../getting-started/setup.md)
and the store's key serve different purposes.

## Sync documents

1. Create one [Knowledge Document](../node-reference/knowledge-document.mdx)
   per document or chapter. Assign each a unique ID. Collect the documents
   with an Array node.
2. Create a [Knowledge Source](../node-reference/knowledge-source.mdx) using
   the connection and a stable source ID such as `employee-handbook`.
3. Send the source and the **complete current collection** to
   [Sync Knowledge Source](../node-reference/sync-knowledge-source.mdx).
   Unchanged content can be reused. A changed collection becomes a new version.

## Answer a question

1. Pass the same source and a question to [Search Knowledge](../node-reference/search-knowledge.mdx).
   To search several phrasings, supply an array of queries.
2. Check **Source Found** and the returned evidence. If the source exists but
   there are no useful matches, ask for clarification or say the answer is
   missing.
3. Send the evidence to [Build Knowledge Context](../node-reference/build-knowledge-context.mdx).
   Include that context and the original question in the [model prompt](./ai-workflows.md).

## Missing sources and versions

[Get Knowledge Source Status](../node-reference/get-knowledge-source-status.mdx)
returns **Exists** so the graph can determine whether to sync. A missing
source returns **Source Found** set to false and empty search evidence.
Leave the version blank to follow the active version or pin a version for
reproducible results. If a pinned version is missing, check the ID and store.

## Programmatic stores

An application can supply a `knowledgeStores` registry to the
[Node runtime](../api-reference/getting-started-integration.mdx). Resolve
the store for the authorized user on the host. Keep credentials and decisions
about which documents a user can access outside the prompt.
