# Wave 5 cross runner

## macOS admission

The guard runs before loading cases or manifests. Linux keeps the PID 1 and Docker marker checks, the loopback-only interface requirement, the ephemeral range check, and the private `/tmp` tmpfs and no nested mounts checks.

| Check | What it reads |
| --- | --- |
| Operating system | Node's native platform must be Darwin for stage 1. |
| Actions, CI, runner environment, cross-job marker | Separate assertions require `GITHUB_ACTIONS=true`, `CI=true`, `RUNNER_ENVIRONMENT=github-hosted`, and `COMPAT_NATIVE_RUNNER=hosted-disposable`. |
| Real account state and configuration | `os.userInfo().homedir` comes from the OS account database. Resolve it and reject any filesystem entry, including a dangling link, at `.telepty` or `.config/aigentry-telepty`. Other accounts and custom state paths are outside these two probes. |
| Process exclusion | `/bin/ps -Aww` supplies PIDs and command text. Require a recognized row format, the runner's own PID in the table, and no recognizable telepty executable, title or package path. A renamed or disguised executable can evade a name scan, and the snapshot can change after the probe. Tag daemon title: `daemon.js:686–688`, inventory I1-INSTALL-26. |
| Default TCP port | `/usr/sbin/netstat -an -p tcp` supplies the machine's TCP table across IPv4 and IPv6. Validate its headings and every row, then reject any LISTEN at 3848, including wildcard and non-loopback addresses. The table is a snapshot. |
| Service descriptors | Enumerate the account's LaunchAgents and the local and system LaunchAgents and LaunchDaemons directories. Match descriptor names and decoded `.plist` content using `/usr/bin/plutil`; directory, read and decode errors abort. This checks recognizable names and contents in those directories. It cannot identify an indirect launcher with an unrelated name and arguments, a loaded-only job, or another user's private LaunchAgents. |
| Ephemeral TCP ranges | `/usr/sbin/sysctl -n` reads the default, high and low port ranges in `net.inet.ip.portrange`. Require six valid port values and reject 3848 in any interval. |
| Scratch | Resolve and check the absolute `RUNNER_TEMP` directory; create a fresh directory with umask 077, remove inherited ACLs, check the canonical path, UID and mode 0700, and create the runner home, temp and cwd inside it. Fixture homes, temp and cwd are further descendants. The native fixture and PTY entry points require an admitted suite. |

For a production machine with a real-home state directory, a recognizable telepty process or port 3848 in use, each corresponding machine check would independently reject admission. Local invocation was intentionally skipped.

Fixture child start identity comes from the owned PID's C-locale UTC `ps lstart` output, with a checked format and parseable date. This has one-second resolution. The global TCP table must show one listener for the expected port, IPv4 and exactly 127.0.0.1. `/usr/sbin/lsof -Fpn` must then identify one matching listening socket for the specific child PID. Missing commands, nonzero status, stderr, timeouts and unrecognized output cannot satisfy either identity check. The offline fixture likewise refuses any listener at its assigned port in either address family. The existing daemon state claim, ephemeral port exclusion, metadata, instance identity, URL, admissions and child ownership checks remain in force.

### What the hosted cell does not isolate

The environment markers are not proof of where the run happens and can be reproduced by hand. They only keep the suite from starting by accident. What protects a machine in use is the set of fail-closed machine checks: no telepty process, nothing on 3848, no `.telepty` and no `.config/aigentry-telepty` in the real home, and no telepty service descriptor, within the inspection limits above. On a clean machine with none of those, a run stays inside a scratch root and loopback. The hosted VM has outbound networking. The fixture keeps its loopback restrictions and disables tailnet auto-discovery. The runner clears inherited `TELEPTY_*` and `AIGENTRY_*` names and uses explicit child environments. The job has `contents: read` and passes no secrets. The filesystem, process and port checks do not reserve the machine against another process starting later.

## Cases and gap rows

The tag expectations in this table are derived by reading, first confirmed by CI.

| Case and gap | Hosted assertion | Cells required before removing gap |
| --- | --- | --- |
| CT-W2C-009#gap1 | Missing-PID and live-PID CLI diagnostics both return `unknown`, `scheduler_state_unavailable_on_platform`, `unsupported_platform` and an observation time. Existing Linux scheduler vocabulary stays pinned. See `src/diagnostics/process-state.js:8–18` and I1-CLI-146. | macOS and Windows, both Node cells |
| CT-W2H-029#gap1 | Same scheduler response through HTTP, with both observations captured and live process presence checked independently. See `src/diagnostics/process-state.js:8–18`. | macOS and Windows, both Node cells |
| CT-W5A-010#gap2 | Exact opt-in `allow-check` emits `ALLOW_CHECK_CREDENTIAL_REFRESH_UNSUPPORTED`. `allow` exits 1 with empty stdout and the exact native platform refusal on stderr. The credential directory and session are absent. Unset and non-exact opt-in still exercise the wrapper. See `cli.js:2367–2370,3003–3010` and `src/session-credential-channel.js:15–20`. | macOS and Windows, both Node cells |
| CT-W5B-007#gap1 | On macOS the signed discovery assertions still pass, and after orderly hub shutdown the audit file is absent. The backend rejects its write internally. See `src/broker/audit-storage.js:7–10,45–46`, `src/broker/hub.js:46,160–166` and `src/audit/inject-log.js:203–221`. | macOS and Windows, both Node cells. Windows audit writes may be unreachable because the tag's authority reader can refuse earlier. |
| CT-W5B-008#gap1 | On macOS the routing, receipt, broadcast and reply assertions still pass. The same orderly shutdown and audit-file absence check covers their audit batch. | macOS and Windows, both Node cells, subject to the same Windows prerequisite. |
| CT-I2-41#gap1 | Existing CLI attach/title and status captures and bound Python fallback replay remain required. No added assertion exercises the native Swift attach selector or its status fallback. The presence of a hosted cell alone does not close this gap. | macOS, both Node cells, with real selector and status fallback evidence |

CT-I2-24 captures the owned bridge's actual `ps` command on macOS. Both bridge verbs should show the expected executable, verb, flag, ID and command, using whitespace-free fixture words, and yield the existing consumer match decisions. Linux continues to capture the NUL-delimited command line.

No runtime cells removed. Gap counts before and after are 73 open gaps, including all six `other-os`, plus one pending case. The seven candidate-only arms remain in the manifest. Removing a gap is an integration step after CI.

## Linux comparison and fetch list

The Linux TCP table, inode ownership, start tick, scratch allocation, container checks and results projection are unchanged. Linux branches of the updated cases retain their existing assertions. The expected difference from run 47673160237 is confined to the following new `not measured` rows from the approved credential refusal cells: `CT-W5A-010`, `CT-W5A-010#gap1` and `CT-W5A-010#gap2`, each on `macos/node20` and `macos/node26.13.0`. No existing sorted row should change or disappear.

The shared fetch script moved everything from the `base=` assignment through the last file name. Removing the workflow's ten-space indentation gives an empty diff against that portion of the script. The caller supplies the same snapshot directory. The existing consumer loader checks the same hashes.

The first macOS CI run may expose node-pty spawn-helper packaging under `--ignore-scripts`, Xcode Python availability, and tag tests that assume GNU tools or Linux terminal and signal bytes. The packaged Darwin authority reader must load for the broker audit controls to reach their signed requests. The production-exclusion parsers and exact result agreement require hosted review and CI.

## Matrix freeze review

Inventory cells below are macOS / Linux / Windows. Each listed platform represents both Node versions. The agreement column flags omitted S or NM cells for the freeze discussion and treats NB as a possible refusal control. Only CT-W5A-010 adds cells in this work. Its NB refusal on both native platforms is supported by Inventory 1 lines 514–516 (I1-ENV-90–92), 620 (I1-FILE-23), 738 (I1-ENV-137), and 758 (I1-FILE-38).

| Case | Inventory rows grouped by OS cells | Declared platforms (stage 1) | Agreement |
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
| CT-W5A-010 | I1-ENV-90, I1-ENV-91, I1-ENV-92, I1-ENV-137, I1-FILE-23, I1-FILE-38 (NB/S/NB) | Linux and macOS | macOS NB refusal approved, Windows pending stage 2 |
| CT-W5A-011 | I1-ENV-67 (S/S/S) | Linux | macOS and some or all Windows S cells omitted |
| CT-W5A-012 | I1-CLI-80, I1-CLI-81, I1-CLI-82, I1-CLI-83, I1-CLI-84, I1-CLI-85, I1-CLI-86, I1-CLI-237, I1-CLI-238, I1-CLI-239, I1-CLI-240, I1-CONFIG-9, I1-FILE-24 (S/S/NB)<br>I1-CLI-87, I1-CLI-241, I1-CONFIG-10 (NM/S/NB)<br>I1-FILE-7 (NB/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-013 | I1-CLI-11, I1-CLI-162, I1-CLI-163, I1-CLI-164, I1-CLI-255, I1-CONFIG-21 (S/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-014 | I1-ENV-80 (S/S/NB) | Linux | macOS S or NM omitted |
| CT-W5A-015 | I1-ENV-138, I1-ENV-139 (NB/S/NB) | Linux | Agrees for the built feature |
