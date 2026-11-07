# Lossless Context for DeepSeek Harness

[简体中文](README.zh-CN.md) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Security](SECURITY.md)

**Hierarchical context compaction with source retrieval** for DSH. Native session logs remain available and summaries are traceable; “lossless” does not mean an LLM summary can never omit details.

## Features

- Build layered summaries and source references through the native DSH compaction transaction. Failed, cancelled or incomplete summaries are never committed.
- Use `lcm_recall` to `search` summaries, `describe` the summary graph or `expand` original source events.
- Adapt compaction to the selected model's context/output budgets. Normal threshold-triggered compaction waits for the end of a turn; emergency compaction handles imminent pressure.
- Precompute reusable summaries while idle, with bounded parallel model calls.
- Edit summary-quality guidance; changing the policy invalidates incompatible cache entries.
- Optionally rotate eligible verified-owner Feishu/Discord DM sessions after a completed Dream memory handoff.

## Install and enable

```sh
dsh plugin --profile desktop add github:Kerberos255/dsh-lossless-context
```

Replace `desktop` with your actual profile, then:

1. Enable the plugin in **Settings → Plugins → Lossless Context**.
2. Select `dsh-lossless-context/agent` as the compaction backend in each intended agent preset. **Installation alone does not switch every preset.**
3. Tune token budgets, summarizer timeout and `summaryConcurrency` (default 3, range 1–3) for your model. Verify with a real compaction run.

## Safety and compatibility

- Original session history remains owned by DSH; the local SQLite index holds derived summaries and references, not a second complete transcript.
- Provider errors, truncated output and cancellations do not silently replace the original context. Real-model speed and summary fidelity need live evaluation.
- A narrowly adapted native helper supports retained-tail budgeting. See [native/SOURCE.md](native/SOURCE.md) for source and license details; **recheck compatibility after DSH upgrades**.
- Automatic rotation requires authorized, idle channel DMs and does not silently rotate group or desktop sessions.

Tests: run `npm test` with matching DSH peer packages resolvable. See [config.example.json](config.example.json), [CHANGELOG.md](CHANGELOG.md) and [LICENSE](LICENSE).
