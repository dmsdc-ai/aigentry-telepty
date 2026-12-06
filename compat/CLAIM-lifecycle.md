# Lifecycle worker claim

- `run.mjs` adds the lifecycle imports, manifest load, implementation registration, class selection, suite initialization, parser selection and awaited suite close. The existing evidence writer serves both classes.
- `.github/workflows/compat.yml` adds the Linux lifecycle job after baseline.
- `isolation.mjs` is unchanged.
