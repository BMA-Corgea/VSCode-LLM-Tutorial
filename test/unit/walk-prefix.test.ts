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
import { MODEL_CODE_NOTE, treeModel, walkedSteps, writesModelCode, type PlanLike, type Progress, type ProgressStep, type StepLike } from '../../src/walk/model.js';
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

/** The model: code is a small file that names its path; a re-plan returns one step per step it is asked to replace. */
function scriptedModel(): TutorCore['runLlm'] {
  return (prompt) => {
    const line = prompt.split('\n').find((l) => l.startsWith('INPUT (JSON): '))!;
    const input = JSON.parse(line.slice('INPUT (JSON): '.length)) as Record<string, unknown>;
    let text: string;
    if (input['task'] === 'code') {
      const file = (input['node'] as { path: string }).path;
      text = JSON.stringify({ content: `${MODELS}${JSON.stringify(file)};\n\nexport function handle(body: string): number {\n  return body.length;\n}\n` });
    } else {
      const decision = input['decision'] as { chosen: string };
      const replacing = input['replacing'] as Array<{ kind: string; chapter: string; path: string; question: string; options: unknown[]; chosen: string; why: string; dependsOn: string[] }>;
      text = JSON.stringify({ steps: replacing.map((r) => ({ kind: r.kind, chapter: r.chapter, path: r.path, question: `${r.question} (following ${decision.chosen})`, options: r.options, recommended: r.chosen, why: r.why, dependsOn: r.dependsOn })) });
    }
    return Promise.resolve({ text, inputTokens: 10, outputTokens: 5, usd: 0.001, metered: true });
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
function newFolder(dial: Dial, own: Record<string, string> = {}): Folder {
  const target = tempDir('walk-prefix-target-');
  const repo = tempDir('walk-prefix-repo-');
  const gs = tempDir('walk-prefix-gs-');
  for (const [rel, text] of Object.entries(REPO_FILES)) write(repo, rel, text);
  for (const [rel, text] of Object.entries({ ...LEARNERS_OWN, ...own })) write(target, rel, text);
  fs.mkdirSync(path.join(target, 'scratch'));
  fs.symlinkSync('notes.md', path.join(target, 'latest-notes'));
  const plan = thePlan();
  fs.mkdirSync(buildDir(target), { recursive: true });
  fs.writeFileSync(path.join(buildDir(target), 'plan.json'), JSON.stringify(plan, null, 2));
  saveProgress(target, seeded(dial)(plan));
  fs.writeFileSync(path.join(buildDir(target), 'request.json'), JSON.stringify({ idea: '', recreate: true, repo, target, dial, referenceRoot: repo }));
  return { dial, target, repo, gs };
}

/** A walk over the real engine, on a new folder. `answers` are the learner's to the Overwrite question, in order. */
function openWalk(dial: Dial, own: Record<string, string> = {}, answers: boolean[] = []): Walk {
  return walkOn(newFolder(dial, own), answers);
}

/** A session on a folder, as opening the walk (or reloading the window) starts one. */
function walkOn(folder: Folder, answers: boolean[] = []): Walk {
  const { dial, target, repo, gs } = folder;
  const core: TutorCore = { ...realCore, runLlm: () => Promise.reject(new Error('a test in walk-prefix.test.ts reached the real model')), availability: () => Promise.resolve({ ok: true, detail: 'stubbed' }) };
  const store = path.join(gs, 'derived');
  const replanner: Replanner = {
    diverge: (input, hooks) => divergePlan(input, {
      ledger: hooks.ledger, isCancelled: hooks.isCancelled, onProgress: hooks.onProgress,
      settings: { core, provider: 'claude', model: 'm', timeoutMs: 5_000, run: scriptedModel() }, globalStorageRoot: gs, dialCore, target,
    }),
    savePlan: (t, p, before) => { saveDivergedPlan(t, p, undefined, before); },
  };
  const queue = [...answers];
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
    git: () => Promise.reject(new Error('no git here')),
    commitPerStep: () => false,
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
  const records = (planBefore['divergences'] as unknown[] | undefined)?.length ?? 0;
  await press(w, d);
  assert.match(w.view().choiceNote ?? '', /^Re-planned/, `discriminates: the press landed: ${JSON.stringify(w.view().choiceNote ?? null)}`);
  const planAfter = w.plan();
  assert.equal((planAfter['divergences'] as unknown[] | undefined)?.length, records + 1, 'discriminates: the press is on the record');
  return { w, d, planBefore, progressBefore, folderBefore, bytesBefore, walked, planAfter, progressAfter: w.progress(), folderAfter: snapshot(w.target) };
}

/** What a walked step is, in the plan: everything but its place in the order, which is pinned apart. */
const asWalked = (s: StepLike | undefined): unknown => (s === undefined ? undefined : {
  id: s.id, kind: s.kind, decision: s.decision, target: s.target, scaffold: s.scaffold, dependsOn: s.dependsOn, witness: s.witness, derivedFrom: s.derivedFrom ?? null,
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
          assert.deepEqual(asWalked(after), asWalked(before), `walked step ${id} comes back with the same id, kind, decision, target, scaffold, dependsOn and witness`);
          assert.deepEqual(r.progressAfter.steps[id], r.progressBefore.steps[id], `walked step ${id}'s record (status, check, choice, dial, conversation) is as the learner left it`);
        }
        assert.deepEqual(inOrder(r.planAfter, r.walked), inOrder(r.planBefore, r.walked), 'the walked steps keep their order');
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
async function finishedThenPressed(dial: Dial, d = 's-parse'): Promise<{ w: Walk; record: ProgressStep }> {
  const w = openWalk(dial, dial === 'manual' ? { 'src/parse.ts': '// the learner\'s own src/parse.ts\n' } : {});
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
      assert.deepEqual({ status: now.status, check: now.check, dial: now.dial }, { status: record.status, check: record.check, dial: record.dial }, 'D\'s tick and verdict are as the learner left them');
      assert.equal(record.check?.ok, true, 'discriminates: D had a passing verdict');
      assert.equal(now.chosen, 'alt-1', 'and the press is recorded');
      assert.ok(said(w), `D's page says its code changed since: ${JSON.stringify(w.notes())}`);
      assert.ok(w.notes().includes(MODEL_CODE_NOTE), 'beside the line that says a model wrote it');
      assert.equal((w.notes().match(/come back to this step/g) ?? []).length, 1, `the way back to the new code is said once: ${JSON.stringify(w.notes())}`);
      await go(w, 's-store');
      const node = treeModel(w.plan(), w.progress()).flatMap((c) => c.steps).find((s) => s.id === 's-parse')!;
      assert.deepEqual({ status: node.status, check: node.check }, { status: 'done', check: 'pass' }, 'the tree still ticks D');
      await go(w, 's-parse');
      assert.ok(said(w), 'and its page still says why');
    });
  }

  test('AC3, at a symbol step: D keeps its record, and its page says its code changed since', async () => {
    const { w, record } = await finishedThenPressed('manual', 's-handle');
    const now = w.progress().steps['s-handle']!;
    assert.deepEqual({ status: now.status, check: now.check }, { status: record.status, check: record.check });
    assert.ok(said(w), `D's page says it: ${JSON.stringify(w.notes())}`);
  });

  test('AC3: the page still says it after a reload', async () => {
    const { w } = await finishedThenPressed('scaffolded');
    w.session.dispose();
    const again = walkOn(w.folder);
    await drain(again);
    assert.equal(again.view().step.id, 's-parse', 'discriminates: the learner is back on D');
    assert.ok(said(again), `said again, from the record on disk: ${JSON.stringify(again.notes())}`);
  });

  for (const dial of DIALS) {
    test(`AC3, ${dial}: once the learner checks D again on its new code, the page stops saying it`, async () => {
      const { w } = await finishedThenPressed(dial);
      await go(w, 's-store');
      await go(w, 's-parse'); // arriving: the dial writes the new code, or its stub, or outlines it
      if (dial !== 'automated') write(w.target, 'src/parse.ts', w.reference('s-parse'));
      assert.ok(fs.readFileSync(path.join(w.target, 'src/parse.ts'), 'utf8').startsWith(MODELS), 'discriminates: the new code is in the learner\'s file');
      assert.ok(said(w), 'discriminates: said until the learner checks again');
      w.session.runCheck();
      await drain(w);
      assert.equal(w.progress().steps['s-parse']?.check?.ok, true, 'discriminates: the new verdict passed');
      assert.ok(!said(w), `a verdict on the new code is not about the earlier code: ${JSON.stringify(w.notes())}`);
    });
  }

  test('AC3: a D finished only after the press is never said to be finished on its earlier code', async () => {
    // Automated, and the learner kept their own file the first time they were asked, so D was not finished at the press.
    const w = openWalk('automated', { 'src/parse.ts': '// the learner\'s own src/parse.ts\n' }, [false]);
    await drain(w);
    await go(w, 's-src');
    await go(w, 's-parse');
    assert.equal(w.progress().steps['s-parse']?.status ?? 'pending', 'pending', 'discriminates: D was not finished at the press');
    await press(w, 's-parse');
    assert.match(w.view().choiceNote ?? '', /^Re-planned/);
    await go(w, 's-store');
    await go(w, 's-parse'); // asked again, and this time the learner takes the new code: arriving finishes D
    assert.equal(w.progress().steps['s-parse']?.status, 'done', 'discriminates: D was finished on its new code');
    assert.equal(w.progress().steps['s-parse']?.check, undefined, 'discriminates: with no verdict to tell it apart by time');
    assert.ok(!said(w), `D was finished on its new code: ${JSON.stringify(w.notes())}`);
  });

  test('AC3: not said on a D that was not finished, nor on another step\'s page', async () => {
    const w = openWalk('manual', { 'src/parse.ts': '// the learner\'s own src/parse.ts\n' });
    await drain(w);
    await go(w, 's-src');
    await go(w, 's-parse');
    await press(w, 's-parse');
    assert.match(w.view().choiceNote ?? '', /^Re-planned/);
    assert.ok(!said(w), `D was not finished: ${JSON.stringify(w.notes())}`);
    const f = await finishedThenPressed('manual');
    await go(f.w, 's-store');
    assert.ok(!said(f.w), 'not on another step\'s page');
  });

  test('AC3: the line moves the panel\'s repaint key, so it is drawn when it comes and goes', async () => {
    const { w } = await finishedThenPressed('manual');
    const view = w.view();
    const withLine = { ...view, skin: 'system' };
    const entry = view.progress.steps['s-parse']!;
    const without = { ...withLine, progress: { ...view.progress, steps: { ...view.progress.steps, 's-parse': { ...entry, check: { ok: true, at: '2999-01-01T00:00:00.000Z' } } } } };
    assert.ok(renderStepHtml(withLine, SKINS).includes(EARLIER_CODE_NOTE) && !renderStepHtml(without, SKINS).includes(EARLIER_CODE_NOTE), 'discriminates: one page draws the line and the other does not');
    assert.notEqual(stepRenderKey(withLine, SKINS), stepRenderKey(without, SKINS));
  });
});
