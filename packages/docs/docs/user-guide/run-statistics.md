---
title: Run statistics
---

Open **Run statistics** in the Studio Server sidebar to compare **Duration**
and **Cost** across recorded endpoint calls and web app actions. Start with
the default seven days or choose a period that covers the change you're
investigating.

## Choose what to measure

| View | Use it when |
| --- | --- |
| **Endpoints** | The same endpoint name has been served by multiple projects. |
| **Projects** | You want one project's endpoint runs, even if the endpoint was renamed. |
| **Web apps** | You want runs for a particular web app action. |

For example, if you unpublish `orders` from Project 1 and publish `orders` from
Project 2, select **Endpoints → orders** and a date range spanning the switch.
To compare the projects separately, right-click each project and choose
**Run statistics**.

**Keep the old project unpublished if you need its history.** Deleting it
removes its recordings. Retention settings still apply. Editor runs and
missing or expired recordings are outside these reports.

## Read the charts

By default, the charts include successful runs. Enable **Include failed runs**
or **Include runs with warnings** to understand their impact. The filters
apply to both panels. Each chart can group by day or week. Boundaries use
UTC and displayed dates use your browser's time zone.

Runs are grouped by start time. An early HTTP response can arrive before a
background branch finishes and the recording appears.

## Interpret cost estimates

- **Known subtotal** adds available costs, including known parts of incomplete runs.
- **Average per complete run** includes only runs with complete estimates.
- **Unknown** means pricing or usage information is missing. It doesn't mean zero.

For supported AI calls, Rivet includes referenced projects and background
branches in the root total without counting child runs twice. Retries can
incur additional costs. Canceling a run doesn't reverse calls already made.

These USD estimates can differ from provider invoices. Calls made directly by
Code or external plugins can be missing. [Inspect a recording](./recordings.md)
to investigate a particular run.
