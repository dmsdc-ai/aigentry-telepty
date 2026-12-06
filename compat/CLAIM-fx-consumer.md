# fx-consumer shared-file claim

- `compat/isolation.mjs` changes only `captureBridgeCommand`. It adds one closed argv admission and a local `snapshot` function, and retains calls to `startCli`, `until`, `request`, and `stop` inside the existing helper. The review adds the restart diagnostic wait and public listing request inside that helper before the second snapshot. The existing process argv read stays unchanged.
- `compat/cases.mjs` changes only `CT-I2-8`, reusing its two `allow` launch sites through `captureBridgeCommand`. `CT-I2-24` keeps its existing call unchanged.
- `compat/cases-b.mjs` changes only `CT-I2-21`, `CT-I2-27`, and `CT-I2-28`. `compat/cases-w2c.mjs` changes only `CT-W2C-001`.
