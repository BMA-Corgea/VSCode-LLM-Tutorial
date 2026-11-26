# RESUME — Build Tutorials · burn run of Wed 2026-11-25 23:52 → Thu 11-26 05:00 MST (fm-vscode)

> **Read this file first and read it in order. It is written for someone who was not here.** The run folder's untracked copy (`.autodev/foreman/2026-11-25/RESUME.md`) is the same file for the owner.

## NEEDS THE OWNER` for the recap and the overseer. `kb/RESUME.md` is the same file for the public
> repository, with "the owner" in place of his name and without the appendix. Read this one first, in order.

## NEEDS THE OWNER

Road: proof · Rung: applications · Build Tutorials' main branch now carries the re-plan with its safety rules and
tonight's seven landings, so a next release would give an application a stronger, installable VS Code extension to
point to.

1. **Sign off tonight's seven landings at `uat`**: T-23, T-172, T-50, T-182, T-123, T-90 and T-191. Each is on `main` and green on GitHub on every step. The last run is CI 45814070930 on `f85a72c`.
   *Recommend:* accept on the evidence, as the owner did on Nov 11, Nov 17 and in last night's Q23. *If never:* they stay at
   `uat`; the code is on `main` either way.
2. **A next release, when the owner wants one** (public, so it is the owner's call). `main` now carries everything v0.1.0 lacks: the
   re-plan (T-22) and its rules (T-61), T-23, T-90 and T-182, and the step-panel fixes (T-172, T-50, T-123). The
   release rule that blocked T-22 is met: T-182 (the credentials fix) is on `main`.
   *Recommend:* the owner says "cut v0.2.0". The next foreman runs `node scripts/release-draft.mjs <main sha>`, and
   a live stranger check like v0.1.0's, before anything goes public. *If never:* `main` stays ahead of the release.
3. **Two rulings the foreman made tonight, each reversible in one line** (decisions in `.autodev/foreman/2026-11-25/decisions/`):
   - **T-90 (a):** a symbol press on a file over 150 lines or 12,000 characters is refused in words rather than cut. On
     a large repository, some re-plans won't be offered. T-180 (the splice) removes that cost.
   - **T-23 SF4 (a):** a learner who walks on while a re-plan runs gets a refusal and presses again, billed again,
     instead of the re-plan silently dropping steps they walked.
   *Recommend:* keep both.
4. *(Carried)* **T-161, optional:** after a symbol press, the file's own question can't be chosen. **The Marketplace
   and Open VSX, optional:** they need the owner's own tokens. **The CI secret** holds the owner's first name only. *Recommend:*
   leave all three as they are.

## 0 · In one paragraph

Seven tickets landed on `main` tonight, each re-run by the foreman on its exact head (unit, host and screen in a
`git archive` copy), pushed after `push-scan.sh`, and green on GitHub on every step:
- **T-172 `4995620`:** VS Code's focus outline on the step panel, so T-110 is whole.
- **T-23 `9a13594`:** a re-plan never deletes, moves or rewrites a walked step or a learner's file.
- **T-50 `6e54baa`:** a press from a stale step page acts on nothing.
- **T-182 `2469c3a`:** the re-plan never shows the model a linked credentials file.
- **T-123 `1ff1f49`:** the step panel's hold covers git's 30 s bound.
- **T-90 `b55f71b`:** a symbol press shows the model the file as it stands; live check run 3 passed A-D.
- **T-191 `f85a72c`:** no unit file registers a hook that runs around every test of the run (test-only).

The 15 tickets of Nov 17 were accepted on the owner's form's Q23 (GA-35). T-110 was accepted for its Start half, and its
panel half was filed and landed as T-172. **Nothing is unpushed, and nothing is published.**

## 1 · WHAT YOU WILL GET WRONG IF YOU TRUST THIS REPO

1. **"Each tree has its own node_modules, linked from the main checkout."** Not since 2026-11-26. `node_modules` lives
   in the shared store, `~/.cache/foreman-shared/VSCode-LLM-Tutorial/npm-00b09a02df37/node_modules` (the lockfile's
   hash), and every tree, the main checkout too, links to it. VS Code 1.145.2 lives in `.../vscode-test/`. Inside
   `node_modules`, `repo-tour` is npm's RELATIVE link `../../repo-tour`, so the store needs
   `~/.cache/foreman-shared/VSCode-LLM-Tutorial/repo-tour`, a link to the real checkout. Without it every unit, host
   and screen run fails in its root hooks ("no repo-tour package.json found"), and that cost a seat one turn tonight.
2. **"`292 passing, 1 failing` means one test fails."** Here it can mean the run stopped. `dial-check.test.ts:73` and
   `tutor-context.test.ts:96` call `setup()` at file top level, which mocha's TDD UI makes a ROOT hook. A fixture
   rewrite then runs before every test of the run, and one slow write (idle-class I/O on a loaded box) aborts the
   rest. That is **T-191**. The real count for `9a13594` is 2487.
3. **"T-22 and T-110 sit at `monitor`, so they have shipped."** The tracker counts only a terminal ticket as shipped.
   Neither is in any release, so `monitor` stays open. So `tracker next` says "wait" for any ticket filed `--after` them:
   T-23 was, and T-172 was. The dependency's purpose (landed and accepted) is met, so carry on past that "wait".
   Don't pass `monitor` to quiet it: no rollout window has passed for code no release carries.
4. **"`refs/foreman/gate-t172-t23` is a branch."** It is a gate-only commit (`3e51593`, T-172 + T-23 merged, tree
   `0383457`). The foreman pinned it so its gate log's SHA resolves. It was never pushed; `main` `9a13594` has the
   same tree.
5. **"`bigstep.sh` is the Nov 17 one-lock script."** Tonight's is `.autodev/foreman/2026-11-25/instruments/bigstep.sh`.
   It uses three slots, and any big step takes any free one (A-20261126-0226-41db). It waits 150 s after this shop's
   own release and not after anyone else's (A-20261123-1604-8576 puts the wait on the releaser).
6. **"v0.1.0 has the replan."** Still not. v0.1.0 is `1656cf9`. T-22, T-61, T-23, T-172 and the Nov 17 fixes are on
   `main` for the next release, which is the owner's call.

## 2 · HALF-DONE, UNVERIFIED, OR DELIBERATELY PARKED

| what | state | trigger / owner |
|---|---|---|
| T-193 (the words refusing a stale press can restore off screen) | `refine`, rewound on GA-38; branch `feature/T-193-every-press-takes-the-state` at `e73f7dc`, kept, not merged | The next run takes the OTHER shape: the host marks a refusal as new, and the page brings it into view once. Or keep a scroll position per step. The shape the foreman chose loses B's scroll on an ordinary B→A→B round trip (review F1). Keep the S1 screen test, harden it (F2), and pin the round trip. The draft-leak question stays open (`.autodev/handoffs/T-193.md`). |
| T-191's open note | landed (`f85a72c`); the pin checks before-each and after-each root hooks only | A top-level `suiteSetup`/`suiteTeardown` still runs once per run, and one that fails still ends the run: a follow-up if one ever bites. |
| T-180, T-181 (T-90's follow-ups) | `intake` | T-180, the decided-lines splice, removes ruling (a)'s cost on large files. T-181 is a file press's contract; it has run 3's data point (the re-derived `index.js` changed the package's public API: `.autodev/evidence/T-181/data-point-ac12-run-3.md`). |
| T-162 (T-61's AC9: a model following a planted instruction) | `intake` | Still unproven live. T-90 makes D's own file one more place such an instruction is read (T-90 review N10). It needs one live press, kept raw. |
| T-192, T-151, T-161, T-111, T-100, T-150, T-153, T-160, T-170 | `intake` | Below the line. T-192 carries security F2's note: two walks of one repository share step ids. T-151 has bt-ui's measurement note. |
| `refs/foreman/gate-t172-t23` | local ref to `3e51593` | The gate-only commit the foreman's combined gate ran on. Its log cites it. Keep it; never push it. |
| T-182's first three records | signed GA-34 (creation, `intake`, `refine`) on the foreman's instruction, before GA-37 existed | Left as written and noted in the run log. GA-34 doesn't name T-182; GA-37 covers everything from `spec_ready` on. |

**Killed rather than finished:** no gate and no stage. The foreman stopped three of its own slot WAITERS (00:17,
02:22, 02:28) while they waited. None had taken a slot, and each stop was checked (the lock wasn't the foreman's,
and nothing was left running).

## 3 · AUTHORITY

- **GA-34**, tonight's words: T-23, T-172, T-50, T-123, T-90. **GA-35**, Q23 A: the 15 accepts, spent. **GA-36**, Q24 A:
  T-90's ruling and run 3, spent. **GA-37**: T-182. **GA-38**: T-193. **GA-39**: T-191. Each covers building, review,
  landing and pushing `main`, never an accept or a release. `scope_confirmed` is false on all six, because the owner was asleep.
- **Push:** `main` only, after a reviewed landing, with `push-scan.sh` first (GA-16 Q13). Branches stay local.
- **Form:** "One form, then bed", https://claude.ai/artifact/86DL4MbPK3B1hNL8fddr4p (coding-projects-eb's, answered
  06:43 UTC). Q23 and Q24 are spent; read first-hand from the page's state-data.
- **Live calls:** one tonight, AC12 run 3 (4 questions, about $0.22), on its decision record.


## 4 · THE INSTRUMENTS (`.autodev/foreman/2026-11-25/instruments/`, untracked by design)

| tool | refuses / does |
|---|---|
| `bigstep.sh <who> any -- <cmd>` | One big step through tonight's three machine-wide slots: A, B, then C (C only at load under 12 and 12 GB available; none under 8 GB; a "quiet" A blocks B and C). Refuses under 15 GB free disk. Runs the command at nice 19, idle I/O, headless, in a 6G no-swap scope. 150 s back-off after this shop's own release. Only a dead pid's lock is renamed aside; one with no pid file is never touched. **Edit it only by writing a new file and renaming it in:** an in-place edit changes what a waiting bash reads. Re-point `RUNF` for a new run. |
| `gate.sh <ref> <label> [labels]` | The foreman's own check of an exact head: build, typecheck, lint, the full unit suite, then `host` and `screen` with `--code-version 1.145.2`. It runs in a `git archive` copy that links only into the shared store, with `../repo-tour` linked beside it and TMPDIR beside the copy. Writes `foreman-checks/<label>.log` and `-unit/-host/-screen.out`. |
| `accepts-ga35.py [--write]` | Drafts uat.md and release.md for accepted tickets, each citing the ticket's OWN tests in the CI log. It never overwrites an existing file. |
| `clear.py <abs path>…` | Removes scratch by exact path only: under the run's scratch root, born after tonight's boot, never a glob or a root. |
| `push-scan.sh [ref]` | Before any push: the owner's first name, emails, `/home/` paths, token shapes, and tracked ledger files in the outgoing messages and patches. |
| `safe-send.sh <seat> <file>` | `seat send` with delivery proof, refused while a prompt is open. |
| `watch-seats.mjs` | For a Monitor: FOREMAN:/STALLED: lines, unmarked asks, idles, prompts, the meter (coordinator's usage.log), and disk under 18 GB. |

**Known gaps in them:** `watch-seats.mjs` can miss a question phrased another way; `bigstep.sh`'s 30 s retry loses
races to shops that retry faster, which is fair under the rule but slow; `gate.sh` reports a root-hook abort as
"1 failing" until T-191 lands (read the count).

## 5 · THE SHAPE OF THE RUN

- **Two fresh seats** on `opus` (Opus 5.5), effort max. Each ran in its own systemd scope (8G, no swap,
  OOMPolicy=continue), headless, with TMPDIR in the run's scratch:
  - **bt-engine** `a2bf730a-776b-4453-8c0b-9bcb99957982`, in `VSCode-LLM-Tutorial-bt-engine`: T-23, T-90 (refine,
    build, run 3), T-182, T-191.
  - **bt-ui** `eaf85a0c-6d54-42bc-a819-ee5ed31efd5d`, in `VSCode-LLM-Tutorial-bt-ui`: T-172, T-50, T-123, T-193.
  - Each resumes with `claude --resume <id>` in its tree. The Nov 17 seats' contexts (430-450K tokens) were not resumed.
- **Run folder** `.autodev/foreman/2026-11-25/`: `log.md` (every decision with its time), `decisions/` (go-ahead
  quotes, freezes, rulings), `briefs/` (every message sent), `foreman-checks/` (every gate log and GitHub CI log),
  `instruments/`. The decision trace is `.autodev/foreman/decisions.jsonl`.
- **The shared store** `~/.cache/foreman-shared/VSCode-LLM-Tutorial/` (made tonight) holds:
  - `npm-00b09a02df37/node_modules`;
  - `vscode-test/vscode-linux-x64-1.145.2`, the real VS Code, moved there from bt-t30's tree;
  - the `repo-tour` link.
  A wind-down never cleans it.
- **Disk (step 10):** the run's six gate copies were each cleared as their results were recorded. At the wind-down the
  run's scratch folder `~/foreman-scratch/2026-11-25-burn-fm-vscode/` went too (536 MB, two reviewer and fixture git copies
  inside it, after both seats confirmed their evidence was copied out). Its `COPIES` list and the selftest log are in
  `foreman-checks/`. Run use at the end: 0.0 MB; 57.8 GB free. The shared store stays.
- **The board:** `node ~/.claude/plugins/cache/autodev-marketplace/autodev/0.53.0/scripts/tracker.mjs status`.

## 6 · STATE, PASTED FROM THE AUDIT

Run at 04:52 MST, after both seats were idle and before the panes closed. Every gate under "IN FLIGHT" belongs to another
shop (GIMS, GRAMS), not this run. `dirty:1` is `kb/CURRENT-WORK.md` (the tracker's rewrite), committed with this file.
Local-only branches: `feature/T-193-every-press-takes-the-state` (parked on purpose, §2), and from earlier runs
`T-61-before-rebase-2026-11-17` (kept so T-61's old SHAs resolve) and `feature/T-8-package`. Tonight's other branches are merged.

```
── GATES / LONG RUNS STILL IN FLIGHT ─────────────────────────────────────────
  (6 processes, every one another shop's gate or suite; none of this run's. Their command lines are in the run folder's untracked copy.)
  ^ LET THESE FINISH, or record the SHA + command + 'killed, not failed'.

── UNCOMMITTED / UNPUSHED, PER REPO ─────────────────────────────────────────
  UNTRACKED is where work DIES: a ledger-on-disk is untracked until staged, and a
  commit-count check reports clean over it. On this audit's first real use the repo
  showed unpushed:0 with NINE ticket files untracked. Commit your own, then push.
  tracked-dirty you did NOT write belongs to a peer session: NAME it, never commit it.
  VSCode-LLM-Tutorial            [main] dirty:1   untracked:0   unpushed:0

── BRANCHES THAT EXIST ONLY ON THIS DISK (every local branch, not just the checked-out one) ─────────────────────────────────────────
  T-61-before-rebase-2026-11-17         8 commit(s)  <-- NO REMOTE COUNTERPART, exists only on this disk
  feature/T-193-every-press-takes-the-state    3 commit(s)  <-- NO REMOTE COUNTERPART, exists only on this disk
  feature/T-8-package                   1 commit(s)  <-- NO REMOTE COUNTERPART, exists only on this disk
  NOT SEEN: refs/remotes is this disk's CACHED belief about the remote, as of the last fetch.
  This contacted nothing. A branch deleted on the server still reads as backed up here.
  Stash entries are on no remote and are reachable from no branch, so no count above includes
  them: 0 entry(s), and the stack is shared across worktrees.

── PIN vs MAIN (an organ ahead of its pin is a gap someone will 'fix') ─────────────────────────────────────────

── ATTESTATIONS (bare audit: runs nothing) ─────────────────────────────────────────
  (no repin_guard.py here)

── SEAT HOLDS — every one of these must be GONE before the panes close ─────────────────────────────────────────
  none (good)

── WORKER PANES ─────────────────────────────────────────
  no w-* sessions

── INSTRUMENTS STILL ONLY IN A SCRATCHPAD — these die with the session ─────────────────────────────────────────
  none found (either already persisted, or look harder)

── OPERATOR GATES STILL OPEN ─────────────────────────────────────────
  go-aheads recorded: 39
  grants recorded:    0  (0 is fine if that was decided)
  --> list tickets waiting on a human gate with the tracker, and put the FORM URL in RESUME

── done. Paste this whole block into RESUME, then act on every <-- marker. ──
```

## 7 · THE BOARD

- **Landed and pushed tonight**, each at `uat`, each green on GitHub on every step:

  | ticket | merge | CI run |
  |---|---|---|
  | T-172 | `4995620` | 45793871860, with T-23 |
  | T-23 | `9a13594` | 45793871860 |
  | T-50 | `6e54baa` | 45801401697 |
  | T-182 | `2469c3a` | 45804230048 |
  | T-123 | `1ff1f49` | 45807869592 |
  | T-90 | `b55f71b` | 45811185941 |

  | T-191 | `f85a72c` | 45814070930 |
- **Accepted tonight** on GA-35, now at `monitor`: T-72, T-92, T-91, T-141, T-140, T-120, T-22, T-152, T-171, T-122,
  T-154, T-121, T-61, T-110 (its Start half) and T-73.
- **Filed tonight:** T-172, T-180, T-181, T-182, T-190 (closed as a duplicate of T-151), T-191, T-192, T-193.
  **Rewound:** T-193, to `refine`.
- **Tests on `main` `f85a72c`:** unit 2619, host 102, screen 50 (CI 45814070930).

## 8 · WHAT THIS RUN LEARNED

- **A shared slot is fair only if the wait is the releaser's.** Tonight's first script also backed off after other
  foremen's releases, and lost every gap for 30 minutes.
- **Two tickets that share a file can be gated once, as their merged tree,** with each merge's tree checked against
  it. One gate covered two landings exactly.
- **A fix shape the foreman picks to save time can cost the user more than the bug it fixes.** T-193's blind review
  caught it before it landed.
