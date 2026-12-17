# Site Assistant

ADRs: yes — `docs/adr/`

Start with [ADR-0001: browser agent, Embedded tools and diagnostics](docs/adr/0001-browser-agent.md).
Follow [ADR-0002: reuse the agent loop and continue across documents](docs/adr/0002-agent-continuation.md).
Read upstream source before adding orchestration. Cover each agent scenario with a synthetic mini-site and check observable effects.
An accepted decision is a target. Check [the pilot](docs/browser-agent.md) and the
running widget before claiming a feature is available.

- BezBrowser owns the page operations and their schemas. Consume its catalog;
  do not keep a second list of tool names in the widget or gateway.
  Prove discovery with a new Embedded operation from `tools/list` through
  `tools/call` and its observable effect, without a widget-side handler.
  Keep the stateless MCP transport and Tasks implementation upstream.
- Keep site vocabulary and intent guesses out of the agent runtime. Bind an
  approved operation to its exact targets, then observe again for a new turn.
- When a task fails, trace what was offered, sent, requested, executed and
  independently verified before changing behavior. A model reply is not a receipt.
- Use synthetic fixtures, including an unannotated page, and follow
  [the contribution checks](CONTRIBUTING.md) and [live checks](docs/setup.md).
- Run the checks locally and report their results as soon as they are available.
  Track required GitHub CI separately in parallel and fix any failures.

For new decisions, add a numbered record in `docs/adr/` and link it in the [index](docs/adr/AGENTS.md).
Include status, date, `**Touches:**` with paths relative to this repository,
alternatives, trade-offs and an observable check. Link external owners. Preserve
superseded decisions with a link to their replacement.
