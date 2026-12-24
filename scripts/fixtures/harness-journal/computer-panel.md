# Journal · Wed 9 Dec 2026, 15:11 – 15:12

Journals: Studio Mac (server) · Travel Laptop  
Filter: computer Travel Laptop · panel fad8a006  
9 events · 3 errors · 0 flags · times are local (UTC−6)

> Studio Mac (server)'s times are moved back 4.2 s, the median clock offset measured by the 3 joins in these journals.

## Needs review

4 findings with events here, most important first (severity × how often). Each is marked on its events below, for example `[CRASH renderer]`, linked back here.

1. <a id="f-app-crash-renderer-crashed"></a>**\[CRASH renderer\]** Renderer gone: crashed (exit 11).  
   crash · lane none · `app.crash` · severity critical  
   1 time · Wed 9 Dec 2026 15:11:46 · CoOperate 0.24.0  
   events: [evt_01M9EABSNMVJGSPRBETTATMXEZ](#evt_01M9EABSNMVJGSPRBETTATMXEZ)  
   open: `node journal.mjs around evt_01M9EABSNMVJGSPRBETTATMXEZ 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
2. <a id="f-panel-load-fail-artifact-load-timeout"></a>**\[ERROR load-timeout\]** Artifact panel failed to load.  
   tool-contract · lane action · `panel.load.fail` · code load-timeout · severity high  
   1 time · Wed 9 Dec 2026 15:11:02 · CoOperate 0.24.0  
   events: [evt_01M9EAAEPMS75CE9BT2G8S7T5M](#evt_01M9EAAEPMS75CE9BT2G8S7T5M)  
   open: `node journal.mjs around evt_01M9EAAEPMS75CE9BT2G8S7T5M 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
3. <a id="f-panel-render-error-artifact"></a>**\[ERROR artifact\]** Artifact render error.  
   tool-contract · lane action · `panel.render.error` · severity high  
   1 time · Wed 9 Dec 2026 15:11:06 · CoOperate 0.24.0  
   events: [evt_01M9EAAJKMBXSFZZJG8H68HNGM](#evt_01M9EAAJKMBXSFZZJG8H68HNGM)  
   open: `node journal.mjs around evt_01M9EAAJKMBXSFZZJG8H68HNGM 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
4. <a id="f-panel-load-slow-artifact"></a>**\[WARN artifact\]** Artifact panel loaded slowly.  
   performance · lane action · `panel.load.slow` · severity medium  
   1 time · Wed 9 Dec 2026 15:11:52 · CoOperate 0.24.0  
   events: [evt_01M9EABZM8GABG4XQA57PRVB39](#evt_01M9EABZM8GABG4XQA57PRVB39)  
   open: `node journal.mjs around evt_01M9EABZM8GABG4XQA57PRVB39 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`

## Run B8VCHN8Y · Travel Laptop · CoOperate 0.24.0 (1a2b3c4) · started 08:55

### Panel Artifact “Harvest chart” · fad8a006

- 15:11:00 panel open “Harvest chart”
- 15:11:02 [\[ERROR load-timeout\]](#f-panel-load-fail-artifact-load-timeout) **load failed `load-timeout`** · first load <a id="evt_01M9EAAEPMS75CE9BT2G8S7T5M"></a>
- 15:11:06 [\[ERROR artifact\]](#f-panel-render-error-artifact) **render error**: TypeError: cannot read properties of undefined (reading 'rows') <a id="evt_01M9EAAJKMBXSFZZJG8H68HNGM"></a>
- 15:11:46 [\[CRASH renderer\]](#f-app-crash-renderer-crashed) **crash** renderer gone · reason crashed · exit 11 <a id="evt_01M9EABSNMVJGSPRBETTATMXEZ"></a>
- 15:11:47 panel reloaded · 0.9 s
- 15:11:52 [\[WARN artifact\]](#f-panel-load-slow-artifact) slow load · 6.4 s <a id="evt_01M9EABZM8GABG4XQA57PRVB39"></a>

### Panel Artifact “Harvest chart (v2)” · fad8a006 (continued)

- 15:11:54 panel renamed “Harvest chart” → “Harvest chart (v2)”
- 15:12:03 moved to window-2
- 15:12:09 panel close
