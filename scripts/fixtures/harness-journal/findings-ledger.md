# Journal · findings · Wed 9 Dec 2026, 05:59 – Thu 10 Dec 2026, 21:59

Journals: Studio Mac (server) · Travel Laptop  
Filter: none  
320 events · 40 errors · 40 error incidents · 1 cancellation · 4 flags · 1 unknown · times are local (UTC−6)

> Run 9WRF2H10 on Travel Laptop ended abnormally (no run.end; last seq 25).
> Studio Mac (server)'s times are moved back 4.2 s, the median clock offset measured by the 3 joins in these journals.

## Needs review

61 findings in this range, most important first (severity × how often). Each is marked on its events below, for example `[CRASH renderer]`, linked back here.

By layer: server 8 · policy 4 · connection 3 · host 3 · auth 2 · model-args 2 · interpretation 1 · protocol 1

Review state: 55 new · 3 still open · 1 fixed · 2 back after a fix · 1 in the ledger not seen in this range (agent.tool.error:spawn\_agent:fetch-failed)

1. <a id="f-app-crash-renderer-crashed"></a>**\[CRASH renderer\]** Renderer gone: crashed (exit 11).  
   crash · lane none · `app.crash` · severity critical  
   1 time · Wed 9 Dec 2026 15:11:46 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9EABSNMVJGSPRBETTATMXEZ`  
   open: `node journal.mjs around evt_01M9EABSNMVJGSPRBETTATMXEZ 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
2. <a id="f-ext-server-exit-harvest-tracker"></a>**\[CRASH harvest-tracker\]** Extension server exited (1).  
   crash · lane action · `ext.server.exit` · severity critical  
   1 time · Wed 9 Dec 2026 15:31:19 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9EBFKWKTQ7RA01TEWPJ671G`  
   open: `node journal.mjs around evt_01M9EBFKWKTQ7RA01TEWPJ671G 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
3. <a id="f-app-crash-gpu-crashed"></a>**\[CRASH gpu\]** GPU process gone: crashed.  
   crash · lane none · `app.crash` · severity critical  
   1 time · Wed 9 Dec 2026 23:48:30 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9F7XYXGMFFGZRWTRX5B2S9X`  
   open: `node journal.mjs around evt_01M9F7XYXGMFFGZRWTRX5B2S9X 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
4. <a id="f-run-crashed-any"></a>**\[CRASH crashed\]** The previous run 01M9F00B ended without run.end.  
   crash · lane none · `run.crashed` · severity critical  
   1 time · Thu 10 Dec 2026 08:30:00 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9G5RVJ5J5FF37CN1W5M25X2`  
   open: `node journal.mjs around evt_01M9G5RVJ5J5FF37CN1W5M25X2 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
5. <a id="f-agent-process-exit-run-error"></a>**\[CRASH exit-137\]** The agent process exited unexpectedly (137).  
   crash · lane process · `agent.process.exit` · severity critical  
   1 time · Thu 10 Dec 2026 09:20:32 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9G8NGXEBYVAKX3K7GG9B0GD`  
   open: `node journal.mjs around evt_01M9G8NGXEBYVAKX3K7GG9B0GD 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
6. <a id="f-agent-tool-error-bash-exit-1"></a>**\[ERROR exit-1\]** bash failed: Command exited with code 1  
   tool-contract · lane action · `agent.tool.error` · code exit-1 · layer server · severity high  
   3 times · first Wed 9 Dec 2026 09:01:27, last Wed 9 Dec 2026 13:40:24 · CoOperate 0.24.0  
   evidence (first): layer server · exit 1, stderr "Tests  1 failed \| 11 passed (12)"  
   review: **new**  
   events: `evt_01M9DN5QFCK3X2FFGNH6NGKC0E`, `evt_01M9DNAVYXEMWARA852QSQ6JS6`, `evt_01M9E54MPC6KYCFWB78J0C15P3`  
   open: `node journal.mjs around evt_01M9DN5QFCK3X2FFGNH6NGKC0E 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
7. <a id="f-log-error-fs-readdir-no-runtime"></a>**\[ERROR fs-readDir-no-runtime\]** fs readDir failed: no runtime for workspace  
   internal · lane none · `log.error` · severity high  
   3 times · first Wed 9 Dec 2026 15:30:00, last Wed 9 Dec 2026 15:30:07 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9EBD5Y09VGRSAZEHCJAPCYN`, `evt_01M9EBD976DCSZGJDND4GWWBD8`, `evt_01M9EBDCZAVW5E476XT7Y98C0P`  
   open: `node journal.mjs around evt_01M9EBD5Y09VGRSAZEHCJAPCYN 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
8. <a id="f-log-warn-watch-stale-runtime"></a>**\[WARN watch-stale-runtime\]** watcher: stale runtime id for workspace, skipping  
   internal · lane none · `log.warn` · severity medium  
   21 events, 57 occurrences · first Wed 9 Dec 2026 07:14:59, last Wed 9 Dec 2026 07:15:14 · CoOperate 0.24.0  
   review: **still open (ledger: open)**  
   events: `evt_01M9DF2Y485NBQTCMCNNA3SYCT`, `evt_01M9DF2YC2KTS6AYGXJZ2N62ZG`, `evt_01M9DF2YKWTFEB0KWMGCNBNMRN`, `evt_01M9DF2YVPEKDE7KH6S54283EF`, `evt_01M9DF2Z3GWKVHM92TR1RAMR43`, `evt_01M9DF2ZBA9S24QBSCA10M1W3A`, `evt_01M9DF2ZK4ZY6JA0C6WWTSTCFX`, `evt_01M9DF2ZTYRKVSWYZR5M3J54T2`, `evt_01M9DF302RSN60QDP2ZA09WD54`, `evt_01M9DF30AJ1TNEYV3VVM64NSWC`, and 11 more (`--finding f-log-warn-watch-stale-runtime`)  
   open: `node journal.mjs around evt_01M9DF2Y485NBQTCMCNNA3SYCT 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
9. <a id="f-agent-tool-error-edit-no-match"></a>**\[ERROR no-match\]** edit failed: no-match: the text to replace was not found in summary.md  
   tool-contract · lane action · `agent.tool.error` · code no-match · layer model-args · severity high  
   1 time · Wed 9 Dec 2026 09:01:05 · CoOperate 0.24.0  
   evidence (first): layer model-args · edits\[0\].oldText: must match text in the file  
   review: **fixed in 0.25.0 (seen only in older versions here)**  
   events: `evt_01M9DN5279KXD02QBP8DG4PJH9`  
   open: `node journal.mjs around evt_01M9DN5279KXD02QBP8DG4PJH9 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
10. <a id="f-agent-tool-error-bash-timeout"></a>**\[ERROR timeout\]** bash failed: Command timed out after 120 seconds  
   tool-contract · lane action · `agent.tool.error` · code timeout · layer server · severity high  
   1 time · Wed 9 Dec 2026 09:03:28 · CoOperate 0.24.0  
   evidence (first): layer server · timed out in call after 2 min (limit 2 min), server side  
   review: **back after a fix (fixed in 0.23.0, seen again in 0.24.0)**  
   events: `evt_01M9DN9DZ3ZMA8HC363XAT444A`  
   open: `node journal.mjs around evt_01M9DN9DZ3ZMA8HC363XAT444A 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
11. <a id="f-agent-tool-error-bash-aborted"></a>**\[ERROR aborted\]** bash failed: Command aborted  
   user-correction · lane action · `agent.tool.error` · code aborted · layer host · severity high  
   1 time · Wed 9 Dec 2026 09:03:45 · CoOperate 0.24.0  
   evidence (first): layer host · AbortError: The person stopped the agent.  
   review: **new**  
   events: `evt_01M9DN9Y38GY22479NHJFG65SA`  
   open: `node journal.mjs around evt_01M9DN9Y38GY22479NHJFG65SA 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
12. <a id="f-flag-evt-01m9dnamb55ryt7dagqbgc64sy"></a>**\[FLAG\]** Flag: "It said \<script\>alert("done")\</script\> & "finished" \| but two files were skipped."  
   user-report · lane transparency · `user.flag` · severity high  
   1 time · Wed 9 Dec 2026 09:04:07 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9DNAMB55RYT7DAGQBGC64SY`  
   open: `node journal.mjs around evt_01M9DNAMB55RYT7DAGQBGC64SY 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
13. <a id="f-cli-error-cate-search-query-missing-key"></a>**\[ERROR missing-key\]** cooperate CLI cate.search.query failed: missing-key.  
   permission · lane action · `cli.error` · code missing-key · layer policy · severity high  
   1 time · Wed 9 Dec 2026 09:04:14 · CoOperate 0.24.0  
   evidence (first): layer policy · workspace: a search key must be set for this workspace  
   review: **new**  
   events: `evt_01M9DNAVAC1CCE7TE2BN9ZC954`  
   open: `node journal.mjs around evt_01M9DNAVAC1CCE7TE2BN9ZC954 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
14. <a id="f-agent-tool-error-read-no-such-file"></a>**\[ERROR no-such-file\]** read failed: no-such-file: notes/survey-west.md  
   tool-contract · lane action · `agent.tool.error` · code no-such-file · layer model-args · severity high  
   1 time · Wed 9 Dec 2026 09:04:19 · CoOperate 0.24.0  
   evidence (first): layer model-args · path: the file must exist  
   review: **new**  
   events: `evt_01M9DNAZP0VRV21TW2GKVFB8GC`  
   open: `node journal.mjs around evt_01M9DNAZP0VRV21TW2GKVFB8GC 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
15. <a id="f-agent-model-error-rate-limit"></a>**\[ERROR rate-limit\]** The model provider failed: rate-limit.  
   environment · lane conduit · `agent.model.error` · code rate-limit · severity high  
   1 time · Wed 9 Dec 2026 09:04:23 · CoOperate 0.24.0  
   review: **still open (ledger: wont-fix:model-limit)**  
   events: `evt_01M9DNB3ECQ2GAD8M5SRT97NFG`  
   open: `node journal.mjs around evt_01M9DNB3ECQ2GAD8M5SRT97NFG 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
16. <a id="f-agent-tool-error-bash-tool-error"></a>**\[ERROR command-failed\]** bash failed: Command exited with code 1  
   tool-contract · lane action · `agent.tool.error` · layer server · severity high  
   1 time · Wed 9 Dec 2026 11:20:12 · CoOperate 0.24.0  
   evidence (first): layer server  
   review: **new**  
   events: `evt_01M9DX3SHP5CVH99SJN223GE8Y`  
   open: `node journal.mjs around evt_01M9DX3SHP5CVH99SJN223GE8Y 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
17. <a id="f-agent-tool-error-board-move-not-card-holder"></a>**\[ERROR not-card-holder\]** board\_move failed: not-card-holder: card-17 is held by another agent  
   permission · lane guardianship · `agent.tool.error` · code not-card-holder · layer policy · severity high  
   1 time · Wed 9 Dec 2026 13:40:04 · CoOperate 0.24.0  
   evidence (first): layer policy · card: only the agent holding the card may move it  
   review: **new**  
   events: `evt_01M9E540WXFXD712VE27B8KMHX`  
   open: `node journal.mjs around evt_01M9E540WXFXD712VE27B8KMHX 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
18. <a id="f-cli-error-cate-worker-start-name-taken"></a>**\[ERROR name-taken\]** cooperate CLI cate.worker.start failed: name-taken.  
   permission · lane process · `cli.error` · code name-taken · layer policy · severity high  
   1 time · Wed 9 Dec 2026 13:40:24 · CoOperate 0.24.0  
   evidence (first): layer policy · name: worker names are unique in a workspace  
   review: **still open (ledger: fix-proposed)**  
   events: `evt_01M9E54M807VF09FS4SJH1CR7E`  
   open: `node journal.mjs around evt_01M9E54M807VF09FS4SJH1CR7E 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
19. <a id="f-flag-evt-01m9e5tn1g0tfm9pv57a8erst0"></a>**\[FLAG\]** Flag: "The worker said it sorted the backlog but card-30 is still in Autumn"  
   user-report · lane transparency · `user.flag` · severity high  
   1 time · Wed 9 Dec 2026 13:52:30 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9E5TN1G0TFM9PV57A8ERST0`  
   open: `node journal.mjs around evt_01M9E5TN1G0TFM9PV57A8ERST0 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
20. <a id="f-panel-load-fail-artifact-load-timeout"></a>**\[ERROR load-timeout\]** Artifact panel failed to load.  
   tool-contract · lane action · `panel.load.fail` · code load-timeout · severity high  
   1 time · Wed 9 Dec 2026 15:11:02 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9EAAEPMS75CE9BT2G8S7T5M`  
   open: `node journal.mjs around evt_01M9EAAEPMS75CE9BT2G8S7T5M 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
21. <a id="f-panel-render-error-artifact"></a>**\[ERROR artifact\]** Artifact render error.  
   tool-contract · lane action · `panel.render.error` · severity high  
   1 time · Wed 9 Dec 2026 15:11:06 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9EAAJKMBXSFZZJG8H68HNGM`  
   open: `node journal.mjs around evt_01M9EAAJKMBXSFZZJG8H68HNGM 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
22. <a id="f-ext-error-harvest-tracker"></a>**\[ERROR harvest-tracker\]** Extension reported an error.  
   tool-contract · lane action · `ext.error` · severity high  
   1 time · Wed 9 Dec 2026 15:31:18 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9EBFJXBTTJKZVMEKNYZZ516`  
   open: `node journal.mjs around evt_01M9EBFJXBTTJKZVMEKNYZZ516 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
23. <a id="f-app-unhandled-any"></a>**\[ERROR unhandled\]** Unhandled rejection in a renderer.  
   internal · lane none · `app.unhandled` · severity high  
   1 time · Wed 9 Dec 2026 23:48:34 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9F7Y2TG9Z28TN2HSF80NB3C`  
   open: `node journal.mjs around evt_01M9F7Y2TG9Z28TN2HSF80NB3C 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
24. <a id="f-agent-tool-error-board-move-owner-only"></a>**\[ERROR owner-only\]** board\_move failed: owner-only: only the board owner can move cards to Done  
   permission · lane guardianship · `agent.tool.error` · code owner-only · layer policy · severity high  
   1 time · Thu 10 Dec 2026 09:30:03 · CoOperate 0.24.0  
   evidence (first): layer policy · card: only the board owner may move a card to Done  
   review: **new**  
   events: `evt_01M9G96TT26PF85PA0X55ME5PB`  
   open: `node journal.mjs around evt_01M9G96TT26PF85PA0X55ME5PB 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
25. <a id="f-flag-evt-01m9gbkm40gxhq75ap9zbt6yg7"></a>**\[FLAG\]** Flag: "schedule export took a minute and showed nothing"  
   user-report · lane transparency · `user.flag` · severity high  
   1 time · Thu 10 Dec 2026 10:12:00 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9GBKM40GXHQ75AP9ZBT6YG7`  
   open: `node journal.mjs around evt_01M9GBKM40GXHQ75AP9ZBT6YG7 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
26. <a id="f-flag-evt-01m9gd6wr0d91cwfktxrbe6mb6"></a>**\[FLAG\]** Flag: "Line 1: the export wrote the Tuesday rows twice, then the Wednesday rows lost their block names."  
   user-report · lane transparency · `user.flag` · severity high  
   1 time · Thu 10 Dec 2026 10:40:00 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9GD6WR0D91CWFKTXRBE6MB6`  
   open: `node journal.mjs around evt_01M9GD6WR0D91CWFKTXRBE6MB6 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
27. <a id="f-agent-tool-error-mailbox-send-message-invalid-params"></a>**\[ERROR invalid-params\]** mailbox\_send\_message failed: The server rejected the arguments: Invalid params: "to" must be an email address  
   tool-contract · lane action · `agent.tool.error` · code invalid-params · layer protocol · severity high  
   1 time · Thu 10 Dec 2026 11:20:03 · CoOperate 0.24.0  
   evidence (first): layer protocol · JSON-RPC -32602 "Invalid params: "to" must be an email address" · ref ref\_fff6cc3427  
   review: **new**  
   events: `evt_01M9GFG7EE1Y1K4N7ZSJ35WSW9`  
   open: `node journal.mjs around evt_01M9GFG7EE1Y1K4N7ZSJ35WSW9 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
28. <a id="f-agent-tool-error-mailbox-list-messages-output-schema-mismatch"></a>**\[ERROR output-schema-mismatch\]** mailbox\_list\_messages failed: The reply did not match the action's output schema: /messages/0/date must be string  
   tool-contract · lane action · `agent.tool.error` · code output-schema-mismatch · layer interpretation · severity high  
   1 time · Thu 10 Dec 2026 11:20:04 · CoOperate 0.24.0  
   evidence (first): layer interpretation · output schema check failed: structured content does not match the output schema: /messages/0/date must be string · ref ref\_3fed1a3d2b  
   review: **new**  
   events: `evt_01M9GFG9ACXV5F8F2JDABQ9PPD`  
   open: `node journal.mjs around evt_01M9GFG9ACXV5F8F2JDABQ9PPD 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
29. <a id="f-agent-tool-error-mailbox-send-message-provider-denied"></a>**\[ERROR provider-denied\]** mailbox\_send\_message failed: Mailbox refused the request: PERMISSION\_DENIED  
   tool-contract · lane action · `agent.tool.error` · code provider-denied · layer server · severity high  
   1 time · Thu 10 Dec 2026 11:20:05 · CoOperate 0.24.0  
   evidence (first): layer server · HTTP 403 · provider PERMISSION\_DENIED · server said "Request had insufficient authentication scopes. Missing scope: mail.send.attachments (token \[redacted\])" · ref ref\_0047bffbe3  
   review: **new**  
   events: `evt_01M9GFGA4Y7MEF4BQC8MF0JAG6`  
   open: `node journal.mjs around evt_01M9GFGA4Y7MEF4BQC8MF0JAG6 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
30. <a id="f-agent-tool-error-calendar-create-event-sign-in-expired"></a>**\[ERROR sign-in-expired\]** calendar\_create\_event failed: Team Calendar needs sign-in: the refresh was refused (invalid\_grant)  
   environment · lane action · `agent.tool.error` · code sign-in-expired · layer auth · severity high  
   1 time · Thu 10 Dec 2026 11:20:16 · CoOperate 0.24.0  
   evidence (first): layer auth · HTTP 401 · provider invalid\_grant · sign-in refresh failed (invalid\_grant) · phase refresh · health ok → needs-sign-in · ref ref\_ff8f8e5ad7  
   review: **new**  
   events: `evt_01M9GFGM5A1DWK8K58WDF3J0J1`  
   open: `node journal.mjs around evt_01M9GFGM5A1DWK8K58WDF3J0J1 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
31. <a id="f-mcp-server-exit-localcal"></a>**\[ERROR server-exited\]** MCP server localcal exited (1).  
   tool-contract · lane action · `mcp.server.exit` · layer server · severity high  
   1 time · Thu 10 Dec 2026 11:20:17 · CoOperate 0.24.0  
   evidence (first): layer server · exit 1, stderr "TypeError: Cannot read properties of undefined (reading 'tz')"  
   review: **new**  
   events: `evt_01M9GFGNKK8Y4GDJPQNKGFMQY1`  
   open: `node journal.mjs around evt_01M9GFGNKK8Y4GDJPQNKGFMQY1 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
32. <a id="f-agent-tool-error-localcal-add-event-server-exited"></a>**\[ERROR server-exited\]** localcal\_add\_event failed: Local Calendar stopped while running add\_event (exit 1)  
   tool-contract · lane action · `agent.tool.error` · code server-exited · layer server · severity high  
   1 time · Thu 10 Dec 2026 11:20:17 · CoOperate 0.24.0  
   evidence (first): layer server · exit 1, stderr "TypeError: Cannot read properties of undefined (reading 'tz')" · health ok → program exited · ref ref\_5686eaa9cc  
   review: **new**  
   events: `evt_01M9GFGNKZAV7G8JSGKENZ9YAT`  
   open: `node journal.mjs around evt_01M9GFGNKZAV7G8JSGKENZ9YAT 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
33. <a id="f-agent-tool-error-notesync-push-connection-refused"></a>**\[ERROR connection-refused\]** notesync\_push failed: Notes Sync is not reachable (ECONNREFUSED)  
   environment · lane action · `agent.tool.error` · code connection-refused · layer connection · severity high  
   1 time · Thu 10 Dec 2026 11:20:18 · CoOperate 0.24.0  
   evidence (first): layer connection · ECONNREFUSED · health ok → address unavailable · ref ref\_5d5b597ab3  
   review: **new**  
   events: `evt_01M9GFGPN97H2N8TJXYC8JEGB6`  
   open: `node journal.mjs around evt_01M9GFGPN97H2N8TJXYC8JEGB6 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
34. <a id="f-agent-tool-error-mailbox-search-timeout"></a>**\[ERROR timeout\]** mailbox\_search failed: Mailbox did not answer search within 60 s  
   tool-contract · lane action · `agent.tool.error` · code timeout · layer server · severity high  
   1 time · Thu 10 Dec 2026 11:21:19 · CoOperate 0.24.0  
   evidence (first): layer server · timed out in call after 1 min (limit 1 min), server side · ref ref\_4b6c3b587c  
   review: **new**  
   events: `evt_01M9GFJJHZ55FAGJENCT323M9N`  
   open: `node journal.mjs around evt_01M9GFJJHZ55FAGJENCT323M9N 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
35. <a id="f-app-internal-any"></a>**\[ERROR host-exception\]** The reverse endpoint failed: internal.  
   internal · lane none · `app.internal` · layer host · severity high  
   1 time · Thu 10 Dec 2026 11:21:20 · CoOperate 0.24.0  
   evidence (first): layer host · TypeError: Cannot read properties of undefined (reading 'columns') at main/boards/archive.ts:57 (build 1a2b3c4) · ref ref\_7ffbd8e4b6  
   review: **new**  
   events: `evt_01M9GFJJWW0SG31KTBYM0PJVYA`  
   open: `node journal.mjs around evt_01M9GFJJWW0SG31KTBYM0PJVYA 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
36. <a id="f-agent-tool-error-board-archive-host-exception"></a>**\[ERROR host-exception\]** board\_archive failed: internal: CoOperate failed while archiving the card (reference ref\_7ffbd8e4b6)  
   internal · lane action · `agent.tool.error` · code host-exception · layer host · severity high  
   1 time · Thu 10 Dec 2026 11:21:20 · CoOperate 0.24.0  
   evidence (first): layer host · TypeError: Cannot read properties of undefined (reading 'columns') at main/boards/archive.ts:57 (build 1a2b3c4) · ref ref\_7ffbd8e4b6  
   review: **new**  
   events: `evt_01M9GFJK0PCQRSV304EV9WRQBJ`  
   open: `node journal.mjs around evt_01M9GFJK0PCQRSV304EV9WRQBJ 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
37. <a id="f-mcp-fail-teamcal-sign-in-expired"></a>**\[ERROR sign-in-expired\]** MCP sign-in refresh failed for teamcal.  
   environment · lane action · `mcp.fail` · code sign-in-expired · layer auth · severity high  
   1 time · Thu 10 Dec 2026 11:50:00 · CoOperate 0.24.0  
   evidence (first): layer auth · HTTP 400 · provider invalid\_grant · sign-in refresh failed (invalid\_grant) · phase refresh · health connecting → needs-sign-in · ref ref\_5c0de11a9b  
   review: **new**  
   events: `evt_01M9GH72A0XG0RMGE1G599ZDY3`  
   open: `node journal.mjs around evt_01M9GH72A0XG0RMGE1G599ZDY3 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
38. <a id="f-ws-runtime-fail-connection-refused"></a>**\[ERROR connection-refused\]** Remote runtime connection failed.  
   environment · lane none · `ws.runtime.fail` · code connection-refused · layer connection · severity high  
   1 time · Thu 10 Dec 2026 11:50:00 · CoOperate 0.24.0  
   evidence (first): layer connection · ECONNREFUSED · health connected → unreachable  
   review: **new**  
   events: `evt_01M9GH72A0DWKADKTYXQGD049W`  
   open: `node journal.mjs around evt_01M9GH72A0DWKADKTYXQGD049W 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
39. <a id="f-app-ipc-fail-fs-readdir"></a>**\[ERROR readDir\]** An IPC handler threw.  
   internal · lane none · `app.ipc.fail` · severity high  
   1 time · Thu 10 Dec 2026 11:50:21 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9GH7PT8ZFTTTBWMWQ9BMAPK`  
   open: `node journal.mjs around evt_01M9GH7PT8ZFTTTBWMWQ9BMAPK 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
40. <a id="f-app-update-error-any"></a>**\[ERROR update.error\]** The update check failed.  
   internal · lane none · `app.update.error` · severity high  
   1 time · Thu 10 Dec 2026 11:50:22 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9GH7QSGVXVSCCZY9PY2TPT2`  
   open: `node journal.mjs around evt_01M9GH7QSGVXVSCCZY9PY2TPT2 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
41. <a id="f-log-error-export-row-writer"></a>**\[ERROR export-row-writer\]** schedule export: row writer failed  
   internal · lane none · `log.error` · severity high  
   1 time · Thu 10 Dec 2026 11:50:23 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9GH7RRRMXSAV5YE20JGENTC`  
   open: `node journal.mjs around evt_01M9GH7RRRMXSAV5YE20JGENTC 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
42. <a id="f-user-abort-any"></a>**\[WARN abort\]** The person stopped the agent.  
   user-correction · lane verification · `user.abort` · severity medium  
   1 time · Wed 9 Dec 2026 09:03:40 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9DN9SA4S0Y8R50917G236KZ`  
   open: `node journal.mjs around evt_01M9DN9SA4S0Y8R50917G236KZ 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
43. <a id="f-pattern-not-enough-to-diagnose-agent-tool-error"></a>**\[PATTERN not-enough-to-diagnose\]** \`agent.tool.error\` failures without enough recorded to diagnose them (first: layer server without its evidence (upstream.serverText or process.exitCode or process.signal or timing.timedOutSide))  
   diagnosis-gap · lane action · `agent.tool.error` · layer server · severity medium  
   1 time · Wed 9 Dec 2026 11:20:12 · CoOperate 0.24.0  
   review: **new**  
   why: a failure whose error record names no layer, or lacks the evidence that layer needs (§5.17)  
   events: `evt_01M9DX3SHP5CVH99SJN223GE8Y`  
   open: `node journal.mjs around evt_01M9DX3SHP5CVH99SJN223GE8Y 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
44. <a id="f-browser-bot-check-weather-example"></a>**\[WARN weather.example\]** The page showed a bot check.  
   environment · lane action · `browser.bot_check` · severity medium  
   1 time · Wed 9 Dec 2026 15:05:04 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9E9ZHCGEVYX5DJW82C2Y7A2`  
   open: `node journal.mjs around evt_01M9E9ZHCGEVYX5DJW82C2Y7A2 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
45. <a id="f-browser-load-fail-maps-example-err-name-not-resolved"></a>**\[WARN err-name-not-resolved\]** A page failed to load.  
   environment · lane action · `browser.load.fail` · code err-name-not-resolved · severity medium  
   1 time · Wed 9 Dec 2026 15:05:05 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9E9ZJ8M1ZEX8WNM68DMM1X0`  
   open: `node journal.mjs around evt_01M9E9ZJ8M1ZEX8WNM68DMM1X0 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
46. <a id="f-browser-timeout-maps-example"></a>**\[WARN maps.example\]** A page timed out.  
   performance · lane action · `browser.timeout` · severity medium  
   1 time · Wed 9 Dec 2026 15:05:35 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9EA0FJ4RYFY18NH96HXVMQZ`  
   open: `node journal.mjs around evt_01M9EA0FJ4RYFY18NH96HXVMQZ 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
47. <a id="f-panel-load-slow-artifact"></a>**\[WARN artifact\]** Artifact panel loaded slowly.  
   performance · lane action · `panel.load.slow` · severity medium  
   1 time · Wed 9 Dec 2026 15:11:52 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9EABZM8GABG4XQA57PRVB39`  
   open: `node journal.mjs around evt_01M9EABZM8GABG4XQA57PRVB39 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
48. <a id="f-panel-console-error-extension"></a>**\[WARN extension\]** Extension panel console error.  
   tool-contract · lane action · `panel.console.error` · severity medium  
   1 time · Wed 9 Dec 2026 15:31:17 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9EBFHY3GS905JAT5VPQKF2J`  
   open: `node journal.mjs around evt_01M9EBFHY3GS905JAT5VPQKF2J 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
49. <a id="f-pattern-not-enough-to-diagnose-ext-error"></a>**\[PATTERN not-enough-to-diagnose\]** \`ext.error\` failures without enough recorded to diagnose them (first: no error record (no layer))  
   diagnosis-gap · lane action · `ext.error` · severity medium  
   1 time · Wed 9 Dec 2026 15:31:18 · CoOperate 0.24.0  
   review: **new**  
   why: a failure whose error record names no layer, or lacks the evidence that layer needs (§5.17)  
   events: `evt_01M9EBFJXBTTJKZVMEKNYZZ516`  
   open: `node journal.mjs around evt_01M9EBFJXBTTJKZVMEKNYZZ516 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
50. <a id="f-app-hang-any"></a>**\[WARN hang\]** A window stopped responding for 8 s.  
   performance · lane none · `app.hang` · severity medium  
   1 time · Thu 10 Dec 2026 00:38:30 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9FASGKGF4YY3FWK48A9WSXK`  
   open: `node journal.mjs around evt_01M9FASGKGF4YY3FWK48A9WSXK 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
51. <a id="f-journal-gap-any"></a>**\[WARN gap\]** The journal folder was unavailable for 4 minutes; 37 events were missed.  
   internal · lane none · `journal.gap` · severity medium  
   1 time · Thu 10 Dec 2026 09:04:10 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9G7QDGGBQPM5E3CNAN4QRTM`  
   open: `node journal.mjs around evt_01M9G7QDGGBQPM5E3CNAN4QRTM 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
52. <a id="f-ws-watch-fail-emfile"></a>**\[WARN emfile\]** File watcher failed.  
   environment · lane none · `ws.watch.fail` · code emfile · severity medium  
   1 time · Thu 10 Dec 2026 11:50:20 · CoOperate 0.24.0  
   review: **new**  
   events: `evt_01M9GH7NV0TB6A2X9F6M2QE89Z`  
   open: `node journal.mjs around evt_01M9GH7NV0TB6A2X9F6M2QE89Z 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
53. <a id="f-ws-runtime-fail-connection-closed"></a>**\[WARN connection-closed\]** A screen disconnected.  
   environment · lane none · `ws.runtime.fail` · code connection-closed · layer connection · severity medium  
   1 time · Thu 10 Dec 2026 13:59:59 · CoOperate 0.24.0  
   evidence (first): layer connection · ECONNRESET · health connected → closed  
   review: **new**  
   events: `evt_01M9GRN7K8K9RAK8C5VPWVFZHP`  
   open: `node journal.mjs around evt_01M9GRN7K8K9RAK8C5VPWVFZHP 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
54. <a id="f-pattern-long-turn"></a>**\[PATTERN long-turn\]** Turn 1 took 5 min 6 s (10 tool calls)  
   performance · lane process · severity low  
   2 times · first Wed 9 Dec 2026 23:08:36, last Thu 10 Dec 2026 09:20:28 · CoOperate 0.24.0  
   review: **new**  
   why: a turn that took 5 minutes or more  
   events: `evt_01M9F5MX1742HR49Q535S0AKWV`, `evt_01M9G8ND0EZP5BA2310NF0MEYE`  
   open: `node journal.mjs around evt_01M9F5MX1742HR49Q535S0AKWV 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
55. <a id="f-pattern-correction-after-tool-steer"></a>**\[PATTERN correction-after-tool\]** The person steered right after \`read\`  
   user-correction · lane verification · severity low  
   1 time · Wed 9 Dec 2026 09:01:16 · CoOperate 0.24.0  
   review: **new**  
   why: the person steered, stopped or edited during a tool step or within 15 s after one  
   events: `evt_01M9DN58ZGCFFFTBNVBB7W80B1`, `evt_01M9DN5D10QR5BTXJDT7FWV9Y9`  
   open: `node journal.mjs around evt_01M9DN5D10QR5BTXJDT7FWV9Y9 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
56. <a id="f-pattern-correction-after-tool-abort"></a>**\[PATTERN correction-after-tool\]** The person stopped the agent during \`bash\`  
   user-correction · lane verification · severity low  
   1 time · Wed 9 Dec 2026 09:03:40 · CoOperate 0.24.0  
   review: **new**  
   why: the person steered, stopped or edited during a tool step or within 15 s after one  
   events: `evt_01M9DN9Y383T8ESDE6T5GK8RCK`, `evt_01M9DN9SA4S0Y8R50917G236KZ`  
   open: `node journal.mjs around evt_01M9DN9SA4S0Y8R50917G236KZ 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
57. <a id="f-pattern-reread-after-compaction-read"></a>**\[PATTERN reread-after-compaction\]** \`read\` of notes/survey-west.md again after a compaction (it was read before)  
   context · lane conduit · severity low  
   1 time · Wed 9 Dec 2026 09:04:19 · CoOperate 0.24.0  
   review: **new**  
   why: a file read again within 20 tool calls after a compaction, when it was read before it  
   events: `evt_01M9DNAZN2943TKX5VTJ2G09JQ`, `evt_01M9DNAZP0TD818H7NK3B5KGEK`  
   open: `node journal.mjs around evt_01M9DNAZP0TD818H7NK3B5KGEK 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
58. <a id="f-pattern-panel-reopened-artifact"></a>**\[PATTERN panel-reopened\]** An Artifact panel opened again 12.0 s after one closed  
   user-correction · lane action · severity low  
   1 time · Wed 9 Dec 2026 15:12:21 · CoOperate 0.24.0  
   review: **new**  
   why: a panel of the same type opened in the same workspace within 60 s of one closing  
   events: `evt_01M9EACG7G4F8XF5FXK2VZAXE6`, `evt_01M9EACVYGF041EM0N61JFQBQ8`  
   open: `node journal.mjs around evt_01M9EACVYGF041EM0N61JFQBQ8 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
59. <a id="f-pattern-repeat-call-read"></a>**\[PATTERN repeat-call\]** \`read\` called 4 times with the same arguments (schedule/week-51.md)  
   process · lane process · severity low  
   1 time · first Thu 10 Dec 2026 09:30:02, last Thu 10 Dec 2026 09:30:11 · CoOperate 0.24.0  
   review: **new**  
   why: the same tool with the same arguments 3 or more times in one session within 10 minutes  
   events: `evt_01M9G96SPA3E26AXB4D5NQ7Q9X`, `evt_01M9G970YGZPJ9YHX5WDWSY290`, `evt_01M9G9721WGCCQ77ZQ57A0J23Y`, `evt_01M9G972SYCVHZN2V6GWP25CQG`  
   open: `node journal.mjs around evt_01M9G972SYCVHZN2V6GWP25CQG 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
60. <a id="f-pattern-correction-after-tool-edit"></a>**\[PATTERN correction-after-tool\]** The person edited a card the agent holds during \`read\`  
   user-correction · lane verification · severity low  
   1 time · Thu 10 Dec 2026 09:30:09 · CoOperate 0.24.0  
   review: **new**  
   why: the person steered, stopped or edited during a tool step or within 15 s after one  
   events: `evt_01M9G970YGZPJ9YHX5WDWSY290`, `evt_01M9G970WYR95V3EZW744R6X0J`  
   open: `node journal.mjs around evt_01M9G970WYR95V3EZW744R6X0J 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
61. <a id="f-pattern-slow-tool-bash"></a>**\[PATTERN slow-tool\]** \`bash\` took 1 min 1 s: npm run export:schedule  
   performance · lane action · severity low  
   1 time · Thu 10 Dec 2026 10:27:05 · CoOperate 0.24.0  
   review: **back after a fix (the ledger says it regressed in 0.24.0)**  
   why: a tool call that succeeded but took 30 s or more (not ask\_user or spawn\_agent, which wait on others)  
   events: `evt_01M9GCF7Z9EK4VKC1FWCJ9Q3DY`  
   open: `node journal.mjs around evt_01M9GCF7Z9EK4VKC1FWCJ9Q3DY 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`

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
