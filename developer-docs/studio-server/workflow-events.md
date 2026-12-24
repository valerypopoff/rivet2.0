# Workflow events

Workflow events provide append-only structured observations and bounded operator
analytics in the existing managed PostgreSQL database. They are deliberately
independent of recording retention and current project rows. Deleting or renaming
a project does not delete events or rewrite their historical name snapshots.
The sidebar actions start compact with Run recordings and an ellipsis icon. Expand
the ellipsis to reach Workflow events, immediately after Published. The top-right
cross shares the first action's row, without adding height or covering its click
target. It collapses the actions again; open modals and their retained state are unchanged.
Pointer clicks do not move focus to the replacement toggle. Keyboard activation
retains that focus transfer so Enter/Space navigation remains usable.

[Run result and run time](#root-run-results-and-run-time) use one completion
record per root. This keeps historical events immutable and lets reports and
CSV exports use the same outcome and duration as Run Activity.

**Combine events** matches individual events by run or selected fields.
It can join retained events to the root completion record.
[Combine queries](#combine-queries) aligns counts from saved summaries and
event joins by period. Calculations work on those counts. Two series can
include the same player, so adding their counts can count a player twice.

Recording can be switched off while retained events remain queryable.
The API advertises the two views independently through `canCombine` and
`canCompareQueries`. Comparisons with Combine events inputs also need the join qualification.

## Combine events

The control-plane router owns capability negotiation. `combine-definition.ts`
validates saved definitions and incoming queries. The explorer, CSV export
and web app dashboards all use `readCombine` in `combine-read.ts`. All batches
share one reader permit, a read-only Repeatable Read transaction and a
five-second deadline. Any failure discards the accumulated results.

| Limit | With a time split | Without a split |
| --- | --- | --- |
| Candidate events across all sources | 25,000 per period | 25,000 across the range |
| Input data | 8 MiB per period | 8 MiB across the range |
| Combined rows | 2,000 per report | 2,000 per report |
| Response size | 4 MiB per report | 4 MiB per report |

A period is a minute, hour, day or other selected interval in the query's
time zone. A **page** bounds timestamp discovery. A **batch** holds complete
periods for matching. Changing the page or batch size must preserve period
boundaries, ordering, counts and the report-wide limits.

### Admission and matching

`batches` counts candidates by event name and time, or by project and time
for a node. Count overlapping aliases separately. Apply graph, node and source
predicates after admission. An unsplit read probes each source up to the
remaining allowance plus one. For a split read, `periodPage` merges indexed
timestamp streams newest first and groups the first 25,001 candidates with
the same period expression as matching. Empty periods cost no extra queries.

Defer the oldest period on a full page. Resume strictly before the earliest
consumed timestamp, preserving microseconds. A clock rollback across midnight
can interleave two dates. Check the previous offset before cutting the page,
even when only the later midnight is visible. If neither date can be consumed,
retry once with up to 50,001 timestamps and check each date separately.

Compute running totals and extrema from a fixed window edge to keep long
minute ranges efficient. Group complete periods into batches targeting 5,000
candidates. When another page remains, yield between batches for 20% of the
preceding batch's elapsed time, capped at 20 ms. This leaves CPU for writers.
The wait counts toward the same deadline. Single-page reads have no delay.

Keep planner preferences local to the transaction. Sorting an unrelated index
can read past the probe limit. Discovery passes the selector through a scalar
subquery. For payloads, the singleton `ANY` predicate preserves the leading
selector in index order even for a very common source.

`collectMatches` sizes the columns used by each alias, charging the logical
JSON text once per candidate for payload paths. If a batch exceeds the input
budget, split it at a period boundary near the midpoint and process each half
serially. For interleaved dates, filter the admitted rows by period and restore
event order after matching each date. Reject an oversized single period.

Match by typed key and period. For first/latest, keep the winning timestamp
and UUID together with the full count. Expanded sources keep each event and
its partition count. Count every occurrence of an invalid key. Apply result
conditions before charging rows against the shared output limit. Size repeated
cells before loading them and check the final serialized response again.

Use primary-key lookups for result predicates, projections and run completions.
This applies when a run result or duration is used as a key, filter or output.
Keep the correlated `LIMIT 1` on those lookups. Without it PostgreSQL can hash the
whole completion table for a small report. Reports and field suggestions recheck
storage availability before returning data. Date bounds are filters over existing
rows, independent of retention settings or the current time. Reuse the existing
event reader, authorization and ordinary SQL predicates. Keep all of this out of
event recording and completion.

### Saved joins and results

The saved Combine events collection has its own ETag. Only a qualified
control or combined process registers it. There is no migration.

The dashboard keeps the Combine draft separate from its last run. Pages slice
one completed result. CSV runs one fresh authorized query and does not replace
the displayed table. An absent source, a missing payload field and JSON null
have distinct meanings. Combine payload cells expose the JSON type on hover
so text such as `false` can be distinguished from a boolean. CSV keeps its text representation
and formula protection. The explorer waits for an explicit run. Web app components
load their selected saved query on mount.
Field suggestions apply only while their source, date range and custom fields
remain current. Keep source aliases stable when a source is removed or added.
Saved query and source IDs must also work on plain-HTTP local dashboards.

## Shared condition editors

Events, Summary, Entity analytics and the source and result filters in
Combine events share the operators and typed operand conversion in
`workflowEventConditions.ts`. Combine queries uses each summary's saved rules.
`useConditionBuilder` in `EventConditions.tsx` looks up fields by name and
chooses the editor for each rule. Numbers support range comparisons and
strings support text matching. Run results use a fixed list of choices.
Only event and Combine rules offer presence checks. Distinct counts exclude
missing and null values before applying [value conditions](#distinct-value-conditions).

`parseEventQueryDefinition` validates event and value rules before opening
a database read. Combine uses the same operand checks and resolves field types
by source alias. Saved queries and reports use these checks without compiling
SQL. Recheck a saved query's rule budget after adding project and source filters.

All four views ignore JSON null when inferring a scalar type. For example,
a sample with numbers and nulls supports numeric comparisons. Mixed scalar
types and null-only samples default to string. An explicit field type takes
precedence. Refreshing discovery preserves fields used by conditions, columns,
grouping and distinct counts, even if the new sample omits them or suggests
another type. Keep this rule when copying Events conditions into analytics.

Combine uses the same **Data:** prefix as the other field pickers. For
example, **projectId** is metadata and **Data: projectId** is payload data.
New Combine columns use the picker label as their initial heading. Restoring
a query preserves its saved headings, including those used in CSV.

## Entity analytics

The header switches between **Events** (Events, Summary, Combine events and
Combine queries), **Entity analytics** and **Variables**. The first switch to analytics copies the ordinary
event name, time range, conditions, source, project and custom fields. The two
drafts then change independently. `scopedEventConditions` applies the same
project and source restrictions to both views. It keeps OR groups nested
under AND so the restrictions apply to every alternative. Copied conditions
keep their field types.
The two Combine views keep their own drafts.

Opening a saved report restores its settings without running it. Events,
Summary and Entity analytics share field suggestions for the same event name
and time range. When the sample is missing, opening a saved report or switching
to analytics with the same Events source requests `/api/workflow-events/fields`
once. Capture the Events source at the mode switch, even while the server is
still checking capabilities. Reports with the same source reuse an in-flight
lookup. Successful empty samples count as complete. Changing the source
cancels a pending lookup. Switching away cancels the active read or export.

Each API process admits one Workflow events read at a time. **Finding fields…**
explains why the report actions wait even when **Event source** is folded.
When reopening Events, check for a matching sample separately from the rows.
The rows can arrive before field discovery fails or gets cancelled. Retry
missing samples on reopening either view.

**Run report** and **Export CSV** each make one fresh, authorized request.
Starting a run clears the previous table so a failed refresh cannot leave
an old answer on screen. CSV never replaces
the displayed results. Both paths validate the response against the requested
measure, grouping and event count before displaying or exporting it.
Distribution rows must be unique per typed group and value. Every group
with intervals needs at least one starting event in addition to its pairs.

**Entities** appears first because the server shares entity definitions across
reports. The divider separates these definitions from **Saved reports** and
the report editor. Selecting a report leaves the entity library intact.
Changing an entity saves only the shared definition. The **Saved** indicator
beside the report applies only to report edits. Deleting a saved report
leaves its settings in an unsaved draft and shows **Report deleted**.

Selecting an entity lists the saved reports that use it as the contributor
or to pair events within a history. **Remove entity** stays disabled
until the last dependency is removed. The server also checks these references
on every library write. A group, condition or measurement uses the underlying
field directly. For example, removing Story leaves reports grouped by
`story.id` if that was its identifying field. If a draft loses its contributor,
choose another one to keep using the same measurement.

### Building a report

1. Select the event name and set the time range beside **Run report**.
   **Find fields** samples recent
   matching events. Add missing paths or override mixed sample types under
   **Custom fields**. Use a JSON array of segments for literal dots in keys.
   The picker, results and CSV headers quote keys containing the path
   separator. For example, `"story › id"` is one key and `story › id` is two.
   Changing the event name or dates keeps custom fields and the types of
   fields already in use. **Find fields** and an explicit **Run query** in
   Events or Summary refresh the sample even when suggestions are available.
   Event name suggestions from the same date range remain available while typing.
2. Give an entity a name and select its identifying field. For example,
   Playthrough can use `thread.id`, Player can use `thread.userId` and Story
   can use `story.id`. New entities remember the identifier's field type for
   use in conditions and measures when a sample is unavailable. An explicit
   custom field overrides discovery. Typed JSON IDs stay distinct in SQL
   regardless of the picker type. To rename an entity, select its chip, edit
   the name and click **Update entity**. This preserves the report's subject
   and measure.
3. Edit the highlighted words in **Report**. A new report starts with
   **Overall, count events for each entity, then calculate the average across
   entities.** Select **entity** to choose who contributes one value. Adding
   the first entity to an untouched report selects it. Selecting another
   named entity preserves the measurement.
4. Select **Overall** and choose the groups to compare. Select **No grouping**
   in the same menu to return to a single population. The group can be a
   named entity or a field. For a field the sentence starts with “For each
   value of …”. Data fields keep the **Data:** prefix when their name also
   identifies metadata. The menu marks an entity with **(entity)** if its
   name matches a field label or **No grouping**.
   Removing a custom field keeps the grouping key.
   If the field is unavailable, restore it, select a different group or
   explicitly choose **No grouping** before running, exporting or saving.
5. Select **count events** to change the measurement. For **Highest value**,
   a field picker appears and offers numeric fields. Pick a field, then
   select the final statistic. Each menu uses the current measurement and
   field type. Changing a selection keeps compatible choices. Check the new
   summary if you switch types. Editing the sentence never runs a report.

For example, to measure average completion depth across players, build this
sentence by selecting the bold terms.

> For each **Story**, find the **highest value** of **thread › currentScene**
> for each **player**, then calculate the **average** across players.

A player with three playthroughs contributes once per story. Change **player**
to **Playthrough** to give each attempt equal weight. Change **average** to
**Distribution** to see how many attempts reached each maximum.

The same contributor menu offers **Interval** and **Event**. For **Interval**,
choose the entity after “within each” to keep consecutive events inside a
single history. For example, these reports answer different questions.

- For each **Story**, measure the **elapsed time** for each **interval**
  within each **playthrough**, then calculate the **average** across intervals.
- For each **Story**, find the **average time between consecutive events**
  for each **playthrough**, then calculate the **average** across playthroughs.

Switching from **Interval** with **Elapsed time** to a named entity restores
the last per-entity gap measurement in this draft, defaulting to **Time
between events · Average**. The final statistic stays independent. Switching
back to **Interval** keeps that entity as the history boundary, even after
temporarily selecting **Event**. Event queries omit the history ID. A pause
cutoff stays in the draft while editing another measurement. Only active
settings enter queries and saved reports. Opening a report resets these
draft preferences.

For simple event counts use **Events → Summary**. Existing event reports
remain editable. In “Overall, count events”, select **events** to switch
contributors or **count** to choose a field value or recording time. Entities
named Event or Interval have an **(entity)** suffix in the contributor menu
and use **ID** in the sentence.

An entity supplies one observation per ID in each breakdown group. Events
supply one observation per matching record. Intervals supply one per adjacent
pair within the same group and ID. Two histories with gaps of 10 and 20 seconds
in one and 60 seconds in the other give 30 seconds per gap or 37.5 seconds
with equal weight per history. A single event gives zero duration and no gap.
Select **Include all pauses** to switch to **Ignore pauses** and enter a
positive number of minutes. Pauses at or above that limit are excluded after
pairing. Choose **Include all pauses** to remove the cutoff. A blank cutoff
is an incomplete edit and cannot be run, exported or saved.
PostgreSQL rounds the cutoff to microseconds, matching the recorded timestamps.
This keeps fractional minute inputs stable at the exact boundary.
Times come from database recording, so intervals between generated responses
only approximate time between player inputs.

The resolved range is absolute and half-open. Event conditions run before building histories.
Order is recorded time then event UUID. Missing, empty-string, null and
nonscalar keys are excluded and counted. Numeric and string IDs remain
distinct. Only values of the declared type contribute. First, last and change
use the actual endpoints. A missing endpoint leaves that measurement
unavailable. Numeric summaries ignore missing values. A report shows how many
measurements were unavailable and the observation count for each statistic.
Distribution rows show frequencies. Durations use seconds and timestamp labels follow the analytics time zone.

**Choose columns** in the report header opens the same picker as Events.
The available columns come from the calculation. A grouped report adds
`group` to the measurement (`value`). Statistics other than Count also
include the number of contributions (`count`). Distribution bars follow
`count` when reordered. The draft keeps one layout for a given combination
of grouping, Count and contribution type. Switching between entities,
intervals and events restores the default columns so hiding an entity count
cannot hide the interval count in a later CSV. Undoing the change restores the
previous selection until the user edits another layout. Apply the same rule
to saving and exporting. Stale results use their own query to select the layout.
Run the report again before editing those columns.

An optional ordered `columns` list on each saved report controls the table
and CSV. Older reports show all available columns. Reject duplicate or
unavailable keys when saving. An empty selection keeps the picker available
and disables export. Column edits are local until the report is saved.
Keep these keys out of the analytics query and use the selection from the
start of an export, even when the user edits the layout during the request.

### Implementation and limits

`studio-server-shared/workflow-events-analytics.ts` defines property types,
allowed statistics and available columns for both the controls and API.
The saved report reader passes the optional layout to `parseAnalysis` for
validation against the calculation. The executable query omits the layout.
`EntityAnalyticsPanel.tsx` and `EntityMeasurements.tsx` use the existing
field picker, condition editor, foldable sections and CSV writer.
`entityReportText.ts` defines the grammar
for each measurement and summary. `EntityMeasurements.tsx` renders the
sentence directly from the draft. The grouping, measurement and contributor
pickers stay reachable in every form. Repeated references to the contributor
are derived from the same selection. Render a named contributor such as
`users` as inline code in the summary, using the same style as a field name.
Keep generic terms such as “events”, “intervals” and “these IDs” in plain
text. Saved reports use the original field,
property and statistic keys. The server never receives sentence text.
`useEntityAnalytics.ts` owns report requests and settings.
`useWorkflowEventDiscovery.ts` keeps the eight most recent successful field
samples in memory for the modal. `eventFieldSource` keys them by event name
and either exact UTC bounds with fractional seconds or a rolling amount and unit.
Reopening a rolling report refreshes the sample. Filters, entity
definitions, saved types and custom fields stay out of the cache. Events
and Summary can also narrow an all-events sample to its sole event name
while editing. Saved reports always require a matching source.

Infer each scalar type once when the response arrives. `workflowEventFields`
combines the entity library, inferred fields, selected fields and explicit
declarations in increasing order of precedence. Metadata types stay fixed.
Event name autocomplete combines names from the same time range without
mixing payload fields between names.

Control servers advertise `canAnalyze`. POST `/api/workflow-events/query` with
`mode: "analytics"` uses the existing read admission, timeout, cancellation and
store checks. `workflow-events/analytics.ts` validates a closed set of operations
and compiles a single parameterized, read-only PostgreSQL statement. All matching
rows participate before the display limit. Reports exceeding 500 rows or
4 MiB fail as a whole. Run outcomes join only when referenced. No event write,
workflow execution, retention or table migration changes are required.

GET and conditional PATCH `/api/app-settings/workflow-event-analytics` share a
versioned settings domain for up to 100 named entities and 50 reports (256 KiB
total, 64 KiB per executable query). Definitions store field paths, types,
conditions and date bounds. Each saved report must declare its data fields
for conditions, measurements and breakdowns so it can reopen without a sample.
Definitions contain no results.
When adding a property, extend the shared catalog and the exhaustive SQL
expression map, then check both save and execution.

The settings ETag protects the whole library during a write. An open draft
also retains the saved report it was based on. Switching modes or refreshing
after a conflict can fetch a new ETag while the draft still holds older edits.
If that specific report changed or disappeared, update and delete stay
disabled. **Reload latest** opens the newer definition. **Keep as a copy**
keeps the draft and clears its saved identity so it can be named separately.
Changes to unrelated reports do not invalidate the draft. A save only covers
the edits submitted at click time. If the user keeps editing while the request
is pending, the draft retains those edits and the UI withholds **Saved**.

## Time periods

`WorkflowEventResultsBar.tsx` puts the time controls on the left and the Run
and CSV buttons together on the right in every result view. It stays
visible when panels are folded. The shared view switcher
for the four Events views sits between horizontal dividers. Events and
Summary show it after Event conditions. Combine events and Combine queries show it
just below Saved queries and scroll to the top on entry. When the switcher moves,
keyboard focus follows the selected view. Align result
status and analytics counts under the actions, outside the scrollable table.
The time controls are the only range display. Omit the query timestamp and
range summary in every view. Show only positive counts in the status line.
Entity analytics checks matches, invalid IDs or groups and unavailable
measurements independently, even when the report has no rows. Combine shows
an empty message in the table when no combinations match. Keep zero values
in result cells and CSV exports, including counts for empty time buckets.
Use amber for warnings about stale data. The bar owns the shared action
and status layout and disables Run and CSV for the duration of a run or export.

**Settings → Workflow events → Analytics time zone** is a browser preference
(`rivet.workflow-events.timeZone`). Save stores the selected IANA name or UTC
locally, or clears the override for Automatic. Switching Settings tabs keeps
the draft. Revert restores the last saved values, and closing Settings discards
unsaved changes. A zone-only save skips the server update. When recording or
retention also changes, the server update must succeed before the local write.

If server settings fail to load, keep recording and retention disabled and
show the load error alongside them. The browser preference remains editable.
If browser storage rejects a combined save after the server accepted its
changes, keep the zone pending for retry without repeating the server write.
Unavailable storage or an unknown zone falls back to Automatic on read.
In that mode, inputs use browser time, result timestamps use UTC and splits
use the query's own zone.

On opening Workflow events, apply the chosen zone to exact date inputs,
event and Combine times, analytics timestamp values and calendar splits.
Use the zone for the split read itself so daily counts match the displayed
calendar. Replay from page one if the effective zone changes. Keep original
query definitions, raw timestamps, sorting instants and recording unchanged.
CSV bucket labels follow the read, while timestamp cells retain full precision.
The web app builder and viewer use the same preference when they share
browser storage with Settings. The Query workflow events node runs independently.

**Exact dates** uses date inputs with a 60-second step separated by an
em dash. Accessible names identify the start, exclusive end and time zone.
Let the browser size each input for its localized date, time and picker
icon. Wrap the fields when space runs out. Native controls can retain seconds
even with a minute step, so limit both the displayed value and incoming edits
to minute precision. Resolve edits to instants in the viewing zone. Reject
skipped minutes, retain them in the draft across mode changes so the user can
correct them, and choose the earlier occurrence for ambiguous edits.
Preserve full precision in untouched bounds, calculations and CSV exports.

The initial date fields cover 24 hours ending at the next minute boundary
(or the current boundary if already exact). This is a display default.

**Last** starts at 24 hours and accepts a positive whole number of hours, days,
weeks or months. Days span 24 elapsed hours and weeks span 168, including across
daylight-saving transitions. Months go back to the same local time and day of
the month, clamped to the last day of a shorter month.

Each **Run query** or **Run report** click sets a new exclusive end at the
browser's current time. Capture both bounds before waiting for an outstanding
field lookup. Keep the submitted bounds and the corresponding amount and unit
on the draft. Paging, field discovery and CSV exports leave them unchanged.

**Exact dates** shows those bounds in the viewing zone. Repeated switches between
the two modes preserve the instants, including seconds and the UTC offset
during a repeated hour. Reuse matching field suggestions and keep results
current when the submitted bounds and filters still match. Reopening in
**Exact dates** keeps the range fixed. Switching back to **Last** restores
the amount and unit.

If the selection has no matching run, switching to **Exact dates** uses the
current time as the end. An invalid amount leaves the previous date inputs
available for editing. Save only the active period. Loading a saved definition
clears the previous draft's submitted range and inactive choice.

Field lookups and exports also resolve **Last** against the browser clock.
Send only absolute `from` and `to` bounds to the read API. The Events
sample taken after a query shares its bounds. Keep the same bounds through
pagination, loading run metadata and every page of an export. Reopening a
rolling Events query starts at the first page with a new end time.

Use the amount and unit to match rolling field samples. An exact range can
reuse a rolling sample if both bounds match. Keep the two cache entries
separate so a subsequent exact search cannot replace rolling suggestions.
When checking for edits, compare the result with the submitted range for
the selected amount and unit. Elapsed time alone leaves the result current.

Each saved query, combination or report can carry `last`, for example
`{"amount": 2, "unit": "weeks"}`, alongside its name and ID. The query itself
keeps the absolute bounds from the save. On restore, `last` takes precedence.
Older entries without it keep their exact dates. Deploy the updated settings
readers before saving rolling periods, time buckets or report column layouts because older
readers reject unknown keys.

### Split by time

In any view, choose **Split by time** beside the period, choose a minute,
hour, day, week, month or year, then run the query or report. Choose **No
split** to restore whole-period results. For example, **Last 1 month** with
**Week** shows the part of each Monday-based week within the rolling month.
The first and last buckets can be partial. For example, **Last 24 days**
ending at noon in Tbilisi produces 25 dates. Changing the split leaves both
the source and the field discovery sample alone. The calendar column stays
first even when the user hides or reorders measurement columns.

The dashboard enables splitting when `GET /api/workflow-events/capabilities`
returns `canSplitByTime: true`. Older APIs reject `timeBucket` during
validation. Each opening checks support before replaying a split query.
Whole-period reads start immediately. If support is missing, preserve the
draft, block running, exporting and saving the split and allow **No split**.
If a local dev dashboard shows an unavailable
split after a source update, rerun the [same dev launcher](server-stack.md)
to rebuild the API, reopen Workflow events and rerun the query.

The optional query property `timeBucket` holds the unit and the browser's
IANA time zone at selection, for example
`{"unit":"week","timeZone":"Asia/Tbilisi"}`. Preserve it through saves,
the initial Events-to-analytics copy and saved reports. **No split** omits
`timeBucket` from reads and saves. Keep the previous zone in the current
draft so enabling a split again uses the same calendar, even on another
operator's machine. Loading a different definition replaces that draft choice.
Apply any viewing override consistently across reads, pagination and exports.
Each returned row or summary group includes `bucketStart` in UTC
when split. Tables and CSV put the calendar label before the selected
columns and show the zone in its heading. Intraday labels include the UTC
offset so the repeated hour at the end of daylight saving is distinguishable.
Use the same hour boundary for stored events and empty rows. When the
clock jumps from 01:59 to 02:30, the short hour starts at 02:30 and the
next starts at 03:00. For daily and larger units, derive the final local
date from the last included instant so a repeated midnight cannot hide it.

Count only events in the original half-open range. Distinct history conditions
can also read earlier matching events to classify those values.
Use one database snapshot for the entire query, independent of bucket count.

- **Events** keeps the original event rows, newest first, including their
  precise cursor timestamps. The bucket is an additional column.
- **Summary** splits counts and distinct counts independently of both
  optional grouping fields. A user can count once in each week.
- **Entity analytics** partitions histories by time, group and contributor
  before computing measurements. No interval crosses a boundary. For a
  weekly average of player maxima, first find each player's maximum in
  that week, then average those maxima. Do not average weekly averages to
  reconstruct a whole-period report.
- **Combine events** includes the bucket in each source's match key before
  ranking. Picks, matches and match counts are local to that bucket.

Ungrouped counts and distinct counts include zero rows for empty buckets.
Other statistics and grouped results only include observed values. The
existing 500-row aggregate budget covers all buckets together. Bound calendar
generation before deduplication. Probe for a 501st bucket, allowing four
quarter-hour ticks per hour and one extra date for skipped civil days. Summary
flags truncation and refuses partial CSV. Analytics rejects oversized
reports. Select a coarser unit or a shorter range to fit.

### Reusable condition variables

**Workflow events → Variables** opens the first saved variable, or a blank
editor for an empty library. Select a row to edit it or click **+ New**.
Enter a name, choose **String**, **Number**, **Boolean** or a list of one of
those types, then click **Save variable**. Edits take effect on the next
query or report run, including in web apps. Variables are visible to server
operators. Keep secrets out of this library.

The list and condition pickers show variable names as saved. The menu marks
a variable named `Literal` with `(variable)` to distinguish it from manual entry. The
list also shows each type and the number of items in a list variable.
With eight or more entries, **Find a variable** filters by name. The list
scrolls independently beside the editor and moves above it on narrow screens.

For example, save a **String list** called `Test players` with one ID per line.
In **Event conditions**, select `Data: thread › userId`, choose **is not one
of**, then open **Literal** and pick `Test players`. This excludes the same
players across multiple queries. Use strings for IDs with leading zeros or
integers outside JavaScript's safe range. Lists also accept commas. Unquoted
items in the variable editor are trimmed. Put a JSON string on its own line
to preserve commas, line breaks, surrounding whitespace or an empty string.
Changing a scalar to a list keeps it as one item. Changing a list to a
scalar uses its first item. Changes stay in the editor until you save.

The **Literal** menu appears when a saved variable matches the field and
operator. **Is one of** and **is not one of** accept lists. Other comparison
operators take a scalar. The same picker works in Summary **Value conditions**,
Entity analytics and Combine source and result conditions. Run result keeps
its fixed choices. Appearance periods and presence checks have no variable
picker. Query workflow events nodes keep their existing JSON inputs and
interpolation.

Servers advertise `canUseVariables`. The operator resource
`/api/app-settings/workflow-event-variables` uses the `workflow event variables`
managed settings domain with ETag and If-Match. Each entry has a stable UUID,
a case-insensitively unique name and a typed JSON value. The library accepts
100 entries within 256 KiB. A list has 1–100 elements. Each variable and
the combined values referenced by a single query must fit within 64 KiB.

A rule stores `value: { variableId, type }` with the expected scalar type.
The operator determines whether a list is required. Existing literal rules
retain their format. Renaming preserves references. To delete a variable or
change its type, first update the conditions in each saved query or report
using it. A rejected edit identifies a dependent query or report by name.
Concurrent changes to either side of a reference can return HTTP 409. Review
the latest settings before retrying. Select a changed variable again to
reload it. If another operator edited or deleted it, **Keep draft as new**
preserves the local name, type and values for a separate save with a new ID.
Give the draft a unique name before saving it.

The query parser owns traversal and type checks for references in event,
distinct value, report and Combine conditions. On each execution the store
resolves them against one library revision on a freshly parsed query.
Missing or incompatible variables fail the query before SQL construction
and cursor validation. Literal-only reads skip the library. Web app tables
and charts use the same path on refresh. Their
responses contain only the requested projection and omit variable definitions.

### Distinct value conditions

In **Summary → Count distinct values**, selecting a field reveals the
**Value conditions** panel below the metric and grouping controls. The
**Event conditions** panel filters individual events. **Value conditions** rules
determine which distinct values count within each group and period. Every rule
refers to the current `distinctField`. Changing the selection updates every
rule. An incompatible operator blocks submission until corrected. Keep saved
distinct and grouping fields visible even when discovery and type hints
omit them.

`ValueConditions.tsx` uses the same AND/OR controls as **Event conditions**.
Each period defines its **Appeared** rule and, when supported, its **Did not
appear** counterpart. Switching between them preserves the day count. The
day count stays separate from comparison operands, so changing to **equals**
cannot turn a lookback into an ID.
`workflowEventConditions.ts` converts both trees between editor and wire
formats. An empty root counts all values and omits `distinctHistory`, keeping
the ordinary distinct-count plan. A single rule under the default AND uses
its original object shape so existing saved queries work without migration.
Preserve OR even with one child so the next rule uses the chosen operator.
Groups use `{ combinator: 'and' | 'or', rules: [...] }` with nonempty children. The API
applies the same complexity limits to each tree independently (32 rules,
80 total nodes, maximum depth 4 with the root at 0).

A comparison uses `{ operator, value }` and inherits the distinct field.
`eventComparisonInputs` defines the shared equality, membership, text and
numeric operators. Saved comparison operands must match the field type.

For example, this tree counts a value once if it is new or starts with the
literal prefix `premium_`, including when both rules match.

```json
{
  "combinator": "or",
  "rules": [
    { "kind": "first" },
    { "operator": "startsWith", "value": "premium_" }
  ]
}
```

Use inline `<code>` for the fixed field in each rule and in custom field
lists across Events, Entity analytics, Combine events and the node query
builder. `WorkflowEventsModal.css` gives these names a dark background
and lets long paths wrap.

| Condition | Definition | Test against the latest earlier occurrence |
| --- | --- | --- |
| Appeared for the first time | `{kind: 'first'}` | None in retained matching events |
| Appeared sometime before | `{kind: 'returning'}` | At least one in retained matching events |
| Appeared in the previous period | `{kind: 'previous'}` | In the immediately preceding period |
| Did not appear in the previous period | `{kind: 'notPrevious'}` | Absent or earlier than that period |
| Appeared in the previous N days | `{kind: 'active', days: N}` | At or after the lookback boundary |
| Did not appear in the previous N days | `{kind: 'inactive', days: N}` | Absent or strictly before the lookback boundary |

N must be a whole number from 1 to 3650. Both negative rules include
first-time values. To count returning players after a break, combine
`returning` AND `inactive`.

Use the same event name, project, source, conditions, typed distinct value
and grouping keys for both history and visible activity. For `first`, count
the value once in the bucket containing its earliest retained matching event
if that event is in `[from, to)`. For `returning`, count the other active
values in each bucket. If the range starts at noon, a morning visit makes
an afternoon visitor returning even with a daily split.

Previous-period and N-day rules use the start of the full calendar bucket
in the query zone. A morning visit on the same date is outside the previous
day. N days goes back by local calendar days. Without a split, the selected
range is one period, the previous period has equal elapsed length and each
day is 24 hours. The lookback includes its lower bound and excludes the
current period.

For day and larger splits, compare local dates. The database bucket key can
point to the second occurrence of midnight or to 01:00 on a day with no
midnight. Using that instant as the cutoff would misclassify visits. For
minutes and hours, compare instants so repeated hours remain distinct.

`compileEventQuery` applies the entire tree to the deduplicated value in
the count's SQL `FILTER`. Keep value comparisons out of the event `WHERE`
clause so OR branches can match independently and groups with zero matching
values stay visible. `sqlConditions` and `sqlEventComparison` in `event-sql.ts`
also compile ordinary filters with the same typed, parameterized comparisons.
Comparison-only trees use the selected range and skip the history window.

When a rule needs history, collapse events before the first bucket into one
historical row per group and value. A window over per-period maxima finds
the last visit in an earlier bucket. The minimum timestamp within the first
bucket also catches visits before `from`. Scan back to the earliest required
boundary, or through all retained matching events if any rule needs first-time
or returning status. Only visible invalid rows contribute to exclusion totals.
A valid value that fails a condition contributes zero.

History depends on retained events. Expiry can change the result on rerun.
Saving a definition preserves its rules for CSV, charts and web app
components. Viewer date changes recompute history while the saved split,
conditions and filters remain fixed. Keep event and value conditions out of
headings in the modal, web apps and exports. The distinct chart title is
`Distinct · <field>` and the count column is `Count`.

## Ordinary Events and Summary reads

Event queries, comparisons, event joins and field suggestions accept valid ordered absolute
dates, including historical dates outside retention and future end dates. The
interval remains inclusive at From and exclusive at To. A range with no matching
stored events returns an empty result, not a retention error. Retention controls
background deletion only; it does not clamp dates or invalidate an in-flight read.
Rows older than the configured retention can remain visible until cleanup deletes
them. Reads still recheck the active store and cancellation before returning results.
Any dispatched SQL and transaction cleanup must settle before the reader's permit
is released. These checks use in-process state and add no SQL to workflow
execution or event recording unless a workflow explicitly queries events.

Editing a fixed bound sets it to the start of the selected local minute.
Restoring a saved period preserves fractional seconds on each untouched bound.
`isWorkflowEventRange` in `studio-server-shared/workflow-events-types.ts`
compares absolute bounds without truncating fractional seconds; equal instants
with different offsets or trailing zeros still form an invalid range. Events,
Combine and field discovery
use the same browser range preparation. Keep local date edits as text until
submission, and reject invalid calendar dates or times skipped by a daylight-saving
change instead of silently normalizing them. Format controls using local calendar
fields so historical offsets with seconds round-trip correctly.

Queries using run results or run time in columns, filters or summaries
require a completion snapshot. The browser rejects an absent or changed snapshot
on subsequent pages and abandons the CSV before offering a file.

The modal handles access denials across Events, Summary, Entity analytics and
Combine. A denied read, export, save or conflict refresh clears the active table,
retained event rows and shared suggestions, even after switching views and
returning. Only a fresh modal opening supersedes outstanding settings requests
from a previous opening. Cancel pending reads and exports so late results cannot
repopulate the table or trigger a download. Preserve draft fields and types, including
unfinished conditions. A transient export failure preserves the displayed results.

## Query workflow events node

**Debug → Query workflow events** reads raw Events rows on Rivet Server's
Node executor. **Build query** opens a host-provided editor. It reuses the
explorer's filter panels, field discovery, period controls and query conversion.
**Find fields** samples suggestions on request. Editing the form never executes
an Events query. The preview retains rolling periods and absolute timestamps.
Apply updates the node's JSON in one edit. Cancel discards the draft.

The canvas shows the authored JSON with the same syntax highlighting and
preview limits as Object. A connected Query input replaces the preview with
an input indicator. The JSON template is the single saved representation.
The node and saved queries share `restoreWorkflowEventDraft`. The node
infers custom types from comparisons and validates the resulting draft
with the same fixed metadata types as the form, including numeric run
duration. The generated query must match the original before editing.
Unsupported templates and cursor queries stay editable as JSON. The
node uses the Object node's interpolation rules for inline variables.
A connected whole-query object bypasses interpolation.
See the [node reference](../../packages/docs/docs/node-reference/query-workflow-events.mdx)
for the input format and a Code node example.

The JSON editor and optional Query object port accept the same definition.
`workflow-events/query-definition.ts` resolves `last` once, adds any `source` and
`projectId` scope to the filter and rejects summary fields. Omit an
unused scope. Explicit blank scopes fail so an empty input cannot remove
a restriction. The normalized definition has a 64 KiB budget independent
of pagination. The internal request allows another 5 KiB for the cursor
and page controls. The event store applies validation, read admission,
deadlines and cursor checks.
The node follows up to 100 rows per request, stopping at the requested
`limit` (default and maximum 10,000) or after a page brings serialized rows
to at least 12 MiB. Each page adds at most 4 MiB of row data. **Has more**
and **Next query** expose the continuation with fixed bounds and the cursor
carrying any run snapshot. Each page must contain object rows and either
a null continuation or a new cursor after at least one row. Omit the cursor
on the first request. Reject an empty cursor to avoid replaying page one.

**Error behavior** shows only the **Catch all query failures** switch.
`catchQueryFailures` defaults to false, including when missing on a saved graph.
With the switch off, the node exposes three result ports and throws on failure.
With it on, a failure sends a string to **Query error** (port ID `error`)
and skips all three result ports. Success skips **Query error**, including
when no events match. Preserve cancellation and discard earlier pages on
failure. Thrown errors and **Query error** share the same message, including
the page number for read failures. Avoid echoing
interpolated JSON, database diagnostics or stack traces into the graph.

The internal query route forwards safe messages for invalid queries (400),
busy readers (429), unavailable storage (503) and timeouts (504). The hosted
worker receives the same messages over its existing read capability.

Reading is independent of the recording switch. Keep the reader separate
from the append capability. Editor execution uses `POST /internal/workflow-events/query`
behind both proxy and executor credentials. Hosted execution uses the run's
`workflowEventReader` directly or through the optional `workflowEventReads`
worker capability. Neither browser execution nor an append-only host can read.
An authored workflow can read across projects. Never forward arbitrary public
request bodies into Query or expose the raw output in a public app. Use
server-controlled scope and return only the intended analytics. Dashboard
cards continue to use their own saved-definition and column restrictions.

## Ownership

- Core `model/WorkflowEvents.ts` owns portable validation, producer admission,
  operation identity and acknowledgement validation. **Record workflow event**
  keeps the serialized type `recordWorkflowEvent`. The editor displays the new
  name for the previous default title without rewriting saved graphs or
  historical event metadata. `RecordWorkflowEventNode`
  owns the node's ordinary outputs and nonfatal warning. The node belongs to
  the Debug picker section and uses the shared debug bug icon on its title.
- Both Core `api/createProcessor.ts` and Node `createNodeProcessContext` forward
  the optional sink. Node's `run()` constructs its own context; forwarding only
  through Core is insufficient.
- API `workflow-events/` owns configuration, admission, PostgreSQL writes,
  parameterized queries, HTTP routes and bounded retention.
- Shared `workflow-events-types.ts` defines the filter tree, metadata types
  and operand kind for each operator. Events and Combine use the same rules.
  Combine result rules qualify the field with a source alias. Infer types
  separately for each alias, giving explicit types priority over operands
  and using a default only for paths with no type information.
- API `query-definition.ts` validates definitions and operands before execution
  or saving. `combine-definition.ts` shares one condition budget across all
  sources and the result. `event-sql.ts` binds parameters and compiles filters.
  `event-time-sql.ts` owns calendar buckets and distinct history predicates.
  Keep query-specific SQL in `query.ts`, `combine-read.ts` or `analytics.ts`.
- `read-snapshot.ts` starts a read-only Repeatable Read transaction for
  Combine events and Combine queries. It checks the remaining time before
  each statement. The caller commits only after all reads succeed.
  The store discards the connection on failure so PostgreSQL rolls back.
- `workflow-events/settings.ts` owns the persisted recording switch and retention
  through the managed settings repository. It is excluded from eager per-request
  snapshots; appends read the synchronized cache outside any opening request's snapshot.
  Changing the switch does not add a database query to each event or workflow.
- `hosted-runtime-policy` binds host provenance. `RunServices` carries the
  optional capability into isolated workers and retains accepted work through
  settlement. The existing protocol number is unchanged: old capability objects
  simply omit the optional `workflowEvents` field.
- `studio-server-executor/src/workflowEvents.mts` is the ordinary Server editor
  Node HTTP adapter. It shares the Core producer contract and uses the existing
  trusted proxy/executor headers. It is not a browser append API.
- The web controller owns read lifetimes, retained drafts and pagination.
  `workflowEventsQuery.ts` projects the draft to one typed query for submission
  and stale-result detection. `workflowEventFields.ts` builds field and column
  choices. Its `customFieldEdit` helper lets every editor replace an existing
  field's type at the field limit. `workflowEventConditions.ts` converts
  between Query Builder rules and saved filters. `workflowEventRanges.ts`
  resolves picker dates and keeps rolling periods stable across reads.
  Reuse these helpers when editing filters or periods outside the modal.
  `workflowEventsApi.ts` validates response shapes before replacing visible
  results and preserves the original JSON property names and values.
  The modal reuses the shared project-settings header/title/close styles, with
  its content scrolling below the header. The shared `modal-sizing.css` keeps
  the usual 960px width until the results need more room. Tables can widen
  the dialog up to the viewport minus 16px on each side. Wider tables scroll
  inside the results area. `WorkflowEventPicker` in `WorkflowEventSelect.tsx`
  adapts Atlaskit Select for the explorer and query builder, including Columns.
  It renders dark menus in a fixed-position body portal above the dialog.
  The Columns picker prefers opening above its input. This keeps the menu
  clear of its toggle and stops wrapped chips pushing the last options off
  screen. Select handles placement when there is too little space above.
  Escape closes the active menu first.
  Filters, Custom fields and Event conditions use separate labeled panels. Filters
  lists Source, Event name and Project ID. The time controls wrap on narrow screens. Form
  controls have a 42px baseline with vertically centered button labels.
  Multiselects wrap and grow with their selections. Query-builder actions use
  the same Atlaskit button adapter, including removal and disabled actions.
  Both query editors use the danger appearance for **Delete saved query**.
  Each custom field shows its type and a Remove action. The chips share the control height
  and reset list-item margins to keep each row aligned. The custom path input
  is 340px wide and can shrink within a narrow viewport. Results follow
  the action row without an extra divider, and row details use the shared button
  component with chevron icons. Removing a custom field clears
  its column/group/distinct selections and leaves affected conditions incomplete,
  preserving their operators and values. The existing validator then requires
  choosing another field or removing the condition before running or saving;
  deleting a field must not silently broaden a query or change its value type.
  Discovery suggestions remain separate and deleting a custom definition never
  deletes stored events. Restored query field definitions appear in the same list.

## Data and failure contract

One invocation appends one named JSON object. Data properties, including `id`,
are never table keys. The operation key is an unambiguous encoding of root run,
graph run, node process and split identities. The server returns a UUID receipt
and a microsecond UTC ingestion timestamp only after the INSERT commits.
Concurrent identical deliveries return that original receipt; changed reuse is
rejected without altering history. Deduplication lasts only while the row is retained.

The node always has ordinary `recorded` and `result` outputs. Validation,
admission and storage failures are nonfatal and use the existing warning output;
cancellation still stops execution. A missing or invalid acknowledgement is
unknown, not proof that the write failed. There is no automatic write retry,
in-memory fallback or per-event toast. Frozen/preloaded results and passive
recording replay perform no writes.

The node contains thrown or malformed custom sink responses within this same
nonfatal boundary; it does not swallow actual workflow cancellation. PostgreSQL
`40003` (completion unknown), an unsuccessful duplicate-receipt lookup, or an
original receipt removed concurrently by retention remain **unknown**. A
different payload is a conflict only when the original row can be inspected.

Cancellation is checked again after PostgreSQL session setup, before dispatching
the INSERT. A cancelled caller must not start a new write at that boundary.
After dispatch, a timeout or lost connection can still leave a committed row;
unexpected storage failures therefore report an unknown outcome. They do not
trigger an automatic retry. The worker retains ownership of accepted service
work until it settles, including work whose node-level deadline has expired.

This is best-effort logging, not a business transaction prerequisite. Supported
runtime adapters contain validation, settings, admission, database and transport
failures as warning outputs. Real workflow cancellation is preserved. Waiting
for acknowledgement has a bounded per-event cost; several sequential events
can add those costs. These protections do not isolate workflows from a failure
of their shared database, host, or storage capacity. Monitor retention backlog
and database headroom before increasing event volume.

Data is a plain JSON object, at most 64 KiB UTF-8, depth eight, 256 object
properties and 4,096 values. Reject unsafe integer numbers, invalid Unicode,
NUL, accessors, unsupported objects and cycles. Use strings for large IDs.
The producer encodes after admission; the server validates the bounded parsed
shape without re-encoding the payload. Metadata and payload remain separate.

New events also retain the executing project's path, its resolved Subgraph
revision when known, and the host's execution correlation ID. Unknown values
are null; old events may omit them. An unresolved child path never borrows the
root project's path. `rootProjectPath` and `rootDefinitionKey` describe the
host's root snapshot separately. These fields are available in the explorer's
metadata filters. They are display/query evidence, never access authority.

## Capacity, queries and maintenance

- Per root: two active appends, eight waiting invocation references, three seconds
  including queue time. A timed-out transport retains its permit until settlement.
- Per API process: four active writes, 64 waiting, 8 MiB admitted bytes; one read,
  no read queue. Dedicated feature pool limits can lower the deployment pool
  ceiling, never raise it. Pools open lazily on first use.
- Reads: five-second SQL timeout, read-only sessions and bounded work memory.
  Disconnecting a client does not release capacity while its SQL still runs.
- Query input: 64 KiB, 32 predicates, four group nesting levels, two grouping fields,
  100 membership values. SQL identifiers/operators are fixed; values and path
  segments are parameters.
  Invalid Unicode and NUL are rejected before PostgreSQL. Unfinished visual
  rules, including membership lists without a value, cannot turn into a different
  query through string coercion.
- Raw pages: 50 default, 100 maximum; 4 MiB response budget. Resume after the last
  returned row using its exact timestamp and UUID. No offset or count query per page.
- Summaries return exact event or distinct counts. `maxSummaryGroups` limits
  the result to 500 groups. SQL reads one extra group to detect overflow,
  plus a totals row for grouped queries. A comparison rejects overflow
  because showing only some periods would misrepresent the date range.
  Grouping and exclusion totals use one statement/snapshot. Missing, null and
  scalar types stay distinct. Unsupported grouping values and missing/null/
  nonscalar distinct values are excluded and counted explicitly.
- Discovery samples up to 32 recent rows and offers the first 256 distinct
  queryable scalar paths. Keep checking those paths for mixed types throughout
  the sample. Set `truncated` when more rows or eligible paths were omitted.
  Each path has one to eight keys of 1–256 UTF-16 code units each. Keys must be
  valid Unicode without NUL. Empty and oversized keys remain visible in the raw
  payload and take no suggestion slots. Users can add valid paths manually.
  No full-history schema scan runs on append or catalog refresh.
- The explorer executes on open or explicit **Run query**. Typing never starts a read.
  Failed/malformed responses retain earlier results with an error. If the first
  load failed, reopening applies the complete current draft, including filters.
  Run query is disabled through the owned query and field-suggestion read, so a
  second click cannot compete with its own read for the single analytics slot.
  Draft editing and dismissal remain available; another client may still cause
  an explicit busy response.
The initial range is independent of retention. Preserve UTC instants across
  repeated local hours. See [time periods](#time-periods) for the distinction
  between initial display bounds and the time captured on each run.

- Event writes, run outcomes, reports and retention use the same PostgreSQL
  search path as the managed schema migration. Keep that search path consistent
  across all connections. The reader preserves connection options and applies
  read-only mode and its 4 MiB `work_mem` setting last. If an installation uses
  a separate schema, its maintenance lease only covers that schema's event tables.
- Retention captures the saved day count once per pass, uses the existing
  maintenance lease and deletes at most 10,000 oldest expired rows per pass.
  It continues when new writes are disabled. Bursts beyond that cleanup rate
  require observing backlog before raising event volume.

Counters use the existing metrics owner: `rivet_workflow_event_writes_total`,
`rivet_workflow_event_queries_total` and
`rivet_workflow_event_retention_deleted_total` and
`rivet_workflow_event_retention_lag_seconds`. They are process-local and must
not be presented as a complete delivery audit. No payloads or user IDs are labels.
Ordinary pool metrics include the lazy event pools. Stored-event counts do not
establish that every attempted business observation was recorded.

## Explorer panels

Across all result views, top-align cells and highlight the hovered body
row. Render strings directly as text, preserving any quotes in the value.
Keep JSON formatting for objects, arrays and expanded event details. Display
formatting must leave CSV serialization and typed grouping unchanged.

The explorer's named panels can be folded independently by clicking their
heading buttons or pressing Enter/Space while a heading is focused. All panels
default to expanded. Events and Summary share Filters, Custom fields and
Event conditions. Distinct summaries also have Value conditions. Entity analytics
has Entities, Event source, Custom fields, Event conditions and Report.
Events, Summary and the query node keep the original `Conditions` storage label
for **Event conditions** to preserve existing preferences and fold independently
of Entity analytics. Both modes use `WorkflowEventCustomFields.tsx`, with a
separate **Report custom fields** storage label for reports.
Combine queries lists eligible summaries and combined row counts, optional display names and calculations.
Combine events has Match on, Base source, each Additional
source, Columns and Result conditions. Source headings include their editable names so folded
sources remain identifiable. An empty name falls back to its source number,
and long names wrap within the panel.
`dashboard/WorkflowEventsSection.tsx` uses the editor's `CollapsiblePanelToggle`
and `collapsiblePanelStyles` with a heading, a unique `aria-controls` target,
and a visible keyboard focus style. Folding hides the mounted controls without
clearing drafts or executing a query. The browser remembers folded panels across
view switches, modal closes and page reloads in `localStorage`. Only fixed
section labels and numbered Combine source slots appear in the storage keys.
Each folded panel stores `1` under `rivet.workflow-events.folded.<label>`.
Expanding it removes the key. Folding still works when storage is unavailable.
Keep Combine panels keyed by source ID so a moved source retains its draft and
fold state. Removing a field used by a folded condition must block execution
until the reference is repaired. Restoring that field keeps the typed value.

The operator selector fits its current label and leaves the remaining width
for the argument. In all four views, **is one of** and **is not
one of** accept 1–100 values, one per line or comma-separated. The text area
grows from two to eight lines, then scrolls. Blank lines and empty separators
are ignored. A JSON string on its own line represents a single literal value,
including `"a,b"`, `"a\nb"` or `""`. Reopening a saved list quotes these values
so editing another line preserves them. Only edits in the list text area go
through `parseEventFilterList`. Switching from equality to a list keeps a
literal ID such as `one,two` as a single entry. Switching back keeps the first
entry. Saved arrays and the Run result multiselect already contain individual
values and bypass delimiter parsing. `EventConditions.tsx`
prepares stable Query Builder rule IDs for restored filters so editing a value
or opening a selector keeps focus. These IDs stay out of saved definitions.

## Sorting results

In the explorer and web apps, each data column has a sort button. A single
arrow marks the current order. Choose another column to sort ascending or
activate the current one to reverse it. The column picker and row details
remain separate controls. A dashboard table can include `order` with the
zero-based visible column index and direction of the initial server order.
For Events and Combine events this is the event time of the first source,
falling back to its time bucket. Leave it out when neither is visible.
Split comparisons start in chronological order.

Sorting is local to the displayed result. Summary, Combine queries and Entity
analytics sort all rows. Combine events sorts before paging and returns to the first page.
For raw Events the server cursor follows recorded time, so the button says
**Sort this page** when more than one page exists. Paging keeps the chosen
sort and starts at the top. Moving a column keeps its sort. Applying another
saved query or switching to an unsaved result resets the table order.
Sorting never fetches other pages, changes a saved definition, reorders a
separate chart or affects CSV.

Sort numeric text by its significant digits and keep large IDs as strings
on the wire. Equal keys keep their source order. Missing and null cells stay
last in either direction, even when their display text matches a literal
string. When formatting changes the order, `sortKeys` supplies a key by
visible column and original row index. Intraday buckets use their UTC start
to disambiguate repeated local hours. Numeric groups and minute-formatted
measurements use relative ranks so dashboards need no hidden columns or
full measurement timestamps. CSV keeps the original precision and order.

## Result charts

The **Chart** button between Run and CSV toggles a chart above the table.
It follows the last successful run, including its time split and applied
filters. Editing a draft leaves the previous result in place until the next
run. On ranked charts the **Label** and **Value** arrows sort the left
and right columns in either direction. Value follows the selected metric,
including contributor counts. Sorting moves each label, bar and reading
together. Time series always stay chronological.

The browser remembers **Lines / Columns**, the ranking column and direction,
and **Result / contributor count** for each saved query or report. Unsaved
charts use the current view as their scope. If browser storage is blocked,
changes still work in the open chart. These presentation choices leave
saved definitions, table columns, pagination and CSV output unchanged.

| View | What the chart measures |
| --- | --- |
| Events | Count events across all pages. Group by event name by default, by source for a single named event, or by time alone for a split query. Pick a field to compare groups. |
| Summary | Use the returned counts or distinct counts at the requested grouping level. Keep both group keys together. Adding distinct counts across groups can double-count a value. |
| Combine queries | Show source counts, calculated series or both in saved order. Split results default to side-by-side columns. Unsplit results compare the whole-range counts as ranked bars. |
| Combine events | Count the final combined rows by matched sources, or by time alone for a split query. Group by a projected scalar or choose the average of a numeric column. Each row contributes once regardless of source match counts. |
| Entity analytics | Plot the returned statistic. Switch to the number of contributing entities, events or intervals to check sample size. For distributions, plot the frequency of each value within its group. |

The Events chart needs a separate Summary read because the table loads
one page at a time. The other views reuse their complete results.
Use the original run's absolute bounds, even for **Last**, and omit the page
cursor and query-specific outcome snapshot. Newly recorded events or late
run outcomes can affect that read. Keep the applied query separate from the
current page so paging and loading run columns reuse the chart. Running the
query again refreshes it, even for unchanged exact dates. Closing the chart
cancels a pending read. Access denial clears the results.
Keep truncated summaries out of charts and direct the user to narrow the query.

Without a time split, Combine events defaults to **Matched sources**. With a
split it defaults to **No grouping**. The explorer and web apps use
`matchedSources` in `workflow-events-charts.ts`. Each combined row contributes
once. Show `Pregen only` for the base source alone and `Pregen + Gen` for both.
Keep the ordered list of names as the grouping key. Quote names containing a
literal plus sign so that `Pregen + "Gen + Bonus"` stays distinct from
`Pregen + Gen + Bonus`.

Keep explicit group and metric selections while the projected columns stay
the same. If a new result has no numeric measurements for a selected average,
keep that average selected and explain the missing data. Count unsupported
group values and missing numeric measurements separately, omitting each row once.

Without a time split, show a single value for an overall result and ranked
horizontal bars for categories. Timestamp results use positions on a UTC
scale. Distributions start in the server's typed value order. With a split,
use lines or columns in bucket order. Keep explicit zeros, break lines at
missing observations and mark compressed gaps between reported periods.
Show up to six series at once. Combine queries uses the saved series order
and keeps each series' color when the viewer hides another series.
Other charts initially show the largest absolute peaks.
Switching to contributor counts keeps the same groups and
colors so the two measurements can be compared directly.
The series picker can replace any of them.

Entity analytics charts and tables use the contributor name from the last report run,
with a literal `s` appended. For example, `User` appears as **Users** in
the metric switch, count column and PNG. CSV keeps its stable column names. Editing the draft leaves the displayed
result unchanged. Event and interval counts remain **Events** and **Intervals**.

Numeric timelines show values above points and columns, including explicit
zeros. Missing observations and timestamp measurements have no numeric
label. `dashboard/chartValueLabels.tsx` allows up to 32 slots across all
visible series. A rolling 24 days can span 25 calendar dates. Each label
needs at least 20 pixels of horizontal spacing and must fit between
adjacent bucket midpoints without overlapping nearby readings.
Hover or use the arrow keys on the chart to inspect a bucket even when
labels are hidden.

The explorer and dashboard projections share result mapping in
`studio-server-shared/workflow-events-charts.ts` and column formatters in
`studio-server-shared/workflow-events-presentation.ts`. Group on
typed keys and index buckets by their start instant. Two timestamp strings
can name the same instant, and a repeated local hour can contain two
different buckets. Format the axis in the query's time zone using the same
formatter as the table. Quote ambiguous label parts and keep full timestamp
precision in both tables and charts when different distribution values share
a minute label. Use the selected offset even for sub-millisecond differences.
Keep generated Combine column headings zone-neutral. Result conditions still
compare the original UTC timestamps.

The explorer owns the Events Summary request and query-specific grouping
controls in `dashboard/WorkflowEventCharts.tsx`. The explorer, web app builder
and app viewer render results with `WorkflowEventChart.tsx` and
`EventTimeline.tsx`. They share the time inputs in `WorkflowEventPeriod.tsx`
and the controls and table styles in `WorkflowEventResults.css`. Keep table
headers visible while scrolling. Column selection, detailed event payloads
and analytics frequency shading stay in the explorer.
Keep the measurement and its contributor count together in a compact
two-line reading, vertically centered on the corresponding ranked bar.
Let Recharts measure numeric Y-axis ticks and leave a small gutter on the
left. Date ticks retain their wider axis for full timestamps.

### Download a chart as PNG

In the Workflow events modal, use **PNG** in the chart heading. In a web
app or builder preview, right-click the graph and choose **Download PNG**.
Escape returns focus to the graph. The menu also closes on focus loss,
scrolling or resizing. Chart inputs keep the browser's editing menu.

Both export paths save the entire block as `workflow-events-chart.png`.
The image includes the heading, controls, notes and current chart.
Rankings include every row matching the chart filter in the selected
order, even when scrolled. Timelines retain the
selected series and chart type. The export controls, transient tooltips
and surrounding report form stay out of the image.

`dashboard/workflowEventChartPng.ts` captures a temporary, non-interactive
copy at the displayed width. Expand the ranking only in that copy so the
live modal keeps its layout and scroll position. Rendering is local and
uses a system font. The export uses up to two pixels per CSS pixel and
scales down to fit the 16-megapixel budget and browser canvas limits.
No query runs during export. Use CSV for the underlying data.

The chart already loads on demand. Keep the `html-to-image` import static
inside that module. A nested dynamic import can delay initialization of
shared exports until after the modal reads its analytics property list.
Check that the modal opens against a production web build as well as in
the development server.

## Web app dashboards

In the Studio Server web app builder, choose **Components → Workflow events**
and add a **Table** or **Graph**. Pick a saved Events, Summary, Combine queries
or Combine events query, or an Entity analytics report. Add two components pointing
at the same saved item to show both outputs. Each loads independently and
starts with the saved **Last** or **Exact dates** period. **Refresh** applies
the viewer's dates to that component. Paging keeps the same absolute bounds.
The saved split unit stays fixed. Graph switchers are remembered
per component in that browser. The chart includes the same numeric labels,
series picker, hover and keyboard details and ranking controls as the explorer
when applicable.

Web app tables and graphs show the saved name and optional **Description**
above the date controls. The dashboard catalog lists only kind, ID and name.
Each card read returns the selected item's own description, including for
comparisons. Render it as plain text with line breaks and omit the row when
blank. Review descriptions along with the results before sharing a web app.

Only the Workflow events modal shows the generated metric and grouping heading.
Keep the metric switcher when available and omit the entire heading row
when the web app has no switcher to show.

Web app tables and graphs keep the explorer's result layout. The surrounding
cards and actions use the same styles as other web app components. The time,
metric and chart type switches use the editor's rounded **Browser / Node**
style. Keep these overrides in `WorkflowEventDashboard.css` so the operator
modal retains its own controls. The date and series menus mount inside
their card to inherit the app theme.

A component references a live saved definition by kind and ID. Publishing
freezes the reference. Updating that definition changes the results on the
next read, including in published apps. Deleting the item makes the component
unavailable until the author selects another one. Review saved columns,
filters, grouping, and the app's audience before sharing. **Every authorized
viewer can read those results for any retained period**, including visitors to
a public app. The saved date range sets the initial view.

Tables use the saved column selection where available. Graphs use the default
grouping and metric from the explorer's chart for the saved result. Events
graphs count across all pages. The server sends the chosen projection only.
Chart points use opaque series IDs to preserve groups without exposing
internal keys.

Builder previews and app viewers send the optional analytics `timeZone` with
each read. The server validates it with the split schema and applies it before
grouping events, Combine results or entity measurements. This makes counts
and labels agree across midnight and clock changes. Only typed time columns
and measurements use the viewer's formatter. For timestamps displayed to
the minute, send their chronological ranks as sort keys so sorting still
distinguishes instants in the same minute. Index the keys by visible column,
including the leading time bucket when present. Keep missing values last.

Saving a different zone refreshes open cards that share the preference.
Start at page one with the last response's absolute bounds, including for
**Last** periods. Keep pending form edits separate. Only **Refresh** submits
those edits or advances the rolling window. Automatic omits the override.
Visitors in other browsers, origins or isolated iframe storage use their own
preference or the saved split zone. Publishing never copies the author's
browser preference into the app.

Cards flag incomplete summaries and excluded data without exposing underlying
rows or filters. The browser queues reads from the same page because the server
has a single Workflow events reader. **Retry** on a failed initial read uses the
saved period. An access denial or app revision mismatch clears all cards for
that app and cancels pending reads. See [Workflow event access](access-and-routing.md#workflow-event-access)
for the editor and viewer request boundaries.

## CSV export

The arrow button beside Chart has a tooltip and accessible name of **Download CSV**
or **Export CSV**. It shows a spinner during export.
**Download CSV** executes the current query and downloads all matching event
pages using the columns selected at click time. Summary exports contain the
same time, group and count columns as the table. The existing CSV library handles
quoting; UTF-8 with a BOM and CRLF supports spreadsheet import. Untrusted text
that could be interpreted as a formula is escaped as a literal; negative numeric
values remain numbers. Nested values remain JSON, with explicit `null` and
`Missing` representations.

**Download CSV** in Combine queries executes the current draft once.
`comparisonTable` supplies the headers and cells for both table and export.
Changing a formula or renaming a series changes the export immediately.
The displayed table and chart keep the formulas and labels from the last
successful run. Web apps read the saved comparison on refresh.

**Export CSV** in Entity analytics uses the same CSV writer. It runs one
report against a single database snapshot. `analysisTable` supplies the rows
and headers for both the table and the download. Duration and gap measures
use seconds. Raw workflow run times use milliseconds in both modes' CSV files.

`workflowEventsCsv.ts` owns sequential event reads and CSV assembly.
Shared `workflow-events-presentation.ts` projects event cells for display and
export. Use `combineColumns` in `workflow-events-combine.ts` to read Combine
cells in tables, charts, dashboards and CSV. A missing source, a missing
field, JSON null and a match count of zero are distinct results.
Every page retains the query API's authentication, read admission,
timeout, row limit and response limit. Export never changes the visible page
or saved query. Edits after clicking do not alter the captured export query.

The button uses the standard loading indicator. A replacement query, selecting
a saved query, or closing the explorer cancels the export; a late completion
cannot trigger a download. An error, repeated cursor, truncated summary,
32 MiB CSV limit or two-minute export deadline produces an inline error and
no partial file. Narrow the query when a limit is reached. Summary exports
retain the existing 500-group query limit. Event pages do not share one database
snapshot; concurrent retention can remove rows while an export is in progress.

## Deployment and compatibility

### Combine queries

The operator posts `mode: 'compare'`, absolute bounds, optional `timeBucket`
and 2–6 ordered `series` to `/api/workflow-events/query`. Save these in the
ordinary query collection with the usual optional `last`. A series with
`{queryId, label?}` references an ungrouped Summary. Adding `rows` selects a
saved Combine events definition in its separate collection. Count all final
rows (`all`), rows with just the base (`only`) or rows with at least one
additional match (`matched`). Use a different query or row selection per input.
`resolveComparisonSeries` checks source IDs and effective names in the editor,
on save and at execution. It keeps the saved join ID and row selection together.
When a comparison references a join, each collection checks the other
collection's revision on write. Renaming a source keeps the reference intact.
A concurrent edit returns HTTP 409. Reload the definitions before retrying.

Optional `calculations` contain `{label, operator, left, right}`. Both operands
are zero-based source positions. Block removal of referenced sources and shift
positions when removing an earlier row. There are no expressions or references
to other calculations. Show calculations alone unless `includeSources` is true,
with at most six visible series. `workflow-events-comparison.ts` applies
`comparisonValues` once to the raw counts for the applied query or CSV draft.
The dashboard applies it before projection, so viewers get only the displayed
values. Use integer arithmetic for add, subtract and multiply. Round division
to five decimals and percentage to two, half up. Keep the percent unit in the
heading. A zero denominator gives an empty table/CSV cell and a chart gap,
including at the edges of the range. Never drop an entire empty day.
Comparison point keys are zero-based positions in the displayed series.
Preserve them in dashboard projection and use them for ordering and colors,
even when the first period has gaps or a whole series is undefined.

Existing Events, Summary and summary-only comparisons need no conversion.
Servers with the original comparison schema reject `rows`, `calculations`
and `includeSources`. Upgrade all readers before saving those fields. For a
rollback, use the current editor to remove unsupported comparisons or save
them as plain Summary comparisons. Check their web app bindings first.
Versions predating Combine queries require removing all comparisons.

Switching to **Combine queries** with a saved Summary selected can fill the
first row of an empty comparison. Clear the saved selection so **Save query**
creates a separate item. While a save is pending, block only switches that
would clear that selection. **Combine events** owns a separate collection.
Use the submitted range and normalized query to detect stale results.
Remembering an inactive date preset or split zone must not mark an unchanged
query stale. The chart remembers hidden names so new series remain visible.

`comparisonSources` resolves current definitions at run time. Reapply project
and source restrictions and replace every source's bounds and split with the
comparison's, including an absent split. Apply the viewing zone at execution.
Bind variables from one settings read to freshly parsed queries. The store
holds one reader slot for a repeatable-read snapshot with a shared five-second
deadline. Reuse the Summary SQL for zero-filled buckets, history and outcome
filters. Run joins last because of their transaction-local planner settings.
Without summaries, generate the same calendar with `eventBucketSql`. Read
each saved join once with `collectMatches` and reuse its match counts. After
validation pass an empty internal column list. This skips the output sort,
event IDs in the response and byte charges for unused display fields. Keep
the full match key, source and result predicates, and any expansion. For
first/latest use the selected event when a result predicate reads its fields.
Otherwise a single timestamp from the group identifies the same period.
Keep the candidate, byte and row limits for each join. Require identical
ordered bucket starts. Reject the whole comparison if a source fails or the
range contains more than 500 periods. A database statement timeout
and the local deadline both return a range error so viewers can shorten the
period and retry. A successful response has ordered `labels`, `rows` and an
`excluded` flag. Each row pairs one count per label with the bucket start.
An unsplit result has one row and omits the bucket start. Counts stay
decimal strings through tables and CSV.

Web apps bind comparisons as `kind: 'query'` through the existing component
and revision checks. The server resolves the source IDs. Return only projected
chart points or table cells, labels and warnings. The viewer can change dates
and viewing zone while the split and sources stay fixed.

### Saved queries

The explorer's **Saved queries** control saves named query definitions in
PostgreSQL through the existing versioned settings backend. They are shared by
operators of this Rivet Server and survive browser/server restarts. Save query
creates a definition; selecting it offers Update query and Delete saved query.
Choose Unsaved query to save the current form under a different name.

Queries, comparisons, Combine events and Entity analytics reports share
`SavedEventDetails`. Keep `description` beside `name` in the saved record so
it stays out of executable definitions. The API's `savedEventDetails`
schema trims the text and omits blank values. Older records need no migration.

`SavedEventFields` places **Description** below the name at the same width.
The name fills the space between the selector and actions. On narrow screens
the actions sit below both fields. Editing either field clears the save
confirmation. Selecting a saved item restores both fields.

Definitions retain the [time period](#time-periods), filters, comparison types, result mode,
grouping, selected display columns and every explicitly added custom field, even
when it is not yet used by a filter, summary or column. Save the union of referenced
fields and declared custom fields in `fieldTypes`, deduplicated by field identity.
Preserve each field's declared type and literal path segments. Metadata has
fixed types, including numeric milliseconds for run time. A saved data comparison
without a type hint defaults to string. `visitQueryComparisons` covers both
event and value conditions so the editor can preserve that choice when newer
samples suggest a number for an ID like `001`. When editing a value rule on
a restored distinct field, retain its current type, including the text fallback
if neither the definition nor the sample has a type. Changing the type
explicitly under **Custom fields** takes precedence. Save only selected or
explicitly declared fields. Removing an unused custom field excludes it from
the next save.

Validate every saved field definition and type, including unused entries, and
reject duplicate identities before replacing the current draft. Adding a new
custom field at the 256-data-field limit keeps the existing catalog and input
intact and reports the limit. Updating an existing field's type still works at
the limit; metadata definitions do not consume custom-field slots. Never trim
restored fields to make room for a new one. In both modes, show invalid paths
and field limits inside Custom fields. Editing the path clears the local error.
Rejected additions leave the current query and its result status unchanged.

Selecting a definition restores the form and cancels obsolete reads; it does not
execute a query. Existing results stay
labelled until Run query replaces them. Reusing an old date range queries whatever
matching rows still exist, without a retention or future-date gate. No result data or page
cursor is stored.

`workflow-events/saved-queries.ts` owns validation and the optional, control-only
`workflow event queries` settings domain. `/api/app-settings/workflow-event-queries`
uses operator authentication, a 256 KiB request/collection limit, at most 50
unique named definitions and the existing ETag/If-Match conflict protection.
Conflicts refresh the collection baseline while retaining the edited form.
`SavedEventQueries.tsx` and `useSavedEventDefinitions` share the controls
and conflict checks across Events, Summary and both Combine views. Compare the originally
selected query with the refreshed entry before retrying a write. If another
session changed or deleted that entry, disable updates and deletion. Reselect
the query to load its current definition or choose **Unsaved query** and
give the draft a new name. Changes to unrelated entries allow a retry.
This adds no queries, settings snapshots or dependencies to event registration
or workflow execution. Full database backups include definitions via managed settings.

**Choose columns** in the first Events header cell toggles the searchable
**Columns** picker above the table. It starts closed on each modal opening.
Keep the button available with zero rows or zero selected columns. If the Events
draft has no event table yet, including while a previous Summary is visible,
show the button above the results. Toggling the picker leaves the draft, column
order and results intact. Combine has its own column definitions.

In Events and Entity analytics, the picker spans the full width of the
results area and grows vertically to show every selected chip. Drag a
label across rows, or focus it and press Space or Enter to start a move.
Arrow keys move one position in column order even when chips wrap. Press
Space or Enter to drop. Escape or moving focus away cancels a keyboard move.
`WorkflowEventColumnsSelect.tsx` uses unique column identities for sorting.
The picker and table share decoded columns, with the same order used for
saved queries and CSV export. Only adding the first run column to an otherwise
unchanged query may trigger a metadata read. Wait for any active query,
field lookup or export to finish, then recheck the draft against the displayed
snapshot before loading metadata. Use the displayed time bounds, even for
**Last**. A pending CSV keeps its original columns. Reordering stays local.
The details button remains available even if every data column is hidden.
Saved-query settings version 2 stores the ordered column list. Version 1
definitions migrate to Time (UTC), Event, Project and their optional extra
field. Reordering needs no settings or database migration.

Migration 24 adds `workflow_events`, its constraints and three indexes.
Full PostgreSQL backups include events. The compiled schema gate exercises
fresh installation and a populated upgrade under a non-superuser owner.
Check rollback after injected failure, concurrent startup, idempotent retry
and retained settings and data.

For mixed versions, run the [schema compatibility checks](release.md#schema-compatibility)
for the actual image pair. Verify ordinary recording reads and writes alongside
event writes, receipt deduplication and outcome queries. Reconcile an uncertain
migration result before taking further action.

**Settings → Workflow events** contains **Event recording** and **Days retained**.
Choose Enabled or Disabled, enter 1–3650 whole days, and Save. The defaults are
disabled and 30 days. These versioned PostgreSQL settings survive restart and
synchronize across API roles through the existing settings backend. No environment
variable enables or overrides recording, and no server restart is required. Already accepted
writes may settle after disabling; retained events remain readable.
Days retained governs cleanup, not the dates users can query. Queries can return
older rows until cleanup removes them, or an empty result after they are removed.

`/api/app-settings/workflow-events` uses the existing operator authentication,
ETag/If-Match conflict protection and settings Save/Revert UI. The Server palette
advertises node availability independently of this switch so nodes can still be
edited while recording is disabled; actual appends enforce the live setting.

Settings format version 2 adds retention. Older enabled-only saves preserve the
current retention; stale or invalid writes cannot alter it. Version-1 settings
use the former `RIVET_WORKFLOW_EVENTS_RETENTION_DAYS` value (or 30) to initialize
the missing day count. New settings also honor that legacy value at bootstrap;
once retention is saved, the environment no longer overrides it. No database
schema migration is needed. Queries read the live cached policy, including for
already-created pools, and each cleanup pass uses one consistent saved value
for deletion and lag reporting. No database read is added to event registration.

Reducing retention permits older events to be removed by the next cleanup passes,
including while recording is disabled. Increasing it cannot restore deleted events.
The explorer no longer displays the introductory retention/status paragraph or
issues a capabilities request just to construct that text.

The frontend requires `retentionDays` from the API; it does not guess a value
when talking to an older server. In Docker development only frontend source is
watched. After API changes, rerun `yarn studio-server:dev:local-storage` to build
and activate the current API through the guarded launcher. Restarting an old
container keeps its old image and cannot add the new settings contract. A
missing field now reports that the API needs updating rather than incorrectly
calling the stored retention invalid.

Do not enable recording during a mixed fleet
until every executing role understands it. Old binaries cannot execute the new
node even if their database reader accepts the additive schema.

No production activation is part of this implementation. Use the normal guarded
release workflow and review qualification evidence before enabling writes.

## Verification

The maintained gates are Core node tests, API `workflow-events*.test.ts`,
`test:workflow-events-managed`, web `check:workflow-events` and the editor
browser checks below. The managed suite owns a disposable
PostgreSQL container and tests real commits, duplicate/changed reuse, lost
acknowledgements, typed queries, byte/microsecond pagination, read cancellation,
the editor adapter, an actual isolated worker, retention fencing and backup data.
Retention checks cover legacy settings upgrade, invalid/stale saves, independence
of reads from retention updates, bounded cleanup while recording is disabled, and
Settings persistence after a browser reload.

Use the Core node tests for template substitution, UTF-8 limits, malformed
pages, cancellation and branch selection. Check write dispatch counts and
receipt validation there. The API unit tests cover filter scope and safe
storage errors.

The managed suite pages through events one microsecond apart via the
authenticated editor reader. Verify descending order, snapshot continuity
and reads while recording is disabled. For cancellation, wait for PostgreSQL
to report a blocked read before aborting. Inspect the isolated worker's
recording for downstream Code results and nonfatal write warnings. An
append-only worker must have no read method on either side of the bridge.

API tests use `src/tests/helpers/workflow-event-store.ts` to control SQL
responses and client release while exercising the real store. Check store
replacement during each read, including Entity analytics and both discovery
paths. Hold pending calls explicitly for cancellation tests. Advance the
test clock to exercise delayed completion dispatch.

Check filter limits on both sides of the boundary. Combine shares 32
conditions across sources and results. A result condition added to two
16-condition sources must fail on both save and execution. Keep type
inference scoped to each source even when field paths match.

Web `check:workflow-events` type-checks the dashboard code, unit tests and
the explorer and builder browser specs. Run `yarn workspace
@valerypopoff/rivet-studio-server-web tsx --test tests/workflow-events.test.ts`
for the web unit suite. Use the same result rows for chart, table and CSV
assertions where their meanings must agree. Include missing values, zero,
typed keys and quoted text. Test local date conversion
through `parseWorkflowEventRange` and `localTime` for browser-local inputs.
Use `eventTimeView` for explicit zones. Check that repeated hours have
distinct offsets and that table and chart labels agree even when two
measurements differ by one microsecond.

For variable coverage, use the typed picker, large library and delayed library
cases in `workflow-events.spec.ts`. Clearing a search should reveal the
selected row. The literal editor must keep focus when the picker appears.
Run `test:workflow-events-managed --browser` against a local dashboard.
The PostgreSQL checks interleave a query save with a variable deletion in
both orders. The stale write must fail. The browser case saves a list and
query, checks that deletion is blocked and edits the name and values. It
then reloads the query and compares it with the dashboard projection. Check
both the resulting count and the absence of unselected IDs in the response.

### Combine queries checks

Keep malformed requests, unsupported sources and failed reads in the API
unit suite. Web unit tests own arithmetic, rounding, missing values, stable
series colors and response validation. Use the mocked editor to check that
repairing a missing source or removing an unused one preserves formula inputs.

The managed PostgreSQL suite interleaves saves with source deletions for both
variables and saved joins. Check both write orders for a revision conflict
and reject deletion of a referenced source even with a fresh revision.
Reuse the saved **Thread activity** join for the browser calculation test.
The separate Combine events test covers creating and editing a join.

Use the saved Summary comparison to verify history, grouped bars, line
selection and distinct totals without a split. For thread counts include
repeated opens, several threads for one user, an unrelated generation,
a next-day generation and an empty day. Verify that the comparison overrides
the join's own time split. Export a draft ratio while the chart and web app
still show the saved percentage. Check both daily and whole-range results.

The published dashboard check in `api-profile.test.ts` changes a variable
within the same local day. Include other projects and sources to catch lost
restrictions and verify that only the selected results reach viewers.

### Field discovery test plan

| Exercise | Expected behavior |
| --- | --- |
| Open a report grouped by `story.title` while the source also contains `story.id`. | The picker offers `story.id` without running the report. |
| Switch reports during discovery. Express the same time range with different UTC offsets. | Both reports use one field request. Changing the range hides unrelated suggestions. Returning to the original range reuses its sample. |
| Switch to analytics before capabilities and rows arrive, or close the modal between rows and fields. | The destination requests missing fields. A cancelled response cannot replace a newer sample. |
| Refresh a sample after selecting a numeric condition. | The submitted filter keeps its numeric type. Other drafts receive no custom overrides. |
| Include unusable keys, then reach 256 distinct valid paths. Add a new path and another type for a known path. | Exactly 256 paths fit. Only the extra path triggers truncation. The known field retains both observed types. |
| Delay a denied save until another view has results, including a round trip back to Events. | Clear results and suggestions for the current opening. A denial from a previous opening leaves freshly authorized rows intact. |

### Time split test plan

Use the same fixed bounds, event name and filters for both views. In Summary
choose **Count events** with no grouping. In Entity analytics choose
**Overall, count events**. Compare the daily counts by date, including zeros,
then sum either series and compare it with the unsplit total. This check
applies to event counts. A distinct user can appear on multiple dates.

For distinct counts, keep rule conversion in the web unit tests. Round-trip
each saved appearance rule and preserve an explicit single-rule OR. Removing
the last rule drops the restriction. Check shared comparison parsing once.
API tests enforce separate depth and rule limits for event and value conditions.

Use `src/tests/helpers/workflow-event-analytics.ts` for history against real
PostgreSQL rows. Compare both bucket starts and counts for **Appeared for
the first time** across every split. Each series must sum to the unsplit
count for the same group and range. Monday, January 1, 2024 crosses all six
boundaries. The fixture has three new players, two returning players and
one active in the preceding unsplit interval. The visit just before the
range starts belongs to the first minute. The December 1 visit counts in
January's previous calendar month even though it is over 30 days old.

For the daylight saving test, keep a visit before the visible range but
inside its first calendar day, and a missing ID on each side of the range
start. Only the visible missing ID counts toward exclusions. Check a nested
OR within AND and a returning player whose last visit predates the day range.
For the four-hour unsplit range, one ID visited exactly at the previous
period's start and two IDs were inactive for 24 hours. The visit at the
exclusive end is outside the range.

| Exercise | Expected behavior |
| --- | --- |
| Run **Last 24 days** at noon in Tbilisi with **By day**. | The 25 dates include two partial days. Events exactly at the end are excluded. |
| Run at 12:23, switch to **Exact dates** at 13:00 and reopen the modal. | The end stays at 12:23. Switching back to **Last** and running again uses the new click time. |
| Reopen a daily Summary on a server with and without split support. | A compatible API receives one refresh. An older API receives no split request. Choosing **No split** enables a whole-period query. |
| Open an Auckland Summary in a New York browser. Compare an untyped ID with `001`, run without a split, then split by week after discovery reports numeric IDs. | The weekly read keeps Auckland time and the text ID `001`. The unsplit read sends no bucket. |
| Cross a repeated midnight, a short hour or a skipped date in PostgreSQL. | Empty and populated buckets use the same boundaries. A skipped date cannot hide an overflow beyond 500 rows. |
| Split a rolling month by week, then export the report. | Summary, Entity analytics and CSV agree on Monday starts and counts. |

### Browser checks

- `graph-call-path-node.spec.ts` exercises both Debug event nodes. Check the
  builder's JSON values, canvas highlighting, cancellation and the optional
  **Query error** port across both query input modes. Use `openNodeTestProject` so
  the seeded editor tab and the project tree agree when running a graph.
- `workflow-events.spec.ts` covers the explorer, including its shared filter
  controls, discovery, charts, access changes and downloads. Check that expanded
  events follow their rows, summaries sort by instant across a clock change,
  report sorting leaves bars independent and Combine sorts before paging.
  Scope repeated selectors to the rule being edited. Check the active draft
  on submission and export. For Run result comparisons, return an outcome
  view and check the rendered count so a rejected response fails the test.
  For the time zone picker, use an event that crosses midnight between
  Tbilisi and UTC. Check that switching zones from page two changes the day
  label and resets the cursor while preserving both bounds and the stored
  instant. Changing this preference must issue no server settings writes.
- `workflow-event-dashboard.spec.ts` checks the builder picker, independent
  graph and table previews, and chart order and metric when switching reports.
- The dashboard cases in `rivet-web-app.spec.ts` use the generated viewer.
  They check saved-period retry, cancellation of queued reads on access loss,
  page-local sorting across distinct cursor pages, editable dates with a fixed
  split, labels, PNG download and chart preferences after reload. Change the
  viewing zone in another tab while a lookback edit is pending. Check that
  each card reuses its own applied time range, drops the old cursor and keeps
  the draft until Refresh. Check that exact dates round-trip and that switching
  back to Automatic removes the zone override from both requests.
  A new group reusing a display ID must not inherit
  the previous group's selection.
- The published dashboard case in `api-profile.test.ts` uses 51 matching events
  across two UTC days that fall on one day in Asia/Tbilisi. It checks
  that the cursor is bound to the date range, chart
  totals include both pages, and saved filters exclude other projects and
  sources. Of the three users on day two, one visited on day one within
  the saved filters, one in a different project and one via another source.
  The chart counts zero returning users on day one and one on day two.
  Moving the table's start one minute past the first visit makes that player
  returning on both days. Adding an OR comparison with a list variable for
  a second user updates both components to two on day two. Adding a third
  user to that list updates the chart without republishing. Check every
  successful response for unselected IDs, including the values in that list.
  Reject viewer overrides to the split, value conditions, source or columns.

Open Chart on a multi-page Events result. Verify one Summary request with
the applied bounds and filters, including after paging back and adding a run
column. Check cancellation and denied access. For a split report with seven
groups ranked differently by measurement and sample size, switch between the
two and confirm the same six labels stay in order. Swap in the seventh
group. Check the keyboard tooltip and chart type on split data. In Combine,
average a price from an optional source, then rerun with no matches from
that source. Verify the chart keeps the average selected and reports the
omitted rows. Switching to row counts should include the unmatched rows.

For chart exports, decode the downloaded PNG and check the plotted marks.
Use the live chart to locate the series and its color. In a filtered ranking,
scroll to the bottom before downloading and count every matching bar in the
image. The live list should keep its scroll position. For dense timelines,
use the keyboard to read a bucket value even when point labels are hidden.

Advance a fixed browser clock between pages of a rolling query. Verify the
next page keeps the first request's bounds and a fresh export advances both
bounds. Round-trip the amount and unit through all three settings collections.
In Entity analytics, move the frequency column and check that the distribution
bars move with it. Save a grouped report with a hidden count and reordered
columns, reload the dashboard and compare the restored table with the CSV.

Playwright covers rendered interactions, submitted requests and downloads.
For browser-only time zone changes, verify the stored preference and assert
that no recording settings were written. For a combined save, fail the first
preference write and verify that retrying sends no second server update.
For a late read, hold the response until the replacement has completed.
Synchronize on the request and visible result instead of relying on request numbers.
Change the draft before testing saved-query restoration. Check that editing
the description clears the save confirmation, reopening retains the draft
and selecting the saved query restores its text. Use the managed save and
dashboard preview tests for persisted descriptions and blank values.
Move a column before cancelling a drag and hold the first run metadata
response while selecting the second run column to catch duplicate reads.

Dashboard tests share `mockDashboardShell`, which supplies an empty tree and an
editor-ready message. Register scenario routes after this fixture. Unhandled
API calls return 503 locally. In this spec `open(page)` navigates to the
dashboard afresh. Use the modal buttons to test an in-memory draft across a
close and reopen. In Events, `reopenEventsAndWaitForQuery` waits for the
automatic refresh before installing a one-shot response for the next action.
Use `whileReadPending` to hold field discovery open while running a query or
switching modes. Advance the browser clock after clicking Run and compare
the request bounds with the local date inputs. For cancellation checks,
`expectCancelledRead` also verifies that the browser received no response.
The `@managed-workflow-events` cases forward
selected routes to the disposable API for recording settings, saved queries,
entity reports and the business-key join against PostgreSQL. Browser-only
runs skip these cases. Playwright reuses HTTP connections between scenarios.
The disposable server leaves idle sockets open until the test harness closes
them at teardown. This avoids a reset when the next scenario starts at the
idle timeout and keeps settings writes single-attempt.

The analytics fixture in
`src/tests/helpers/workflow-event-analytics.ts` interleaves playthroughs,
reuses an ID across stories and checks both weighting rules. Repeated readings,
unequal gaps and opposite changes distinguish entity counts, distinct values,
unchanged intervals and interval averages. It also exercises
microsecond gaps, mixed identifier types, missing endpoints, adjacency
across unusable measurements and the complete-result size guard.

Date-range HTTP regressions cover historical, future and sub-millisecond bounds
across Events, Summary, Combine and both field-discovery paths without clamping.
The real PostgreSQL integration also reads across the retention boundary after
a live reduction to seven days and accepts an empty future range. Its separate
leased-cleanup cases still verify deletion. Run `test:workflow-events-managed`
locally for query/settings changes; the generic clean profile does not run this
standalone feature integration.
Browser checks use a fixed clock in `America/New_York` to cover the repeated and
skipped daylight-saving hours, historical offsets with seconds, and empty matches.

### PostgreSQL and workload checks

The managed PostgreSQL fixture owns the exact candidate, input byte, output
row and response byte boundaries. It reuses the same events to check repeated
hours, overlapping dates and page boundaries. A second connection inserts
one event into the older period after the newer page is joined. The in-flight
read must keep its snapshot and a fresh read must reject the oversized period.
The store tests cover cancellation, draining and timeouts while SQL is in flight.

For Combine sizing and planner changes, run the optional PostgreSQL workload.

```powershell
yarn workspace @valerypopoff/rivet-studio-server-api test:workflow-events-managed --combine-study
```

Inspect `COMBINE_STUDY` lines for three request times per case, process RSS
and per-statement buffer reads and hits. The last sample captures the actual
queries. The shared plan helper replays them with EXPLAIN ANALYZE on the same
fixture and planner settings outside the request deadline. Account for loops
when checking join comparisons and completion lookups.

The study covers repeated and distinct keys, long composite
keys within a full period and across days, a dominant source, four sources,
expansion, sparse nodes and oversized inputs. It exercises 120,000 events as
daily and minute reports and as an oversized single month. Check for ordered
index reads, sequential scans, excessive join comparisons and temporary
writes, including on rejected requests. The `compare-12` and `compare-30`
cases request all three row counts from one saved join. Compare them with
`day-25000` and `month-daily` on the same data. Assert equal match batch
counts for the comparison and full join. Expect one calendar query instead
of the two projection queries.
Replay the transaction-local planner settings only from the point where
the original request enabled them. The managed browser check uses one
saved join to verify matched and unmatched labels, counts in each hour and
agreement between dashboard rows and CSV across more than 25,000 candidates.

Before increasing the limit, compare published workflows with zero and one
recorded event on the same disposable database as two active reporting clients.
Use separate execution and control processes, an unchanged control, and three
interleaved comparisons with reports idle and under load. Confirm sustained
successful reports, inspect database CPU, I/O, temporary writes and memory,
and reconcile event receipts, rows and completions. Check each pair for added
endpoint latency (1 ms median, 3 ms p95 and p99), throughput loss, unexpected
rejections and timeouts. Repeat noisy controls. An isolated SQL timing cannot
establish shared database capacity.

For HTTP 429 responses, capture the response code, UTC request time, active
execution permits, running and queued workers, event append latency and
PostgreSQL waits at rejection. `execution_capacity_exceeded` means the
workflow endpoint refused a new run. Compare reporting activity with the
idle control and check `pg_stat_activity` for event writers waiting on
`WALWrite` or `WALSync`. Correlate with checkpoint and storage timings before
assigning a cause. Keep durability and admission settings fixed, count
rejections without retries and reconcile accepted writes after the queue drains.

Run-result test ownership stays split by boundary. Core uses a controlled clock
for exact elapsed time, zero and processor reuse, and extends existing async
branch cases for final root outcomes. Completion queue tests assert diagnostics
after settlement, outside callbacks that intentionally contain exceptions.
Input types and outcome-token bounds/expiry belong to fast unit tests; PostgreSQL
tests capture a view while the completion transaction is active, then prove that
its later commit cannot change the same paginated view. Browser fixtures use
separate runs for different terminal outcomes rather than rewriting a completed
run. These are correctness checks, not latency qualification.

Run the optional bounded local workload study with:

```powershell
yarn workspace @valerypopoff/rivet-studio-server-api exec tsx src/tests/workflow-events-managed.integration.ts --measure
```

It uses four isolated workers, one disposable PostgreSQL instance, a 100k-row
fixture and a separate million-row probe. It writes the results to the ignored
`artifacts/workflow-events/qualification.json`. Local results do not establish
hosted queueing, production database headroom or the capacity of an arbitrary
30-day event population.

For a focused query requalification, use `--query-study`. For a live browser
check against the test database, start the production web preview, set
`PLAYWRIGHT_BASE_URL` and add `--browser`. Test containers and their anonymous
data volumes are removed on exit.

`--recorded-study` runs only the recorded-Subgraph performance case: three
interleaved 1,000-request comparisons, four isolated workers, and 1/10/100-event
runs. It verifies root/child replay data and reconciles every acknowledged event,
then writes `artifacts/workflow-events/recorded-study.json`. It does not reseed or
repeat the 100k/million-row query study. Keep these workload families separate
when only one needs requalification.

## Root run results and run time

New Server executions can enrich their events after the root graph settles.
**Run result** is Successful, Failed or No final result; **Run time** uses the
same canonical elapsed time as Run Activity. Subgraph events inherit the root
attempt result and time. A successful run with no `output` property is still
successful; No final result preserves the existing control-flow-excluded rule.
Not available yet is neutral: an unfinished run, a missing terminal receipt or
an older event is not labelled as failed. Recording replay does not write events.

Both fields are available without field discovery in Columns, Event conditions,
summaries, distinct counts and saved queries. Event conditions compare run time
in milliseconds. CSV exports use `Run time (ms)` and the stable result values `successful`,
`failed`, `no-final-result`. A fresh Run query sees newly completed runs.
Pagination and one CSV export retain their initial outcome view; saving a query
stores its definition, never that transient view.

The completion tracker, event field definitions and duration formatter stay in
`studio-server-shared`. API builds compile shared TypeScript beside the API,
and the editor bundles the shared formatter; this package has no standalone
JavaScript runtime build. Type-only imports use the workspace package name,
`@valerypopoff/rivet-studio-server-shared/<module>.js`, and are erased on
compilation. Runtime imports use relative paths to the emitted sibling modules;
their exact source/specifier pairs are reviewed in
`scripts/checks/import-boundary-debt.json`. This includes Combine's
`combine-read.ts`, `store.ts` and the analytics compiler's runtime imports of
the outcome helpers and property catalog. The dashboard route also uses the
shared time range, chart and presentation helpers in the API build.
Run `yarn check:file-tree` after changing imports. The checker rejects
unreviewed dependencies and stale or duplicate allowances.

Schema 25 adds `workflow_event_run_results`, keyed by source and the existing
root project/run identity. Event INSERTs, payloads and receipts are unchanged.
The Core root lifecycle owns classification and monotonic timing, after async
tails and cancellation cleanup. Initializing a new root identity clears the
previous invocation's completion and start time, for both live execution and
replay. A startup failure before the start boundary has null duration; it cannot
inherit timing from a previous invocation. A detached bounded dispatcher persists one
summary for a root with recorded or unconfirmed events. It never holds an endpoint
response or worker reservation while waiting for completion SQL or a retry.
There is no completion SQL for runs without eligible events. Queue limits are
256 summaries, 1 MiB total, one active write and three attempts within 30 seconds
of enqueueing, including time waiting behind earlier work. Expired summaries are
dropped without discarding newer entries in the same batch. Already dispatched
work retains its slot until physical settlement, including during cancellation.
The completion store checks the original cancellation signal and remaining
three-second deadline before each SQL operation and again after awaited
statement-timeout setup. A duplicate acknowledgement lookup uses the remaining
original budget, with the existing two-second statement cap. SQL already sent to
PostgreSQL is still awaited before releasing its connection and admission; an
abandoned acknowledgement does not prove that its write failed.
The API collects up to 16 summaries over at most 50 ms and writes them in one
INSERT, reducing database round trips and commit contention. The editor HTTP
transport uses the same bounded queue with individual messages.
Closing that transport rejects new appends and prevents late accepted receipts
from recreating its completion queue. Accepted appends still settle normally.
Receipt timestamps are compared at a common six-digit fractional precision,
preserving microseconds and leaving the original receipt unchanged.
Failures leave enrichment unknown and cannot change the workflow result.

Outcome views use PostgreSQL snapshots and the database-start identity. The
identity distinguishes transaction IDs copied from another database during a
logical restore; those restored facts are already committed. A database restart
invalidates an outstanding view and requires a fresh query. No connection or
transaction stays open across pages.

Cleanup remains in the existing leased event-retention task. It removes only
results whose confirmed events have physically expired, using the same 10,000-row
per-pass budget as event deletion. Unconfirmed receipt
probes use indexed batches of 16 and rotate past permanently unresolved roots;
unknown or overflowed receipts are retained conservatively. Result facts stay
immutable; cleanup bookkeeping can change. The event domain's supervised reset
and backup now include the result table.

For existing debugger clients, the managed transport includes timing in the
known `latest-settled` envelope. Ordinary debugger clients explicitly opt into
the new completion event. Recording formats and older timing fallbacks remain
unchanged. Managed settled/timing delivery retains one projection revision:
resetting the session or selecting a different run during the settled callback
discards that old delivery's remaining timing update. The editor classifies this
completion as an observational event, not another resource-settlement command.

### Run-result release qualification

Check no-event, single-event, ten-event and outcome-query workloads. Verify
acknowledged event and completion counts, recording capture, shutdown and
database outage recovery independently of latency. Include a same-code
comparison to expose noise.

The incremental median, p95 and p99 limits remain 1, 3 and 3 ms. The
ten-event exception for `7b77c26aa` covered that candidate only. The measured
worst increases of 1.50, 1.65 and 21.82 ms did not pass the strict gate.
Requalify subsequent changes against the original limits.
