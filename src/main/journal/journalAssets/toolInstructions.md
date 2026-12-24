
The reader works while CoOperate is closed. Run `tools/journal summary` first,
then `tools/journal findings` and the finding's `open:` command.
`tools/journal help` lists commands and filters. The launcher uses Node 18 or
later if installed, or CoOperate's own executable. On Windows use
`tools\journal.cmd`. You can also run `node tools/journal.mjs` directly.

The summary keeps raw event counts. Error incidents count a matching application
failure and log line within 100 ms once. A user stop stays visible as a
cancellation. An aborted model response in the same turn adds no failure.
Findings link both records when present. IPC findings use the channel name.
The reader checks each open run's marker in `index/live/`. A marker updated
within two minutes means running. An unreadable marker means status unknown.
