---
title: Data Studio
---

Use **Data Studio** for tables your graphs read or change, such as a list
of products. For test cases with expected results, create an
[evaluation dataset](./evaluations.md) instead.

## Create and edit a table

1. Open a project, select **Data Studio** and create a dataset. Give it a
   name you'll recognize in the graph.
2. Use **Add New Column** and **Add New Row**. Double-click a cell to edit.
   Press **Ctrl+Enter** or **Cmd+Enter** to finish.
3. Keep row IDs unique. Use a stable ID if a graph needs to retrieve a
   particular row. Save the project.

## Use a dataset in a graph

| Task | Node |
| --- | --- |
| Find available names and IDs | [Get All Datasets](../../node-reference/get-all-datasets.mdx) |
| Read a whole table or a single row | [Load Dataset](../../node-reference/load-dataset.mdx) or [Get Dataset Row](../../node-reference/get-dataset-row.mdx) |
| Add a row without replacing existing data | [Append to Dataset](../../node-reference/append-to-dataset.mdx) |
| Create a table or replace its contents | [Create Dataset](../../node-reference/create-dataset.mdx) or [Replace Dataset](../../node-reference/replace-dataset.mdx) |

### Embeddings

For similarity search, store an embedding with each row. Generate a query
vector with the same embedding model and pass it to
[KNN Dataset](../../node-reference/knn-dataset.mdx). For a document collection
managed outside the project, see [Knowledge sources](../knowledge-sources.md).

## Dataset storage

Studio Server stores datasets with their project. To take them to desktop,
[download a bundle](../project-bundles.md#downloading-a-studio-server-bundle-for-local-editing-and-execution).
Keep each `.rivet-data` file beside its matching `.rivet-project` when moving
or backing up desktop files.
