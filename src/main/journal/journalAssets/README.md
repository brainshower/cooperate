# Harness Journal

Schema version {version}.

This folder holds the local-only optimization journal. CoOperate records its
own app and agent events here when Optimization capture is enabled. Capture
does not upload the journal.

Count first, read second. Start in `index/` for the run, session, and problem
counts. Read the relevant JSON Lines files in `runs/`, using the format in
`schema/events.schema.json` and the examples in `schema/kinds.md`. Follow
`ref` to a transcript when you need the conversation behind a specific event.
Lists in `index/` can be regenerated from the run files.

Never copy real journal or transcript content into tests. Generate synthetic
fixtures with comparable event kinds and ownership references.
