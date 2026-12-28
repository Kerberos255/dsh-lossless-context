# Lossless Context for DeepSeek Harness

[简体中文](README.md) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Security](SECURITY.md)

**Hierarchical context compaction with source retrieval** for DSH. Native session logs remain available and summaries are traceable; “lossless” does not mean an LLM summary can never omit details.

Current compatibility baseline: DSH `0.4.0-rc.1` (Node.js 24+).

## Features

- Build layered summaries and source references through the native DSH compaction transaction. Failed, cancelled or incomplete summaries are never committed.
- Use `lcm_recall` to `search` summaries, `describe` the summary graph or `expand` original source events.
- Adapt compaction to the selected model's context/output budgets. Normal threshold-triggered compaction waits for the end of a turn; emergency compaction handles imminent pressure.
- Precompute reusable summaries while idle, with bounded parallel model calls.
- Edit summary-quality guidance; changing the policy invalidates incompatible cache entries.
- Optionally rotate eligible verified-owner Feishu/Discord DM sessions and verified group/thread sessions after a completed Dream memory handoff. The successor inherits the previous session title and receives a bounded, non-waking background handoff; the previous DM session is archived after the switch when no active work blocks it.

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
- Since 0.1.43 the compaction backend extends DSH 0.4's official `@deepseek-ai/dsh-compaction-basic` instead of vendoring or patching it; LCM overrides `summarize()` and enables `retainTail: true`.
- Automatic rotation requires authorized, idle verified channel sessions and never rotates desktop or unverified sessions. A completed Dream run that wrote `DREAMS.md` verifies its hash; a zero-change run with no new artifact is accepted as a no-op, and pending/rejected candidates no longer block rotation.

Tests: run `npm test` with matching DSH peer packages resolvable. See [config.example.json](config.example.json), [CHANGELOG.md](CHANGELOG.md) and [LICENSE](LICENSE).
