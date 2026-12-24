# Reference fixtures

- `connector-reference/` is the connector kit, extension examples, sample data and dependency lock used by the engine, action and historical mutation tests. It comes from the Phase 22 connector proof of concept.
- `spreadsheet-format.numbers` is the fixture the format test presents with an XLSX extension to check refusal.
- `journal-reference/` holds the pinned Phase 24 journal reader and schema reference. The golden hashes preserve the original comparison without copying the original output tree.
- `configuration-ownership.md` holds the published portions of the ownership tables checked by the settings tests.
