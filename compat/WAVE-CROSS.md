# Wave 5 cross runner

## macOS admission

The guard runs before loading cases or manifests. Linux keeps the PID 1 and Docker marker checks, the loopback-only interface requirement, the ephemeral range check, and the private `/tmp` tmpfs and no nested mounts checks.

| Check | What it reads |
| --- | --- |
| Operating system | Node's native platform selects Darwin or Win32. Other platforms require the existing Linux container checks. |
| Actions, CI, runner environment, cross-job marker | Separate assertions require `GITHUB_ACTIONS=true`, `CI=true`, `RUNNER_ENVIRONMENT=github-hosted`, and `COMPAT_NATIVE_RUNNER=hosted-disposable`. |
| Real account state and configuration | `os.userInfo().homedir` comes from the OS account database. Resolve it and reject any filesystem entry, including a dangling link, at `.telepty` or `.config/aigentry-telepty`. Other accounts and custom state paths are outside these two probes. |
| Process exclusion | `/bin/ps -Aww` supplies PIDs and command text. Require a recognized row format and the runner's PID. Skip only that PID in the name scan. Reject recognizable telepty executables, process titles, versioned npm specs and tag entry files under telepty-named package or checkout paths. The job still invokes `node compat/run.mjs` by relative path. macOS `ps` may hide other users' command lines. A renamed or disguised executable, a bare entry-file name with no telepty path component, and processes starting later can escape this scan. Tag daemon title: `daemon.js:686–688`, inventory I1-INSTALL-26. |
| Default TCP port | `/usr/sbin/netstat -an -p tcp` supplies the machine's TCP table across IPv4 and IPv6. Validate its headings and every row, then reject any LISTEN at 3848, including wildcard and non-loopback addresses. The table is a snapshot. |
| Service descriptors and loaded jobs | Enumerate the account's LaunchAgents, `/Library/LaunchAgents` and `/Library/LaunchDaemons`. Match descriptor names and decoded `.plist` content using `/usr/bin/plutil`. The protected `/System/Library` directories are outside the file scan. Require a recognized `launchctl list` header and job rows, and reject recognizable telepty labels in the current bootstrap context even without a descriptor file. Directory, read and parse errors abort. Other bootstrap contexts, other users' private LaunchAgents, and unrelated labels or arguments that launch telepty indirectly remain outside these checks. |
| Ephemeral TCP ranges | `/usr/sbin/sysctl -n` reads the default, high and low port ranges in `net.inet.ip.portrange`. Require six valid port values and reject 3848 in any interval. |
| Scratch | Resolve and check the absolute `RUNNER_TEMP` directory; create a fresh directory with umask 077, remove inherited ACLs, check the canonical path, UID and mode 0700, and create the runner home, temp and cwd inside it. Fixture homes, temp and cwd are further descendants. The native fixture and PTY entry points require an admitted suite. |

For a production machine with a real-home state directory, a recognizable telepty process or port 3848 in use, each corresponding machine check would independently reject admission. Local invocation was intentionally skipped.

Fixture child identity comes from one C-locale UTC `ps` row with `ppid` and `lstart`. The parent PID must be the harness, and the start time must have a recognized format and parse as a date. The clock has one-second resolution, so reuse of a PID by a child of the same harness in that second could still collide. The global TCP table must show one listener for the expected port, IPv4 and exactly 127.0.0.1. `/usr/sbin/lsof -Fpn` must then identify one matching listening socket for the specific child PID. Missing commands, nonzero status, stderr, timeouts and unrecognized output cannot satisfy either identity check. The offline fixture likewise refuses any listener at its assigned port in either address family. The existing daemon state claim, ephemeral port exclusion, metadata, instance identity, URL, admissions and child ownership checks remain in force.

## Windows admission

The same four independent environment-marker assertions apply after the platform assertion accepts Win32.

| Check | What it reads |
| --- | --- |
| Real account state and configuration | Use the current Windows identity SID to read one `Win32_UserProfile.LocalPath` entry. Check both its canonical path and the effective `os.homedir()` used by the tag, which can use `USERPROFILE`. Probe both before changing the environment. An unknown or ambiguous profile aborts. |
| Process exclusion | Read the CIM `Win32_Process` PID, image name, executable path and command line. Require a complete entry for the runner. Skip only the runner PID and reject matching telepty text in the fields that Windows reports for other rows. Protected, elevated and other-user processes can omit paths and command lines when those fields are inaccessible to the caller. The image-name check still applies. Renamed binaries, concealed arguments and processes starting later are outside this snapshot. |
| Default TCP port | Read the System32 `netstat.exe -ano -p tcp` and `-p tcpv6` tables. Require the English headings and validate every TCP row. Unrecognized rows report their shape with addresses and numbers removed. A TCP listener on port 3848 at any address in either family aborts. |
| Service descriptors | Inspect `Win32_Service` name, display name and command path, plus `Get-ScheduledTask` name, path and projected CIM action fields. Executable and COM-handler actions require their corresponding fields. Known email and message actions have their own classes and may omit executable fields. Malformed and unknown actions abort with property names and types. Apply both telepty name patterns to the reported text. The checks cover registrations visible to the account. They cannot identify unrelated names that indirectly start telepty or what a COM class does. |
| Ephemeral TCP ranges | Read the start port and count for both `netsh interface ipv4 show dynamicport tcp` and its IPv6 counterpart. Require recognizable English output and valid intervals. A range containing 3848 fails. |
| Scratch | Resolve absolute `RUNNER_TEMP`, create a fresh canonical directory, and assign a protected DACL with one non-inherited full-control entry for the current SID, inheritable by files and directories. Verify the owner and DACL after applying them. Runner and fixture home, temp and cwd are descendants. An administrative privilege outside the normal ACL model can override that ACL. |

The Windows probes use absolute System32 tools. PowerShell runs without profiles, limits module resolution to the system module directory, and treats cmdlet failures as terminating. Missing tools, abnormal exits, stderr, timeouts, and malformed output abort. The harness records its direct child's `ChildProcess` and PID at spawn and requires that same object and PID to remain live before each listener check. Windows retains the PID while Node holds the process handle through exit. This applies only to the harness's own direct children. Each request checks both native TCP address families and requires exactly one listening socket at the selected port, on IPv4 127.0.0.1 and with that child's PID.

macOS pins broker identity at spawn, as it does for direct broker children on Linux. Before requests the current macOS check starts `ps`, `netstat` and `lsof`, including the parent check. The first hosted timing will determine whether to reduce that cost.

Node child-process termination on Windows targets the owned process handle. Both SIGTERM and SIGKILL are hard termination, so a daemon's graceful shutdown handler may never run. Descendants can survive and keep a stdio pipe open. Teardown reports that failure and attempts the remaining sockets, terminals and children. PTYs owned through node-pty are closed with its zero-argument Windows API and the POSIX SIGKILL form elsewhere. The rejected signal argument is visible in the locally installed beta.11 source. The tag lockfile resolves beta.18, so its precise ConPTY teardown behavior remains for CI to confirm.

The Windows fixture uses the explicit system directory and Git for Windows tool directory for PATH, with a fixed SystemRoot, WINDIR, ComSpec and PATHEXT. Dependency links use junctions. Existing path confinement checks use the platform separator. Windows bridge argv comes from the owned PID's unflattened CIM command line with Windows quoting for the fixed arguments.

### What the hosted cell does not isolate

The environment markers are not proof of where the run happens and can be reproduced by hand. They only keep the suite from starting by accident. What protects a machine in use is the set of fail-closed machine checks: no telepty process, nothing on 3848, no `.telepty` and no `.config/aigentry-telepty` in the real home, and no telepty service descriptor, within the inspection limits above. On a clean machine with none of those, a run stays inside a scratch root and loopback. The hosted VM has outbound networking. The fixture keeps its loopback restrictions and disables tailnet auto-discovery. The runner clears inherited `TELEPTY_*` and `AIGENTRY_*` names and uses explicit child environments. The job has `contents: read` and passes no secrets. The filesystem, process and port checks do not reserve the machine against another process starting later. Telepty inside WSL is invisible to the native Windows process, profile and service checks. A WSL socket is visible here only if Windows exposes an associated host listener.

## Cases and gap rows

The tag expectations in this table are derived by reading, first confirmed by CI.

| Case and gap | Hosted assertion | Cells required before removing gap |
| --- | --- | --- |
| CT-W2C-009#gap1 | Missing-PID and live-PID CLI diagnostics both return `unknown`, `scheduler_state_unavailable_on_platform`, `unsupported_platform` and an observation time. Existing Linux scheduler vocabulary stays pinned. See `src/diagnostics/process-state.js:8–18` and I1-CLI-146. | macOS and Windows, both Node cells |
| CT-W2H-029#gap1 | Same scheduler response through HTTP, with both observations captured and live process presence checked independently. See `src/diagnostics/process-state.js:8–18`. | macOS and Windows, both Node cells |
| CT-W5A-010#gap2 | Exact opt-in `allow-check` emits `ALLOW_CHECK_CREDENTIAL_REFRESH_UNSUPPORTED`. `allow` exits 1 with empty stdout and the exact native platform refusal on stderr. The credential directory and session are absent. Unset and non-exact opt-in still exercise the wrapper. See `cli.js:2367–2370,3003–3010` and `src/session-credential-channel.js:15–20`. | macOS and Windows, both Node cells |
| CT-W5B-007#gap1 | On macOS the signed discovery assertions still pass, and after orderly hub shutdown the audit file is absent. The backend rejects its write internally. See `src/broker/audit-storage.js:7–10,45–46`, `src/broker/hub.js:46,160–166` and `src/audit/inject-log.js:203–221`. | macOS, both Node cells. |
| CT-W5B-008#gap1 | On macOS the routing, receipt, broadcast and reply assertions still pass. The same orderly shutdown and audit-file absence check covers their audit batch. | macOS, both Node cells. |
| CT-I2-41#gap1 | Existing CLI attach/title and status captures and bound Python fallback replay remain required. No added assertion exercises the native Swift attach selector or its status fallback. The presence of a hosted cell alone does not close this gap. | macOS, both Node cells, with real selector and status fallback evidence |

CT-I2-24 captures the owned bridge's actual `ps` command on macOS. Both bridge verbs should show the expected executable, verb, flag, ID and command, using whitespace-free fixture words, and yield the existing consumer match decisions. Linux continues to capture the NUL-delimited command line.

For CT-W5B-007 and CT-W5B-008 on Windows, expect exit 1 without a signal, empty stdout and stderr `BROKER_START_OR_CHANNEL_FAILED\n`. This is derived by reading, first confirmed by CI. The file reader fails on Windows at `src/principal/authority-file.js:13–26`. The hub command loads the configuration before creating and listening on the server at `src/broker/main.js:9–18,33–42` and the CLI masks it at `cli.js:5796–5797`. The control checks the refusal wire and relies on this source order for the absence of a listener. It does not query the PID after exit or independently observe a transient listener. The existing audit gaps name only macOS.

On Windows the POSIX fixture executable corrections use the verified Git for Windows `cat.exe`, `sh.exe` or `sleep.exe` in cases.mjs and the W2C, W2H and W3H cases. The existing child scripts and expected output bytes are the same. CT-I2-24 uses the Windows bridge command and quotes around paths with spaces. CT-I2-46 uses a Windows-safe package junction and checks the shell's drive-prefixed spelling of the same bin. Both are expected to preserve their existing case decisions. Linux and macOS continue to use their original tool paths.

No runtime cells removed. Gap counts before and after are 73 open gaps, including all six `other-os`, plus one pending case. The seven candidate-only arms remain in the manifest. Removing a gap is an integration step after CI.

## Linux comparison and fetch list

The Linux TCP table, inode ownership, start tick, scratch allocation, container checks and results projection are unchanged. Linux branches of the updated cases retain their existing assertions. The expected difference from run 47673160237 is confined to the following new `not measured` rows from the approved credential refusal cells: `CT-W5A-010`, `CT-W5A-010#gap1` and `CT-W5A-010#gap2`, each on `macos/node20`, `macos/node26.13.0`, `windows/node20` and `windows/node26.13.0`. Stage 1 adds the six macOS rows and stage 2 adds the six Windows rows. The macOS-only wording in the broker gap notes does not enter the sorted projection. No existing sorted row should change or disappear.

The shared fetch script moved everything from the `base=` assignment through the last file name. Removing the workflow's ten-space indentation gives an empty diff for all 53 moved lines. The caller supplies the same snapshot directory. The cross job reads the committed script bytes so Windows checkout line endings cannot change what the shell receives. The existing consumer loader checks the same hashes.

Native evidence and errors replace the subject archive directory and dependency root with `<scratch>`, alongside the suite and runner scratch roots. Windows registers backslash, drive-letter forward-slash, and Git Bash drive-prefix spellings for each root.

Cross checkout sets `core.autocrlf=false` and `core.eol=lf`. The tag archive, the fetch script and the fetched consumer files are consumed from committed or fetched bytes. The tag archive enters tar through stdin, leaving the drive-letter path to shell redirection and the local extraction directory to `-C`. Node hashes the packed subject directly, and Git Bash compares the two sorted jq outputs on the same hosted cell.

The first macOS CI run may expose node-pty spawn-helper packaging under `--ignore-scripts`, Xcode Python availability, and tag tests that assume GNU tools or Linux terminal and signal bytes. The packaged Darwin authority reader must load for the broker audit controls to reach their signed requests. The production-exclusion parsers and exact result agreement require hosted review and CI.

The stage 1 review retains the strict `netstat` parser pending the first hosted macOS output. Unrecognized output still aborts admission. The stage 1 Linux result comparison expects exactly the six new macOS `not measured` rows listed above.

## Matrix freeze review

Inventory cells below are macOS / Linux / Windows. Each listed platform represents both Node versions. The agreement column flags omitted S or NM cells for the freeze discussion and treats NB as a possible refusal control. Only CT-W5A-010 adds cells in this work. Its NB refusal on both native platforms is supported by Inventory 1 lines 514–516 (I1-ENV-90–92), 620 (I1-FILE-23), 738 (I1-ENV-137), and 758 (I1-FILE-38).

| Case | Inventory rows grouped by OS cells | Declared platforms | Agreement |
| --- | --- | --- | --- |
| CT-W1-006 | I1-HTTP-1, I1-HTTP-2, I1-HTTP-3, I1-HTTP-4, I1-HTTP-5, I1-HTTP-28, I1-HTTP-32, I1-HTTP-34, I1-HTTP-36, I1-HTTP-42 (S/S/NM)<br>I1-HTTP-6, I1-HTTP-9, I1-HTTP-10, I1-HTTP-12, I1-HTTP-13, I1-HTTP-14, I1-HTTP-16, I1-HTTP-17, I1-HTTP-18, I1-HTTP-19, I1-HTTP-20, I1-HTTP-21, I1-HTTP-22, I1-HTTP-23, I1-HTTP-24, I1-HTTP-25, I1-HTTP-31, I1-HTTP-35, I1-HTTP-38, I1-HTTP-40, I1-HTTP-41, I1-HTTP-44, I1-HTTP-45, I1-HTTP-46, I1-HTTP-47, I1-HTTP-48, I1-HTTP-49, I1-HTTP-50, I1-HTTP-51, I1-HTTP-52 (S/S/S)<br>I1-HTTP-7 (NM/S/NM)<br>I1-HTTP-15, I1-HTTP-43, I1-WS-1, I1-WS-9 (S/S/NM)<br>I1-HTTP-29, I1-HTTP-30 (S/S/S) | Linux and macOS | Windows S or NM omitted |
| CT-W1-007 | I1-HTTP-1, I1-HTTP-2, I1-HTTP-3, I1-HTTP-4, I1-HTTP-5, I1-HTTP-28, I1-HTTP-32, I1-HTTP-34, I1-HTTP-36, I1-HTTP-42 (S/S/NM)<br>I1-HTTP-6, I1-HTTP-9, I1-HTTP-10, I1-HTTP-12, I1-HTTP-13, I1-HTTP-14, I1-HTTP-16, I1-HTTP-17, I1-HTTP-18, I1-HTTP-19, I1-HTTP-20, I1-HTTP-21, I1-HTTP-22, I1-HTTP-23, I1-HTTP-24, I1-HTTP-25, I1-HTTP-31, I1-HTTP-35, I1-HTTP-38, I1-HTTP-40, I1-HTTP-41, I1-HTTP-44, I1-HTTP-45, I1-HTTP-46, I1-HTTP-47, I1-HTTP-48, I1-HTTP-49, I1-HTTP-50, I1-HTTP-51, I1-HTTP-52, I1-HTTP-54, I1-WS-12 (S/S/S)<br>I1-HTTP-7 (NM/S/NM)<br>I1-HTTP-15, I1-HTTP-43, I1-WS-1, I1-WS-9 (S/S/NM)<br>I1-HTTP-29, I1-HTTP-30 (S/S/S) | Linux and macOS | Windows S or NM omitted |
| CT-W1-010 | I1-HTTP-54 (S/S/S) | Linux and macOS | Windows S or NM omitted |
| CT-W5A-001 | I1-CLI-8, I1-CLI-9, I1-CLI-176, I1-CLI-177, I1-CLI-178, I1-FILE-24 (S/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-002 | I1-CLI-9, I1-CLI-179, I1-ENV-50, I1-CONFIG-4, I1-CONFIG-6, I1-FILE-24 (S/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-003 | I1-ENV-113, I1-CONFIG-3, I1-CONFIG-7, I1-FILE-24 (S/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-004 | I1-ENV-79, I1-ENV-81, I1-CONFIG-7, I1-FILE-24 (S/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-005 | I1-ENV-53 (S/S/S)<br>I1-ENV-58, I1-ENV-78, I1-CONFIG-8, I1-CONFIG-22, I1-FILE-24 (S/S/NB) | Linux | macOS and some or all Windows S cells omitted |
| CT-W5A-006 | I1-CLI-74, I1-CLI-75, I1-CLI-76, I1-CLI-77, I1-CLI-78, I1-CLI-79, I1-CLI-229, I1-CLI-230, I1-CLI-231, I1-CLI-232, I1-CLI-233, I1-CLI-234, I1-CLI-235, I1-CLI-236, I1-CONFIG-8, I1-FILE-24 (S/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-007 | I1-CLI-10, I1-CLI-165, I1-CLI-166, I1-CLI-254 (S/S/S) | Linux | macOS and some or all Windows S cells omitted |
| CT-W5A-008 | I1-CLI-80, I1-CLI-81, I1-CLI-82, I1-CLI-83, I1-CLI-84, I1-CLI-85, I1-CLI-86, I1-CLI-237, I1-CLI-238, I1-CLI-239, I1-CLI-240 (S/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-009 | I1-CLI-87, I1-CLI-88, I1-CLI-241, I1-CONFIG-10 (NM/S/NB)<br>I1-CONFIG-9, I1-CONFIG-11, I1-CONFIG-12, I1-CONFIG-13, I1-FILE-24 (S/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-010 | I1-ENV-90, I1-ENV-91, I1-ENV-92, I1-ENV-137, I1-FILE-23, I1-FILE-38 (NB/S/NB) | All three | NB refusal on macOS and Windows approved |
| CT-W5A-011 | I1-ENV-67 (S/S/S) | Linux | macOS and some or all Windows S cells omitted |
| CT-W5A-012 | I1-CLI-80, I1-CLI-81, I1-CLI-82, I1-CLI-83, I1-CLI-84, I1-CLI-85, I1-CLI-86, I1-CLI-237, I1-CLI-238, I1-CLI-239, I1-CLI-240, I1-CONFIG-9, I1-FILE-24 (S/S/NB)<br>I1-CLI-87, I1-CLI-241, I1-CONFIG-10 (NM/S/NB)<br>I1-FILE-7 (NB/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-013 | I1-CLI-11, I1-CLI-162, I1-CLI-163, I1-CLI-164, I1-CLI-255, I1-CONFIG-21 (S/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-014 | I1-ENV-80 (S/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-015 | I1-ENV-138, I1-ENV-139 (NB/S/NB) | Linux | Agrees for the built feature |
| CT-W5B-007 | I1-BROKER-1, I1-BROKER-2, I1-BROKER-6, I1-BROKER-7 (NM/S/NB, Inventory 1 lines 394–395, 399–400) | All three | Windows NB configuration refusal |
| CT-W5B-008 | I1-BROKER-3, I1-BROKER-4, I1-BROKER-5, I1-BROKER-8, I1-BROKER-9, I1-BROKER-10, I1-BROKER-11 (NM/S/NB, lines 396–398, 401–404) | All three | Windows NB configuration refusal |
| CT-I2-24 | I2-24 (S/S/NM, Inventory 2 line 47) | All three | Windows Unix process matcher replay needs CI |
| CT-I2-32 | I2-32 (S/S/NM, line 55) | All three | Windows shell listing replay needs CI |
| CT-I2-34 | I2-34 (S/S/NM, line 57) | All three | Windows Python screen binding replay needs CI |
| CT-I2-41 | I2-41 (S/S/NM, line 182) | All three | Windows cannot run the Swift attach selector. Existing fallback replay and requirements stay in the matrix for owner review. |

## Differences between the inventory and the tag

I1-BROKER-1 through I1-BROKER-11 already say NB on Windows. CT-W5B-007 and CT-W5B-008 now pin the tag's earlier CLI refusal there. The HTTP and WebSocket routes listed for CT-W1-006, CT-W1-007, CT-W1-010 and the W5B startup cases below have Windows S or NM entries where their profile, strict or supervision startup prerequisite is not available on the tag. These are differences in the requested mode. They do not rule out the same routes in legacy mode.

CT-I2-6 and CT-I2-22 exercise application-level refusal on Windows without starting a daemon. Both expect exit 1, empty stderr and exact stdout `{"schema":"telepty.allow-admission/v1","ok":false,"code":"SUPERVISION_CLIENT_INVALID"}\n`. CT-I2-22 also expects the bound boot consumer to refuse the supplied policy. These expectations are derived by reading, first confirmed by CI. See `cli.js:2367–2373`, `src/cli/allow-admission.js:63–77,85–88`, `src/principal/client.js:8–9` and `src/principal/authority-file.js:13–26`.

## Differences between the inventory and the tag on Windows

The controls below are derived from the first Windows run and the tag source. The startup controls assert exit 1 with empty stdout, no signal, a vacant reserved port during observation, no daemon state claim and the stable stderr lines.

| Cases | Inventory Windows cells | Tag observation |
| --- | --- | --- |
| CT-FIX-03, CT-W1-005 | I1-HTTP-26 S, I1-HTTP-15 NM and I1-CLI-248 NM | The locator splits cwd on slash, so a native backslash cwd is the full project ID. `src/routes/session-inspection.js:18,32`. |
| CT-FIX-04, CT-I2-25 | I1-CLI-249 NM, I2-25 NM | The wrapper's OSC title is followed by the ConPTY child title prefixed with the session ID. The bound lookup accepts either Claude title and does not find Codex. `cli.js:3781,3821–3826`, public layout parser lines 69–78. |
| CT-FIX-07, CT-W5B-002 | I1-HTTP-61 NB; I1-HTTP-8, I1-HTTP-72 and I1-HTTP-73 S | Profile configuration refuses at startup with `CLIENT_PROFILES_UNAVAILABLE: platform_unsupported`. The legacy meta control still runs. `daemon.js:381–387`, `src/protocol/client-profiles.js:194–203`. |
| CT-I2-7 | I1-CLI-38 and I1-CLI-123/125/126 NM, I2-7 NM | Supervision trust refuses at startup with `PRINCIPAL_TRUST_UNAVAILABLE`. The preceding create-only controls still run. `daemon.js:369–371`, `src/principal/http.js:6–9,200–207`, `src/principal/authority-file.js:13–26`. |
| CT-I2-34 | I2-34 NM, I1-CLI-277 S, I1-HTTP-62 S | The measured wrapped rows lack a registered child PID even after the live readiness frame reports one. A row without a registered child PID gives no consumer binding. If the tag registers the PID, the case checks it against the announcement and exercises the bound consumer. `src/cli/security-actions.js:862–928`, public screen consumer lines 61–64 and 147–153. |
| CT-W2C-012 | I1-CLI-68 and I1-CLI-219/220/221 S | ConPTY decorates the interactive stderr with setup sequences and its own process title. The case still compares the complete usage text. `cli.js:5480–5481`. |
| CT-W2C-014, CT-W2C-017 | I1-CLI-124/127 NM, I1-CLI-36/37 NM | If the child PID is unavailable at the initial announcement, the wrapper emits a readiness diagnostic and defers the announcement to the first output with a real PID. The cases assert the eventual announced milestones after reading live fixture output. `cli.js:4015–4018`, `src/cli/security-actions.js:862–928`. |
| CT-W2C-018 | I1-CLI-40 NM | After the attach banner the viewer replays the Windows PTY screen, including the child executable title. `cli.js:4078–4104`. |
| CT-W2H-027 | I1-HTTP-14 S | The plain and projected raw screens show the same two fixture lines in the requested ten-line window. ConPTY startup rows can vary. The raw and snapshot responses are captured. `cli.js:3795`, `src/routes/session-screen.js:25–43`. |
| CT-W3H-007 | I1-ENV-15 S, I1-ENV-43 S, I1-FILE-36 NM | The tag passes legacy `HOST=127.1` to the OS resolver. The hosted Windows resolver returned `ENOTFOUND` for this spelling. The precedence control still binds to 127.0.0.1. `daemon.js:624–628,2171`. |
| CT-W5B-001/003/004/005/006/009 | I1-HTTP-39/55 NB, I1-HTTP-53/56/57 NM, I1-WS-3 through I1-WS-8 NB | Valid strict trust files refuse at startup with `PRINCIPAL_TRUST_UNAVAILABLE`. CT-W5B-001 also checks the supervision refusal. `daemon.js:349,369–371`, `src/principal/http.js:6–9,184–207`, `src/principal/authority-file.js:13–26`. |

The first Windows run stopped CT-W5B-007/008 at the fixture's POSIX mode check. Their existing Windows expectation remains a source-derived broker configuration refusal (I1-BROKER-1 through I1-BROKER-11, all NB). The harness now checks the actual owner and DACL of the confined regular key file before allowing the command.

The tag-written Windows files below are only as private as their parent directories. The tag passes POSIX modes or applies `chmod`; it does not install a file DACL. The Windows controls require a canonical regular file, a writable `0666` mode projection, and an unprotected DACL containing inherited rules only. The fixture-created broker key still has a separate private-file admission check.

| Cases | Inventory Windows cells | Tag file writers |
| --- | --- | --- |
| CT-W3H-001 | I1-CONFIG-1 S, I1-FILE-1 S | Minted auth configuration, `auth.js:99–110`. |
| CT-W3H-009 | I1-FILE-6 S | Active and rotated audit, `src/audit/inject-log.js:203–221`. |
| CT-W2H-014, CT-W3H-011 | I1-HTTP-41 S, I1-FILE-13 NM, I1-FILE-25 S | Shared references via `src/routes/shared-reference.js` and `shared-context.js`. |
| CT-W3H-013 | I1-FILE-16/17/18/19 NM | Ledger lock, append segment and export, `src/session-store/ledger-owner.js`. |
| CT-W3H-014 | I1-FILE-15 S | Session snapshots. The writer explicitly skips POSIX access checks on Windows. `src/session-store/persistence.js:157–169`. |
| CT-W3H-022 | I1-FILE-12 S | Outbound receipt, `src/peer-forwarding.js:18,85`. |
| CT-W4-001 | I1-FILE-9 S, I1-CONFIG-15 S, I1-CLI-71/224/225 S | Peer enrollment, `cross-machine.js:95,544`. |

No Windows cell was removed. The failing cases' inventory rows contain no Windows NC cell.

### Second Windows run

- CT-W3H-007 first reported `getaddrinfo ENOTFOUND 127.1` on stderr. In the second run the reserved port remained vacant during inspection, and the process exited, but the harness refused the listening banner before preserving the child's streams. Express 5.3.0 `lib/application.js:598–605` calls the listener callback on an error. The tag's callback at `daemon.js:2171–2176` ignores the error and prints the requested host and fallback port. The error handler at `daemon.js:2588–2606` clears the state claim and rethrows a resolver error. The negative case now captures the banner and stderr and continues to require port vacancy and an absent state claim after exit.
- The watchdog reported five pipe handles and one message port on every run, with zero remaining scoped children. The Windows node-pty backend owns input and output sockets and a Conout worker. The natural-exit path can close output while leaving input and the worker allocated. Teardown now destroys the two sockets and awaits worker exit on each owned harness PTY, including a naturally exited handoff CLI. The first handle report had no per-object ownership, so the complete attribution remains for a rerun. The watchdog keeps its ten-second limit.
- The macOS listener check reports parsed status for both tools, TCP listener counts by protocol and address class, and the matching process's descriptor count. Its two tools take separate snapshots. A socket can disappear or be replaced between them, or one tool can omit a row. The daemon reported alive in the flaky run, which does not prove what happened to the listener. Each check still requires both positive proofs, with no retry.
- CT-W2C-025 and CT-W2C-026 observed Windows exit code 1 with no signal in all four first signal arms. The tag uses `taskkill /T /F` for both signal labels (`src/lifecycle.js:103–115`, `src/win-kill-process.js:25–43)). The test pins that exit tuple and keeps asserting the tag's reported operation and record removal.
- CT-W3H-022 retains the legacy forwarded receipt and checks the strict daemon boot refusal before the strict receipt and broker arms. The strict authority file is valid and confined, and the failure matches `src/principal/authority-file.js:13–26`.

### Third Windows run

- Both Windows cells exited on their own after both repetitions. The ten-second watchdog did not run.
- CT-W2C-018 shows the picker waiting for input in all four captures. The tag writes the question at `cli.js:4046`. ConPTY replaces the trailing space with a line erase and renders the selected row with different SGR resets. The Windows assertions use the captured prompt and row bytes before entering the selection.
- CT-W4-009's Windows timeout control receives the peer's HTTP 502 and records `REMOTE_REFUSED` in all four runs. The fixture wrote no delivery receipt. The destination's EOF without a receipt gives `DELIVERY_UNCERTAIN` in `src/mailbox/session-delivery.js:112–122`. The origin maps that 502 at `src/peer-forwarding.js:215–224`. On Unix, the held socket leaves the forwarding fetch pending until its deadline. Windows now checks the observed outbound receipt and replays the destination's existing reservation to check the inbound result.
- CT-W2H-004 recorded a successful process kill and an `EBUSY` on fixture removal in one repetition. A Git shell in this case can start a fresh `sleep` while the Windows kill enumerates its process tree. The Windows witness now waits in one process. Teardown also records which fixture directory was busy, without publishing the path.
- CT-W2H-001 and CT-W2H-013 already bracket the request, and the tag uses millisecond timestamps without rounding. The failed captures omit the server stamp and both harness bounds. On a miss the case records only the signed distances from the bounds, the bracket width, and the smallest observed harness clock step. This also covers the existing lease-renewal bounds in CT-W2H-023.

### Post-integration review

- The Windows ledger close and deprecation-warning cases use the tag's authenticated stop route with the fixture's verified instance. The transport-loss controls CT-I2-16 and CT-I2-30 still end the owned process deliberately to exercise lost connections. Their assertions cover the surviving client, rather than the state of the daemon after shutdown.
- The locked node-pty version is 1.2.0-beta.18. The locally available source was beta.11, which assigns the child PID after the Conout connection. The tag explicitly supports that ordering: it defers readiness to output when the PID was unavailable at spawn. In all four saved Windows CT-I2-34 captures, the readiness record has a positive PID while the registered PTY PID is absent. The cases now wait for the readiness milestone and verify both surfaces.
- The hosted named pipe repeatedly produced a terminal receipt before a pending replay could be observed. The fixture already uses `allowHalfOpen: true`, and the tag calls `sock.end(payload)`; it exposes no control to keep that sender open. The Windows pending replay remains an explicit fixture gap. The terminal receipt and its replay still run.
- The captured PTY inputs are fixture commands, a picker digit, and synthetic prompts. Credential witnesses write protected fixture files instead of printing bearers. No observed PTY capture carries a credential split by a ConPTY redraw. The byte matcher requires contiguous bytes for its literal replacements.

### Windows wall-clock brackets

In run 47733151070, CT-W2H-013's Windows Node 20 soak miss was 1 ms after the upper bound of a 78 ms bracket, with a smallest observed harness clock step of 1 ms. The Windows Node 26 cross failure was an HTTP read reset (`ECONNRESET`) while the fixture daemon was still alive. That request failure prevented the approval timestamp check from completing. The Windows W2H sanitizer now preserves the structured error cause without publishing raw messages or stacks.

The Windows bracket allows 16 ms on either side, one nominal 64 Hz timer period (15.625 ms) rounded up. The platform reference is Microsoft's [GetTickCount64 documentation](https://learn.microsoft.com/windows/win32/api/sysinfoapi/nf-sysinfoapi-gettickcount64), which gives a typical system timer resolution of 10 to 16 ms. The Windows V8 implementation to check for each Node build is `deps/v8/src/base/platform/time-win.cc`. A clock that interpolates a coarse wall-time sample with a high-resolution counter can preserve different sampling offsets in different processes. The local macOS Node 25.2.1 headers confirm V8's integer-millisecond wall-clock interface but do not contain either hosted Node build's Windows implementation. The allowance covers one nominal tick as a test budget. The actual runner timer period and the maximum cross-process difference remain unverified.

The shared assertion subtracts the tag's TTL and expands the raw Windows bracket before applying the tag's second or minute rounding. Linux and macOS use the exact endpoints, and the clean CLI still checks the complete output and only the two endpoint buckets. Every miss records the two signed distances, bracket width and smallest observed clock step in the case diagnostics. Each Windows case that needs the allowance also records both signed distances per accepted assertion, the count, and the largest distance outside the exact bracket. For rounded values the distances use the nearest possible millisecond in the reported bucket for each bound. The soak artifact keeps these summaries even when the cases pass.

### Fifth Windows run

- CT-W2C-018 failed in the named local or HTTP-peer attach before the picker started. All four cross captures contain the exact title, room banner and previously probed replay. Three local captures and the HTTP-peer capture also contain a complete 30-row ConPTY redraw. The tag immediately sends an 80×30 fallback resize from the named viewer (`cli.js:4078–4104`, `interactive-terminal.js:75–77`), the daemon forwards it (`src/transport/websocket.js:776–795`), and the wrapped owner resizes its PTY (`cli.js:3643–3646`). The Windows assertion accepts only the observed full redraw block after the exact banner and replay, with room for the preceding local viewer's redraw to arrive during the peer arm. The picker still sends the observed menu selection and checks the chosen title and room banner from the common attach handler. The Windows selection stream and exit state are saved whether the check passes or fails.
- CT-W2H-003's one `EBUSY` was on `fixture-work` after all tracked children closed. The tag starts the shell in that directory and removes the session on the PTY exit callback (`src/routes/spawn.js:134–142,203` onward). The shell repeatedly launches a 100 ms `sleep`. A lingering shell descendant or asynchronous ConPTY cleanup could retain the directory. The capture identifies neither. The existing removal config allows eight retries with a 100 ms linear backoff (3.6 s nominal cumulative wait). On failure the harness now records the actual removal time and a bounded snapshot of descendant executable names, including descendants still referring to an exited fixture parent. Processes already gone or outside the traceable parent chain are absent from that snapshot. The removal failure still fails the case.
- Allowance details are emitted only when a bracket misses the exact check and passes the Windows allowance. The empty soak files in run 47744197795 therefore show zero recorded uses. Windows repetitions now also publish the number of bracketed assertions reached and the number needing the allowance. The soak verifies the total against the saved per-case details.

### Windows approval-cache fill

In run 47754572636, CT-W2H-013 passed its challenge timestamp check, then 14 requests in a 32-wide concurrent fill burst failed on read with `ECONNRESET` on Windows Node 26.13.0. For every failure the daemon was alive and stderr was empty. That group of 14 resets occurred once in the observed runs so far. The batch number, connection reuse, and source of the resets are unknown.

The tag starts the daemon's Express listener without custom connection or timeout settings (`daemon.js:2141–2177`). Body parsing and authentication are middleware (`src/protocol/http-app.js:3–9,24–27`), and the approval route sends JSON, including HTTP 429 when the cache is full (`src/routes/external-approval.js:3–10`, `src/external-approval.js:25–44`). The harness now issues the remaining challenges sequentially, with the same 30-second fill precondition and exact 429 check. Request-failure diagnostics count other tracked HTTP requests and WebSocket upgrades still pending in the case, plus tracked requests that had already settled, including earlier failures.

### Windows raw screen framing

CT-W2C-007's four Windows captures from run 47754572636 ended with the cursor-visible sequence after the title. In run 47759503525, Node 20 repetition 1 showed the same startup modes, erase, red SGR, cursor positioning, `alpha`, title and cursor-visible sequence followed by an extra `ESC[m` reset. The last HTTP answer was 200 with `lines: 1`, `total_lines: 1` and `raw: true`. Both framings carry the same child text. The frequency of the extra reset and the conditions that govern its delivery remain unknown.

The tag appends PTY output to the ring (`src/routes/spawn.js:185–191`, `daemon.js:1588–1596`). The screen route joins the ring, strips ANSI only in plain mode, then takes and trims the requested line window (`src/routes/session-screen.js:11–12,25–43`, `src/screen-ansi.js:10–35`). Windows checks the raw response schema and line-count relation and projects the child text by removing a fixed list of private modes, cursor movement, erases, SGR and OSC titles. The color case also checks red SGR before `alpha` and exact plain output. The beta delta and rollover still have their original assertions. Named attach keeps the exact tag banner and checks the replay's title and projected text across redraws. The usage, picker and wrapped-title checks compare the tag's text and title values after projecting the relevant controls. Linux and macOS retain their exact comparisons.

## Hunks in files owned by others

- `strict-cli.mjs`, `checkedStateFile`: replace `file.startsWith(state + '/')` with `file.startsWith(state + path.sep)`. Keep the absolute path, normalization, parent and leaf realpath, regular file and single-link checks. Reapply this one-line hunk on top of fx-strict if needed.
- `consumer.mjs`: use platform interpreter and environment resolution in `python` and its two Bash launch sites. `consumer-w0.mjs`: same changes in its shell and Python launch sites. All Linux/macOS calls still launch exactly `/usr/bin/python3` and `/bin/bash` with their original environments. On Windows the environment uses fixed Windows and Git tool directories, the hosted jq package's tools directory, the directories of the resolved Python and current Node executable, and the explicit fixture system variables. It supplies a semicolon-delimited Windows PATH and fixture-local home and temp paths. Consumer bindings, content hashes, scripts and replay assertions remain as before.
- Windows interpreter lookup tries the installed Git directories and runner Python cache before absolute PATH entries. It resolves the candidate to an existing regular file. Bash requires the Git layout, the bundled MSYS runtime, and a GNU Bash Windows machine triple. The hosted Git Bash reported `x86_64-pc-cygwin`; the check also accepts MSYS and MinGW triples. The system WSL launcher lacks the Git layout and a Linux Bash reports a Linux triple. Python must be a non-Store executable reporting Python 3. The resolved paths and versions appear in `subject.json`, outside the result rows.

## For integration

The negative-boot entry in fx-launch commit `b49271e` is `observeNegativeBoot(suite, scenario)`. The reviewed scenarios currently shown in the commit are `invalid-mode` and `missing-trust`. Neither measures refusal of an existing valid fixture authority file on Windows. Extend that entry with distinct, fixed Windows scenarios using the same fixture-local authority document as each affected arm. Reuse its fixed loopback-port vacancy checks, its no-listener and no-state-claim assertions, and its bounded owned-child exit capture. Do not replace the valid-file control with a missing-file probe.

The shared expected stderr for strict or supervision trust is the stable line `Error: Principal trust is unavailable or unsafe` and the code line `code: 'PRINCIPAL_TRUST_UNAVAILABLE'`. For client profiles it is `Error: the configured client profiles file is unavailable, unsafe or invalid (CLIENT_PROFILES_UNAVAILABLE: platform_unsupported)`, with code `CLIENT_PROFILES_UNAVAILABLE` and reason `platform_unsupported`. Each startup case expects exit 1 and no signal. These expectations are derived by reading, first confirmed by CI. Ignore source excerpts and stack frames in Node's uncaught exception output.

| Case | Prerequisite and tag source | Integration action |
| --- | --- | --- |
| CT-W5B-001 | Strict trust at `daemon.js:349`, `src/principal/http.js:6–9,184–192` and supervision trust at `daemon.js:369–371`, `src/principal/http.js:200–207`; both reach `src/principal/authority-file.js:13–26`. | Keep the normal challenge control, then assert both boot refusals. |
| CT-W5B-003 | Strict trust, same strict tag source. | Assert strict boot refusal before the takeover arm. |
| CT-W5B-004 | Strict trust, same strict tag source. | Assert strict boot refusal before the lease arm. |
| CT-W5B-005 | Strict trust, same strict tag source. | Assert strict boot refusal before the signed protocol arms. |
| CT-W5B-006 | Strict trust, same strict tag source. | Assert strict boot refusal before the publication arm. |
| CT-W5B-009 | Strict trust, same strict tag source. | Assert strict boot refusal before the handoff arm. |
| CT-I2-7 | Supervision trust, same supervision tag source. | Keep the ordinary create controls and assert the supervised boot refusal. |
| CT-FIX-07 | Client profiles at `daemon.js:381–386` and `src/protocol/client-profiles.js:56–64,194–203`. | Keep legacy meta and assert the profile boot refusal. |
| CT-W5B-002 | Same profile tag source. | Assert the profile boot refusal before the inbox arm. |
| CT-W1-007, CT-W5A-004, CT-W5A-014 | Same strict tag source. Windows cells are outside these manifests. | If added at freeze, assert strict boot refusal. |
| CT-W1-010, CT-W5A-003 | Same supervision tag source. Windows cells are outside these manifests. | If added at freeze, assert supervised boot refusal. |
| CT-W1-006, CT-W5A-002 | Same profile tag source. Windows cells are outside these manifests. | If added at freeze, assert profile boot refusal. |

The per-arm call would have this shape after the new scenario is admitted. The strict and supervised variants share the same stable lines.

```js
const { rc, signal, stderr } = await observeNegativeBoot(suite, 'windows-strict-authority');
assert.equal(rc, 1);
assert.equal(signal, null);
const lines = String(stderr).split(/\r?\n/).map(line => line.trim());
assert(lines.includes('Error: Principal trust is unavailable or unsafe'));
assert(lines.includes("code: 'PRINCIPAL_TRUST_UNAVAILABLE'"));
capture('windows/strict-boot-refusal', { rc, signal, stdout: Buffer.alloc(0),
  stderr: Buffer.from(lines.filter(line => line.startsWith('Error:') || line.startsWith('code:')).join('\n') + '\n') });
```

Use the proposed `windows-supervision-authority` and `windows-client-profiles` scenarios for their respective arms. For profiles pin the profile error, code and final reason instead. Keep the boot observer's verified claims and vacancy controls and capture stdout from the actual child if the observer exposes it.

## First hosted run expectations

These Windows failures are expected by source inspection. Manifest requirements still apply.

| Cases | Expected first-run failure |
| --- | --- |
| CT-FIX-07, CT-I2-7, CT-W5B-001 through CT-W5B-006, CT-W5B-009 | Required strict, supervised or profile startup reaches the Windows authority refusal before the existing HTTP arms. See the exact startup expectations above. |
| CT-W2C-025, CT-W2C-026 | The cases expect Unix graceful signals, escalation and specific signal exits. Windows hard termination does not provide the same signal handling. |
| CT-W2H-014, CT-W3H-001, CT-W3H-009, CT-W3H-011, CT-W3H-013, CT-W3H-014, CT-W3H-022, CT-W4-001 | POSIX `0600` assertions on fixture or tag files do not express the NTFS ACL. CT-W3H-013 also expects to read the ledger after stopping its daemon. |
| CT-W4-003 | The fixture's `tailscale` witness is a POSIX shebang script. Windows cannot launch it by name through the tag's executable lookup. |

The following Windows cases have specific remaining verification risks. Their outcome is pending CI.

| Cases | What CI must verify |
| --- | --- |
| CT-W2C-012, CT-W2C-018, CT-W3H-028, CT-I2-14 | ConPTY control bytes and readiness, including the handoff prompt, attach picker, recovered menu and raw Enter byte. The three harness PTY cases now use the Windows kill form. |
| CT-I2-16, CT-I2-30, CT-W3H-024, CT-W2H-004 | Client disconnect, stderr, and owned PTY kill assertions may differ when Windows terminates the process without running a graceful shutdown handler. |
| CT-I2-24, CT-I2-46 | CIM bridge quoting and the Git Bash path probe, including whether the runner can create the required file symlinks. |
| CT-I2-18, CT-I2-24, CT-I2-28, CT-I2-32, CT-I2-37, CT-I2-41 | Live POSIX shell declarations now launch with a Windows-valid environment. Command resolution, drive paths and POSIX behavior inside the unchanged replays still need measurement. CT-I2-41 keeps the existing native-selector gap. |
| CT-FIX-04, CT-I2-2, CT-I2-25, CT-I2-34, CT-I2-41 | Bound Python replays need to confirm toolcache startup, encoding and platform-specific path handling. |

On macOS there is no additional case failure predicted from the stage 2 review fixes. The first run still needs to confirm the netstat table format, repeated listener-check timing, node-pty helper and bundled Darwin authority reader startup, and terminal output and Python or Bash availability for the same hosted PTY and interpreter-dependent cases. On Linux the review commit should add no sorted rows beyond the 12 native CT-W5A-010 rows already documented against run 47673160237. No suite or machine probe was run from this worktree.

## Wave 6

The Windows expectations below come from the tag source. Hosted CI must confirm them on both Node versions.

| Case and arm | Windows inventory | Tag source | Expected Windows observation |
| --- | --- | --- | --- |
| CT-I2-16 live surface events | I1-WS-11 `NM` | `terminal-backend.js:20–27,141–171,204–215,423–505`; `daemon.js:2472–2522` | Native bare-name lookup reaches the private executables. The scripted owner stays connected. The daemon emits one event per fixture after its debounce, with the orphan reporting `gone`, open owner and no reclaim. The mismatch arm pins the tag's event projection using a registered PID and a `ps` witness. The tag's own Windows wraps report a null PTY PID and stop at `missing_expected_pty` before the tty and surface checks (`terminal-backend.js:445–455`). The bound subscriber projects each real event. |
| CT-I2-16 raw-frame fallback | I1-CLI-280 `S` | `cli.js:5842–5875,5904–5910` | The same verified loopback responder drives the exact `raw` and JSON lines. Normal socket close produces the exact disconnect line on stderr and exit 1. |
| CT-I2-21 legacy submit consumption | I1-HTTP-11 `S` | `src/routes/session-actions.js:1403–1436,1629–1683`; `src/mailbox/delivery-runtime.js:2082–2098`; `src/completion-observation.js:106–136`; `daemon.js:1991–2011` | A scripted legacy owner supplies the idle prompt and fresh busy edge after the tag sends CR. The tag reports `pty_cr`, `state_working` and `fresh_busy_transition` for the tracked inject, and the bound tracker emits one observed record. |
| CT-W2C-018 attach carrier | I1-CLI-40 `NM` | `cli.js:4028–4080,4106–4128` | Local, HTTP-peer and ConPTY picker attaches send a GET upgrade with exactly one matching `token` query value and no token headers. The viewer opens the selected room and exits 0 when the responder closes the socket. |
| CT-W2H-025 strict handoff | I1-WS-1, I1-WS-9 and I1-WS-10 `NM` | `daemon.js:349`; `src/principal/http.js:6–9,184–192`; `src/principal/authority-file.js:13–26` | The daemon refuses a valid strict authority file before listening. Exit 1, no signal, empty stdout and the exact stable `Principal trust is unavailable or unsafe` error and `PRINCIPAL_TRUST_UNAVAILABLE` code on stderr. |
| CT-W3H-028 recovery warning | I1-ENV-122 `S` | `cli.js:1073–1085,1890–1914,2485–2489` | ConPTY shows the recovered menu. A separate output-only pipe retains the two banners and one exact warning on stdout between them. |
| CT-W4-009 pending replay | I1-HTTP-79 `S` | `src/routes/session-records.js:332–333,355–369`; `src/mailbox/session-delivery.js:136–169`; `src/peer-forwarding.js:186–230` | A registered fixture HTTP receiver holds the response while the real origin returns HTTP 202 `pending` for the same reservation. The receiver returns a constructed 502. The origin reports `outcome_unknown` and `REMOTE_REFUSED`, and the terminal replay reaches no second receiver write. The named-pipe controls still exercise EOF without a receipt. |

### Windows admissions used by these arms

- **Native terminal witnesses.** Require the admitted suite and live daemon fixture, with only the `cmux` stand-in option and exact, unique, NUL-free argv rows, text streams and bounded exit codes. Create the directory inside the canonical fixture home and reject PATH delimiters. Verify the directory and every file are canonical and owner-only. Check the original directory and file identities, exact directory membership, single links and unchanged source and executable bytes before launch and readback. Compile only the exclusive fixture source to the unoccupied fixture executable path using the fixed, canonical Windows .NET Framework compiler under the bounded Windows tool runner. Require successful, silent completion and a PE header. The executable answers the exact cmux table or the fixed `ps -o tty= -p` form with a positive decimal PID. It opens the existing private log without following reparse points and verifies one link before appending. It launches no commands. The response table is constructed, and the test checks each observed process lookup against its own live child's PID. Only the daemon receives the private PATH entry. The existing bridge selector admission and daemon environment, listener and identity checks still apply.
- **Responder.** Windows attach uses the same admitted verified source daemon and frozen capabilities, private canonical scratch paths, verified loopback listener and runner PID, exact argv, endpoint and token checks, sentinel and state-claim checks, and fixed peer record as the existing responder. The Windows sentinel uses its original live child handle. The picker requires the observed Windows prompt and accepts one fixed selection. Raw bus uses the responder's existing Windows listener and sentinel checks.
- **Prompt pipe.** Require an admitted suite, its live legacy fixture, empty argv, the verified package CLI and the usual fixture port, peer, environment and launcher checks. Use the terminal control's allow-listed environment and fixed EIO switch. Leave stdin open without giving the case an input handle. Bound the wait on actual menu output and close only the owned process.
- **Held HTTP delivery.** Bind an owned HTTP server on literal IPv4 loopback and an ephemeral port. Verify listener ownership and exclude the default port and both daemon ports before registration. Bound startup, request body, receipt observation and teardown. Verify the one incoming POST and exact body before issuing the replay. Keep the response pending through that assertion, then close the owned HTTP connections and server.
- **Strict boot.** Reuse the valid fixture authority, fixed reserved loopback port, vacancy checks, no listening announcement, no state claim, and bounded owned-child capture of the existing strict refusal path.

The seven Windows fixture strings are removed in this wave. There are no proposed Windows policy holds in this change. Integration recomputes manifest totals from the merged manifests.
