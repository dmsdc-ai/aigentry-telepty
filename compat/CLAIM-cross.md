# Cross runner claim

- `isolation.mjs` moves `requireContainer`, `startTick`, `listenersOnPort` and `ownsListener` into `platform.mjs`. The existing broker and daemon identity checks keep calling the platform primitives. `openSuite` takes a checked native scratch root. The new `requireAdmittedSuite` replaces both container checks at `fixture` and `usingCliPty`. `prepareCli` uses the platform's vacant-port probe at its existing offline call site. `captureBridgeCommand` uses the platform's process-command observation.
- `run.mjs` adds the early platform check and native scratch setup, passes that scratch root to `openSuite`, and uses the platform's runtime cell. Linux keeps its existing result enumeration. Native runs select only cases required in the current cell.
- `.github/workflows/compat.yml` adds the `cross` job. The coordinator approved replacing only the baseline fetch body with a call to the shared `compat/fetch-consumers.sh`.
