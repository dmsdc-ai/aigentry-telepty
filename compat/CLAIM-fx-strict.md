# fx-strict claim

- In `fixture`, extend the existing strict mode with an explicit opt-in for CLI probes and add the fixture-owned handoff wrapper entry.
- In `prepareCli`, gate strict launches on the opt-in, keep verification and target checks, and pass strict context to the existing `admitStrictCli` call. In `startCli`, carry the handoff options to that call. Keep broker launch tracking and listener checks.
- Touch the isolation import and fixture handle to wire those additions. The existing non-strict CLI and PTY call sites continue to use their current arguments.
- Add `usingStrict` beside `using` for generated operator credentials, strict daemon verification, and proof construction for the fixture HTTP and WebSocket helpers. No existing caller needs to change.
- Put live probes in `compat/strict-fixture.mjs` and the shared signer in `compat/strict-cli.mjs`. `usingStrict` stays exported from isolation without an import from the case helper.
- In `usingStrict`, `fixture` and its strict `checkHome` block, thread and validate the opt-in delivery timeout for the pending-settlement case.
