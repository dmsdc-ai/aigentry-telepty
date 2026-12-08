# Wave 5 lifecycle

The Linux lifecycle job selects one class-D case per new container. It runs on Node 20 and 26.13.0, records evidence, and compares sorted case, inventory, cell and result rows across two runs. The expectations below come from the tag source. Local verification is limited to syntax, JSON and Git checks.

## Instance and admissions

1. The entry script requires PID 1, a Docker marker and exactly the loopback interface. It uses an offline, scripts-disabled pack of the checked tag. CI mounts only the compatibility sources and tag input read-only, and a separate evidence mount per case and run.
2. Before opening the fixture, the runner independently requires Linux, unprivileged PID 1, the Docker marker, loopback alone, zero effective and bounding capabilities, no-new-privileges, a read-only root, an instance procfs and case ports outside the ephemeral range.
3. Production exclusion reads the process table, the system and user systemd and init descriptor directories, all IPv4 and IPv6 TCP listeners, UDP and Unix socket tables. It requires that PID 1 is the only process and that there are no matching service descriptors or sockets. The runner captures the actual normalized rows and counts, scanned descriptor entries and matches, per-table socket output, mount options and privilege fields before dispatch. It records the tool search paths and the executable locations found, requires `ps`, `nohup` and npm on the fixture PATH, and requires systemctl, sudo, brew, pkg and lsof to be absent. CI compares the scrubbed readings for both repetitions.
4. The existing suite guard verifies the private tmpfs with no submounts, verifies the packed subject SHA-256, resolves the extracted absolute binaries, and checks package version. Class H continues to disallow port 3848. Class D reserves 3848, 3849 and 3850 inside its own network namespace.
5. Every launch checks the pinned registry socket is owned by PID 1 and each other listener is IPv4 loopback and owned by a pinned fixture PID with its original start time. It rechecks service descriptors, canonical fixture home and the exact environment overrides. The installed-bin check resolves each link to its named package target inside the private prefix. The hook, installer and stand-in script paths and input parents are fixed and checked. A constructed hook claim may name only the already-pinned fixture PID, zero or no PID.
6. Before daemon HTTP requests the harness checks the selected listener inode against the instance PID's descriptors and start tick. Requests use exact fixture routes, methods and the fixture's own credential, on numeric IPv4 loopback with redirects refused. The initial identity and each refresh agree with the state file, port, PID, version, host and meta instance ID. The claim and PID start time are checked again after the response. The harness does not read a command line for identity.
7. Peer forwarding uses a fixed peer name, session and one-hop grant through the recorded peer fixture. Both peer listeners are verified at their distinct loopback authorities and the stored tokens are compared with the original per-peer tokens before use. The two peers share the required numeric loopback host and have different ports and machine labels.
8. The constructed daemon checks namespace, parent PID, home paths, port and request token. Its stop handler accepts only its own PID and instance ID. The harness signals only its own live child handles. If an inherited pipe stays open after a command or cleanup deadline, the runner destroys the pipes, releases its child reference and fails the case or the run. The tag's lifecycle commands act on daemons created by the case. On failure, disposable PID namespace teardown also removes any detached remnants.

The image builder fetches only npmjs tarballs named in the pristine lock for production dependencies. Each download is pinned by name, version, URL and SHA-512 integrity. The registry checks the same bytes and the packaged manifest identity at runtime. It serves only those package documents and tarballs plus the verified tag archive, with its derived integrity. npm uses the case-local prefix, user/global config paths and cache, the numeric loopback registry, and the Node image's local build headers. The runtime container has no outward network. The negative update control uses the fixed command `/bin/false`. CI resolves the base tag to an immutable digest before building, records that digest, and uses the same built image for both repetitions. The base tag can resolve to a new digest on a later job. The installed Debian versions of procps and python3 are recorded in the exclusion evidence.

Each Node matrix keeps its three existing shards of at most seven cases and
adds dedicated shard 3 for CT-W5A-010-D. Each case and repetition has a separate
container and evidence directory. Two repetitions give at most 14 containers
per existing shard and two in shard 3. Each has 300 seconds plus a 10-second
kill grace and up to 20 seconds for named cleanup. The largest container
budget is 14 × 330 seconds, or 77 minutes. The image pull and build have
another 20 minutes and 20 seconds of bounded time combined. This leaves
12 minutes and 40 seconds of the 110-minute job budget for checkout,
comparison and upload.

## Cases

All rows below are class D. The complete case-to-row bindings and expectations are in [required-ins.json](required-ins.json).

| Case | Expected tag observation |
| --- | --- |
| CT-INS-01 | Four exact scope skips, two missing-record reports, and the equal-version report with npm_command unset. The daemon keeps its identity. |
| CT-INS-02 | Malformed recorded version produces exact advice with the downgrade flag both unset and set. The hook leaves the record and daemon alone. |
| CT-INS-03 | Real global install prints downgrade opt-in advice and leaves the newer endpoint alone. |
| CT-INS-04 | With explicit downgrade opt-in, the hook reaches preflight refusal or confirms replacement on the recorded port. |
| CT-INS-05 | Equal version prints skip and service hint, with the original daemon still answering. Same-version global npm reinstall also prints the skip and leaves the exact recorded claim. |
| CT-INS-06a | Invalid trust input refuses stop and replacement. |
| CT-INS-06c | A dropped stop answer produces the exact recovery advice. No replacement is observed and the resulting claim and endpoint are captured. |
| CT-INS-06d | On the non-default recorded port, the older endpoint exits and the hook confirms a new tag daemon. |
| CT-INS-07b / 07d | The JavaScript and shell installers install by name. Reinstall stops both prior daemons and leaves one new detached daemon and no service descriptor. |
| CT-INS-08 | Absent and capability-missing endpoints produce the exact create-only error. The other version arms reach the constructed duplicate refusal with unchanged daemon identity. |
| CT-INS-09 | Older and missing-capability endpoints are replaced. Equal, newer, incomparable and client-restart-off endpoints keep their identity. |
| CT-INS-10 | Before and after the same-version hook and no-service installer reinstalls, the same readers check machine identity and token, both peer entries and tokens, live forwarding, the same wrapped bridge, the leased mailbox and two messages, three original audit records, a tracked observation and the licence bytes. The installer sweep also stops the two fixture peers, which are restarted from their existing homes before the final readback. The two cross-version upgrade arms remain candidate-only. |
| CT-INS-11 | Global tarball install runs the hook, resolves four shims and reports its version. The installed MCP shim initializes and lists the four tools. Full tool-behaviour replay through the installed shim remains a fixture gap. |
| CT-LC-1 / 2 / 3 | CLI start, restart and stop and the restart audit record. HTTP stop returns exact 202 JSON and clears the state. Machine-wide cleanup reports and stops both daemons. |
| CT-LC-4 / 5 | Uninstall dry-run, retained bytes and purge. Linux update plan is read-only, a failing update command leaves identity intact, and the offline-registry update replaces the daemon. |
| CT-LC-6 / 7 | Native Linux no-manager status and dry runs, system-scope refusal, and the packed preuninstall hook's standalone stop. |
| CT-W5A-010-D | The owned wrapper and PTY child survive the tag's authenticated stop. With the old session store absent, the replacement daemon registers the same child under a new epoch. The wrapper publishes the new bearer at sequence 2 in its original directory. |

The replacement arm keeps the class-H CT-W5A-010 result key and assertions.
It admits only the installed tag's fixed wrapper invocation with refresh
enabled and client restart disabled. The fixture stops its already verified
daemon, checks that the stopped fixture's store contains only its session,
and removes that canonical store before starting the replacement on the same
loopback port. The loss is constructed. Re-registration, the owner claim and
credential publication come from the tag. Wire evidence includes both daemon
identities, the accepted stop, original and replacement session views,
publication sequence and generation, and wrapper cleanup. Tag source:
daemon.js:1647–1671,1785–1792,2665–2680, cli.js:3441–3488,3559–3580,
src/routes/session-records.js:329,424–446, and src/session-credential-channel.js:101–132,145–175.

The older and newer version arms use a constructed state and endpoint, with synthetic 0.11.3 and 0.11.5 version fields. The hook and client decisions use comparison, capabilities, recorded identity and the stop protocol. None of these arms requires a real older build. CT-INS-02 uses a real tag daemon and replaces only the recorded version field for the incomparable-version arm. The tag's update failure message accompanies exit 0 when the fixed install command fails (cli.js:2557–2591), so CT-LC-5 pins both.

## Tag source review

The exact printed expectations were traced to the following tag lines. Runtime observations are derived by reading, first confirmed by CI.

| Cases | Tag source and expected output |
| --- | --- |
| CT-INS-01 through 06 and CT-INS-11 | `scripts/postinstall.js:47–63,110–119,168–197,199–260` owns the scope, missing-record, service, version, refusal, replacement and recovery lines. `src/principal/supervision-config.js:73–98` maps an unreadable trust file to `PRINCIPAL_TRUST_UNAVAILABLE`. `src/bin-ownership.js:67–78,198–199` suppresses the migration notice with no legacy manifest. |
| CT-INS-07b / 07d and CT-INS-10 installer | `install.js:41–48,325–382` prints the sweep count and no-systemd messages. `install.sh:35–47,114–118` supplies the no-manager shell messages and the missing-sudo invocation. Bash supplies the sudo diagnostic. |
| CT-INS-08 / 09 | `cli.js:2422–2437,3068–3074,3130–3138` prints the create-only and duplicate refusal lines. `cli.js:1599–1606,1728–1736,1791–1799` emits the restart-off diagnostic and both restart banners. Ordinary `allow` awaits daemon readiness with `wrapped-sessions` and continues to registration when restart is off. `cli.js:1466–1480` and `src/version-handshake.js:80–95` give the missing-capability and incomparable-version decisions. |
| CT-INS-10 readback | `daemon.js:1647–1672,1763–1782,1808–1818,2018–2040,2665–2678` covers restore, identity, peer and tracked reads, and shutdown. `cross-machine.js:436–459` defines known peers and `has_token`. `src/session-store/persistence.js:16–42,207–249` serializes and restores the lease and credentials. `cli.js:2929–2938,3659–3709,3755–3766` supplies audit JSON and bridge reconnect. |
| CT-INS-11 | `package.json:5–11,39–42` lists the bins and scripts. `cli.js:2491–2493` prints the version. `mcp-server/index.mjs:125–253` registers the tools and connects stdio. The installed MCP process's EOF behaviour depends on the locked transport. |
| CT-LC-1 / 2 / 3 / 7 | `cli.js:678–700,2260–2298,2339–2350,2772–2782` defines the restart log and start, stop, restart and cleanup messages. `src/daemon-shutdown.js:72–83` supplies the 202 body. `scripts/preuninstall.js:5–28` governs quiet standalone teardown. |
| CT-LC-4 / 5 / 6 | `cli.js:2557–2659,2664–2697,2739–2742` owns update, uninstall and service output. `src/update-plan.js:48–56,78–81` and `src/cli/security-actions.js:134–153` select the Linux update plan and guard. `src/uninstall.js:56–75,138–146,213–227` governs state deletion. `src/service.js:298–305,531–575,600–603,882–894,1032–1037` defines the no-manager status and dry-run exit 5. |

The first CI run must also confirm npm runs the hook for the second archive path, npm installs node-pty with the packaged prebuild or local headers, the new namespace has empty Unix socket rows, and the tag daemon opens only the pinned TCP listener. The additional listener in `daemon.js:2144–2177` requires auto-tailnet binding, which the fixture disables.

Detached daemons can leave zombies under Node PID 1. The tag's `ps` scan can match the zombie title and count it as stopped after the grace period (`daemon-control.js:124–150,185–217,421–459`). The current sweep arms in CT-INS-07b/d, CT-INS-09, CT-INS-10, CT-LC-3 and CT-LC-4 use a fresh instance or sweep before any detached daemon exits. A future second sweep after stopping a detached daemon in those paths, or one after the detached paths in CT-INS-04/06d, CT-LC-1 or CT-LC-5, could over-count. A reviewed container init that reaps orphans would remove this residual. It would require adapting the PID 1 and parent checks.

## Holds and remaining measurements

- G2 item 5 holds CT-INS-06b/e and the manager arms of CT-INS-07a–d. CT-INS-07e needs Windows class D for the PowerShell hidden launch and the absence of a registered service. No service managers are emulated.
- CT-I2-47 remains pending and is proposed as a hold. Its consumer is non-public and its native service-manager branches are held by G2 item 5. For I1-INSTALL-2, CT-INS-07d pins the Linux fallback and CT-LC-6 pins the Linux no-manager refusal. Native systemd registration remains held. For I1-INSTALL-3, CT-INS-07d pins the shared shell entry point's detached fallback and CT-INS-07a records the macOS JavaScript installer hold. Neither runs the native shell LaunchAgent branch. For I1-INSTALL-9, CT-INS-07c records the scheduled task hold and CT-INS-07b pins the same JavaScript installer's Linux fallback. For I1-INSTALL-19, CT-INS-06d pins installed-package replacement on the recorded port and CT-LC-6 pins the no-manager planning outcome. The native descriptor launch target remains held.
- The CLI and install families have 21 rows naming CT-INS and 29 W3 rows, with one overlap. The scoped remainder is ledger export and unlock and their flags (I1-CLI-49/50/187/188), which operate on the ledger without installing or replacing the daemon, and service consent/replace (I1-CLI-106/108), whose manager-backed execution remains held.
- Package-manager bootstrap with npm absent, full MCP replay through the global shim, native Windows update planning, and native service descriptor evidence remain gaps. CT-INS-10 exercises the tag readback; the approved hook and installer comparisons need a candidate and are marked candidate-only.
- Three of the five original class-D gaps are closed by CT-LC-1, CT-LC-2 and the same-tag reinstall readback in CT-INS-10. CT-W5A-010-D implements running-child credential rotation and awaits CI confirmation, including observed PTY child exit. The mixed hook/PowerShell consumer gap remains open.

## Integration

Add `required-ins.json` to the manifest package list and recompute counts alongside the other workers. The runner loads this manifest once even if already listed. Merge one repetition across baseline and lifecycle artifacts, keeping each `(test, runtime_cell)` once. Linux jobs emit their own Node cells, with unrun OS cells carried by Node 20. Candidate-only rows appear with their tag control's class. Pending cases are listed by baseline.

Before other workers' changes, this branch has 208 executable and six pending entries. Since the reviewed commit, class-D gaps fell from eight to seven and the other kinds stayed at eleven other-OS, 36 fixture, ten second-machine, nine policy, five non-public, four person and nine candidate-only. Non-candidate gaps fell from 83 to 82.
