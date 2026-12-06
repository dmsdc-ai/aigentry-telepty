# fx-launch claim

- In `fixture`, change the entry point and daemon launch block to derive and validate the child bind and port environment, allocate a private port when required, and observe named negative boots.
- Add `observeNegativeBoot`, calling the existing `fixture` with a module-private scenario key. Port reservation and listener-vacancy helpers stay scoped inside `fixture`.
- In `fixture`, `checkListener` checks the single IPv4 listener on the alternate host spelling path. `verify` checks the configured host advertised by meta while requests still use numeric loopback.
- Existing call site touched in isolation is the daemon's `launch` invocation, plus its startup checks and the offline reservation block. Existing external `fixture` callers keep their default behavior.
- Add separate `useResponder` and extract `fixtureEnvironment` for both fixture kinds. The responder uses the existing process, socket and listener helpers. It does not change `prepareCli`, its callers or any existing command admission.
- Add `installCmuxStandIn` and its data-only fixture option. The daemon launch call gets the checked PATH overlay. In `startCli`, after existing CLI admission, bridge children get the two constructed cmux selectors. The fixture handle exposes read-only invocation and evidence helpers.
