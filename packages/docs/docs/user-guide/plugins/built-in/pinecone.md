---
title: Pinecone plugin
sidebar_label: Pinecone
---

[Install Pinecone](../../plugins.md) to connect [knowledge sources](../../knowledge-sources.md)
to an existing serverless index with integrated embedding.

## Connect an index

In **Project settings → Knowledge stores**, add a Pinecone store.

| Setting | What to enter |
| --- | --- |
| **Index Host** | The index's HTTPS host without an API path |
| **Namespace Template** | A template containing `{sourceId}` to separate logical sources |
| **Integrated Embedding Text Field** | The field mapped by the index, for example `chunk_text` |
| **Rerank Model** | A compatible reranker if your search needs one |

Enter the connection's API key and test the connection. A blank connection key
can use the plugin's global Pinecone key. For published runs, the server can
supply [`PINECONE_API_KEY`](../../server-settings.md#environment-variables).

Sync a small document and search for a phrase from it before indexing your
entire collection. Check the field mapping and namespace if you get no evidence.
Rivet doesn't create or delete the index.
