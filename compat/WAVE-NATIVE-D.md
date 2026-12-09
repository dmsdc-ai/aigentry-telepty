# Native class D on macOS

The native job uses one disposable GitHub-hosted VM per case, Node version and
repetition. A separate job requires one passing control per cell in both
repetitions, rejects duplicate keys and compares the sorted projections.
Budget per VM is 20 minutes, comprising 10 for inputs, six for the case step
and four for checkout, setup and upload.

## Admission

Both native entry points verify a GitHub-signed OIDC token before host inspection
or writes. Only the native job on the approved compatibility branch can request
that token. Admission checks the repository, workflow, commit, run, attempt,
check-run ID, audience, time bounds and hosted-runner claim. An unavailable or
invalid proof ends the step before installation.

All executable entry points require the hosted runner markers and the native
class-D opt-in before preparation or use of the subject. Class H rejects that
opt-in. Class D calls the shared native admission before screening the actual
account home, inherited PATH, matrix npm global root and tag cleanup candidates.
Before the shared production exclusions or npm inspection, native class D
requires the account and home from the OS account database, a bounded parent
walk to PID 1 with a live `Runner.Worker` ancestor, and canonical hosted runner
directories. npm root inspection is offline, disables logs and update checks,
and directs its cache to the null device.

| Expected hosted value | Public documentation or source path |
| --- | --- |
| Account `runner` and its home `/Users/runner` | `actions/runner-images/README.md` describes the hosted macOS images. The account and home literals are assumed, first CI run confirms. |
| Worker executable basename `Runner.Worker` | `actions/runner/src/Runner.Worker/Runner.Worker.csproj` identifies the worker project. Its presence in the hosted shell's ancestry is assumed, first CI run confirms. |
| `RUNNER_TOOL_CACHE` at `/Users/runner/hostedtoolcache` | GitHub Actions documentation, `content/actions/reference/workflows-and-actions/variables.md`, describes the variable. The macOS path literal is assumed, first CI run confirms. |
| `GITHUB_WORKSPACE` and `RUNNER_TEMP` below `/Users/runner/work` | `actions/runner/src/Runner.Worker/PipelineDirectoryManager.cs` and `actions/runner/src/Runner.Worker/TempDirectoryManager.cs` describe placement relative to the work directory. The hosted macOS work root is assumed, first CI run confirms. |

| Reading | Required condition |
| --- | --- |
| Account home | No `.telepty` or telepty configuration at the account home. Presence alone disqualifies state. The effective home agrees with the account home, the account is unprivileged, and LaunchAgents parents are canonical directories. |
| Process census | Shared hosted process exclusion plus the installer cleanup spellings. The cleanup case checks the same census again before the installer sweeps and allows only its identified fixture PIDs. |
| TCP | No listeners on the case or closed proxy ports, IPv4 or IPv6, and all three ports outside the kernel's ephemeral ranges. |
| Launch jobs | Shared descriptor and loaded label scan covers both `com.aigentry.telepty` and `com.aigentry.telepty-broker`. Shared admission also requires complete system and GUI domain readings without a telepty job or conflicting daemon environment before preparation writes. |
| Install footprint | No tag bin or installer name in inherited or fixed PATH directories, no matching npm package in the effective global root or the scanned prefix roots, a canonical runner temp directory and Node from the runner tool cache. |
| Network addresses | No non-loopback IPv4 address in the CGNAT range that activates the tag's automatic tailnet bind. |
| Subject and listener | Verify the archive SHA-256 before extraction and case commands, check installed bin realpaths and version, check the registry listener, and pin each daemon by the TCP listener owner, daemon claim, authenticated common metadata and process start time. For launchd also match the manager's live PID. Command text is used by the exclusion census only. |

Admission captures counts and kinds. Named preconditions preserve the matrix
Node and manager readings when CI cannot prepare the image, read the GUI
domain and its environment blocks, register an agent or establish its daemon's
listener. The tag's immediate launchd PID check and postinstall version wait
have distinct failure notes. The installer
cases compare the emitted plist bytes. The shell installer's PATH resolves the
matrix Node because the guarded preparation links it under the first directory
when that is possible. Preparation refuses a regular file or directory and
stages a verified replacement before atomically swapping an existing link.
It keeps a rollback link until the final executable and version are verified.
The tag's public daemon metadata and diagnostics
have no Node runtime field, so the runtime evidence is the resolved executable,
the observed LaunchAgent and its verified daemon identity.

The account home in this VM belongs to the one case. Real launchd can use it
with the tag's unmodified environment. The npm prefix, npm cache, inputs and
stand-ins are in private scratch. No install writes to npm's real global root.
The preparation step fetches the pinned npm tarballs by name, version, URL and
SHA-512 integrity. Test npm uses only the loopback registry, and its accepted
requests appear in the wire evidence. Package-manager and network-tool names
on the direct case process PATH resolve to inert recording executables.
Proxy-aware direct case processes see a closed loopback destination for
external traffic. The VM network stays available to GitHub Actions and this
does not impose an OS firewall on arbitrary traffic or on launchd's processes.
The tag's installed subject and the case's local endpoint are sufficient for
the measured actions. Service uninstall on the installer arms exercises the
real manager. VM teardown owns cleanup if a precondition or assertion fails.

## Cases and result ownership

| Case | Tag expectation |
| --- | --- |
| CT-INS-07a | Global install by name, non-TTY skill skip, tag LaunchAgent bytes and registration. Reinstall replaces the daemon and the installer sweep stops the second daemon on its distinct port. `install.js:41–49,100–137,192–215,274–322`. |
| CT-INS-07d | The missing-npm input selects bare `brew install node`. The actual install and reinstall run npm by name and write and load the fixed-PATH agent. The second daemon stops and the primary is replaced. `install.sh:6–14,36–47,83–113`. |
| CT-INS-06b | An unregistered descriptor and a constructed older endpoint provoke the actual postinstall ownership refusal. The old endpoint keeps answering with the same identity. `scripts/postinstall.js:216–221` and `src/supervisor.js:57–62,176–195`. |
| CT-INS-06e | A real, non-KeepAlive LaunchAgent initially runs a constructed older endpoint. Its descriptor uses a fixture Node launcher and the canonical installed CLI arguments. Only the manager starts that job. A subsequent start runs the installed tag. Assert the tag hook's confirmation and the real daemon's new identity. `scripts/postinstall.js:216–260` and `src/supervisor.js:176–195,250–267`. |

`executionOS` lists the OSes with an executable class-D case. Existing
entries retain the same Linux meaning when the field is absent. Baseline and
cross retain the explicit Linux and Windows holds for the two native-only
service cases. Native class D owns the four macOS control keys and their
applicable derivative rows; the Linux shard selector still selects the same
21 case IDs and does not emit placeholders for those assigned macOS keys.
Native failure rows keep a fixed precondition note or a generic failure note.
Tool output and daemon identity remain in the wire captures.
