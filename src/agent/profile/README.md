# Agent profile

The bundled profile teaches agents when to ask, how outcomes differ, and how to hand login walls to the human without transporting credentials.

## How the prompt is composed

An ordinary chat's system prompt has three layers:

1. `SYSTEM.md`: the base prompt. Identity, how to work, the surfaces {{brand.name}} offers, which tool fits which job, keeping what you have, and finishing. It holds no per-tool protocol.
2. `## Available roles for spawn_agent`: added by {{brand.name}} from the role files.
3. One `## <Surface>` section per {{brand.name}} extension, appended by the extension itself in `before_agent_start`, and only when at least one of its tools is active: `## Terminals` ({{brand.pinned.addonPrefix}}terminal), `## Maps` ({{brand.pinned.addonPrefix}}map), `## Workspace files` ({{brand.pinned.addonPrefix}}workspace), `## Boards` ({{brand.pinned.addonPrefix}}kanban), `## Asking the user` ({{brand.pinned.addonPrefix}}ask-user), `## Browser` ({{brand.pinned.addonPrefix}}browser), `## Team and panels` ({{brand.pinned.addonPrefix}}team). A voice chat also gets the {{brand.pinned.addonPrefix}}voice section. The protocol text lives beside the tools it describes, in each extension's `index.ts`.

{{brand.name}} starts Pi with `--system-prompt`, and on that path Pi drops every tool's `promptSnippet` and `promptGuidelines`. That is why the guidance is appended as sections rather than set on the tools.

A worker's prompt is its role (`agents/<role>.md`, with any persona) instead of `SYSTEM.md`, followed by the sections for its active tools. A native researcher inherits the parent's tools, narrowed by any explicit role or spawn restrictions; its prompt includes the matching browser, terminal, workspace, asking, and team guidance.

The `## Boards` section names the chat's to-do board each turn (`Your to-do board: <name> (<id>)`). {{brand.name}} records one to-do board per chat on the chat's actor, so it survives resume, and creates it the first time the agent calls `todo_board`. A worker shares its spawner's board as a participant without a join request, and never creates its own. Voice conversations share one voice to-do board per workspace.

After it, {{brand.pinned.addonPrefix}}kanban appends `## Boards and maps` ({{brand.pinned.addonPrefix}}map does when no board tool is active): up to 10 boards and maps, most recently updated first, each with its kind, name, id and description, then "Use `board_list` or `map_list` for others." A chat or voice conversation sees the ones it owns or participates in. A worker sees its own creations first, then its parent's list, and {{brand.name}} makes it a participant on each of its parent's items when the list is built. Whatever a worker creates is shared with its spawner at once, and passes to the spawner when the worker finishes.

Editing `SYSTEM.md` changes only the base layer. To change a surface's rules, edit its extension.

## Editing the profile

Edit the {{brand.name}}-wide profile in `userData/{{brand.pinned.agentDirName}}/profile/` (inside {{brand.name}}'s application user-data folder). `SYSTEM.md` holds the base instructions. The `agents/` folder contains one role per file, as Markdown with `name`, `description` and `tools` frontmatter. The name should match the filename without `.md`; omit `model` to inherit the current model. Defaults are `researcher`, `planner` and `writer`.

{{brand.name}} seeds the bundled defaults at startup, tracking each relative path and its last seeded content hash in `.seed.json`. It applies four rules per file:

1. Missing and never seeded: write the bundled default.
2. Present and byte-equal to the last seeded version: refresh with the bundled version.
3. Present and different from the last seeded version: preserve your edits.
4. Absent but seeded before: leave it absent, preserving your deletion.

If you delete `SYSTEM.md`, new chats use the bundled default prompt without recreating your profile copy. Malformed role YAML is mirrored but omitted from the prompt’s role list, with a warning in the log.

User-added roles are never modified or removed by seeding. Edit, add or delete role files as needed. At every chat start, {{brand.name}} mirrors the profile roles into that workspace's agent directory and composes the current prompt. Existing running chats continue unchanged; a new or resumed process uses the current profile without rebuilding or restarting {{brand.name}}. Bundled roles guide expertise; the assigned task determines whether to write artifacts, run commands, or develop software.

Native workers inherit the parent's active tools at spawn time, including configured MCP tools, browser and terminal tools, `ask_user`, file writes, and `bash`. Omit `spawnTools` for inheritance. An explicit `spawnTools` list restricts inherited tools, and a per-spawn `tools` list narrows them further; `[]` permits only required worker lifecycle tools. Trailing `*` patterns match tool-name prefixes. Existing worker companion tools remain available: outcome/goal/overview tools, conversation reads alongside `read`, shared `todo_board` alongside board tools, and wait/termination/panel cleanup alongside `spawn_agent`. Ownership and delegation gates still apply. The legacy `tools` field is not the native worker permission list. Human-created native workers start with workspace native defaults. Bundled `externalSpawnTools` retain the previous tool sets for external callers; existing external CLI hosts keep their own tool behavior.

Resolved tool snapshots survive worker reopening; later changes to the parent do not alter an existing worker. Missing inherited tools are reported at startup. Board and map handoff owners retain their opposite-entity and shell restrictions. Tool lists control tool availability, not operating-system access through an allowed shell.

Delegation remains separate: a parent can supply `grants: [spawn]`, or a native worker can call `ask_user` with `reason: authorize`, `capability: spawn`, and a narrative. Only the explicit allow choice grants permission to that worker; free text, decline, cancellation, and timeout do not. Opening an ordinary native terminal does not grant delegation. Existing workspace trust, ownership, and command settings still apply.

Upgrading {{brand.name}} refreshes untouched default roles with these permissions at startup. Edited roles keep their existing permissions and instructions. To use an edited role for map handoffs, explicitly add at least `map_read` and `map_changes` to its `spawnTools` (and `map_search` for discovery); grant `map_apply` only if it should change nodes. Board handoffs require `board_read` and `board_changes`. An incompatible role reports its missing tools before a new owner is created, leaving the changes available for retry. Start a new agent process to pick up changed permissions; an already running agent keeps its current tools.

UI arrives in Phase 5. For now, edit these files directly.

Ordinary Pi chats can create, discover, and request participation in maps with
`map_create`, `map_list`, and `map_join`, matching `board_create`, `board_list`,
and `board_join`. Private discovery exposes metadata only. Join requests wait
for a human decision before participation; the host notifies the requesting
agent when resolved. `map_relocate` moves a map the agent owns to a new workspace
path, including promoting a scratch map into the project tree. Native workers inherit these map lifecycle tools when active in the parent, subject to explicit tool restrictions. `map_apply`
changes nodes in an existing map and cannot create a map. The canonical CLI
skill is `resources/skills/{{brand.pinned.skillPrefix}}cli/SKILL.md`; workspace opening refreshes unedited seeded
copies through the existing hash-based installer. Restart an agent process to
load newly installed extensions and instructions.
