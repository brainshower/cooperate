---
name: {{brand.pinned.skillPrefix}}map
description: Author readable knowledge maps with {{brand.name}}'s four map tools.
---

# Writing a knowledge map

1. Keep each node body to one short paragraph. Put elaboration in children and evidence or discussion in comments. This is authoring guidance, not a storage limit.
2. Titles are claims, not labels. Make the outline communicate your argument before a reader opens a body.
3. Shape before content. Sketch the hierarchy first, then fill the nodes.
4. Write per node, never wholesale. Use stable node ids and map_apply to add or revise a focused batch; preserve the human's structure. Use ifVersion when editing or moving a node you read earlier.
5. Check archived nodes before proposing into a populated branch. Use map_search with archived:true, and read the relevant branch to avoid recreating existing work.

Use map_read to inspect a branch, map_search for a narrow title lookup, and map_apply for atomic changes. Reads carry node ids and related ids, titles and paths. map_changes is registered but returns not-implemented until Phase 5B.3. A private map remains private; request participation with {{brand.pinned.cliCommand}} map join before writing to another actor's map.

## Moving and ordering nodes

Use a `move` operation in `map_apply` with either `id` or an ordered `ids` list.
`parent` is optional: omit it to reorder nodes under their current parent.
Nodes from different parents require an explicit destination; `parent: null`
means the map root. A node carries its descendants when moved. Do not select
both an ancestor and its descendant.

`position` accepts `"top"`, `"bottom"`, or a 1-based number among visible siblings.
The selected nodes are removed before calculating the insertion position, then
inserted together in request order. Omitted position appends; provide a parent
or placement instruction. Group moves commit together or leave all nodes unchanged.

```json
{"ops":[{"op":"move","ids":["nod_123abc","nod_456def"],"position":2}]}
```

For a single node, `ifVersion` checks the version read earlier. For a group,
use `ifVersions`, keyed by selected node IDs. Single-node moves also retain
`after`: a sibling reference inserts after it, and null inserts first. Use
only one of `after` and `position`; groups use `position`.
