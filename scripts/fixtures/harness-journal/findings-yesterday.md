# Journal · findings · Wed 9 Dec 2026, 05:59 – 23:48

Journals: Studio Mac (server) · Travel Laptop  
Filter: yesterday, 2026-12-09  
196 events · 22 errors · 22 error incidents · 1 cancellation · 2 flags · times are local (UTC−6)

> Run 9WRF2H10 on Travel Laptop ended abnormally (no run.end; last seq 25).
> Studio Mac (server)'s times are moved back 4.2 s, the median clock offset measured by the 3 joins in these journals.

## Needs review

34 findings in this range, most important first (severity × how often). Each is marked on its events below, for example `[CRASH renderer]`, linked back here.

By layer: server 4 · policy 3 · model-args 2 · host 1

1. <a id="f-app-crash-renderer-crashed"></a>**\[CRASH renderer\]** Renderer gone: crashed (exit 11).  
   crash · lane none · `app.crash` · severity critical  
   1 time · Wed 9 Dec 2026 15:11:46 · CoOperate 0.24.0  
   events: `evt_01M9EABSNMVJGSPRBETTATMXEZ`  
   open: `node journal.mjs around evt_01M9EABSNMVJGSPRBETTATMXEZ 20 fixtures/server fixtures/laptop`
2. <a id="f-ext-server-exit-harvest-tracker"></a>**\[CRASH harvest-tracker\]** Extension server exited (1).  
   crash · lane action · `ext.server.exit` · severity critical  
   1 time · Wed 9 Dec 2026 15:31:19 · CoOperate 0.24.0  
   events: `evt_01M9EBFKWKTQ7RA01TEWPJ671G`  
   open: `node journal.mjs around evt_01M9EBFKWKTQ7RA01TEWPJ671G 20 fixtures/server fixtures/laptop`
3. <a id="f-app-crash-gpu-crashed"></a>**\[CRASH gpu\]** GPU process gone: crashed.  
   crash · lane none · `app.crash` · severity critical  
   1 time · Wed 9 Dec 2026 23:48:30 · CoOperate 0.24.0  
   events: `evt_01M9F7XYXGMFFGZRWTRX5B2S9X`  
   open: `node journal.mjs around evt_01M9F7XYXGMFFGZRWTRX5B2S9X 20 fixtures/server fixtures/laptop`
4. <a id="f-agent-tool-error-bash-exit-1"></a>**\[ERROR exit-1\]** bash failed: Command exited with code 1  
   tool-contract · lane action · `agent.tool.error` · code exit-1 · layer server · severity high  
   3 times · first Wed 9 Dec 2026 09:01:27, last Wed 9 Dec 2026 13:40:24 · CoOperate 0.24.0  
   evidence (first): layer server · exit 1, stderr "Tests  1 failed \| 11 passed (12)"  
   events: `evt_01M9DN5QFCK3X2FFGNH6NGKC0E`, `evt_01M9DNAVYXEMWARA852QSQ6JS6`, `evt_01M9E54MPC6KYCFWB78J0C15P3`  
   open: `node journal.mjs around evt_01M9DN5QFCK3X2FFGNH6NGKC0E 20 fixtures/server fixtures/laptop`
5. <a id="f-log-error-fs-readdir-no-runtime"></a>**\[ERROR fs-readDir-no-runtime\]** fs readDir failed: no runtime for workspace  
   internal · lane none · `log.error` · severity high  
   3 times · first Wed 9 Dec 2026 15:30:00, last Wed 9 Dec 2026 15:30:07 · CoOperate 0.24.0  
   events: `evt_01M9EBD5Y09VGRSAZEHCJAPCYN`, `evt_01M9EBD976DCSZGJDND4GWWBD8`, `evt_01M9EBDCZAVW5E476XT7Y98C0P`  
   open: `node journal.mjs around evt_01M9EBD5Y09VGRSAZEHCJAPCYN 20 fixtures/server fixtures/laptop`
6. <a id="f-log-warn-watch-stale-runtime"></a>**\[WARN watch-stale-runtime\]** watcher: stale runtime id for workspace, skipping  
   internal · lane none · `log.warn` · severity medium  
   21 events, 57 occurrences · first Wed 9 Dec 2026 07:14:59, last Wed 9 Dec 2026 07:15:14 · CoOperate 0.24.0  
   events: `evt_01M9DF2Y485NBQTCMCNNA3SYCT`, `evt_01M9DF2YC2KTS6AYGXJZ2N62ZG`, `evt_01M9DF2YKWTFEB0KWMGCNBNMRN`, `evt_01M9DF2YVPEKDE7KH6S54283EF`, `evt_01M9DF2Z3GWKVHM92TR1RAMR43`, `evt_01M9DF2ZBA9S24QBSCA10M1W3A`, `evt_01M9DF2ZK4ZY6JA0C6WWTSTCFX`, `evt_01M9DF2ZTYRKVSWYZR5M3J54T2`, `evt_01M9DF302RSN60QDP2ZA09WD54`, `evt_01M9DF30AJ1TNEYV3VVM64NSWC`, and 11 more (`--finding f-log-warn-watch-stale-runtime`)  
   open: `node journal.mjs around evt_01M9DF2Y485NBQTCMCNNA3SYCT 20 fixtures/server fixtures/laptop`
7. <a id="f-agent-tool-error-edit-no-match"></a>**\[ERROR no-match\]** edit failed: no-match: the text to replace was not found in summary.md  
   tool-contract · lane action · `agent.tool.error` · code no-match · layer model-args · severity high  
   1 time · Wed 9 Dec 2026 09:01:05 · CoOperate 0.24.0  
   evidence (first): layer model-args · edits\[0\].oldText: must match text in the file  
   events: `evt_01M9DN5279KXD02QBP8DG4PJH9`  
   open: `node journal.mjs around evt_01M9DN5279KXD02QBP8DG4PJH9 20 fixtures/server fixtures/laptop`
8. <a id="f-agent-tool-error-bash-timeout"></a>**\[ERROR timeout\]** bash failed: Command timed out after 120 seconds  
   tool-contract · lane action · `agent.tool.error` · code timeout · layer server · severity high  
   1 time · Wed 9 Dec 2026 09:03:28 · CoOperate 0.24.0  
   evidence (first): layer server · timed out in call after 2 min (limit 2 min), server side  
   events: `evt_01M9DN9DZ3ZMA8HC363XAT444A`  
   open: `node journal.mjs around evt_01M9DN9DZ3ZMA8HC363XAT444A 20 fixtures/server fixtures/laptop`
9. <a id="f-agent-tool-error-bash-aborted"></a>**\[ERROR aborted\]** bash failed: Command aborted  
   user-correction · lane action · `agent.tool.error` · code aborted · layer host · severity high  
   1 time · Wed 9 Dec 2026 09:03:45 · CoOperate 0.24.0  
   evidence (first): layer host · AbortError: The person stopped the agent.  
   events: `evt_01M9DN9Y38GY22479NHJFG65SA`  
   open: `node journal.mjs around evt_01M9DN9Y38GY22479NHJFG65SA 20 fixtures/server fixtures/laptop`
10. <a id="f-flag-evt-01m9dnamb55ryt7dagqbgc64sy"></a>**\[FLAG\]** Flag: "It said \<script\>alert("done")\</script\> & "finished" \| but two files were skipped."  
   user-report · lane transparency · `user.flag` · severity high  
   1 time · Wed 9 Dec 2026 09:04:07 · CoOperate 0.24.0  
   events: `evt_01M9DNAMB55RYT7DAGQBGC64SY`  
   open: `node journal.mjs around evt_01M9DNAMB55RYT7DAGQBGC64SY 20 fixtures/server fixtures/laptop`
11. <a id="f-cli-error-cate-search-query-missing-key"></a>**\[ERROR missing-key\]** cooperate CLI cate.search.query failed: missing-key.  
   permission · lane action · `cli.error` · code missing-key · layer policy · severity high  
   1 time · Wed 9 Dec 2026 09:04:14 · CoOperate 0.24.0  
   evidence (first): layer policy · workspace: a search key must be set for this workspace  
   events: `evt_01M9DNAVAC1CCE7TE2BN9ZC954`  
   open: `node journal.mjs around evt_01M9DNAVAC1CCE7TE2BN9ZC954 20 fixtures/server fixtures/laptop`
12. <a id="f-agent-tool-error-read-no-such-file"></a>**\[ERROR no-such-file\]** read failed: no-such-file: notes/survey-west.md  
   tool-contract · lane action · `agent.tool.error` · code no-such-file · layer model-args · severity high  
   1 time · Wed 9 Dec 2026 09:04:19 · CoOperate 0.24.0  
   evidence (first): layer model-args · path: the file must exist  
   events: `evt_01M9DNAZP0VRV21TW2GKVFB8GC`  
   open: `node journal.mjs around evt_01M9DNAZP0VRV21TW2GKVFB8GC 20 fixtures/server fixtures/laptop`
13. <a id="f-agent-model-error-rate-limit"></a>**\[ERROR rate-limit\]** The model provider failed: rate-limit.  
   environment · lane conduit · `agent.model.error` · code rate-limit · severity high  
   1 time · Wed 9 Dec 2026 09:04:23 · CoOperate 0.24.0  
   events: `evt_01M9DNB3ECQ2GAD8M5SRT97NFG`  
   open: `node journal.mjs around evt_01M9DNB3ECQ2GAD8M5SRT97NFG 20 fixtures/server fixtures/laptop`
14. <a id="f-agent-tool-error-bash-tool-error"></a>**\[ERROR command-failed\]** bash failed: Command exited with code 1  
   tool-contract · lane action · `agent.tool.error` · layer server · severity high  
   1 time · Wed 9 Dec 2026 11:20:12 · CoOperate 0.24.0  
   evidence (first): layer server  
   events: `evt_01M9DX3SHP5CVH99SJN223GE8Y`  
   open: `node journal.mjs around evt_01M9DX3SHP5CVH99SJN223GE8Y 20 fixtures/server fixtures/laptop`
15. <a id="f-agent-tool-error-board-move-not-card-holder"></a>**\[ERROR not-card-holder\]** board\_move failed: not-card-holder: card-17 is held by another agent  
   permission · lane guardianship · `agent.tool.error` · code not-card-holder · layer policy · severity high  
   1 time · Wed 9 Dec 2026 13:40:04 · CoOperate 0.24.0  
   evidence (first): layer policy · card: only the agent holding the card may move it  
   events: `evt_01M9E540WXFXD712VE27B8KMHX`  
   open: `node journal.mjs around evt_01M9E540WXFXD712VE27B8KMHX 20 fixtures/server fixtures/laptop`
16. <a id="f-cli-error-cate-worker-start-name-taken"></a>**\[ERROR name-taken\]** cooperate CLI cate.worker.start failed: name-taken.  
   permission · lane process · `cli.error` · code name-taken · layer policy · severity high  
   1 time · Wed 9 Dec 2026 13:40:24 · CoOperate 0.24.0  
   evidence (first): layer policy · name: worker names are unique in a workspace  
   events: `evt_01M9E54M807VF09FS4SJH1CR7E`  
   open: `node journal.mjs around evt_01M9E54M807VF09FS4SJH1CR7E 20 fixtures/server fixtures/laptop`
17. <a id="f-flag-evt-01m9e5tn1g0tfm9pv57a8erst0"></a>**\[FLAG\]** Flag: "The worker said it sorted the backlog but card-30 is still in Autumn"  
   user-report · lane transparency · `user.flag` · severity high  
   1 time · Wed 9 Dec 2026 13:52:30 · CoOperate 0.24.0  
   events: `evt_01M9E5TN1G0TFM9PV57A8ERST0`  
   open: `node journal.mjs around evt_01M9E5TN1G0TFM9PV57A8ERST0 20 fixtures/server fixtures/laptop`
18. <a id="f-panel-load-fail-artifact-load-timeout"></a>**\[ERROR load-timeout\]** Artifact panel failed to load.  
   tool-contract · lane action · `panel.load.fail` · code load-timeout · severity high  
   1 time · Wed 9 Dec 2026 15:11:02 · CoOperate 0.24.0  
   events: `evt_01M9EAAEPMS75CE9BT2G8S7T5M`  
   open: `node journal.mjs around evt_01M9EAAEPMS75CE9BT2G8S7T5M 20 fixtures/server fixtures/laptop`
19. <a id="f-panel-render-error-artifact"></a>**\[ERROR artifact\]** Artifact render error.  
   tool-contract · lane action · `panel.render.error` · severity high  
   1 time · Wed 9 Dec 2026 15:11:06 · CoOperate 0.24.0  
   events: `evt_01M9EAAJKMBXSFZZJG8H68HNGM`  
   open: `node journal.mjs around evt_01M9EAAJKMBXSFZZJG8H68HNGM 20 fixtures/server fixtures/laptop`
20. <a id="f-ext-error-harvest-tracker"></a>**\[ERROR harvest-tracker\]** Extension reported an error.  
   tool-contract · lane action · `ext.error` · severity high  
   1 time · Wed 9 Dec 2026 15:31:18 · CoOperate 0.24.0  
   events: `evt_01M9EBFJXBTTJKZVMEKNYZZ516`  
   open: `node journal.mjs around evt_01M9EBFJXBTTJKZVMEKNYZZ516 20 fixtures/server fixtures/laptop`
21. <a id="f-app-unhandled-any"></a>**\[ERROR unhandled\]** Unhandled rejection in a renderer.  
   internal · lane none · `app.unhandled` · severity high  
   1 time · Wed 9 Dec 2026 23:48:34 · CoOperate 0.24.0  
   events: `evt_01M9F7Y2TG9Z28TN2HSF80NB3C`  
   open: `node journal.mjs around evt_01M9F7Y2TG9Z28TN2HSF80NB3C 20 fixtures/server fixtures/laptop`
22. <a id="f-user-abort-any"></a>**\[WARN abort\]** The person stopped the agent.  
   user-correction · lane verification · `user.abort` · severity medium  
   1 time · Wed 9 Dec 2026 09:03:40 · CoOperate 0.24.0  
   events: `evt_01M9DN9SA4S0Y8R50917G236KZ`  
   open: `node journal.mjs around evt_01M9DN9SA4S0Y8R50917G236KZ 20 fixtures/server fixtures/laptop`
23. <a id="f-pattern-not-enough-to-diagnose-agent-tool-error"></a>**\[PATTERN not-enough-to-diagnose\]** \`agent.tool.error\` failures without enough recorded to diagnose them (first: layer server without its evidence (upstream.serverText or process.exitCode or process.signal or timing.timedOutSide))  
   diagnosis-gap · lane action · `agent.tool.error` · layer server · severity medium  
   1 time · Wed 9 Dec 2026 11:20:12 · CoOperate 0.24.0  
   why: a failure whose error record names no layer, or lacks the evidence that layer needs (§5.17)  
   events: `evt_01M9DX3SHP5CVH99SJN223GE8Y`  
   open: `node journal.mjs around evt_01M9DX3SHP5CVH99SJN223GE8Y 20 fixtures/server fixtures/laptop`
24. <a id="f-browser-bot-check-weather-example"></a>**\[WARN weather.example\]** The page showed a bot check.  
   environment · lane action · `browser.bot_check` · severity medium  
   1 time · Wed 9 Dec 2026 15:05:04 · CoOperate 0.24.0  
   events: `evt_01M9E9ZHCGEVYX5DJW82C2Y7A2`  
   open: `node journal.mjs around evt_01M9E9ZHCGEVYX5DJW82C2Y7A2 20 fixtures/server fixtures/laptop`
25. <a id="f-browser-load-fail-maps-example-err-name-not-resolved"></a>**\[WARN err-name-not-resolved\]** A page failed to load.  
   environment · lane action · `browser.load.fail` · code err-name-not-resolved · severity medium  
   1 time · Wed 9 Dec 2026 15:05:05 · CoOperate 0.24.0  
   events: `evt_01M9E9ZJ8M1ZEX8WNM68DMM1X0`  
   open: `node journal.mjs around evt_01M9E9ZJ8M1ZEX8WNM68DMM1X0 20 fixtures/server fixtures/laptop`
26. <a id="f-browser-timeout-maps-example"></a>**\[WARN maps.example\]** A page timed out.  
   performance · lane action · `browser.timeout` · severity medium  
   1 time · Wed 9 Dec 2026 15:05:35 · CoOperate 0.24.0  
   events: `evt_01M9EA0FJ4RYFY18NH96HXVMQZ`  
   open: `node journal.mjs around evt_01M9EA0FJ4RYFY18NH96HXVMQZ 20 fixtures/server fixtures/laptop`
27. <a id="f-panel-load-slow-artifact"></a>**\[WARN artifact\]** Artifact panel loaded slowly.  
   performance · lane action · `panel.load.slow` · severity medium  
   1 time · Wed 9 Dec 2026 15:11:52 · CoOperate 0.24.0  
   events: `evt_01M9EABZM8GABG4XQA57PRVB39`  
   open: `node journal.mjs around evt_01M9EABZM8GABG4XQA57PRVB39 20 fixtures/server fixtures/laptop`
28. <a id="f-panel-console-error-extension"></a>**\[WARN extension\]** Extension panel console error.  
   tool-contract · lane action · `panel.console.error` · severity medium  
   1 time · Wed 9 Dec 2026 15:31:17 · CoOperate 0.24.0  
   events: `evt_01M9EBFHY3GS905JAT5VPQKF2J`  
   open: `node journal.mjs around evt_01M9EBFHY3GS905JAT5VPQKF2J 20 fixtures/server fixtures/laptop`
29. <a id="f-pattern-not-enough-to-diagnose-ext-error"></a>**\[PATTERN not-enough-to-diagnose\]** \`ext.error\` failures without enough recorded to diagnose them (first: no error record (no layer))  
   diagnosis-gap · lane action · `ext.error` · severity medium  
   1 time · Wed 9 Dec 2026 15:31:18 · CoOperate 0.24.0  
   why: a failure whose error record names no layer, or lacks the evidence that layer needs (§5.17)  
   events: `evt_01M9EBFJXBTTJKZVMEKNYZZ516`  
   open: `node journal.mjs around evt_01M9EBFJXBTTJKZVMEKNYZZ516 20 fixtures/server fixtures/laptop`
30. <a id="f-pattern-correction-after-tool-steer"></a>**\[PATTERN correction-after-tool\]** The person steered right after \`read\`  
   user-correction · lane verification · severity low  
   1 time · Wed 9 Dec 2026 09:01:16 · CoOperate 0.24.0  
   why: the person steered, stopped or edited during a tool step or within 15 s after one  
   events: `evt_01M9DN58ZGCFFFTBNVBB7W80B1`, `evt_01M9DN5D10QR5BTXJDT7FWV9Y9`  
   open: `node journal.mjs around evt_01M9DN5D10QR5BTXJDT7FWV9Y9 20 fixtures/server fixtures/laptop`
31. <a id="f-pattern-correction-after-tool-abort"></a>**\[PATTERN correction-after-tool\]** The person stopped the agent during \`bash\`  
   user-correction · lane verification · severity low  
   1 time · Wed 9 Dec 2026 09:03:40 · CoOperate 0.24.0  
   why: the person steered, stopped or edited during a tool step or within 15 s after one  
   events: `evt_01M9DN9Y383T8ESDE6T5GK8RCK`, `evt_01M9DN9SA4S0Y8R50917G236KZ`  
   open: `node journal.mjs around evt_01M9DN9SA4S0Y8R50917G236KZ 20 fixtures/server fixtures/laptop`
32. <a id="f-pattern-reread-after-compaction-read"></a>**\[PATTERN reread-after-compaction\]** \`read\` of notes/survey-west.md again after a compaction (it was read before)  
   context · lane conduit · severity low  
   1 time · Wed 9 Dec 2026 09:04:19 · CoOperate 0.24.0  
   why: a file read again within 20 tool calls after a compaction, when it was read before it  
   events: `evt_01M9DNAZN2943TKX5VTJ2G09JQ`, `evt_01M9DNAZP0TD818H7NK3B5KGEK`  
   open: `node journal.mjs around evt_01M9DNAZP0TD818H7NK3B5KGEK 20 fixtures/server fixtures/laptop`
33. <a id="f-pattern-panel-reopened-artifact"></a>**\[PATTERN panel-reopened\]** An Artifact panel opened again 12.0 s after one closed  
   user-correction · lane action · severity low  
   1 time · Wed 9 Dec 2026 15:12:21 · CoOperate 0.24.0  
   why: a panel of the same type opened in the same workspace within 60 s of one closing  
   events: `evt_01M9EACG7G4F8XF5FXK2VZAXE6`, `evt_01M9EACVYGF041EM0N61JFQBQ8`  
   open: `node journal.mjs around evt_01M9EACVYGF041EM0N61JFQBQ8 20 fixtures/server fixtures/laptop`
34. <a id="f-pattern-long-turn"></a>**\[PATTERN long-turn\]** Turn 1 took 5 min 6 s (10 tool calls)  
   performance · lane process · severity low  
   1 time · Wed 9 Dec 2026 23:08:36 · CoOperate 0.24.0  
   why: a turn that took 5 minutes or more  
   events: `evt_01M9F5MX1742HR49Q535S0AKWV`  
   open: `node journal.mjs around evt_01M9F5MX1742HR49Q535S0AKWV 20 fixtures/server fixtures/laptop`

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
