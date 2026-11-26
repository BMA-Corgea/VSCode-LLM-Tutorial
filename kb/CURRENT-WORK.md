# vscode-llm-tutorial — CURRENT WORK

Present tense only. Updated at EVERY handoff (see the handoff procedure).
Target size: ~2 pages. The live edge is never pruned; the recent past keeps
~15 items or ~30 days, one line each with the WHY; anything older is dropped
here and found via the reference table below.

## Live edge

> **The burn run of 2026-11-25/26 ended cleanly at 94% of the week: read [`kb/RESUME.md`](RESUME.md) first.**
> Seven tickets landed and are pushed, each green on GitHub on every step. They are T-23, T-172, T-50, T-182, T-123,
> T-90 and T-191; `main` is `f85a72c` (unit 2619, host 102, screen 50). All seven wait at `uat` for the owner's accept.
> The fifteen of Nov 17 were accepted on the owner's form. **v0.1.0 (`1656cf9`) is still the only release.** `main` now
> carries the re-plan with its safety rules for the next one, which is the owner's call. This note supersedes "Where
> that stands" and "Waiting on" below, which still describe September.

<!-- What is in motion right now: one line per active ticket/effort —
     what, why, where it stands, what is next. Never pruned while live.
     NOTE: the tracker regenerates the terse `- **T-N** (type) — title — stage`
     lines below on every stage change. Do NOT hand-write prose onto those lines;
     it gets clobbered mid-sentence. Narrative goes under "Where that stands". -->


### Where that stands

**Every work ticket is complete. T-1…T-8 and T-11…T-13 have shipped; T-9, T-10 and T-14 are
direction/deferred.**

**T-8 (package and publish) MERGED at `424fcec`** — the `.vsix` now carries the core, so the
extension installs for someone with no repo-tour checkout beside them. It was 11 files with no
`node_modules`; it is **152 files / 6.57 MB** with `repo-tour/dist`, `web-tree-sitter` and 36
`.wasm` grammars. AC1 PROVEN on **both** VSCodium and a real VS Code 1.136.1. Full account:
`.autodev/handoffs/T-8.md`.

**NOTHING IS PUBLISHED AND NO REGISTRY TOKEN EXISTS.** The publish steps are dry-run only, and the
script **refuses** when a credential is present unless two separately-sourced, version-bound
confirmations are given. Publishing remains the owner's act.

**`main` is 2 commits ahead of `origin/main`, and they are T-8's.** The push authorisation was
scoped to T-12 and T-13 (pushed at `8bb1f5b`) and does not stretch to T-8 — **ask before pushing**.

**T-9 (Mode A) and T-10 (divergence) are at `dir-scope`**, unblocked by the sponsor's decision form
of 2026-09-07 23:42 UTC (GA-8). Mode A's acceptance criterion is now mechanical and lives in T-9's
spec as **AC-A1**: same idea, answers differing at exactly one decision D → the steps downstream of
D differ **and** the steps independent of D do not. T-1 §9 gained **criterion 3a** for it, and
criterion 3 is now marked **(MODE B ONLY)**. What AC-A1 does *not* cover — whether the plan is any
good — is stated at length rather than implied.

**T-14 (undo a divergence)** filed at `intake` as the sponsor's deferral, carrying the observation
that undo and the deferred replan diff need the same substrate.

**Test baseline on `main`: 1248 unit + 75 vscode-test.** It was 479 + 50 when T-6 began.

- **T-14** (feature) — Undo a divergence — return to the pre-divergence plan — intake
- **T-18** (feature) — Asking before showing — the decision comes before its code in a Mode A walk — intake
- **T-20** (feature) — The idea path — the start screen's idea box builds a Mode A plan — intake
- **T-60** (bug) — A Claude reply's input token count leaves out cached input — intake
- **T-22** (feature) — The replan — after a divergence the remaining steps follow the learner's choice — monitor
- **T-81** (bug) — The unit and screen suites leave about 390 temp folders per run in /tmp and nev… — monitor
- **T-40** (feature) — Codicons in the webviews, and waiting states that move — monitor
- **T-80** (bug) — T-15's folder-picker screen test fails on clean main: the press after a failed … — monitor
- **T-71** (bug) — After a failed build the same form is refused as 'not empty', with no word that… — monitor
- **T-100** (bug) — Every vscode-test host run leaves a dead vscode-git-*.sock in XDG_RUNTIME_DIR — intake
- **T-70** (bug) — Cancel during 'asking about each decision…' does not stop the model calls — the… — monitor
- **T-72** (bug) — A .gitattributes committed as a symlink to /dev/zero makes repo-tour's read end… — monitor
- **T-82** (bug) — CI has been red since Sep 8: a newer git (2.56) no longer prints the index.lock… — monitor
- **T-52** (feature) — The Start form's fields: the theme's placeholder colour and focus outline — monitor
- **T-93** (bug) — A re-plan question cancelled in flight is paid for twice: its late answer is ne… — intake
- **T-94** (techdebt) — Derived trees: a lifetime cap of 200 files per plan, and orphan trees never pru… — intake
- **T-111** (techdebt) — native-polish.test.ts's CSS-rule helpers squeeze out every space, so a selector… — intake
- **T-51** (bug) — Previous and Next at the ends of the plan are enabled and answer nothing — monitor
- **T-83** (bug) — On GitHub's runner the step panel's Check my work verdict ends below the panel:… — monitor
- **T-130** (bug) — T-30's committed-cache test leans on the core following a link out of the tree — monitor
- **T-131** (bug) — CI's install-and-activate step fails on VS Code 1.146.0: no exthost.log is prod… — monitor
- **T-92** (bug) — The dial and the tutor read a taught step's file from an attacker-chosen refere… — monitor
- **T-140** (feature) — A release a stranger can install: the CI-verified .vsix on a draft GitHub relea… — monitor
- **T-141** (bug) — A stranger's first run reads an internal ticket number on the Start form, and l… — monitor
- **T-91** (bug) — The Start build writes request.json and plan.json through a linked .repo-tour/b… — monitor
- **T-61** (feature) — Model-written code runs as the learner: tell them first, and decide which built… — monitor
- **T-160** (feature) — The tutor, the detour and the Start build hand a repository's content to a prov… — intake
- **T-170** (bug) — verify:install with no display leaves its virtual display's scratch in TMPDIR o… — intake
- **T-150** (bug) — A Resume builds the repository a marker file names, on a prompt that names only… — intake
- **T-161** (feature) — After a symbol press, the file's own file-level question can no longer be chose… — intake
- **T-120** (bug) — A Resume or Discard the reload declines does nothing and says nothing — monitor
- **T-151** (techdebt) — T-13's subprocess-scan test walks the whole working tree, so a .vscode-test ins… — intake
- **T-23** (feature) — The walked prefix and the learner's disk — a replan never touches either — uat
- **T-171** (bug) — A build whose questions to the model all failed says it is done, and the strang… — monitor
- **T-122** (bug) — A reload during a build's clone offers to Resume the previous build's request, … — monitor
- **T-152** (bug) — pressNotificationButton clicks the first 'Build Tutorials' notification, which … — monitor
- **T-73** (bug) — A second Check my work with nothing changed leaves the panel exactly as it was:… — monitor
- **T-153** (bug) — Keyboard focus leaves the pressed button whenever a press repaints the panel — intake
- **T-154** (bug) — AC6 reads the bookmark the moment the page says Building, but T-122 writes it a… — monitor
- **T-121** (bug) — A build's heartbeat is a wall-clock time compared across clocks: a clock ahead … — monitor
- **T-162** (feature) — T-61's follow-up: the code review's open notes, and AC9's unanswered question (… — intake
- **T-110** (bug) — The Start form's checkbox, radios and skin picker show no focus outline under S… — monitor
- **T-172** (bug) — The Current Step panel's dial radios and skin picker show no focus outline unde… — uat
- **T-90** (feature) — A symbol press rewrites its whole file from the decision alone: show the code q… — uat
- **T-180** (feature) — A symbol press asks for the decided lines only and splices them in, so a file p… — intake
- **T-181** (feature) — A file press is shown the file's contract, not its body; and so is a second pre… — intake
- **T-50** (bug) — A press from a stale step page acts on the step the learner moved to, on every … — uat
- **T-192** (bug) — A step whose id the page cannot read back exactly (a CR, a NUL, a non-string id… — intake
- **T-123** (bug) — The step panel's hold (T-83) misses a refusal that comes over 20 s after the pr… — uat
- **T-182** (bug) — A code question shows the model a file it builds on that is a link to a credent… — uat
- **T-193** (bug) — The words refusing a stale press can come back off screen when the current step… — gate
- **T-191** (techdebt) — Two unit files call setup() at top level, so mocha runs their fixture writes be… — uat

## Waiting on

<!-- Holds: "waiting at <gate> on <keyholder> since <date>, ping sent to
     <channel>" — no session should discover a hold by archaeology (ruling 24). -->
- Nothing is waiting on a human right now. T-4…T-8's `spec_ready` gates were all cleared
  2026-09-05 on the owner's go-ahead GA-1; the five "waiting at spec_ready" lines that stood
  here were stale against the tracker. T-4 is **building** (resumed 2026-09-05 on go-ahead
  GA-3); T-5…T-8 sit at `plan` — unstarted, not blocked. The next human stop is T-4's
  **accept** gate.
- **T-22** — waiting at spec_ready on human:owner since 2026-11-08
- **T-81** — waiting at spec_ready on human:owner since 2026-11-11
- **T-40** — waiting at spec_ready on human:owner since 2026-11-11
- **T-80** — waiting at spec_ready on human:owner since 2026-11-11
- **T-71** — waiting at spec_ready on human:owner since 2026-11-11
- **T-70** — waiting at spec_ready on human:owner since 2026-11-11
- **T-72** — waiting at spec_ready on human:owner since 2026-11-11
- **T-82** — waiting at spec_ready on human:owner since 2026-11-11
- **T-52** — waiting at spec_ready on human:owner since 2026-11-11
- **T-51** — waiting at spec_ready on human:owner since 2026-11-11
- **T-83** — waiting at spec_ready on human:owner since 2026-11-12
- **T-130** — waiting at spec_ready on human:owner since 2026-11-12
- **T-131** — waiting at spec_ready on human:owner since 2026-11-12
- **T-92** — waiting at spec_ready on human:owner since 2026-11-17
- **T-140** — waiting at spec_ready on human:owner since 2026-11-17
- **T-141** — waiting at spec_ready on human:owner since 2026-11-17
- **T-61** — waiting at spec_ready on human:owner since 2026-11-17
- **T-91** — waiting at spec_ready on human:owner since 2026-11-17
- **T-120** — waiting at spec_ready on human:owner since 2026-11-17
- **T-23** — waiting at spec_ready on human:owner since 2026-11-18
- **T-171** — waiting at spec_ready on human:owner since 2026-11-18
- **T-122** — waiting at spec_ready on human:owner since 2026-11-18
- **T-152** — waiting at spec_ready on human:owner since 2026-11-18
- **T-73** — waiting at spec_ready on human:owner since 2026-11-18
- **T-154** — waiting at spec_ready on human:owner since 2026-11-18
- **T-121** — waiting at spec_ready on human:owner since 2026-11-18
- **T-110** — waiting at spec_ready on human:owner since 2026-11-18
- **T-172** — waiting at spec_ready on human:owner since 2026-11-26
- **T-90** — waiting at spec_ready on human:owner since 2026-11-26
- **T-50** — waiting at spec_ready on human:owner since 2026-11-26
- **T-182** — waiting at spec_ready on human:owner since 2026-11-26
- **T-123** — waiting at spec_ready on human:owner since 2026-11-26
- **T-193** — waiting at spec_ready on human:owner since 2026-11-26
- **T-191** — waiting at spec_ready on human:owner since 2026-11-26


## Known landmines (not bugs today; they bite on a named trigger)

<!-- Things deliberately LEFT unfixed, each with the condition that makes it real.
     Never prune one silently: the point is that the next person meets it here
     rather than re-discovering it the hard way. -->

- **`feature-regulated@v1` has an unwired role.** Its `compliance-review` stage names the role
  `compliance-officer`, which resolves in no tier — not the client roster, not the plugin
  roster, not the catalog — so the stage would run on a **generic fallback agent** with no
  compliance instructions. `/autodev:doctor` reports it as the standing `pipelines.wiring` WARN.
  **Harmless right now** because nothing here targets that pipeline: every ticket runs on
  `feature@v1` or `direction@v2`.
  **TRIGGER — the moment any ticket targets `feature-regulated`, `compliance-officer` must be
  wired or the stage pruned.** Shipping a regulated ticket through a generic fallback would put
  a compliance stamp on work no compliance seat ever read.
  Left deliberately unfixed and deliberately un-pruned 2026-09-07 (foreman agent, on the owner's
  standing authority): pruning it would delete the fact that the preset exists, which is the
  knowledge this entry is protecting.


## Recent past (~15 items / ~30 days)

<!-- One line per completed item, WITH the why. Newest first. Prune from the
     bottom; the permanent record lives in tickets, events.jsonl, and wiki. -->
- 2026-11-26 **T-190 CLOSED duplicate** — T-13's subprocess scan reads every source file under the tree root, so in a sea…
- 2026-11-08 **T-41 COMPLETE** — Move the Skin picker out of the title row, on every webview at once
- 2026-11-08 **T-19 COMPLETE** — Determinism and the responsiveness test — AC-A1 made runnable
- 2026-11-08 **T-43 COMPLETE** — T-16's ride-alongs: the tutor box on input tokens, Forget out of the ask row, S…
- 2026-11-08 **T-42 COMPLETE** — Drive the Current Step view in a real Extension Development Host and read back …
- 2026-11-08 **T-44 COMPLETE** — The owner's call: mark the author's chosen option with a selection colour inste…
- 2026-11-08 **T-17 COMPLETE** — The derivation engine — an idea becomes a plan the walk already renders
- 2026-11-08 **T-30 COMPLETE** — Building the plan freezes the extension host while the repository is read — eve…
- 2026-11-08 **T-21 COMPLETE** — Choosing the road not taken — the author's alternatives become choosable
- 2026-11-05 **T-16 COMPLETE** — Native polish — the four webviews and the commands look right in every theme an…
- 2026-11-05 **T-15 COMPLETE** — Pressing 'Build the plan' with a blocking problem changes nothing on screen — t…
- 2026-11-05 **T-10 COMPLETE** — Divergence — follow the author or diverge, and replan the remainder
- 2026-11-05 **T-9 COMPLETE** — Mode A — idea-first: a Socratic plan from first principles and simple shapes
- 2026-09-08 **T-8 COMPLETE** — Package and publish — .vsix, Marketplace and Open VSX
- 2026-09-07 **T-13 COMPLETE** — realGit spawns git with no timeout — the last unbounded member of the cost-and-…
- 2026-09-07 **T-12 COMPLETE** — reproduceFiles copies a reference repo's agent config and secrets into the lear…
- 2026-09-07 **T-7 COMPLETE** — The detour — an unrelated worked example, in real tabs, that leaves nothing beh…
- 2026-09-07 **T-6 COMPLETE** — The tutor — sql-gauntlet's pattern through repo-tour's brain, one transcript pe…
- 2026-09-06 **T-5 COMPLETE** — The dial — manual, scaffolded, automated — with the structural check and a comm…
- 2026-09-06 **T-4 COMPLETE** — The walk — decision tree, step panel, editor driving, and progress that survive…
- 2026-09-05 **T-11 COMPLETE** — The owner's name leaves the public repo
- 2026-09-05 **T-3 COMPLETE** — The start screen, shared skins, and building the plan with resume
- 2026-09-04 **T-2 COMPLETE** — Extension skeleton, core attach, and a doctor that proves the host can run it
- 2026-09-04 **T-1 COMPLETE** — Build tutorials v1 — recreate a repo by its decisions, in VS Code, on repo-tour…


## Reference table (where the past lives)

| Looking for... | Where |
| --- | --- |
| Any ticket's full journey | its ticket file (by id/slug) and its handoff in `.autodev/handoffs/` |
| The event-by-event record | `events.jsonl` (append-only, forever) |
| Durable lessons and decisions | `kb/wiki/` |
| What the code looks like now | `kb/CODE-MAP.md` |
