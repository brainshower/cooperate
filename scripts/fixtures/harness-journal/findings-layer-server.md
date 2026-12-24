# Journal · findings · Wed 9 Dec 2026, 05:59 – Thu 10 Dec 2026, 21:59

Journals: Studio Mac (server) · Travel Laptop  
Filter: layer server  
320 events · 40 errors · 40 error incidents · 1 cancellation · 4 flags · 1 unknown · times are local (UTC−6)

> Run 9WRF2H10 on Travel Laptop ended abnormally (no run.end; last seq 25).
> Studio Mac (server)'s times are moved back 4.2 s, the median clock offset measured by the 3 joins in these journals.

## Needs review

8 findings in this range, most important first (severity × how often). Each is marked on its events below, for example `[ERROR exit-1]`, linked back here.

By layer: server 8

6. <a id="f-agent-tool-error-bash-exit-1"></a>**\[ERROR exit-1\]** bash failed: Command exited with code 1  
   tool-contract · lane action · `agent.tool.error` · code exit-1 · layer server · severity high  
   3 times · first Wed 9 Dec 2026 09:01:27, last Wed 9 Dec 2026 13:40:24 · CoOperate 0.24.0  
   evidence (first): layer server · exit 1, stderr "Tests  1 failed \| 11 passed (12)"  
   events: `evt_01M9DN5QFCK3X2FFGNH6NGKC0E`, `evt_01M9DNAVYXEMWARA852QSQ6JS6`, `evt_01M9E54MPC6KYCFWB78J0C15P3`  
   open: `node journal.mjs around evt_01M9DN5QFCK3X2FFGNH6NGKC0E 20 fixtures/server fixtures/laptop`
10. <a id="f-agent-tool-error-bash-timeout"></a>**\[ERROR timeout\]** bash failed: Command timed out after 120 seconds  
   tool-contract · lane action · `agent.tool.error` · code timeout · layer server · severity high  
   1 time · Wed 9 Dec 2026 09:03:28 · CoOperate 0.24.0  
   evidence (first): layer server · timed out in call after 2 min (limit 2 min), server side  
   events: `evt_01M9DN9DZ3ZMA8HC363XAT444A`  
   open: `node journal.mjs around evt_01M9DN9DZ3ZMA8HC363XAT444A 20 fixtures/server fixtures/laptop`
16. <a id="f-agent-tool-error-bash-tool-error"></a>**\[ERROR command-failed\]** bash failed: Command exited with code 1  
   tool-contract · lane action · `agent.tool.error` · layer server · severity high  
   1 time · Wed 9 Dec 2026 11:20:12 · CoOperate 0.24.0  
   evidence (first): layer server  
   events: `evt_01M9DX3SHP5CVH99SJN223GE8Y`  
   open: `node journal.mjs around evt_01M9DX3SHP5CVH99SJN223GE8Y 20 fixtures/server fixtures/laptop`
29. <a id="f-agent-tool-error-mailbox-send-message-provider-denied"></a>**\[ERROR provider-denied\]** mailbox\_send\_message failed: Mailbox refused the request: PERMISSION\_DENIED  
   tool-contract · lane action · `agent.tool.error` · code provider-denied · layer server · severity high  
   1 time · Thu 10 Dec 2026 11:20:05 · CoOperate 0.24.0  
   evidence (first): layer server · HTTP 403 · provider PERMISSION\_DENIED · server said "Request had insufficient authentication scopes. Missing scope: mail.send.attachments (token \[redacted\])" · ref ref\_0047bffbe3  
   events: `evt_01M9GFGA4Y7MEF4BQC8MF0JAG6`  
   open: `node journal.mjs around evt_01M9GFGA4Y7MEF4BQC8MF0JAG6 20 fixtures/server fixtures/laptop`
31. <a id="f-mcp-server-exit-localcal"></a>**\[ERROR server-exited\]** MCP server localcal exited (1).  
   tool-contract · lane action · `mcp.server.exit` · layer server · severity high  
   1 time · Thu 10 Dec 2026 11:20:17 · CoOperate 0.24.0  
   evidence (first): layer server · exit 1, stderr "TypeError: Cannot read properties of undefined (reading 'tz')"  
   events: `evt_01M9GFGNKK8Y4GDJPQNKGFMQY1`  
   open: `node journal.mjs around evt_01M9GFGNKK8Y4GDJPQNKGFMQY1 20 fixtures/server fixtures/laptop`
32. <a id="f-agent-tool-error-localcal-add-event-server-exited"></a>**\[ERROR server-exited\]** localcal\_add\_event failed: Local Calendar stopped while running add\_event (exit 1)  
   tool-contract · lane action · `agent.tool.error` · code server-exited · layer server · severity high  
   1 time · Thu 10 Dec 2026 11:20:17 · CoOperate 0.24.0  
   evidence (first): layer server · exit 1, stderr "TypeError: Cannot read properties of undefined (reading 'tz')" · health ok → program exited · ref ref\_5686eaa9cc  
   events: `evt_01M9GFGNKZAV7G8JSGKENZ9YAT`  
   open: `node journal.mjs around evt_01M9GFGNKZAV7G8JSGKENZ9YAT 20 fixtures/server fixtures/laptop`
34. <a id="f-agent-tool-error-mailbox-search-timeout"></a>**\[ERROR timeout\]** mailbox\_search failed: Mailbox did not answer search within 60 s  
   tool-contract · lane action · `agent.tool.error` · code timeout · layer server · severity high  
   1 time · Thu 10 Dec 2026 11:21:19 · CoOperate 0.24.0  
   evidence (first): layer server · timed out in call after 1 min (limit 1 min), server side · ref ref\_4b6c3b587c  
   events: `evt_01M9GFJJHZ55FAGJENCT323M9N`  
   open: `node journal.mjs around evt_01M9GFJJHZ55FAGJENCT323M9N 20 fixtures/server fixtures/laptop`
43. <a id="f-pattern-not-enough-to-diagnose-agent-tool-error"></a>**\[PATTERN not-enough-to-diagnose\]** \`agent.tool.error\` failures without enough recorded to diagnose them (first: layer server without its evidence (upstream.serverText or process.exitCode or process.signal or timing.timedOutSide))  
   diagnosis-gap · lane action · `agent.tool.error` · layer server · severity medium  
   1 time · Wed 9 Dec 2026 11:20:12 · CoOperate 0.24.0  
   why: a failure whose error record names no layer, or lacks the evidence that layer needs (§5.17)  
   events: `evt_01M9DX3SHP5CVH99SJN223GE8Y`  
   open: `node journal.mjs around evt_01M9DX3SHP5CVH99SJN223GE8Y 20 fixtures/server fixtures/laptop`

## How findings are found

- By problem: every warning or error with a fingerprint (the same fingerprints as `index/fingerprints.jsonl`), and every flag.
- `repeat-call`: the same tool with the same arguments 3 or more times in one session within 10 minutes.
- `correction-after-tool`: the person steered, stopped or edited during a tool step or within 15 s after one.
- `panel-reopened`: a panel of the same type opened in the same workspace within 60 s of one closing.
- `reread-after-compaction`: a file read again within 20 tool calls after a compaction, when it was read before it.
- `slow-tool`: a tool call that succeeded but took 30 s or more (not ask\_user or spawn\_agent, which wait on others).
- `long-turn`: a turn that took 5 minutes or more.
- `not-enough-to-diagnose`: a failure (tool, CLI, runtime, extension, internal, MCP server exit) whose error record names no layer, or lacks the evidence its layer needs.
- Ranked by severity (critical 16, high 4, medium 1, low 0.5) × (1 + log2 of how often); a crash outranks any flood of warnings.
