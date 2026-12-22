# What stands between today and the gate

The gate is **two full passes of one revision on macOS, Linux and Windows
with no required row missing**. This register says what is open, who or what
can close each row, and which rows were closed here.

## The recount

From the manifests in this folder, not from a prior note. 215 cases.

| | count |
| --- | --- |
| cases in all manifests | **215** |
| cases with no implementation (pending) | **3** — `CT-I2-47`, `CT-INS-07c`, `CT-INS-07e` |
| gap rows (`CASE#gapN`) | **54** |
| candidate assertions | **3** |
| open rows in total | **60** |

Gap rows by kind: policy 15, second-machine 10, candidate-only 9, class-d 8,
non-public 5, person 4, other-os 3. This reproduces the main manifest's own
`counts.gaps` exactly, and a case now asserts that it keeps doing so.

**Against the earlier note.** A record of the Windows projection speaks of
41 unmeasured and 10 candidate-only. That is a Windows-only count with its
own convention — gap and parent IDs counted separately. Filtering the
manifests to rows a Windows cell carries, and not scoped to another system,
reproduces five of its figures exactly: policy 13, second-machine 10,
non-public 5, person 3, pending 3. It differs on two: I count class-d 3 and
other-os 3 where the note has 5 and 2, a total of 40 against its 41, and 7
candidate-only against its 10. The convention that produces its split is in
the projection, not in the manifests, so I do not claim the two counts are
the same number read twice — the difference is one row in the class-d /
other-os labelling and three in how candidates are attributed, and it is
listed here so whoever owns the projection can settle it.

Branch-wide the figures are 54 + 3 + 3 = **60**, and that is what this
register answers.

Per row, with runner and closer: `REGISTER-G2-rows.md`.

## Who or what closes each kind

| kind | rows | needs a port or a service? | closer |
| --- | --- | --- | --- |
| policy | 15 | no — but no test can decide them | the harness brief's owner. Each names a rule that forbids the measurement: no product-module import, no bind of 3848, no signalling, no TLS block, binding-only replay. Changing the rule is a decision, not a case. |
| second-machine | 10 | yes, a second host | a second host or a stand-in fixture |
| candidate-only | 9 | no | the candidate build becoming a tag. Nothing on the tag to measure. |
| class-d | 8 | yes, a service manager | a hosted runner with launchd, systemd or Task Scheduler (G2 item 5) |
| non-public | 5 | no, but needs a source | the consumer owner, by making the source available for bound replay |
| person | 4 | yes, a human at a surface | a person at a GUI, window list or recipient UI |
| other-os | 3 | yes, that runner | a hosted runner of that system |
| pending (3) | 3 | yes | each is held by a service manager or a non-public consumer: `CT-INS-07c` Task Scheduler, `CT-INS-07e` native Windows class D, `CT-I2-47` a non-public consumer plus held native branches |

**Not one of the sixty can be closed by a test in this repository.** Each
needs a port, a service, a second host, a person, a non-public source, a
candidate build, or a decision. Saying so is the honest answer; writing a
case body for a Windows Task Scheduler arm that cannot be run here would be
a claim, not evidence.

## What was closed here, tests only

One row that is **not** in the sixty, and is the reason the sixty cannot yet
be judged: **the branch had no oracle for the gate itself**. Every exit model
recorded so far reads failures, or a summary somebody wrote. A reviewer's
measurement found that each such model would falsely accept 7 of 8 malformed
coverage reports, and that no exact oracle was staged.

`g2-gate.mjs` is that oracle, and `g2-gate-cli.mjs` is how the workflow asks
it. It is a function of the rows a run already writes (`results.jsonl`) and
the manifests. No port, no service, no product module, no loosened
expectation: the only verdict that passes is two complete passes of one
revision covering the three systems, with every required row passed.

Refused, each in its own word and each with a case: no runs at all, one pass
instead of two, a system with no complete pass, a missing row, a duplicate
standing in for a missing row, a repeated row in an otherwise complete run,
a row from another revision, a run of a revision nobody asked about, a row
that was not measured, a failed row under a clean summary, a candidate row
counted as a pass, a gap row counted as a pass, and a row nobody asked for.

A case with no implementation is **not** counted as a required row — nobody
can measure a case that does not exist — and is reported as open instead, so
it cannot pass by being absent from both lists.

`g2-coverage.test.mjs` pins the recount above against the manifests, so this
register cannot drift from them, and checks that every manifest entry names
rows, names runtime cells, says what it asserts when it is implemented, and
labels every gap with a known kind.

## The hosted rows, in the branch's workflow form

`.github/workflows/compat.yml` gains one job, `g2-gate`. It needs the six
evidence-producing jobs, runs the gate's own cases before trusting its
verdict, downloads every artifact and judges it against the revision under
test, failing with the reasons named. The existing native job already runs
`repetition: [1, 2]` — the two passes — for its four cases; the new job is
what turns those passes into a verdict instead of a file somebody reads.

The hosted rows themselves stay open until their runners exist. They are
listed with their runner in `REGISTER-G2-rows.md`, and the gate names every
one of them in its refusal rather than letting a run look complete.
