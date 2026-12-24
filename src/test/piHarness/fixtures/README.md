# Pi compatibility fixtures

Generated on 2026-09-11 with Node 22.22.0. Tokens and endpoints are synthetic;
none of these fixtures can authenticate to a real provider.

| Files | Actual writer |
|---|---|
| `session-0.80.6.jsonl`, `auth-0.80.6.json` | Stock Pi 0.80.6 `SessionManager` / `AuthStorage` |
| `session-0.80.7.jsonl`, `auth-0.80.7.json` | Stock Pi 0.80.7 `SessionManager` / `AuthStorage` |
| `session-0.85.1.jsonl` | Stock Pi 0.85.1 `SessionManager` |
| `models-0.80.6.json` | Cate's `saveCustomOpenAIProvider` at base commit `9c2d1d17`, while pinned to Pi 0.80.6 |

Each session contains its writer's version-3 header, a `faux/faux-1` model
change, `high` thinking, `session_info.name`, two user/assistant pairs, and a
compaction retaining the second pair. Its resumed context has three messages:
the compaction summary and that pair. UUIDs and timestamps are produced by Pi,
not hand-authored. The 0.85.1 session is also opened by the pre-upgrade 0.80.6
harness to prove rollback readability.

Each auth fixture contains the same three OAuth providers Cate supports and
an OpenAI API key. Anthropic and Copilot expire in 2100; Codex is already
expired (`expires: 1`). Refresh tests use mocked provider methods, never these
tokens against a network. Tests can change `expires` on an in-memory copy to
exercise either branch for every provider. Reading a fixture must not rewrite it.

The models fixture defines `custom-openai/fixture-model` with an unused loopback
endpoint and dummy key. The generator invokes Cate's actual writer with only
the Electron path and logger boundaries stubbed.

To regenerate, install each exact Pi version (including `pi-ai` and
`pi-agent-core`) into a separate temporary prefix, then run from the Cate repo:

```sh
node src/test/piHarness/fixtures/generate.mjs /path/to/pinned-install src/test/piHarness/fixtures
```

The generator uses the package's public ESM export, creates an isolated temporary
home, writes through the stock persistence APIs, copies the output here, and
removes its temporary state. Run the 0.80.6 models generation against the named
Cate base revision when reproducing the historical fixture.
