---
title: Scheduled runs
description: Run a graph on a schedule in Rivet Studio Server, preview upcoming times, and review or retry runs.
---

Studio Server can run a project's **Main Graph** while your browser is closed.
Keep the server running, including on localhost. Check that the libraries
and [credentials selected by your nodes or profiles](../getting-started/setup.md)
are available on the server. Scheduled runs cannot answer interactive User Input nodes.

## Create a schedule

1. Open **Scheduled runs** above **Settings** in the project sidebar. Select **+ Add scheduled run**.
2. Give the schedule a name. Find a project by name or folder path and select the version to run.
   - **Saved latest** runs the saved state at execution time. The project can be unpublished. Unsaved edits stay in the editor.
   - **Published** runs the published version.
3. Choose a one-time, interval, daily, weekly or monthly schedule. Select a time zone such as `Europe/London` and check **Preview next runs**.
4. Optionally supply a JSON object for the graph's `input` port. Leave it blank to use Graph Input defaults. Enter `{}` to pass an empty object. Protect any secrets in the input and backups.
5. Set **Maximum run duration (minutes)** between 1 and 1,440, including preparation. To retain replays, enable both **Record these runs** and server recording.
6. Select **Save**. New schedules start enabled. Use **Pause** or **Unpause** in the list. Editing a paused schedule leaves it paused.

Moving or renaming the project preserves the schedule. Deleting the project
or its Main Graph causes runs to fail. If you see **Unavailable project**, reselect the project and save.

## Check timing and missed runs

Intervals count elapsed minutes from a start time with a UTC offset. Calendar
schedules skip missing monthly dates and times skipped by daylight saving.
A repeated time runs once. For a one-time schedule, choose an unambiguous
time that exists in the selected time zone.

By default, Rivet skips missed runs. **Catch up latest only** starts the newest
missed run. Rivet avoids overlapping runs of the same schedule and defaults
to one scheduled run at a time across the server. A run waiting for capacity
is skipped after 15 minutes in the queue. For catch-up runs, that timer starts
when queued, excluding earlier downtime.

## Inspect, cancel or retry a run

Use **Run now** to start a run manually. Expand **Recent runs** to see active
work and up to 300 historical runs, even when recording is off or fails.
**Open recording** opens a [replay](./recordings.md) when available.

Deleting a schedule cancels pending work. Use **Cancel run** to stop a graph
already running. Rivet also cancels a run when it reaches its duration limit.
Neither action can undo external effects.

Rivet does not automatically retry failed or interrupted runs. An interrupted
run might have completed its work but failed to save the outcome. Check external
effects before choosing **Retry run**, which reuses the original input and settings.

If an action times out, check the history before trying again. An unchanged
retry in the same page reuses the request identity. After a reload or more
than 24 hours, don't assume a retry is safe.

## Restore a backup safely

Keep schedules and history in coordinated storage backups. Restoring local data
under a different control identity pauses schedules until reviewed and enabled.
A full clone containing the same control identity is indistinguishable from the
original. Keep test clones offline or pause their schedules before starting them.
