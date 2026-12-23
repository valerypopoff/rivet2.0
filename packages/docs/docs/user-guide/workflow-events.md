---
title: Workflow events
description: Record structured events on Studio Server, query and combine them, build entity reports and export CSV.
---

Use events to count things your graph observes, such as orders or payments.
For the duration and cost of complete runs, use [Run statistics](./run-statistics.md).

## Record workflow events

1. In **Settings → Workflow events**, enable **Event recording** and choose
   **Days retained** (1–3650, default 30). Select **Save**.
2. Add a [Record Workflow Event](../node-reference/record-event.mdx) node. Give the event
   a name such as `order_created` and a JSON object such as `{"orderId":"42","total":15}`.
   To test it in the Studio Server editor, choose [Node](./executors.md#node)
   beside **Run**. The Browser executor can't record events.
3. Open **Workflow events** below the project tree. Filter by event name and
   select **Run query**. **Events** shows individual records. **Summary** counts
   events or distinct values, grouped by up to two fields.

A failed write returns `recorded: false` and a warning. The workflow continues,
so counts cover only stored events. Turning off recording preserves earlier
events until they expire. Reducing retention can delete older events.

## Choose a time range

- **Last** counts back from the moment you run or export. **Last 7 days** covers
  the preceding 168 hours. Running it again moves the window forward.
- **Exact dates** uses the viewing time zone. The end is exclusive.
  If you run **Last 2 hours** at 12:23 and switch at 13:00, the inputs still
  show 10:23 and 12:23. If you haven't run the selected period, it ends when
  you switch.

In **Settings → Workflow events → Analytics time zone**, choose UTC or search
for a city such as Asia/Tbilisi, then click **Save**. The choice applies only
in this browser. It changes exact dates, timestamps and how events are grouped
by time in Workflow events and in web app tables and graphs that share the
same browser storage. Open dashboards regroup the same time range when you
save. Click **Refresh** on a card to apply edited dates or move a rolling
window forward. Recorded events, saved queries and other viewers' settings
stay unchanged.

**Automatic** uses local time for date inputs, UTC for result timestamps and
the query's time zone for splits. CSV retains full timestamps.

### Split by time

Choose **Split by time** and a unit, then rerun. Calendar boundaries use your
viewing time zone and weeks start on Monday. The first and last periods can be partial.
If you choose **No split** and then turn splitting back on while editing,
Rivet keeps the query's original time zone.
Each interval calculates separately. An entity may contribute once each week,
and matches in Combine stay within the same interval.

### Count new and returning players

In **Summary**, choose **Count distinct values**, select the player ID field
and split **By day**. Leave **Value conditions** empty to count every distinct
player active that day. Choose **+ Rule** to narrow the count. Each rule shows
the selected field, such as `Data: thread › userId`.

| Players to count | Choose | Then choose |
| --- | --- | --- |
| New players | Appeared | For the first time |
| Returning players | Appeared | Sometime before |
| Players active the previous day | Appeared | In the previous period |
| Players absent the previous day | Did not appear | In the previous period |
| Players active at least once in the previous 7 days | Appeared | In the previous N days, enter 7 |
| Players absent for the previous 7 days | Did not appear | In the previous N days, enter 7 |

An absence includes new players. To count only players **returning after
a week away**, add two rules with **AND**. Choose **Appeared → Sometime
before** and **Did not appear → In the previous N days** with 7 days.
Use **OR** to accept either rule and **+ Group** to nest rules.

You can also compare the ID itself. To count **new players plus anyone
with a premium ID**, choose **OR** and add two rules.

1. `Data: thread › userId` **Appeared → For the first time**
2. `Data: thread › userId` **starts with** `premium_`

A new premium player counts once. Putting the prefix in **Event conditions** would
exclude other new players before Rivet checks their history.

All distinct fields support equality and list comparisons. Text fields
also support **contains**, **starts with** and **ends with**. Numeric fields
offer range comparisons. When you switch from **equals** to **is one of**, Rivet
keeps the original value as one entry. In the list editor, put an ID containing
a comma in double quotes on its own line, such as `"one,two"`.
Use **Event conditions** to check for missing or null fields, which never
contribute to a distinct count.

Rivet keeps the type of a comparison when it finds new samples. For IDs with
leading zeros such as `001`, choose **string** under **Custom fields**.

The **Event conditions** panel filters events for both the current period and earlier history.
Multiple visits in the same period count once. History includes matching events
before the displayed range. Group by story to check each player's history
separately for each story. Without a time split, the entire date range counts
as one period and the previous period is the same length.

**For the first time** counts a player once, in the period of their first
matching visit still on record. If your range starts at noon and a player
visited at 9 AM and 1 PM, that player is returning. Changing the time split
keeps the total number of new players the same for the same date range.
If an older visit expired, the player may appear new. Save separate queries
for new and returning players to show both on a web app dashboard.

## Filter data and choose columns

**Data:** marks fields from your payload. For example, **Data: projectId**
can differ from Rivet's own project ID. Suggestions come from a sample.
Use **Custom fields** for a missing path or mixed types. Write `["a.b"]` for
a literal key containing a dot. Text matching is case-sensitive.

**Run result** and **Run time** describe the root workflow, even for events from
a subgraph. Rerun the query after completion to refresh **Not available yet**.
Duration filters and exports use milliseconds. Use **Choose columns** to
select and reorder fields.

## Export and save queries

Enter a **Query name** and choose **Save query** to reuse the filters, period
and columns on the server. Choose **Unsaved query** to save a separate copy.
Deleting a query leaves its events intact.

**Download CSV** exports the matching results, including later pages. Keep
the explorer open until it finishes. Narrow the query if it exceeds 32 MiB
or two minutes.

## Use events in a graph

Add **Debug → [Query workflow events](../node-reference/query-workflow-events.mdx)**.
Choose **Build query**, set the filters and review the JSON preview.
**Apply query** opens the generated JSON for editing. Replace values with
`{{variables}}` to create input ports. Connect **Events** to a Code node
to process the matching event objects. **Last** stays relative to each run.

## Combine events

When available, **Combine events** can pair `order_created` with
`payment_attempt`. Choose **Fields I choose** and map `orderId` on both
sources, or use **Same workflow run** to match actions from one run.

**Latest recorded** shows the last match. Choose **One row per match** for
every payment or **Require a match** to exclude unpaid rows. A source condition
filters candidates. A result condition filters the joined rows. **No match**
means no qualifying event was recorded in that period. **Missing** means a
matching event lacked the chosen field.

## Build an entity report

Choose **Entity analytics** to give each entity one contribution per group.
Define players by `thread.userId` and stories by `story.id`. Edit the highlighted
parts of **Report** to ask the following question.

> For each **Story**, find the **highest value** of **thread › currentScene**
> for each **player**, then calculate the **average** across players.

Choose **Run report**. Change the entity to a session to count attempts
separately. **Find fields** refreshes suggestions. Save the report to share
its settings and selected columns.
