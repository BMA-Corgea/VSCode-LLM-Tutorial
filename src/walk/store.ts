// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Reads/writes the walk's on-disk state (spec §5.3 refinement notes). `plan.json` is
 * repo-tour's own output — read-only here, never written. `progress.json`, beside it, is this
 * extension's ONE write into the target (T-5 is where writing the learner's own files
 * happens) — atomic, via the exact temp-file-plus-rename helper `src/start/build.ts` already
 * proved out for `plan.json`/`request.json` (T-3 rework, review finding 2), reused rather than
 * re-implemented. No `vscode` import — same reasoning as `model.ts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { buildDir, realFsWriteOps, writeBytesAtomic, writeJsonAtomic, type FsWriteOps } from '../start/build.js';
import { DEFAULT_DIAL, DIALS, type BuildRequest, type Dial } from '../start/request.js';
import { emptyProgress, treeNamedBy, type PlanLike, type Progress } from './model.js';

export { buildDir };

function planPath(target: string): string {
  return path.join(buildDir(target), 'plan.json');
}

function progressPath(target: string): string {
  return path.join(buildDir(target), 'progress.json');
}

/** The one thing activation asks before paying for anything else (mirrors
 *  `src/start/build.ts`'s `readFreshMarker` — a plain `fs.existsSync`, nothing more). */
export function hasPlan(target: string): boolean {
  return fs.existsSync(planPath(target));
}

/**
 * Throws if there is no plan at `target`, if it does not parse, or if what parsed is not
 * shaped like a plan — callers are expected to have checked `hasPlan` first, and to CATCH
 * (see `src/extension.ts`, which turns a throw here into a visible notice).
 *
 * The shape check earns its place by moving the failure (T-4 code + security review). Without
 * it, `{}` reached `orderedSteps` as `plan.steps is not iterable` and `null` reached
 * `treeModel` as `Cannot read properties of null` — thrown deep inside a render, from a
 * `void`ed activation promise, where nothing was listening. Same class as `progress.json`'s,
 * and the same reasoning: this is read on activation, before anything is on screen, so an
 * unhandled throw here is invisible rather than loud. The message is written to be shown to
 * a person, because it is.
 */
export function loadPlan(target: string): PlanLike {
  const raw: unknown = JSON.parse(fs.readFileSync(planPath(target), 'utf8'));
  if (!isRecord(raw) || !Array.isArray(raw['steps']) || !Array.isArray(raw['chapters'])) {
    throw new Error('plan.json is not a build plan (it needs a "chapters" array and a "steps" array) — rebuild it with Build Tutorials: Start');
  }
  return raw as unknown as PlanLike;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Is this actually a `Progress`, or merely something that parsed?
 *
 * The distinction is the whole point. A `try/catch` around `JSON.parse` only catches text
 * that is not JSON; `null`, `[]`, `42` and `{}` all parse perfectly and are all fatal one
 * property access later (`progress.current` on `null`, `Object.keys(progress.steps)` on
 * anything without `steps`). `{}` is the likeliest of them in real life — a truncated write
 * that was repaired, a hand edit, another tool sharing the folder — and this file is read on
 * ACTIVATION, before anything is on screen, so the failure would be a walk that never opens
 * rather than a visible error. The same parse-then-check discipline `step-protocol.ts`
 * applies to webview messages (T-3 rework, review finding 3), applied to disk.
 *
 * `schemaVersion` is deliberately NOT checked. Reading a future version's file leniently
 * costs nothing here — the fields this walk reads are the ones it validates — whereas
 * rejecting it would silently discard a learner's real progress, which is the worse of the
 * two failures by a wide margin.
 */
function isProgressShape(value: unknown): value is Progress {
  if (!isRecord(value)) return false;
  const current = value['current'];
  if (current !== null && typeof current !== 'string') return false;
  return isRecord(value['steps']);
}

/**
 * Drops any `check` that is not exactly `{ ok: boolean; at: string }` (T-5 code review,
 * finding 9).
 *
 * The shape guard above is about surviving the read; this one is about not drawing a lie
 * afterwards. `TreeStepNode.check` is three-valued on purpose — undefined, pass, fail — so
 * that a step nobody has reached looks different from the one they got wrong. But `treeModel`
 * asks `recorded.ok ? 'pass' : 'fail'`, and a malformed `check` (a hand edit, another tool, a
 * future version writing a richer object) has an `ok` of `undefined`, which is falsy. The tree
 * then draws ✗ on a step nobody ever checked — the precise failure the three-valued
 * distinction exists to prevent, arriving through the file this codebase already treats as
 * untrusted.
 *
 * Dropping the field, rather than refusing the whole file, is the proportionate answer: the
 * learner's POSITION and their done/pending statuses are still perfectly good, and throwing
 * those away over an unreadable verdict would cost them far more than the verdict was worth.
 */
function withCheckedVerdicts(progress: Progress): Progress {
  let changed = false;
  const steps: Progress['steps'] = {};
  for (const [id, step] of Object.entries(progress.steps)) {
    if (!isRecord(step)) { changed = true; continue; }
    const check: unknown = step.check;
    if (check === undefined) { steps[id] = step; continue; }
    if (isRecord(check) && typeof check['ok'] === 'boolean' && typeof check['at'] === 'string') {
      steps[id] = step;
      continue;
    }
    // Rebuilt without `check` rather than destructured-and-spread: the lint rule against
    // unused bindings is right, and naming a variable only to discard it is a worse way to
    // say "drop this field" than simply not copying it.
    steps[id] = {
      status: step.status,
      ...(step.dial ? { dial: step.dial } : {}),
      ...(step.transcript ? { transcript: step.transcript } : {}),
      // T-21: the learner's choice survives a malformed verdict too — dropping it here would undo a
      // divergence silently, on the next load, for a reason the learner never sees.
      ...(typeof step.chosen === 'string' ? { chosen: step.chosen } : {}),
      // T-23: when it was last finished, which tells a tick on new code from one on code a press replaced.
      ...(typeof step.doneAt === 'string' ? { doneAt: step.doneAt } : {}),
    };
    changed = true;
  }
  return changed ? { ...progress, steps } : progress;
}

/** Missing, unreadable, or not actually shaped like progress at all — none of those are an
 *  error; each is what a build that has never been usefully walked looks like, so each comes
 *  back as `emptyProgress(plan)`, never a throw. */
export function loadProgress(target: string, plan: PlanLike): Progress {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(progressPath(target), 'utf8'));
  } catch {
    return emptyProgress(plan);
  }
  return isProgressShape(parsed) ? withCheckedVerdicts(parsed) : emptyProgress(plan);
}

function requestPath(target: string): string {
  return path.join(buildDir(target), 'request.json');
}

/**
 * What was ASKED for when this tutorial was built — `<target>/.repo-tour/build/request.json`,
 * written by the start screen (T-3) beside the plan.
 *
 * Two things in it are load-bearing for the dial (T-5) and nothing had read either of them
 * until now:
 *
 *   - **`repo`** is the REFERENCE ROOT. Scaffolded and automated mode both write from the
 *     reference's own source, so without this there is nothing to copy from — the plan
 *     records decisions, never file contents.
 *   - **`dial`** is the GLOBAL setting. T-4 rendered and persisted a per-step override and
 *     deliberately went no further, so `statusText` falls back to `manual` for any step
 *     without one. AC1's "global, overridable per step" is only half true until this is read.
 *
 * Shape-checked and `null` on anything unusable, for the reason `loadProgress` is: this is
 * read on the interaction path, and a `request.json` that is valid JSON but not a request
 * would otherwise throw one property access later. A tutorial with no readable request is a
 * real state — it can be walked, it just cannot be written into — so `null` is an answer
 * callers must handle, not an error.
 */
export type ResolvedRequest = BuildRequest & {
  referenceRoot: string;
  /** the tree this plan's re-derived files are in (`treeNamedBy`), proven; absent until a divergence */
  derivedRoot?: string;
};

/**
 * `derivedRoot`, proved: a real folder strictly inside the extension's own store of derived trees,
 * after following every link, or `undefined`. `request.json` is in the learner's folder, and a
 * tampered one must not be able to point the walk at something it would then read and show.
 */
function provenDerivedRoot(tree: string | undefined, store: string): string | undefined {
  if (tree === undefined) return undefined;
  try {
    const real = fs.realpathSync(path.join(store, tree));
    if (!real.startsWith(fs.realpathSync(store) + path.sep)) return undefined;
    return fs.statSync(real).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

function derived(root: string | undefined): { derivedRoot?: string } {
  return root === undefined ? {} : { derivedRoot: root };
}

/** What `loadRequest` needs to say where a plan's re-derived files are; see `treeNamedBy`. */
export interface DerivedLookup {
  plan: PlanLike;
  /** the extension's `derived/` store: the only place a tree can be */
  store: string;
}

export function loadRequest(target: string, derivedLookup?: DerivedLookup): ResolvedRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(requestPath(target), 'utf8'));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const repo = parsed['repo'];
  const dial = parsed['dial'];
  if (typeof repo !== 'string') return null;

  // Where the reference actually lives. `referenceRoot` is what the build resolved; `repo` is
  // only a fallback for `request.json` files written before that field existed — correct
  // precisely because a build old enough to lack it could only have been a local path.
  const recorded = parsed['referenceRoot'];
  const root = typeof recorded === 'string' && recorded.length > 0 ? recorded : repo;

  // And it must be a DIRECTORY that exists. `repo` is whatever was typed, so it can be a
  // GitHub URL, a path that has since been deleted, or a file — and every consumer of it
  // (the writer, the check, the reproduce copy) does `path.resolve(root, relative)`, which
  // turns a URL into a nonsense path relative to the process's cwd and then fails one read
  // at a time, silently. Answering `null` once, here, is the honest version of that: the
  // caller already knows how to say "this tutorial can be walked but not written into".
  let referenceRoot: string;
  try {
    if (!fs.statSync(root).isDirectory()) return null;
    referenceRoot = root;
  } catch {
    return null;
  }
  return {
    idea: typeof parsed['idea'] === 'string' ? parsed['idea'] : '',
    recreate: parsed['recreate'] === true,
    repo,
    referenceRoot,
    target: typeof parsed['target'] === 'string' ? parsed['target'] : target,
    ...derived(derivedLookup === undefined ? undefined : provenDerivedRoot(treeNamedBy(derivedLookup.plan), derivedLookup.store)),
    // An unrecognised dial is the global default, never a guess: a value outside `DIALS`
    // means the file was hand-edited or written by a future version, and "manual" is the
    // only fallback that cannot overstate what has happened to the learner's files.
    dial: typeof dial === 'string' && (DIALS as readonly string[]).includes(dial) ? (dial as Dial) : DEFAULT_DIAL,
  };
}

/**
 * Puts a re-planned walk in place (T-22, AC4): the plan as it stands is copied, byte for byte, to
 * `versions/<n>.json`, and only then is `plan.json` replaced. Each write is atomic, and the plan
 * names its own tree, so a crash at any point leaves one whole plan paired with its own code. The
 * worst a crash can leave is a version identical to the current plan, which undo reads as a no-op.
 * Returns the version number written.
 */
export function saveDivergedPlan(target: string, plan: PlanLike, ops: FsWriteOps = realFsWriteOps, derivedFrom?: PlanLike): number {
  const build = provenBuildDir(target);
  const planFile = path.join(build, 'plan.json');
  const before = fs.readFileSync(planFile);
  // The version must be the plan the press was derived from (code review N6): replacing a plan that
  // changed on disk meanwhile, the folder open in a second window, would drop that change unseen.
  if (derivedFrom !== undefined && JSON.stringify(JSON.parse(before.toString('utf8'))) !== JSON.stringify(derivedFrom)) {
    throw new Error('the plan on disk changed while this re-planned (is this folder open in another window?), so it was not replaced');
  }
  const dir = provenVersionsDir(build);
  const version = nextVersion(dir);
  const file = path.join(dir, `${version}.json`);
  // Never written over, and never through a link planted at the number (`lstat`, which sees a dangling one).
  if (lstatOrNull(file) !== null) throw new Error(`version ${version} already exists, and a version is never overwritten`);
  writeBytesAtomic(file, before, ops);
  writeJsonAtomic(planFile, plan, ops);
  return version;
}

function lstatOrNull(file: string): fs.Stats | null {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

/**
 * `<target>/.repo-tour/build`, proved a real folder with no link in it below the learner's own folder,
 * or a throw that says why. A repository can ship a `.repo-tour/` of its own, and git recreates a link
 * on clone, so a write through `build` (or `.repo-tour`) as a link lands wherever it points (T-22's
 * security review, F1; `kb/wiki/lessons.md`: "A lexical path check is not a filesystem check"). The
 * learner's folder itself may be a link: that one is theirs.
 */
function provenBuildDir(target: string): string {
  const expected = path.join(fs.realpathSync(target), '.repo-tour', 'build');
  let real: string;
  try {
    real = fs.realpathSync(buildDir(target));
  } catch {
    throw new Error('the tutorial\'s build folder could not be found');
  }
  if (real !== expected) throw new Error('the tutorial\'s build folder is a link to somewhere else, so nothing is written through it');
  if (lstatOrNull(expected)?.isDirectory() !== true) throw new Error('the tutorial\'s build folder is not a folder');
  return expected;
}

/** `versions/` inside a proved build folder, made if it is not there, and proved the same way. */
function provenVersionsDir(build: string): string {
  const dir = path.join(build, 'versions');
  try {
    // Safe before the proof: `mkdir` over a link (dangling or not) fails, and creates nothing through it.
    fs.mkdirSync(dir);
  } catch {
    /* there already, or the proof below says why not */
  }
  let real: string;
  try {
    real = fs.realpathSync(dir);
  } catch {
    throw new Error('the versions folder is a link that leads nowhere, so no version is written');
  }
  if (real !== dir) throw new Error('the versions folder is a link to somewhere else, so no version is written through it');
  if (lstatOrNull(dir)?.isDirectory() !== true) throw new Error('the versions folder is not a folder');
  return dir;
}

/**
 * One past the highest numbered version in `dir`, so a version is never overwritten. Only a number that
 * names one file counts: past 2^53 `Number` rounds, and two divergences would share a name (code review N5).
 */
function nextVersion(dir: string): number {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 1;
  }
  return names.reduce((top, name) => {
    const match = /^(\d+)\.json$/.exec(name);
    if (match === null) return top;
    const next = Number(match[1]) + 1;
    return Number.isSafeInteger(next) && String(next - 1) === match[1] ? Math.max(top, next) : top;
  }, 1);
}

export function saveProgress(target: string, progress: Progress): void {
  writeJsonAtomic(path.join(provenBuildDir(target), 'progress.json'), progress);
}
