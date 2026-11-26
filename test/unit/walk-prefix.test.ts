// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * T-23: the walked prefix and the learner's disk. Whatever a learner presses, a re-plan never deletes, moves or rewrites a
 * step they have walked, or any file in their folder. Files written for steps a re-plan removed stay exactly where they
 * are, and the folder hashes the same before and after every re-plan, apart from the build's own files under
 * `.repo-tour/build/`. A step they had finished, whose code the press replaced, keeps its tick and verdict, and its page
 * says the code changed since (R9, ruled (A)).
 *
 * Every press here is a learner's real press: `WalkSession.choose`, the method the panel's press reaches, with the real
 * engine (`divergePlan`) behind it, the real store, repo-tour's real extract, dial core and check, and a scripted model
 * with `core.runLlm` poisoned, so no test spends a token. Nothing is handed its answer: the learner's folder is walked for
 * real first, in each dial, so the files in it are the ones the dial wrote, the stubs and outlines it left, and the
 * learner's own, and every record in `progress.json` is one the walk wrote or the learner left there.
 */

import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCore, resolveCoreRoot, type CoreLoadResult } from '../../src/core.js';
import { dialCoreFor, type DialCore } from '../../src/dial/core.js';
import { divergePlan } from '../../src/derive/diverge.js';
import type { Dial } from '../../src/start/request.js';
import type { SkinsModule } from '../../src/start/view.js';
import { tutorCoreFor, type TutorCore } from '../../src/tutor/core.js';
import { MODEL_CODE_NOTE, divergenceAt, treeModel, walkedSteps, writesModelCode, type PlanLike, type Progress, type ProgressStep, type StepLike } from '../../src/walk/model.js';
import { WalkSession, type Replanner, type WalkAdapters, type WalkView } from '../../src/walk/session.js';
import { buildDir, loadPlan, loadProgress, loadRequest, saveDivergedPlan, saveProgress } from '../../src/walk/store.js';
import { EARLIER_CODE_NOTE, renderStepHtml, stepRenderKey } from '../../src/walk/step-view.js';

// ── the repository and its plan ───────────────────────────────────────────────────────────────────

const ROUTES = "import { tokenize } from '../parse';\n\nexport function handle(body: string): number {\n  return tokenize(body).length;\n}\n\nexport function status(): number {\n  return 200;\n}\n";
const REPO_FILES: Record<string, string> = {
  'src/parse.ts': "export function tokenize(line: string): string[] {\n  return line.split(' ');\n}\n",
  'src/store.ts': 'export const STORE = 1;\n',
  'src/api/routes.ts': ROUTES,
  'src/view/render.ts': "import { handle } from '../api/routes';\nexport function render(): string {\n  return String(handle('x'));\n}\n",
};
/** How every file the scripted model writes begins. */
const MODELS = 'export const from = ';

const options = () => [
  { id: 'author', label: 'What the author did', consequence: 'as written', taken: true },
  { id: 'alt-1', label: 'Another road', consequence: 'something else', taken: false },
];

function step(id: string, ordinal: number, chapter: string, kind: StepLike['kind'], file: string, dependsOn: string[] = [], range?: [number, number]): StepLike {
  return {
    id, ordinal, chapter, kind,
    decision: { question: `${id}?`, options: options(), authorChoice: 'author', chosen: null, why: 'because', whySource: 'interpret' },
    target: { file, ...(kind === 'symbol' ? { startLine: range?.[0] ?? 3, endLine: range?.[1] ?? 5 } : {}) },
    scaffold: { loadBearing: kind === 'file' ? [{ startLine: 1, endLine: 3 }] : [], boilerplate: [] },
    dependsOn,
    // Every step of the author's has a commit behind it, so a step that lost its witness is told apart.
    witness: { sha: `c0ffee${ordinal}`, date: `2026-01-${String(ordinal).padStart(2, '0')}`, subject: `the author's commit for ${id}` },
  };
}

/** repo-tour's order: a file's symbol steps come right after its file step. render.ts imports routes.ts, routes.ts parse.ts. */
function thePlan(): PlanLike {
  return {
    schemaVersion: 1, source: { kind: 'repo', root: '/somewhere/small-app', head: null }, mode: 'recreate', generatedAt: '2026-11-01T00:00:00.000Z',
    cost: { provider: 'claude', metered: true, calls: 1, cachedStops: 0, interpretedStops: 1, inputTokens: 0, outputTokens: 0, usd: 0, model: 'm', failures: [] },
    reproduce: [],
    chapters: ['src', 'src/api', 'src/view', 'docs'].map((key) => ({ key, title: key, subtitle: 's', tierPath: key })),
    steps: [
      step('s-src', 1, 'src', 'shape', 'src'),
      step('s-parse', 2, 'src', 'file', 'src/parse.ts'),
      step('s-store', 3, 'src', 'file', 'src/store.ts'),
      step('s-api', 4, 'src/api', 'shape', 'src/api'),
      step('s-routes', 5, 'src/api', 'file', 'src/api/routes.ts', ['s-parse']),
      step('s-handle', 6, 'src/api', 'symbol', 'src/api/routes.ts', ['s-routes'], [3, 5]),
      step('s-status', 7, 'src/api', 'symbol', 'src/api/routes.ts', ['s-routes'], [7, 9]),
      step('s-view', 8, 'src/view', 'shape', 'src/view'),
      step('s-render', 9, 'src/view', 'file', 'src/view/render.ts', ['s-routes']),
      step('s-docs', 10, 'docs', 'shape', 'docs'),
    ],
  };
}

/** A gate the scripted model waits at before every answer, so a test can act while a re-plan really runs. */
interface Gate { wait(): Promise<void>; open(): void; readonly calls: number }
function makeGate(): Gate {
  let release!: () => void;
  let calls = 0;
  const held = new Promise<void>((resolve) => { release = resolve; });
  return { wait: () => { calls += 1; return held; }, open: () => release(), get calls() { return calls; } };
}

/**
 * The model: code is a small file that names its path and how many times it has been written, so a press that rewrites
 * a file always writes new bytes (the review's N3: the same bytes every time hid an arrival's write); a re-plan returns
 * one step per step it is asked to replace.
 */
function scriptedModel(gate?: Gate): TutorCore['runLlm'] {
  const written = new Map<string, number>();
  return async (prompt) => {
    if (gate !== undefined) await gate.wait();
    const line = prompt.split('\n').find((l) => l.startsWith('INPUT (JSON): '))!;
    const input = JSON.parse(line.slice('INPUT (JSON): '.length)) as Record<string, unknown>;
    let text: string;
    if (input['task'] === 'code') {
      const file = (input['node'] as { path: string }).path;
      const n = (written.get(file) ?? 0) + 1;
      written.set(file, n);
      text = JSON.stringify({ content: `${MODELS}${JSON.stringify(file)};\nexport const writing = ${n};\n\nexport function handle(body: string): number {\n  return body.length;\n}\n` });
    } else {
      const decision = input['decision'] as { chosen: string };
      const replacing = input['replacing'] as Array<{ kind: string; chapter: string; path: string; question: string; options: unknown[]; chosen: string; why: string; dependsOn: string[] }>;
      text = JSON.stringify({ steps: replacing.map((r) => ({ kind: r.kind, chapter: r.chapter, path: r.path, question: `${r.question} (following ${decision.chosen})`, options: r.options, recommended: r.chosen, why: r.why, dependsOn: r.dependsOn })) });
    }
    return { text, inputTokens: 10, outputTokens: 5, usd: 0.001, metered: true };
  };
}

// ── the walk ──────────────────────────────────────────────────────────────────────────────────────

const SKINS: SkinsModule = {
  SKINS: [{ name: 'system', label: 'System', note: 'follow the editor' }],
  baseCss: () => ':root{--bg:#fff}',
  alternateCss: () => '',
};

/** What the learner keeps in their folder that no step of the plan names, of every kind a folder holds. */
const LEARNERS_OWN: Record<string, string> = {
  'notes.md': '# what I learned\n',
  '.gitignore': 'node_modules\n',
  'assets/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
  'src/extra.ts': 'export const mine = true;\n',
};

/** A record of the learner's on a step the walk passes, of each field a record has: a conversation, a choice the T-21 walk
 *  recorded with no re-plan, and a dial of the step's own. */
function seeded(dial: Dial) {
  return (plan: PlanLike): Progress => ({
    schemaVersion: 1,
    current: plan.steps[0]!.id,
    steps: {
      's-src': { status: 'pending', dial },
      's-store': { status: 'pending', chosen: 'alt-1', transcript: [{ role: 'user', content: 'why keep a store?' }, { role: 'assistant', content: 'so the routes share one state' }] },
    },
  });
}

/** A learner's folder, the repository it was built from, and the extension's own storage. */
interface Folder {
  dial: Dial;
  target: string;
  repo: string;
  gs: string;
}

interface Walk {
  folder: Folder;
  session: WalkSession;
  dial: Dial;
  target: string;
  /** what the Overwrite question is answered with, in order: `true` (Overwrite) once this runs out */
  answers: boolean[];
  view(): WalkView;
  notes(): string;
  /** the plan and the progress as they are on disk */
  plan(): PlanLike;
  progress(): Progress;
  /** the file a step's code is checked against: the repository's, or the tree a re-plan wrote */
  reference(stepId: string): string;
}

let realCore: TutorCore;
let dialCore: DialCore;
const made: string[] = [];
const sessions: WalkSession[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function write(root: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

/** A tutorial built and not walked yet. `own` is what the learner had written themselves before they began. */
function newFolder(dial: Dial, own: Record<string, string> = {}, plan: PlanLike = thePlan(), repoFiles: Record<string, string> = REPO_FILES): Folder {
  const target = tempDir('walk-prefix-target-');
  const repo = tempDir('walk-prefix-repo-');
  const gs = tempDir('walk-prefix-gs-');
  for (const [rel, text] of Object.entries(repoFiles)) write(repo, rel, text);
  for (const [rel, text] of Object.entries({ ...LEARNERS_OWN, ...own })) write(target, rel, text);
  fs.mkdirSync(path.join(target, 'scratch'));
  fs.symlinkSync('notes.md', path.join(target, 'latest-notes'));
  fs.mkdirSync(buildDir(target), { recursive: true });
  fs.writeFileSync(path.join(buildDir(target), 'plan.json'), JSON.stringify(plan, null, 2));
  saveProgress(target, seeded(dial)(plan));
  fs.writeFileSync(path.join(buildDir(target), 'request.json'), JSON.stringify({ idea: '', recreate: true, repo, target, dial, referenceRoot: repo }));
  return { dial, target, repo, gs };
}

/**
 * How a walk is opened. `answers`: the learner's to the Overwrite question, in order (`true` once they run out). `gate`:
 * the model waits there. `git`: commit per step on, through a git that records every call.
 */
interface Opts { answers?: boolean[]; gate?: Gate; git?: string[][]; plan?: PlanLike; repoFiles?: Record<string, string> }

/** A walk over the real engine, on a new folder. */
function openWalk(dial: Dial, own: Record<string, string> = {}, opts: Opts = {}): Walk {
  return walkOn(newFolder(dial, own, opts.plan, opts.repoFiles), opts);
}

/** A git inside a work tree, with an identity, that records every call it is asked. */
function recordingGit(log: string[][]): WalkAdapters['git'] {
  return (args: string[]): Promise<string> => {
    log.push([...args]);
    if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree') return Promise.resolve('true\n');
    if (args[0] === 'rev-parse') return Promise.reject(new Error('no git dir here'));
    if (args[0] === 'config') return Promise.resolve('someone\n');
    return Promise.resolve('');
  };
}

/** A session on a folder, as opening the walk (or reloading the window) starts one. */
function walkOn(folder: Folder, opts: Opts = {}): Walk {
  const { dial, target, repo, gs } = folder;
  const core: TutorCore = { ...realCore, runLlm: () => Promise.reject(new Error('a test in walk-prefix.test.ts reached the real model')), availability: () => Promise.resolve({ ok: true, detail: 'stubbed' }) };
  const store = path.join(gs, 'derived');
  const replanner: Replanner = {
    diverge: (input, hooks) => divergePlan(input, {
      ledger: hooks.ledger, isCancelled: hooks.isCancelled, onProgress: hooks.onProgress,
      settings: { core, provider: 'claude', model: 'm', timeoutMs: 5_000, run: scriptedModel(opts.gate) }, globalStorageRoot: gs, dialCore, target,
    }),
    savePlan: (t, p, before) => { saveDivergedPlan(t, p, undefined, before); },
  };
  const queue = [...(opts.answers ?? [])];
  const adapters: WalkAdapters = {
    setTree: () => undefined, setPanel: () => undefined, setStatus: () => undefined,
    revealEditor: () => undefined, clearEditor: () => undefined, openFile: () => undefined,
    fileExists: (p) => fs.existsSync(p),
    loadPlan, loadProgress, saveProgress,
    loadRequest: (t, p) => loadRequest(t, { plan: p, store }),
    reportError: () => undefined,
    core: () => Promise.resolve(dialCore),
    readText: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; } },
    confirmOverwrite: () => Promise.resolve(queue.length > 0 ? queue.shift()! : true),
    git: opts.git === undefined ? () => Promise.reject(new Error('no git here')) : recordingGit(opts.git),
    commitPerStep: () => opts.git !== undefined,
    replanner: () => Promise.resolve(replanner),
  };
  const session = WalkSession.open(target, adapters);
  sessions.push(session);
  const w: Walk = {
    folder, session, dial, target, answers: queue,
    view: () => { const v = w.session.getView(); assert.ok(v, 'the walk has a current step'); return v; },
    notes: () => notesOf(w.view()),
    plan: () => loadPlan(target),
    progress: () => loadProgress(target, loadPlan(target)),
    reference: (stepId) => {
      const s = w.plan().steps.find((x) => x.id === stepId)!;
      const derived = loadRequest(target, { plan: w.plan(), store })?.derivedRoot;
      const root = s.derivedFrom !== undefined && derived !== undefined ? derived : repo;
      return fs.readFileSync(path.join(root, s.target.file), 'utf8');
    },
  };
  return w;
}

/** The options area's notes on a page, as text: everything said under the roads. */
function notesOf(view: WalkView): string {
  const m = /<div class="options-outcome" id="outcome-choice">([\s\S]*?)<\/div>/.exec(renderStepHtml({ ...view, skin: 'system' }, SKINS));
  return m === null ? '' : m[1]!.replace(/<button[\s\S]*?<\/button>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

async function drain(w: Walk): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await w.session.settled();
    await new Promise((resolve) => { setImmediate(resolve); });
  }
}

/** The learner arrives at a step: the dial does what it does there. */
async function go(w: Walk, id: string): Promise<void> {
  w.session.goTo(id);
  await drain(w);
}

/** The learner finishes a step: they write its code (the dial already did, in automated mode) and pass Check my work. */
async function finish(w: Walk, id: string): Promise<void> {
  await go(w, id);
  const s = w.plan().steps.find((x) => x.id === id)!;
  if (w.dial !== 'automated') write(w.target, s.target.file, w.reference(id));
  w.session.runCheck();
  await drain(w);
  assert.equal(w.progress().steps[id]?.status, 'done', `discriminates: ${id} was finished with a passing check`);
}

async function press(w: Walk, id: string, answer = 'alt-1'): Promise<void> {
  w.session.choose(id, answer);
  await drain(w);
}

// ── what the folder holds ─────────────────────────────────────────────────────────────────────────

const BUILD = path.join('.repo-tour', 'build');

/** Every entry of the learner's folder but the build's own files: its kind, its mode, and for a file its size, its bytes'
 *  hash and its modification time, so a file written again with the same bytes is told apart too. */
function snapshot(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      const rel = path.relative(root, abs);
      if (rel === BUILD) continue;
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) out.set(rel, `link to ${fs.readlinkSync(abs)}`);
      else if (st.isDirectory()) { out.set(rel, `folder ${st.mode.toString(8)}`); visit(abs); }
      else if (st.isFile()) out.set(rel, `file ${st.mode.toString(8)} ${st.size} bytes ${createHash('sha256').update(fs.readFileSync(abs)).digest('hex')} at ${st.mtimeMs}`);
      else out.set(rel, `other ${st.mode.toString(8)}`);
    }
  };
  visit(root);
  return out;
}

function folderHash(snap: Map<string, string>): string {
  return createHash('sha256').update(JSON.stringify([...snap])).digest('hex').slice(0, 16);
}

/** What changed between two snapshots, one line per path. */
function changes(before: Map<string, string>, after: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [rel, was] of before) {
    const now = after.get(rel);
    if (now === undefined) out.push(`${rel}: gone`);
    else if (now !== was) out.push(`${rel}: was ${was}, now ${now}`);
  }
  for (const rel of after.keys()) if (!before.has(rel)) out.push(`${rel}: new`);
  return out;
}

// ── the presses ───────────────────────────────────────────────────────────────────────────────────

interface Shape {
  name: string;
  /** what the learner did before the press, in the walk's dial; it returns the step they press */
  before(w: Walk): Promise<string>;
  /** files the learner wrote themselves at the paths of steps the press removes (an automated walk never reaches them) */
  ownAhead: string[];
}

/** Steps a scaffolded or manual learner looked ahead at before coming back: the dial leaves stubs there, or nothing. */
async function lookAhead(w: Walk, ids: string[]): Promise<void> {
  if (w.dial === 'automated') return; // arriving would finish them: they would be walked, and a press keeps what is walked
  for (const id of ids) await go(w, id);
}

const SHAPES: Shape[] = [
  {
    name: 'a file step',
    ownAhead: ['src/api/routes.ts', 'src/view/render.ts'],
    async before(w) {
      await go(w, 's-src');
      await go(w, 's-parse');
      await finish(w, 's-store');
      await lookAhead(w, ['s-api', 's-routes', 's-handle', 's-status', 's-view', 's-render']);
      await go(w, 's-parse');
      return 's-parse';
    },
  },
  {
    name: 'a symbol step',
    ownAhead: ['src/view/render.ts'],
    async before(w) {
      await go(w, 's-src');
      await go(w, 's-parse');
      await finish(w, 's-store');
      await go(w, 's-api');
      await finish(w, 's-routes');
      await go(w, 's-handle');
      await lookAhead(w, ['s-status', 's-view', 's-render']);
      await go(w, 's-handle');
      return 's-handle';
    },
  },
  {
    name: 'a chapter step',
    ownAhead: ['src/api/routes.ts', 'src/view/render.ts'],
    async before(w) {
      await go(w, 's-src');
      await go(w, 's-parse');
      await finish(w, 's-store');
      await go(w, 's-api');
      await lookAhead(w, ['s-routes', 's-handle', 's-status', 's-view', 's-render']);
      await go(w, 's-api');
      return 's-api';
    },
  },
  {
    name: 'a file step with walked steps that stood on the old road',
    ownAhead: ['src/view/render.ts'],
    async before(w) {
      await go(w, 's-src');
      await go(w, 's-parse');
      await finish(w, 's-store');
      await go(w, 's-api');
      await finish(w, 's-routes');
      await lookAhead(w, ['s-handle', 's-status', 's-view', 's-render']);
      await go(w, 's-parse');
      return 's-parse';
    },
  },
  {
    name: 'a step a re-plan wrote, after an earlier press',
    ownAhead: ['src/view/render.ts'],
    async before(w) {
      await go(w, 's-src');
      await go(w, 's-parse');
      await press(w, 's-parse');
      assert.match(w.view().choiceNote ?? '', /^Re-planned/, `discriminates: the earlier press landed: ${JSON.stringify(w.view().choiceNote ?? null)}`);
      const fresh = (file: string): string => w.plan().steps.find((s) => s.target.file === file && s.derivedFrom === 's-parse' && s.id !== 's-parse')!.id;
      await finish(w, 's-store');
      await lookAhead(w, [fresh('src/view/render.ts')]);
      await go(w, fresh('src/api/routes.ts'));
      return fresh('src/api/routes.ts');
    },
  },
];

const DIALS: Dial[] = ['manual', 'scaffolded', 'automated'];

/** The learner's folder at the start: their own files, and in manual mode their own version of every file of the plan. */
function startingFiles(dial: Dial, shape: Shape): Record<string, string> {
  const own: Record<string, string> = {};
  const paths = dial === 'manual' ? Object.keys(REPO_FILES) : shape.ownAhead;
  for (const rel of paths) own[rel] = `// the learner's own ${rel}\n`;
  return own;
}

interface Pressed {
  w: Walk;
  d: string;
  planBefore: PlanLike;
  progressBefore: Progress;
  folderBefore: Map<string, string>;
  bytesBefore: Map<string, Buffer>;
  walked: Set<string>;
  /** the code of each walked step a model wrote, as the engine reads it, before the press */
  codeBefore: Map<string, string>;
  planAfter: PlanLike;
  progressAfter: Progress;
  folderAfter: Map<string, string>;
}

/** The walk, then the press, with everything the learner had on disk read before and after it lands. */
async function walkThenPress(dial: Dial, shape: Shape): Promise<Pressed> {
  const w = openWalk(dial, startingFiles(dial, shape));
  await drain(w);
  const d = await shape.before(w);
  const planBefore = w.plan();
  const progressBefore = w.progress();
  const folderBefore = snapshot(w.target);
  const bytesBefore = new Map<string, Buffer>();
  for (const rel of folderBefore.keys()) {
    const abs = path.join(w.target, rel);
    if (fs.lstatSync(abs).isFile()) bytesBefore.set(rel, fs.readFileSync(abs));
  }
  const walked = walkedSteps(planBefore, progressBefore);
  const codeBefore = new Map([...walked].filter((id) => id !== d && writesModelCode(planBefore.steps.find((s) => s.id === id)!)).map((id) => [id, w.reference(id)] as const));
  const records = (planBefore['divergences'] as unknown[] | undefined)?.length ?? 0;
  await press(w, d);
  assert.match(w.view().choiceNote ?? '', /^Re-planned/, `discriminates: the press landed: ${JSON.stringify(w.view().choiceNote ?? null)}`);
  const planAfter = w.plan();
  assert.equal((planAfter['divergences'] as unknown[] | undefined)?.length, records + 1, 'discriminates: the press is on the record');
  return { w, d, planBefore, progressBefore, folderBefore, bytesBefore, walked, codeBefore, planAfter, progressAfter: w.progress(), folderAfter: snapshot(w.target) };
}

/** What a walked step is, in the plan: everything but its place in the order, which is pinned apart. */
const asWalked = (s: StepLike | undefined): unknown => (s === undefined ? undefined : {
  id: s.id, kind: s.kind, chapter: s.chapter, decision: s.decision, target: s.target, scaffold: s.scaffold, dependsOn: s.dependsOn, witness: s.witness, derivedFrom: s.derivedFrom ?? null,
});

const inOrder = (plan: PlanLike, ids: ReadonlySet<string>): string[] => [...plan.steps].sort((a, b) => a.ordinal - b.ordinal).filter((s) => ids.has(s.id)).map((s) => s.id);

suite('a re-plan never touches the walked prefix or the learner\'s disk (T-23)', function () {
  this.timeout(60_000);

  suiteSetup(async () => {
    const loaded: CoreLoadResult = await loadCore(resolveCoreRoot('../repo-tour', process.cwd()));
    assert.equal(loaded.found, true, loaded.reason ?? 'repo-tour should be found at the sibling checkout');
    realCore = tutorCoreFor(loaded.loaded);
    dialCore = dialCoreFor(loaded.loaded);
  });

  teardown(() => {
    for (const s of sessions.splice(0)) s.dispose();
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  for (const dial of DIALS) {
    for (const shape of SHAPES) {
      test(`AC1, ${dial}, a press at ${shape.name}: nothing in the learner's folder changes, and the files of the steps it removed are still there, byte for byte`, async () => {
        const r = await walkThenPress(dial, shape);
        assert.deepEqual(changes(r.folderBefore, r.folderAfter), [], `the folder hashed ${folderHash(r.folderBefore)} before the press and ${folderHash(r.folderAfter)} after, apart from ${BUILD}`);
        const kept = new Set(r.planAfter.steps.map((s) => s.id));
        const removed = r.planBefore.steps.filter((s) => !kept.has(s.id) && s.kind !== 'shape');
        const withFiles = [...new Set(removed.map((s) => s.target.file))].filter((rel) => r.bytesBefore.has(rel));
        assert.ok(withFiles.length > 0, `discriminates: the press removed a step whose file is in the folder (removed ${JSON.stringify(removed.map((s) => s.id))})`);
        for (const rel of withFiles) {
          const now = fs.existsSync(path.join(r.w.target, rel)) ? fs.readFileSync(path.join(r.w.target, rel)) : null;
          assert.ok(now !== null && now.equals(r.bytesBefore.get(rel)!), `${rel}, written for a step the press removed, is still there, byte for byte`);
        }
        assert.ok(r.bytesBefore.has('notes.md') && r.folderBefore.has('latest-notes') && r.folderBefore.has('scratch'), 'discriminates: the learner\'s own files were there');
      });

      test(`AC2, ${dial}, a press at ${shape.name}: every walked step, and its record, come back as the learner left them`, async () => {
        const r = await walkThenPress(dial, shape);
        const others = [...r.walked].filter((id) => id !== r.d);
        const records = others.map((id) => r.progressBefore.steps[id]).filter((e): e is ProgressStep => e !== undefined);
        assert.ok(records.some((e) => e.check !== undefined) && records.some((e) => e.transcript !== undefined) && records.some((e) => e.chosen !== undefined) && records.some((e) => e.dial !== undefined),
          `discriminates: the walked steps carry a verdict, a conversation, a choice and a dial of their own: ${JSON.stringify(r.progressBefore.steps)}`);
        assert.ok(others.some((id) => r.planBefore.steps.find((s) => s.id === id)?.kind === 'file' && r.bytesBefore.has(r.planBefore.steps.find((s) => s.id === id)!.target.file)),
          'discriminates: a walked file step\'s file is in the folder');
        for (const id of others) {
          const before = r.planBefore.steps.find((s) => s.id === id);
          const after = r.planAfter.steps.find((s) => s.id === id);
          assert.ok(after !== undefined, `walked step ${id} is still in the plan`);
          assert.deepEqual(asWalked(after), asWalked(before), `walked step ${id} comes back with the same id, kind, chapter, decision, target, scaffold, dependsOn and witness`);
          assert.deepEqual(r.progressAfter.steps[id], r.progressBefore.steps[id], `walked step ${id}'s record (status, check, choice, dial, conversation) is as the learner left it`);
        }
        const withD = new Set([...r.walked, r.d]);
        assert.deepEqual(inOrder(r.planAfter, withD), inOrder(r.planBefore, withD), 'the walked steps keep their order, and their places either side of the step pressed');
        // A walked step a model wrote is its code too: the tree the press writes carries it byte for byte (the review's SF6).
        if (shape.name.includes('after an earlier press')) assert.ok(r.codeBefore.size > 0, 'discriminates: a walked step an earlier press wrote');
        for (const [id, code] of r.codeBefore) assert.equal(r.w.reference(id), code, `walked step ${id}'s code, which a model wrote, is byte for byte what it was`);
        const dAt = r.planBefore.steps.find((s) => s.id === r.d)!.ordinal;
        for (const s of r.planBefore.steps.filter((x) => x.ordinal < dAt)) {
          assert.equal(r.planAfter.steps.find((x) => x.id === s.id)?.ordinal, s.ordinal, `${s.id}, before the step pressed, keeps its place`);
        }
        assert.deepEqual([...walkedSteps(r.planAfter, r.progressAfter)].sort(), [...r.walked].sort(), 'no step joins the walked prefix or leaves it');
        assert.equal(r.progressAfter.current, r.progressBefore.current, 'the learner stands where they stood');
      });
    }
  }
});

// ── R9, ruled (A): a finished D keeps its record, and its page says its code changed since ─────────────

/** A learner who finished D on its earlier code, in the dial given, and pressed another road there. */
async function finishedThenPressed(dial: Dial, d = 's-parse', opts: Opts = {}): Promise<{ w: Walk; record: ProgressStep }> {
  const w = openWalk(dial, dial === 'manual' ? { 'src/parse.ts': '// the learner\'s own src/parse.ts\n' } : {}, opts);
  await drain(w);
  await go(w, 's-src');
  if (d === 's-handle') { await go(w, 's-parse'); await go(w, 's-store'); await go(w, 's-api'); await go(w, 's-routes'); }
  await finish(w, d);
  const record = { ...w.progress().steps[d]! };
  await press(w, d);
  assert.match(w.view().choiceNote ?? '', /^Re-planned/, `discriminates: the press landed: ${JSON.stringify(w.view().choiceNote ?? null)}`);
  assert.ok(writesModelCode(w.plan().steps.find((s) => s.id === d)!), 'discriminates: the press replaced D\'s code');
  return { w, record };
}

const said = (w: Walk): boolean => w.notes().includes(EARLIER_CODE_NOTE);

/** The learner leaves D and comes back: the dial writes its new code, or its stub, or outlines it. */
async function comeBack(w: Walk, d = 's-parse'): Promise<void> {
  await go(w, 's-store');
  await go(w, d);
}

/** For a test acting while a re-plan is held at the gate, which `settled()` would wait for. */
async function until(cond: () => boolean, what: string, ms = 10_000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}

/** The commits the walk made of one file. */
const commitsOf = (log: string[][], rel: string): number => log.filter((a) => a[0] === 'commit' && a.some((arg) => arg.endsWith(rel))).length;

suite('a step the learner finished keeps its tick and verdict, and its page says its code changed since (T-23, R9 ruled A)', function () {
  this.timeout(60_000);

  suiteSetup(async () => {
    const loaded: CoreLoadResult = await loadCore(resolveCoreRoot('../repo-tour', process.cwd()));
    assert.equal(loaded.found, true, loaded.reason ?? 'repo-tour should be found at the sibling checkout');
    realCore = tutorCoreFor(loaded.loaded);
    dialCore = dialCoreFor(loaded.loaded);
  });

  teardown(() => {
    for (const s of sessions.splice(0)) s.dispose();
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  for (const dial of DIALS) {
    test(`AC3, ${dial}: D keeps its tick and verdict exactly, the tree ticks it, and its page says its code changed since`, async () => {
      const { w, record } = await finishedThenPressed(dial);
      const now = w.progress().steps['s-parse']!;
      assert.deepEqual({ status: now.status, check: now.check, dial: now.dial, doneAt: now.doneAt }, { status: record.status, check: record.check, dial: record.dial, doneAt: record.doneAt }, 'D\'s tick and verdict are as the learner left them');
      assert.equal(record.check?.ok, true, 'discriminates: D had a passing verdict');
      assert.equal(now.chosen, 'alt-1', 'and the press is recorded');
      assert.ok(said(w), `D's page says its code changed since: ${JSON.stringify(w.notes())}`);
      assert.ok(w.notes().includes(MODEL_CODE_NOTE), 'beside the line that says a model wrote it');
      assert.equal((w.notes().match(/[Cc]om(?:e|ing) back to this step/g) ?? []).length, 1, `the way back to the new code is said once: ${JSON.stringify(w.notes())}`);
      await go(w, 's-store');
      const node = treeModel(w.plan(), w.progress()).flatMap((c) => c.steps).find((s) => s.id === 's-parse')!;
      assert.deepEqual({ status: node.status, check: node.check }, { status: 'done', check: 'pass' }, 'the tree still ticks D');
    });
  }

  test('AC3, at a symbol step: D keeps its record, and its page says its code changed since', async () => {
    const { w, record } = await finishedThenPressed('manual', 's-handle');
    const now = w.progress().steps['s-handle']!;
    assert.deepEqual({ status: now.status, check: now.check }, { status: record.status, check: record.check });
    assert.ok(said(w), `D's page says it: ${JSON.stringify(w.notes())}`);
  });

  test('AC3: a tick the automated dial gave on an arrival, with no verdict, is said too', async () => {
    const w = openWalk('automated');
    await drain(w);
    await go(w, 's-src');
    await go(w, 's-parse');
    assert.equal(w.progress().steps['s-parse']?.status, 'done', 'discriminates: the dial ticked D on arrival');
    assert.equal(w.progress().steps['s-parse']?.check, undefined, 'discriminates: with no verdict');
    await press(w, 's-parse');
    assert.match(w.view().choiceNote ?? '', /^Re-planned/);
    assert.ok(said(w), `a tick earned on the earlier code: ${JSON.stringify(w.notes())}`);
  });

  test('AC3: pressed again at D before it is finished again, the page still says it', async () => {
    const { w } = await finishedThenPressed('manual');
    await press(w, 's-parse', 'author');
    assert.match(w.view().choiceNote ?? '', /^Re-planned/, `discriminates: the second press landed: ${JSON.stringify(w.view().choiceNote ?? null)}`);
    assert.ok(said(w), `the tick is still the one earned before the first press: ${JSON.stringify(w.notes())}`);
  });

  test('AC3: finished on the earlier code while the re-plan ran, the page says it', async () => {
    const gate = makeGate();
    const w = openWalk('manual', { 'src/parse.ts': '// the learner\'s own src/parse.ts\n' }, { gate });
    await drain(w);
    await go(w, 's-src');
    await go(w, 's-parse');
    write(w.target, 'src/parse.ts', w.reference('s-parse'));
    w.session.choose('s-parse', 'alt-1');
    await until(() => gate.calls > 0, 'the re-plan to reach the model');
    assert.notEqual(w.progress().steps['s-parse']?.status, 'done', 'discriminates: D was not finished at the press');
    w.session.runCheck();
    await until(() => w.progress().steps['s-parse']?.status === 'done', 'the check to pass while the re-plan runs');
    gate.open();
    await drain(w);
    assert.match(w.view().choiceNote ?? '', /^Re-planned/, `discriminates: the press landed: ${JSON.stringify(w.view().choiceNote ?? null)}`);
    assert.ok(said(w), `finished on the author's code while it re-planned: ${JSON.stringify(w.notes())}`);
  });

  test('AC3: the page still says it after a reload', async () => {
    const { w } = await finishedThenPressed('scaffolded');
    w.session.dispose();
    const again = walkOn(w.folder);
    await drain(again);
    assert.equal(again.view().step.id, 's-parse', 'discriminates: the learner is back on D');
    assert.ok(said(again), `said again, from the record on disk: ${JSON.stringify(again.notes())}`);
  });

  for (const dial of ['manual', 'scaffolded'] as const) {
    test(`AC3, ${dial}: coming back brings the new code, and the line stands until a pass on it; a failing check ends nothing`, async () => {
      // scaffolded: the learner keeps their file when asked, so it is still the earlier code when they check.
      const { w } = await finishedThenPressed(dial, 's-parse', dial === 'scaffolded' ? { answers: [false] } : {});
      await comeBack(w);
      if (dial === 'manual') assert.ok((w.view().shape?.signatures ?? []).some((line) => line.includes('handle')), 'discriminates: back at D, the outline is the new code\'s');
      assert.ok(said(w), 'back at D, the tick is still the earlier code\'s, and the words are still true');
      w.session.runCheck();
      await drain(w);
      assert.equal(w.progress().steps['s-parse']?.check?.ok, false, 'discriminates: the check on the new code failed');
      assert.ok(said(w), 'a failing check earns no tick: the tick is still the earlier code\'s');
      write(w.target, 'src/parse.ts', w.reference('s-parse'));
      w.session.runCheck();
      await drain(w);
      assert.equal(w.progress().steps['s-parse']?.check?.ok, true, 'discriminates: the new code passed');
      assert.ok(!said(w), `a pass on the new code is its tick: ${JSON.stringify(w.notes())}`);
      write(w.target, 'src/parse.ts', 'export const broken = true;\n');
      w.session.runCheck();
      await drain(w);
      assert.equal(w.progress().steps['s-parse']?.check?.ok, false, 'discriminates: a later check failed');
      assert.ok(!said(w), 'the tick is the new code\'s now, and a later failing check does not make it the earlier code\'s');
    });
  }

  test('AC3, automated: coming back writes the new code, which finishes D on it: the line goes, with no check asked for', async () => {
    const { w } = await finishedThenPressed('automated');
    await comeBack(w);
    assert.ok(fs.readFileSync(path.join(w.target, 'src/parse.ts'), 'utf8').startsWith(MODELS), 'discriminates: the new code is in the learner\'s file');
    assert.ok(!said(w), `arriving with the new code in place is what finishing an automated step means: ${JSON.stringify(w.notes())}`);
    assert.ok((w.progress().steps['s-parse']?.doneAt ?? '') > (divergenceAt(w.plan(), 's-parse')?.finished?.at ?? '~'), 'finished again since the press');
  });

  test('AC3, automated: kept their own file when asked, the tick stays the earlier code\'s', async () => {
    const { w } = await finishedThenPressed('automated', 's-parse', { answers: [false] });
    await comeBack(w);
    assert.ok(!fs.readFileSync(path.join(w.target, 'src/parse.ts'), 'utf8').startsWith(MODELS), 'discriminates: the learner kept the earlier code');
    assert.ok(said(w), `nothing finished D on its new code: ${JSON.stringify(w.notes())}`);
  });

  test('AC3: a D finished only after the press is never said to be finished on its earlier code', async () => {
    // Automated, and the learner kept their own file the first time they were asked, so D was not finished at the press.
    const w = openWalk('automated', { 'src/parse.ts': '// the learner\'s own src/parse.ts\n' }, { answers: [false] });
    await drain(w);
    await go(w, 's-src');
    await go(w, 's-parse');
    assert.equal(w.progress().steps['s-parse']?.status ?? 'pending', 'pending', 'discriminates: D was not finished at the press');
    await press(w, 's-parse');
    assert.match(w.view().choiceNote ?? '', /^Re-planned/);
    await comeBack(w); // asked again, and this time the learner takes the new code: arriving finishes D
    assert.equal(w.progress().steps['s-parse']?.status, 'done', 'discriminates: D was finished on its new code');
    assert.equal(w.progress().steps['s-parse']?.check, undefined, 'discriminates: with no verdict to tell it apart by');
    assert.ok(!said(w), `D was finished on its new code: ${JSON.stringify(w.notes())}`);
  });

  test('AC3: not said on a D that was not finished, nor on the page of another step a model wrote', async () => {
    const w = openWalk('manual', { 'src/parse.ts': '// the learner\'s own src/parse.ts\n' });
    await drain(w);
    await go(w, 's-src');
    await go(w, 's-parse');
    await press(w, 's-parse');
    assert.match(w.view().choiceNote ?? '', /^Re-planned/);
    assert.ok(!said(w), `D was not finished: ${JSON.stringify(w.notes())}`);
    const f = await finishedThenPressed('automated');
    const fresh = f.w.plan().steps.find((s) => s.derivedFrom === 's-parse' && s.id !== 's-parse' && s.kind === 'file')!;
    await go(f.w, fresh.id);
    assert.equal(f.w.progress().steps[fresh.id]?.status, 'done', 'discriminates: the dial finished a step the model wrote');
    assert.ok(f.w.notes().includes(MODEL_CODE_NOTE), 'discriminates: a page of model-written code');
    assert.ok(!said(f.w), `another step's page: ${JSON.stringify(f.w.notes())}`);
    // A step a model wrote, finished before a later press at another finished step: the newest record says its step was
    // finished, and that record is not this step's (the review's q: the line drawn from the newest record). Manual, where
    // arriving finishes nothing: an automated arrival would finish the step again and hide a wrong line.
    const w2 = openWalk('manual');
    await drain(w2);
    await go(w2, 's-src');
    await go(w2, 's-parse');
    await press(w2, 's-parse');
    const routes = w2.plan().steps.find((s) => s.derivedFrom === 's-parse' && s.id !== 's-parse' && s.target.file === 'src/api/routes.ts')!;
    await finish(w2, routes.id);
    await finish(w2, 's-store');
    await press(w2, 's-store');
    assert.match(w2.view().choiceNote ?? '', /^Re-planned/, `discriminates: the second press landed: ${JSON.stringify(w2.view().choiceNote ?? null)}`);
    assert.notEqual(divergenceAt(w2.plan(), 's-store')?.finished, undefined, 'discriminates: the newest record says its step was finished');
    await go(w2, routes.id);
    assert.ok(w2.notes().includes(MODEL_CODE_NOTE), 'discriminates: a page of model-written code');
    assert.ok(!said(w2), `the newest record is another step's: ${JSON.stringify(w2.notes())}`);
  });

  test('AC3: when D\'s new code cannot be found, the page says so, and does not send the learner back for it', async () => {
    const { w } = await finishedThenPressed('manual');
    fs.rmSync(path.join(w.folder.gs, 'derived'), { recursive: true, force: true });
    w.session.dispose();
    const again = walkOn(w.folder);
    await drain(again);
    assert.equal(again.view().derivedCodeMissing, true, 'discriminates: D\'s new code cannot be found');
    assert.ok(renderStepHtml({ ...again.view(), skin: 'system' }, SKINS).includes('options-missing'), `discriminates: the page says so: ${JSON.stringify(again.notes())}`);
    assert.ok(!said(again), `coming back would bring nothing: ${JSON.stringify(again.notes())}`);
  });

  test('AC3, with commit per step on: finishing D again on its new code commits it, after a failing check, and once', async () => {
    const log: string[][] = [];
    const { w } = await finishedThenPressed('manual', 's-parse', { git: log });
    assert.equal(commitsOf(log, 'src/parse.ts'), 1, `discriminates: finishing D the first time committed it: ${JSON.stringify(log.filter((a) => a[0] === 'commit'))}`);
    await comeBack(w);
    w.session.runCheck();
    await drain(w);
    assert.equal(w.progress().steps['s-parse']?.check?.ok, false, 'discriminates: the check on the earlier code failed');
    assert.equal(commitsOf(log, 'src/parse.ts'), 1, 'a failing check commits nothing');
    write(w.target, 'src/parse.ts', w.reference('s-parse'));
    w.session.runCheck();
    await drain(w);
    assert.equal(commitsOf(log, 'src/parse.ts'), 2, 'the pass on the new code commits it');
    w.session.runCheck();
    await drain(w);
    assert.equal(commitsOf(log, 'src/parse.ts'), 2, 'and once: another pass commits nothing more');
  });

  test('AC3, with commit per step on: automated, coming back with the new code commits it, once', async () => {
    const log: string[][] = [];
    const { w } = await finishedThenPressed('automated', 's-parse', { git: log });
    assert.equal(commitsOf(log, 'src/parse.ts'), 1, `discriminates: the dial's first finish committed D: ${JSON.stringify(log.filter((a) => a[0] === 'commit'))}`);
    await comeBack(w);
    assert.equal(commitsOf(log, 'src/parse.ts'), 2, 'arriving with the new code finishes D on it, and commits it');
    await comeBack(w);
    assert.equal(commitsOf(log, 'src/parse.ts'), 2, 'and once: arriving again commits nothing more');
  });

  test('AC3: when a step was finished survives a verdict the store drops, so a hand-edited verdict cannot bring the line back', () => {
    const target = tempDir('walk-prefix-store-');
    const plan = thePlan();
    fs.mkdirSync(buildDir(target), { recursive: true });
    fs.writeFileSync(path.join(buildDir(target), 'progress.json'), JSON.stringify({ schemaVersion: 1, current: 's-parse', steps: { 's-parse': { status: 'done', check: { ok: 'yes' }, doneAt: '2026-11-26T01:00:00.000Z' } } }));
    const loaded = loadProgress(target, plan).steps['s-parse'];
    assert.equal(loaded?.check, undefined, 'discriminates: the malformed verdict is dropped');
    assert.equal(loaded?.doneAt, '2026-11-26T01:00:00.000Z', 'and when the step was finished is kept with the rest of the record');
  });

  test('AC3: the line moves the panel\'s repaint key, so it is drawn when it comes and goes', async () => {
    const { w } = await finishedThenPressed('manual');
    const view = w.view();
    const withLine = { ...view, skin: 'system' };
    const entry = view.progress.steps['s-parse']!;
    const without = { ...withLine, progress: { ...view.progress, steps: { ...view.progress.steps, 's-parse': { ...entry, doneAt: '2999-01-01T00:00:00.000Z' } } } };
    assert.ok(renderStepHtml(withLine, SKINS).includes(EARLIER_CODE_NOTE) && !renderStepHtml(without, SKINS).includes(EARLIER_CODE_NOTE), 'discriminates: one page draws the line and the other does not');
    assert.notEqual(stepRenderKey(withLine, SKINS), stepRenderKey(without, SKINS));
  });
});

// ── SF4 of the review, ruled (a): what the learner walks while a re-plan runs is walked ───────────────

/**
 * A small plan where a press's new step lands behind a step the press keeps: `c.ts` stands only on `a.ts`, so the step
 * that replaces it goes straight after `a.ts`, before the independent `b.ts`.
 */
function behindPlan(): PlanLike {
  return {
    ...thePlan(),
    chapters: [{ key: 'src', title: 'src', subtitle: 's', tierPath: 'src' }],
    steps: [
      step('c-src', 1, 'src', 'shape', 'src'),
      step('c-a', 2, 'src', 'file', 'src/a.ts'),
      step('c-b', 3, 'src', 'file', 'src/b.ts'),
      step('c-c', 4, 'src', 'file', 'src/c.ts', ['c-a']),
    ],
  };
}
const BEHIND_FILES: Record<string, string> = {
  'src/a.ts': 'export const a = 1;\n',
  'src/b.ts': 'export const b = 2;\n',
  'src/c.ts': "import { a } from './a';\nexport const c = a + 1;\n",
};

/** What a landing writes, read off the disk: the plan and its versions. */
function onDisk(w: Walk): { plan: string; versions: string[] } {
  const versions = path.join(buildDir(w.target), 'versions');
  return { plan: fs.readFileSync(path.join(buildDir(w.target), 'plan.json'), 'utf8'), versions: fs.existsSync(versions) ? fs.readdirSync(versions).sort() : [] };
}

const REFUSED = /^Nothing was changed, and the road is still there to press\. Why: you went on to /;

suite('a press that would land on what the learner walked since is refused in words, and changes nothing (T-23, its review\'s SF4, ruled a)', function () {
  this.timeout(60_000);

  suiteSetup(async () => {
    const loaded: CoreLoadResult = await loadCore(resolveCoreRoot('../repo-tour', process.cwd()));
    assert.equal(loaded.found, true, loaded.reason ?? 'repo-tour should be found at the sibling checkout');
    realCore = tutorCoreFor(loaded.loaded);
    dialCore = dialCoreFor(loaded.loaded);
  });

  teardown(() => {
    for (const s of sessions.splice(0)) s.dispose();
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A press at D, held at the model while `meanwhile` runs, then let go. */
  async function heldPress(w: Walk, gate: Gate, d: string, meanwhile: () => Promise<void>): Promise<string> {
    w.session.choose(d, 'alt-1');
    await until(() => gate.calls > 0, 'the re-plan to reach the model');
    await meanwhile();
    gate.open();
    await drain(w);
    return w.view().choiceNote ?? '';
  }

  test('manual: the learner walked on past steps the press replaces: refused, naming them; the walk, its records and the plan are as they were', async () => {
    const gate = makeGate();
    const w = openWalk('manual', {}, { gate });
    await drain(w);
    await go(w, 's-src');
    await go(w, 's-parse');
    const before = onDisk(w);
    let walked = new Set<string>();
    let records = '';
    const note = await heldPress(w, gate, 's-parse', async () => {
      for (const id of ['s-store', 's-api', 's-routes']) w.session.goTo(id);
      w.session.setDial('s-routes', 'manual');
      for (const id of ['s-handle', 's-status', 's-view']) w.session.goTo(id);
      await until(() => w.progress().current === 's-view' && w.progress().steps['s-routes']?.dial === 'manual', 'the moves to persist');
      walked = walkedSteps(w.plan(), w.progress());
      records = JSON.stringify(w.progress().steps);
    });
    assert.match(note, REFUSED, `refused in words: ${JSON.stringify(note)}`);
    assert.match(note, /step 5 \(src\/api\/routes\.ts\)/, 'naming a walked step the press would have replaced');
    assert.deepEqual(onDisk(w), before, 'the plan on disk and its versions are as they were');
    assert.equal(w.progress().current, 's-view', 'the learner stays where they are');
    assert.deepEqual([...walkedSteps(w.plan(), w.progress())].sort(), [...walked].sort(), 'every step they walked is still walked');
    assert.equal(JSON.stringify(w.progress().steps), records, 'and every record is as they left it');
  });

  test('automated: the dial finished a step the press replaces when the learner arrived there: walked, so refused, and the learner is not moved back', async () => {
    const gate = makeGate();
    const w = openWalk('automated', {}, { gate });
    await drain(w);
    await go(w, 's-src');
    await go(w, 's-parse');
    const before = onDisk(w);
    const note = await heldPress(w, gate, 's-parse', async () => {
      w.session.next(); w.session.next(); w.session.next();
      await until(() => w.progress().steps['s-routes']?.status === 'done', 'the dial to finish s-routes on arrival');
    });
    assert.match(note, REFUSED, `refused in words: ${JSON.stringify(note)}`);
    assert.match(note, /step 5 \(src\/api\/routes\.ts\)/);
    assert.deepEqual(onDisk(w), before, 'nothing on disk changed');
    assert.equal(w.progress().current, 's-routes', 'the learner is where they went');
    assert.ok(w.plan().steps.some((s) => s.id === 's-routes') && w.progress().steps['s-routes']?.status === 'done', 'and the step they finished is in the walk, finished');
  });

  test('manual: jumped ahead to a step the press keeps: refused, and no step joins the walked prefix', async () => {
    const gate = makeGate();
    const w = openWalk('manual', {}, { gate });
    await drain(w);
    await go(w, 's-src');
    await go(w, 's-parse');
    const before = onDisk(w);
    const note = await heldPress(w, gate, 's-parse', async () => {
      w.session.goTo('s-docs');
      await until(() => w.progress().current === 's-docs', 'the move to persist');
    });
    assert.match(note, REFUSED, `refused in words: ${JSON.stringify(note)}`);
    assert.deepEqual(onDisk(w), before);
    const seen = new Set(thePlan().steps.map((s) => s.id));
    assert.deepEqual([...walkedSteps(w.plan(), w.progress())].filter((id) => !seen.has(id)), [], 'no step they never saw counts as walked');
  });

  test('new steps would land behind where the learner stands, with nothing walked replaced: refused, and nothing changes', async () => {
    const control = openWalk('manual', {}, { plan: behindPlan(), repoFiles: BEHIND_FILES });
    await drain(control);
    await go(control, 'c-src');
    await go(control, 'c-a');
    await press(control, 'c-a');
    assert.match(control.view().choiceNote ?? '', /^Re-planned/, 'discriminates: standing still, the press lands');
    const fresh = control.plan().steps.find((s) => s.derivedFrom === 'c-a' && s.id !== 'c-a')!;
    const bAt = control.plan().steps.find((s) => s.id === 'c-b')!.ordinal;
    assert.ok(fresh.ordinal < bAt, `discriminates: its new step lands before the kept c-b (${fresh.ordinal} < ${bAt})`);

    const gate = makeGate();
    const w = openWalk('manual', {}, { gate, plan: behindPlan(), repoFiles: BEHIND_FILES });
    await drain(w);
    await go(w, 'c-src');
    await go(w, 'c-a');
    const before = onDisk(w);
    const note = await heldPress(w, gate, 'c-a', async () => {
      w.session.goTo('c-b');
      await until(() => w.progress().current === 'c-b', 'the move to persist');
    });
    assert.match(note, /^Nothing was changed, and the road is still there to press\. Why: you went on to step 3 \(src\/b\.ts\) while it re-planned, and the new plan would have put steps you have not seen behind it\./, `refused in words: ${JSON.stringify(note)}`);
    assert.deepEqual(onDisk(w), before);
    assert.equal(w.progress().current, 'c-b');
  });

  test('a learner who goes back before D while it re-plans walks nothing new: the press lands, and they stay where they went', async () => {
    const gate = makeGate();
    const w = openWalk('manual', {}, { gate });
    await drain(w);
    await go(w, 's-src');
    await go(w, 's-parse');
    await go(w, 's-store');
    await go(w, 's-api');
    const note = await heldPress(w, gate, 's-api', async () => {
      w.session.goTo('s-parse');
      await until(() => w.progress().current === 's-parse', 'the move to persist');
    });
    assert.match(note, /^Re-planned/, `going back is not walking on: ${JSON.stringify(note)}`);
    assert.equal(w.progress().current, 's-parse');
  });
});
