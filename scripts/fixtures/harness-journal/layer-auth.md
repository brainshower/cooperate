# Journal · Thu 10 Dec 2026, 11:20 – 11:50

Journals: Studio Mac (server) · Travel Laptop  
Filter: layer auth  
2 events · 2 errors · 0 flags · times are local (UTC−6)

> Studio Mac (server)'s times are moved back 4.2 s, the median clock offset measured by the 3 joins in these journals.

## Needs review

2 findings with events here, most important first (severity × how often). Each is marked on its events below, for example `[ERROR sign-in-expired]`, linked back here.

By layer: auth 2

30. <a id="f-agent-tool-error-calendar-create-event-sign-in-expired"></a>**\[ERROR sign-in-expired\]** calendar\_create\_event failed: Team Calendar needs sign-in: the refresh was refused (invalid\_grant)  
   environment · lane action · `agent.tool.error` · code sign-in-expired · layer auth · severity high  
   1 time · Thu 10 Dec 2026 11:20:16 · CoOperate 0.24.0  
   evidence (first): layer auth · HTTP 401 · provider invalid\_grant · sign-in refresh failed (invalid\_grant) · phase refresh · health ok → needs-sign-in · ref ref\_ff8f8e5ad7  
   events: [evt_01M9GFGM5A1DWK8K58WDF3J0J1](#evt_01M9GFGM5A1DWK8K58WDF3J0J1)  
   open: `node journal.mjs around evt_01M9GFGM5A1DWK8K58WDF3J0J1 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`
37. <a id="f-mcp-fail-teamcal-sign-in-expired"></a>**\[ERROR sign-in-expired\]** MCP sign-in refresh failed for teamcal.  
   environment · lane action · `mcp.fail` · code sign-in-expired · layer auth · severity high  
   1 time · Thu 10 Dec 2026 11:50:00 · CoOperate 0.24.0  
   evidence (first): layer auth · HTTP 400 · provider invalid\_grant · sign-in refresh failed (invalid\_grant) · phase refresh · health connecting → needs-sign-in · ref ref\_5c0de11a9b  
   events: [evt_01M9GH72A0XG0RMGE1G599ZDY3](#evt_01M9GH72A0XG0RMGE1G599ZDY3)  
   open: `node journal.mjs around evt_01M9GH72A0XG0RMGE1G599ZDY3 20 fixtures/server fixtures/laptop --root /Users/garden-poc4=fixtures/hosts/studio-mac --root /Users/robin-poc4=fixtures/hosts/travel-laptop`

## Run 9KZ9ZB0S · Travel Laptop · CoOperate 0.24.0 (1a2b3c4) · started 08:30

### Agent chat “Pickers mail” · Send the harvest schedule to the pickers and add the pick dates to the calendars · session 01a260f8

transcript: [/Users/robin-poc4/Projects/orchard-notes/.cooperate/agent/sessions/--Users-robin-poc4-Projects-orchard-notes--/2026-12-10T17-20-00-000Z\_01a260f8-1200-7445-8f6d-035852d44920.jsonl](fixtures/hosts/travel-laptop/Projects/orchard-notes/.cooperate/agent/sessions/--Users-robin-poc4-Projects-orchard-notes--/2026-12-10T17-20-00-000Z_01a260f8-1200-7445-8f6d-035852d44920.jsonl)

#### Turn 2 · 11:20:16

- 11:20:16 [\[ERROR sign-in-expired\]](#f-agent-tool-error-calendar-create-event-sign-in-expired) **error** `calendar_create_event` tool\_error `sign-in-expired` · layer auth · HTTP 401 · provider invalid\_grant · sign-in refresh failed (invalid\_grant) · phase refresh · health ok → needs-sign-in · ref ref\_ff8f8e5ad7: Team Calendar needs sign-in: the refresh was refused (invalid\_grant) <a id="evt_01M9GFGM5A1DWK8K58WDF3J0J1"></a>
  - **error record**
    ```json
    {
      "layer": "auth",
      "code": "sign-in-expired",
      "reference": "ref_ff8f8e5ad7",
      "diagnostic": {
        "reference": "ref_ff8f8e5ad7",
        "stage": "refresh",
        "kind": "http",
        "httpStatus": 401,
        "providerCode": "invalid_grant"
      },
      "request": {
        "tool": "calendar",
        "action": "create_event",
        "args": {
          "title": "Pick block B",
          "start": "2026-12-15T06:00",
          "end": "2026-12-15T11:00"
        },
        "url": "https://calendar.example/mcp",
        "query": [
          "key"
        ],
        "headers": [
          "authorization",
          "mcp-session-id"
        ]
      },
      "upstream": {
        "httpStatus": 401,
        "message": "Unauthorized"
      },
      "connection": {
        "transport": "http",
        "server": "calendar.example",
        "serverVersion": "2.3.0",
        "signInExpires": "2026-12-10T12:00:00.000Z",
        "refreshTried": true,
        "refreshFailure": "invalid_grant",
        "healthBefore": "ok",
        "healthAfter": "needs-sign-in"
      },
      "timing": {
        "phase": "refresh",
        "elapsedMs": 640
      }
    }
    ```

### App

- 11:50:00 [\[ERROR sign-in-expired\]](#f-mcp-fail-teamcal-sign-in-expired) **MCP failed** `teamcal` while refreshing its sign-in `sign-in-expired` · layer auth · HTTP 400 · provider invalid\_grant · sign-in refresh failed (invalid\_grant) · phase refresh · health connecting → needs-sign-in · ref ref\_5c0de11a9b: Team Calendar needs sign-in: the refresh was refused (invalid\_grant) <a id="evt_01M9GH72A0XG0RMGE1G599ZDY3"></a>
  - **error record**
    ```json
    {
      "layer": "auth",
      "code": "sign-in-expired",
      "reference": "ref_5c0de11a9b",
      "diagnostic": {
        "reference": "ref_5c0de11a9b",
        "stage": "refresh",
        "kind": "http",
        "httpStatus": 400,
        "providerCode": "invalid_grant"
      },
      "request": {
        "url": "https://auth.calendar.example/token",
        "method": "POST"
      },
      "upstream": {
        "httpStatus": 400,
        "message": "invalid_grant"
      },
      "connection": {
        "transport": "http",
        "server": "calendar.example",
        "refreshTried": true,
        "refreshFailure": "invalid_grant",
        "healthBefore": "connecting",
        "healthAfter": "needs-sign-in"
      },
      "timing": {
        "phase": "refresh",
        "elapsedMs": 380
      }
    }
    ```
