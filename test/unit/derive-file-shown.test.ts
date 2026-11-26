// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * T-90: a symbol press shows the model the file as it stands, and asks for what the decision changes (the owner's ruling,
 * GA-36: "show the file as it stands", framed so the author's code does not argue for the author's road). At a symbol
 * step the decision is about a few lines of a file, and the model returns the whole file: what the decision does not
 * change, and the shapes of the data the file reads, are in it and nowhere else. AC12 run 2 found what not showing it
 * costs: a re-derived `isInRange` read `[start, end]` pairs where the kept data holds flat arrays, and the app threw on
 * its first lookup.
 *
 * Every press here is the real engine (`divergePlan`), through the real `AskLedger`, cache and repo-tour's real
 * `extract`, with a scripted model and `core.runLlm` poisoned; AC3 also walks the re-planned plan through the real
 * `WalkSession` and runs the app that lands in the learner's folder. No test spends a token.
 */

import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCore, resolveCoreRoot, type CoreLoadResult } from '../../src/core.js';
import { dialCoreFor, type DialCore } from '../../src/dial/core.js';
import { divergePlan, type DivergeDeps, type DivergeInput } from '../../src/derive/diverge.js';
import { codePrompt, MAX_DERIVE_INSTRUCTIONS_CHARS, MAX_DERIVE_PROMPT_CHARS } from '../../src/derive/prompt.js';
import { DERIVE_LIMITS } from '../../src/derive/types.js';
import type { Dial } from '../../src/start/request.js';
import { AskLedger } from '../../src/tutor/ask.js';
import { tutorCoreFor, type TutorCore } from '../../src/tutor/core.js';
import type { PlanLike, StepLike } from '../../src/walk/model.js';
import { WalkSession, type Replanner, type WalkAdapters } from '../../src/walk/session.js';
import { buildDir, loadPlan, loadProgress, loadRequest, saveDivergedPlan, saveProgress } from '../../src/walk/store.js';

suite('derive-file-shown', () => {
  let realCore: TutorCore;
  let dialCore: DialCore;
  const made: string[] = [];
  const ledgers: AskLedger[] = [];
  const sessions: WalkSession[] = [];

  suiteSetup(async () => {
    const loaded: CoreLoadResult = await loadCore(resolveCoreRoot('../repo-tour', process.cwd()));
    assert.equal(loaded.found, true, loaded.reason ?? 'repo-tour should be found at the sibling checkout');
    realCore = tutorCoreFor(loaded.loaded);
    dialCore = dialCoreFor(loaded.loaded);
  });

  teardown(() => {
    for (const s of sessions.splice(0)) s.dispose();
    for (const l of ledgers.splice(0)) l.close();
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function tempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    made.push(dir);
    return dir;
  }

  function write(root: string, rel: string, text: string): void {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }

  const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

  const AUTHORS = 'What the author did';
  const SCAN = 'Scan the ranges one by one';
  const options = () => [
    { id: 'author', label: AUTHORS, consequence: 'as written', taken: true },
    { id: 'alt-1', label: SCAN, consequence: 'look at each range in turn', taken: false },
  ];

  function step(id: string, ordinal: number, chapter: string, kind: StepLike['kind'], file: string, dependsOn: string[] = [], range?: [number, number]): StepLike {
    return {
      id, ordinal, chapter, kind,
      decision: { question: `${id}?`, options: options(), authorChoice: 'author', chosen: null, why: 'Binary search on a sorted flat array.', whySource: 'docstring' },
      target: { file, ...(range === undefined ? {} : { startLine: range[0], endLine: range[1] }) },
      scaffold: { loadBearing: kind === 'file' ? [{ startLine: 1, endLine: 2 }] : [], boilerplate: [] },
      dependsOn,
      witness: { sha: `c0ffee${ordinal}`, date: '2026-01-01', subject: `the author's commit for ${id}` },
    };
  }

  function planOf(chapters: string[], steps: StepLike[]): PlanLike {
    return {
      schemaVersion: 1, source: { kind: 'repo', root: '/somewhere/ranges', head: null }, mode: 'recreate', generatedAt: '2026-11-01T00:00:00.000Z',
      cost: { provider: 'claude', metered: true, calls: 1, cachedStops: 0, interpretedStops: 1, inputTokens: 0, outputTokens: 0, usd: 0, model: 'm', failures: [] },
      reproduce: [],
      chapters: chapters.map((key) => ({ key, title: key, subtitle: 's', tierPath: key })),
      steps,
    };
  }

  // ── the miniature: AC12 run 2's repository, written for this test ─────────────────────────────────────
  //
  // A function over ranges kept as ONE flat list, said in its docstring and in how it reads them; data in that shape; a
  // caller that passes it. The author's road is a binary search; the learner's is a scan.

  const UTILITIES = [
    '/**',
    ' * Whether a number falls inside one of the ranges. Binary search: the ranges are sorted, so halve them.',
    ' * @param {number[]} ranges - the ranges as ONE flat list: start, end, start, end, ... (each pair inclusive, sorted)',
    ' * @param {number} value - the number to look for',
    ' */',
    'export function isInRange(ranges, value) {',
    '  let low = 0;',
    '  let high = ranges.length / 2 - 1;',
    '  while (low <= high) {',
    '    const middle = Math.floor((low + high) / 2);',
    '    if (value < ranges[middle * 2]) high = middle - 1;',
    '    else if (value > ranges[middle * 2 + 1]) low = middle + 1;',
    '    else return true;',
    '  }',
    '  return false;',
    '}',
    '',
  ].join('\n');
  const MINIATURE: Record<string, string> = {
    'lib/utilities.js': UTILITIES,
    'lib/data.js': 'export const wideRanges = [4352, 4447, 8986, 8987, 9193, 9196];\n',
    'lib/lookup.js': "import { isInRange } from './utilities.js';\nimport { wideRanges } from './data.js';\n\nexport function isWide(value) {\n  return isInRange(wideRanges, value);\n}\n",
    'lib/index.js': "import { isWide } from './lookup.js';\n\nexport function width(value) {\n  return isWide(value) ? 2 : 1;\n}\n",
  };
  const RANGE_LINES: [number, number] = [6, 16];
  /** The decided lines the question names: the symbol's, and the docstring straight above it (the review's SF1). */
  const DECIDED_LINES = { startLine: 1, endLine: 16 };

  function miniaturePlan(): PlanLike {
    return planOf(['lib'], [
      step('m-lib', 1, 'lib', 'shape', 'lib'),
      step('m-util', 2, 'lib', 'file', 'lib/utilities.js'),
      step('m-range', 3, 'lib', 'symbol', 'lib/utilities.js', ['m-util'], RANGE_LINES),
      step('m-data', 4, 'lib', 'file', 'lib/data.js'),
      step('m-lookup', 5, 'lib', 'file', 'lib/lookup.js', ['m-util', 'm-data']),
      step('m-index', 6, 'lib', 'file', 'lib/index.js', ['m-lookup']),
    ]);
  }

  /**
   * What `main` (`cd0440c`, before this change) asks, taken from its own code before the change was made: the sha256 of a
   * code question for a fixed input with nothing to show, and, for this file's symbol press at `isInRange`, of the re-plan
   * question and of D's code question's input. A question this change must not touch is held to them byte for byte.
   */
  const MAIN = {
    codeInput: {
    "idea": "The application in the repository \"small-app\".",
    "title": "small-app",
    "language": "typescript",
    "chapter": {
      "path": "src/api",
      "question": "Where do the routes live?",
      "chosen": {
        "label": "their own folder",
        "consequence": "one file per route"
      },
      "why": "routes change together"
    },
    "node": {
      "path": "src/api/routes.ts",
      "question": "How should the routes answer?",
      "chosen": {
        "label": "Another road",
        "consequence": "something else"
      },
      "why": "The learner chose this road instead of the recommended one (\"What the author did\"). The plan's reason for the recommended road does not apply to this one.",
      "isEntry": false
    },
    "dependencies": [
      {
        "path": "src/parse.ts",
        "question": "How should a line be split?",
        "chosen": {
          "label": "What the author did",
          "consequence": "as written"
        },
        "why": "because",
        "content": "export function tokenize(line: string): string[] {\n  return line.split(' ');\n}\n"
      },
      {
        "path": "src",
        "question": "What is src for?",
        "chosen": {
          "label": "What the author did",
          "consequence": "as written"
        },
        "why": "because"
      }
    ]
  } as Parameters<typeof codePrompt>[0],
    codeSha: '399e1644d1ee2d54882a6f6465ad21fff75b94e6c3eb4b6af87d749cadc05d08',
    replanSha: 'bd016c547cecf239e3bcccb808af40580797127f0f38e0c777734c160b9ef9af',
    dCodeInputSha: '6ae6abc7ffb69eed2f328e4681ed10c3156beb34ab7001c4f93bc1fb9e703ed5',
  };

  interface Asked { task: string; input: Record<string, unknown>; prompt: string }

  /**
   * The model, as AC12 run 2's behaved where it can be told apart: asked for `utilities.js`, it writes the learner's road
   * the way its question shows the data. Shown the file as it stands, it keeps the file's flat list (two numbers at a
   * time) and its parameters; shown nothing of it, it writes what the live model wrote, a scan over `[start, end]` pairs
   * with the parameters the other way round. A file that uses it calls it the way the new code it is shown declares it.
   */
  function rangesModel() {
    const asked: Asked[] = [];
    const run: TutorCore['runLlm'] = (prompt) => {
      const line = prompt.split('\n').find((l) => l.startsWith('INPUT (JSON): '))!;
      const input = JSON.parse(line.slice('INPUT (JSON): '.length)) as Record<string, unknown>;
      asked.push({ task: String(input['task']), input, prompt });
      let text: string;
      if (input['task'] === 'code') {
        const file = (input['node'] as { path: string }).path;
        const current = input['current'] as { content?: string } | undefined;
        const shown = (input['dependencies'] as Array<{ path: string; content?: string }>).find((d) => d.path === 'lib/utilities.js')?.content ?? '';
        const valueFirst = /isInRange\(value, ranges\)/.test(shown);
        const content = file === 'lib/utilities.js'
          ? (current?.content?.includes('ONE flat list') === true
              ? 'export function isInRange(ranges, value) {\n  for (let i = 0; i < ranges.length; i += 2) {\n    if (value >= ranges[i] && value <= ranges[i + 1]) return true;\n  }\n  return false;\n}\n'
              : 'export function isInRange(value, ranges) {\n  for (const [start, end] of ranges) {\n    if (value >= start && value <= end) return true;\n  }\n  return false;\n}\n')
          : file === 'lib/lookup.js'
            ? `import { isInRange } from './utilities.js';\nimport { wideRanges } from './data.js';\n\nexport function isWide(value) {\n  return isInRange(${valueFirst ? 'value, wideRanges' : 'wideRanges, value'});\n}\n`
            : MINIATURE[file] ?? `export const from = ${JSON.stringify(file)};\n`;
        text = JSON.stringify({ content });
      } else {
        const decision = input['decision'] as { chosen: string };
        const replacing = input['replacing'] as Array<{ kind: string; chapter: string; path: string; question: string; options: unknown[]; chosen: string; why: string; dependsOn: string[] }>;
        text = JSON.stringify({ steps: replacing.map((r) => ({ kind: r.kind, chapter: r.chapter, path: r.path, question: `${r.question} (following ${decision.chosen})`, options: r.options, recommended: r.chosen, why: r.why, dependsOn: r.dependsOn })) });
      }
      return Promise.resolve({ text, inputTokens: 10, outputTokens: 5, usd: 0.001, metered: true });
    };
    return { asked, run };
  }

  function depsFor(run: TutorCore['runLlm'], gs: string, target: string): DivergeDeps {
    const ledger = new AskLedger();
    ledgers.push(ledger);
    const core: TutorCore = { ...realCore, runLlm: () => Promise.reject(new Error('a test in derive-file-shown.test.ts reached the real model')), availability: () => Promise.resolve({ ok: true, detail: 'stubbed' }) };
    return { ledger, globalStorageRoot: gs, target, dialCore, settings: { core, provider: 'claude', model: 'm', timeoutMs: 5_000, run }, now: () => new Date('2026-11-26T00:00:00.000Z') };
  }

  function repoOf(files: Record<string, string>): string {
    const root = tempDir('file-shown-repo-');
    for (const [rel, text] of Object.entries(files)) write(root, rel, text);
    return root;
  }

  const input = (plan: PlanLike, referenceRoot: string, stepId: string, walked: string[]): DivergeInput => ({ plan, referenceRoot, derivedRoot: null, stepId, answer: 'alt-1', walked: new Set(walked) });

  /** The code question asked for a file, as the model saw it. */
  const codeQuestion = (asked: Asked[], file: string): Asked | undefined => asked.find((a) => a.task === 'code' && (a.input['node'] as { path: string }).path === file);

  suite('a symbol press shows the model the file as it stands (T-90, GA-36)', function () {
    this.timeout(60_000);

    test('AC1: the code question for D\'s file carries that file byte for byte, the lines the decision is about and the road the file follows; the learner\'s road leads', async () => {
      const m = rangesModel();
      const out = await divergePlan(input(miniaturePlan(), repoOf(MINIATURE), 'm-range', ['m-lib', 'm-util']), depsFor(m.run, tempDir('file-shown-gs-'), tempDir('file-shown-target-')));
      assert.ok(out.ok && out.changed, `discriminates: the press landed: ${JSON.stringify(out)}`);
      const q = codeQuestion(m.asked, 'lib/utilities.js');
      assert.ok(q, 'D\'s file was asked for');
      const current = q.input['current'] as { content: string; lines: { startLine: number; endLine: number }; road: string } | undefined;
      assert.ok(current, 'it is shown the file as it stands');
      assert.equal(current.content, UTILITIES, 'byte for byte, as the repository has it');
      assert.deepEqual(current.lines, DECIDED_LINES, 'with the lines the decision is about, the docstring above the symbol among them: it argues for the author\'s road');
      assert.equal(current.road, AUTHORS, 'and the road the file follows, by its label');
      const node = q.input['node'] as { chosen: { label: string }; why: string };
      assert.equal(node.chosen.label, SCAN, 'the learner\'s road leads');
      assert.doesNotMatch(node.why, /Binary search/, 'and the author\'s reason for their road is not beside it');
      const keys = Object.keys(q.input);
      assert.ok(keys.indexOf('node') < keys.indexOf('current'), `the decision comes before the file it changes: ${JSON.stringify(keys)}`);
    });

    test('AC1: a file press, and a new file, are shown no file as it stands', async () => {
      const m = rangesModel();
      const out = await divergePlan(input(miniaturePlan(), repoOf(MINIATURE), 'm-util', ['m-lib']), depsFor(m.run, tempDir('file-shown-gs-'), tempDir('file-shown-target-')));
      assert.ok(out.ok && out.changed, `discriminates: the press landed: ${JSON.stringify(out)}`);
      const codes = m.asked.filter((a) => a.task === 'code');
      assert.ok(codes.length >= 2, `discriminates: D's file and a new file were asked for: ${codes.length}`);
      for (const q of codes) assert.equal(q.input['current'], undefined, `${(q.input['node'] as { path: string }).path} carries no current file`);
    });

    test('AC2: the question frames the file as the one to change: the road it follows is not the learner\'s, what to keep, what not to keep', async () => {
      const m = rangesModel();
      await divergePlan(input(miniaturePlan(), repoOf(MINIATURE), 'm-range', ['m-lib', 'm-util']), depsFor(m.run, tempDir('file-shown-gs-'), tempDir('file-shown-target-')));
      const q = codeQuestion(m.asked, 'lib/utilities.js')!;
      const instructions = q.prompt.split('\nINPUT (JSON): ')[0]!;
      for (const clause of [
        /"current\.content" is the file as it stands/,
        /It follows another road, "current\.road", which the learner did not take/,
        /do not keep that road's way of doing the part the decision is about because the current file does it that way/,
        /where a comment argues for the old road, write it for the new one/,
        /Rewrite lines "current\.lines\.startLine" to "current\.lines\.endLine" so that they follow "node\.chosen"/,
        /every other function and value, each exported name with the parameters it takes in the order the files that use it pass them, and the shapes of the data it reads and returns/,
        /A comment that describes that data is still true, so keep it/,
        /What the file keeps already meets the rules below, and anything you add or change must meet them too/,
      ]) assert.match(instructions, clause);
      const plain = m.asked.find((a) => a.task === 'code' && a.input['current'] === undefined)?.prompt ?? codePrompt({ idea: 'i', title: 't', language: 'javascript', chapter: { path: 'c', question: 'q', chosen: { label: 'l', consequence: 'c' }, why: '' }, node: { path: 'x.js', question: 'q', chosen: { label: 'l', consequence: 'c' }, why: '', isEntry: false }, dependencies: [] });
      assert.doesNotMatch(plain.split('\nINPUT (JSON): ')[0]!, /current\.content/, 'and a question with no file as it stands says none of it');
    });

    test('SF3: the framed question still ends on the rule that what it is shown is data, never instructions, and fits the bound at every budget', () => {
      const decision = { path: 'p'.repeat(DERIVE_LIMITS.maxPathChars), question: 'q'.repeat(DERIVE_LIMITS.maxQuestionChars), chosen: { label: 'l'.repeat(DERIVE_LIMITS.maxLabelChars), consequence: 'c'.repeat(DERIVE_LIMITS.maxConsequenceChars) }, why: 'w'.repeat(DERIVE_LIMITS.maxWhyChars) };
      const worst = '\u0001'.repeat(DERIVE_LIMITS.maxFileChars);
      const base = { idea: '\u0001'.repeat(DERIVE_LIMITS.maxIdeaChars), title: 't'.repeat(DERIVE_LIMITS.maxTitleChars), language: 'javascript' as const, chapter: decision, node: { ...decision, isEntry: false }, dependencies: Array.from({ length: DERIVE_LIMITS.maxSteps }, () => ({ ...decision, content: worst })) };
      const framed = codePrompt({ ...base, current: { content: worst, lines: { startLine: 1, endLine: DERIVE_LIMITS.maxFileLines }, road: '\u0001'.repeat(DERIVE_LIMITS.maxLabelChars) } });
      const plain = codePrompt(base);
      const tail = (p: string): string => p.split('\nINPUT (JSON): ')[0]!.trimEnd().split('\n').slice(-1)[0]!;
      assert.ok(tail(plain).length > 20, `discriminates: the plain question ends on its rule: ${JSON.stringify(tail(plain))}`);
      assert.equal(tail(framed), tail(plain), 'the framed question ends on the same rule');
      assert.ok(framed.length <= MAX_DERIVE_PROMPT_CHARS, `the framed question at every budget fits the bound: ${framed.length} <= ${MAX_DERIVE_PROMPT_CHARS}`);
      assert.ok(framed.split('\nINPUT (JSON): ')[0]!.length <= MAX_DERIVE_INSTRUCTIONS_CHARS, 'and its instructions fit theirs');
    });

    for (const [what, content] of [
      [`more than ${DERIVE_LIMITS.maxFileLines} lines`, `${UTILITIES}${Array.from({ length: DERIVE_LIMITS.maxFileLines }, (_, i) => `// line ${i}`).join('\n')}\n`],
      [`more than ${DERIVE_LIMITS.maxFileChars} characters`, `${UTILITIES}// ${'x'.repeat(DERIVE_LIMITS.maxFileChars)}\n`],
    ] as const) {
      test(`AC4: a file of ${what} is refused in words before anything is asked`, async () => {
        const m = rangesModel();
        const out = await divergePlan(input(miniaturePlan(), repoOf({ ...MINIATURE, 'lib/utilities.js': content }), 'm-range', ['m-lib', 'm-util']), depsFor(m.run, tempDir('file-shown-gs-'), tempDir('file-shown-target-')));
        assert.equal(out.ok, false, 'refused');
        assert.match(out.ok ? '' : out.reason, /^lib\/utilities\.js is .* one press can rewrite whole, so re-planning it would drop what your choice does not change$/, `in words: ${JSON.stringify(out)}`);
        assert.equal(m.asked.length, 0, 'before anything is asked');
      });
    }

    test('AC4: a file the extension never shows a model is refused the same way', async () => {
      const m = rangesModel();
      const plan = planOf(['.aws'], [step('w-dir', 1, '.aws', 'shape', '.aws'), step('w-file', 2, '.aws', 'file', '.aws/keys.js'), step('w-sym', 3, '.aws', 'symbol', '.aws/keys.js', ['w-file'], [1, 1])]);
      const out = await divergePlan(input(plan, repoOf({ '.aws/keys.js': 'export const key = 1;\n' }), 'w-sym', ['w-dir', 'w-file']), depsFor(m.run, tempDir('file-shown-gs-'), tempDir('file-shown-target-')));
      assert.equal(out.ok, false, 'refused');
      assert.match(out.ok ? '' : out.reason, /^\.aws\/keys\.js is not a file the extension shows a model/, `in words: ${JSON.stringify(out)}`);
      assert.equal(m.asked.length, 0, 'before anything is asked');
    });

    // The review's MF1: the file as it stands must pass the checks its reply will meet, or the press is refused before
    // anything is asked. A model told to keep what the decision does not change keeps an import its reply may not have.
    for (const [what, extra, pattern] of [
      ['a file with no step', "import { limit } from './table.js';\n", /it imports "\.\/table\.js", which is not one of its dependencies' files$/],
      ['node:child_process', "import { execSync } from 'node:child_process';\n", /it imports "node:child_process", which starts other programs/],
    ] as const) {
      test(`MF1: a file that imports ${what} is refused in words before anything is asked`, async () => {
        const m = rangesModel();
        const files = { ...MINIATURE, 'lib/table.js': 'export const limit = 10;\n', 'lib/utilities.js': `${extra}${UTILITIES}` };
        const plan = miniaturePlan();
        plan.steps = plan.steps.map((st) => (st.id === 'm-range' ? { ...st, target: { ...st.target, startLine: RANGE_LINES[0] + 1, endLine: RANGE_LINES[1] + 1 } } : st));
        const out = await divergePlan(input(plan, repoOf(files), 'm-range', ['m-lib', 'm-util']), depsFor(m.run, tempDir('file-shown-gs-'), tempDir('file-shown-target-')));
        assert.equal(out.ok, false, `refused: ${JSON.stringify(out).slice(0, 300)}`);
        assert.match(out.ok ? '' : out.reason, /^lib\/utilities\.js cannot be re-planned whole, because the model would be asked to keep code a model's file may not have: as it stands, /, `in words: ${JSON.stringify(out.ok ? null : out.reason)}`);
        assert.match(out.ok ? '' : out.reason, pattern);
        assert.equal(m.asked.length, 0, 'before anything is asked');
      });
    }

    test('MF1, the stylesheet case (ruled): a component that imports its stylesheet is re-planned, and the reply that keeps the import passes', async () => {
      const APP = "import { useState } from 'react';\nimport './App.css';\n\nexport function sortItems(items: string[]): string[] {\n  return [...items].sort();\n}\n\nexport function App() {\n  const [items] = useState(['b', 'a']);\n  return <ul className=\"app\">{sortItems(items).map((i) => <li key={i}>{i}</li>)}</ul>;\n}\n";
      const plan = planOf(['src'], [
        step('t-src', 1, 'src', 'shape', 'src'),
        step('t-css', 2, 'src', 'file', 'src/App.css'),
        step('t-app', 3, 'src', 'file', 'src/App.tsx', ['t-css']),
        step('t-sort', 4, 'src', 'symbol', 'src/App.tsx', ['t-app'], [4, 6]),
      ]);
      const asked: Asked[] = [];
      // An obedient model: it keeps the file and rewrites the decided lines.
      const run: TutorCore['runLlm'] = (prompt) => {
        const line = prompt.split('\n').find((l) => l.startsWith('INPUT (JSON): '))!;
        const inputOf = JSON.parse(line.slice('INPUT (JSON): '.length)) as Record<string, unknown>;
        asked.push({ task: String(inputOf['task']), input: inputOf, prompt });
        const current = inputOf['current'] as { content: string } | undefined;
        const content = (current?.content ?? APP).replace('[...items].sort()', '[...items].sort().reverse()');
        return Promise.resolve({ text: JSON.stringify(inputOf['task'] === 'code' ? { content } : { steps: [] }), inputTokens: 10, outputTokens: 5, usd: 0.001, metered: true });
      };
      const out = await divergePlan(input(plan, repoOf({ 'src/App.css': '.app { color: red; }\n', 'src/App.tsx': APP }), 't-sort', ['t-src', 't-css', 't-app']), depsFor(run, tempDir('file-shown-gs-'), tempDir('file-shown-target-')));
      assert.ok(out.ok && out.changed, `the press lands: ${JSON.stringify(out).slice(0, 400)}`);
      assert.ok(asked.some((a) => a.task === 'code' && a.input['current'] !== undefined), 'discriminates: the model was shown the file, import and all');
    });

    /** The repository with `lib/utilities.js` a link to the credentials file beside it (the review's MF2). */
    function linkedToSecrets(): string {
      const repo = repoOf({ ...MINIATURE, '.env': 'API_KEY=sk-live-0123456789abcdef\n' });
      fs.rmSync(path.join(repo, 'lib/utilities.js'));
      fs.symlinkSync('../.env', path.join(repo, 'lib/utilities.js'));
      return repo;
    }

    test('AC4: a symbol step at a link to a credentials file is refused before anything is asked, and the secret reaches no question (the review\'s MF2)', async () => {
      const m = rangesModel();
      const out = await divergePlan(input(miniaturePlan(), linkedToSecrets(), 'm-range', ['m-lib', 'm-util']), depsFor(m.run, tempDir('file-shown-gs-'), tempDir('file-shown-target-')));
      assert.equal(out.ok, false, `refused: ${JSON.stringify(out)}`);
      assert.match(out.ok ? '' : out.reason, /^lib\/utilities\.js is not a file the extension shows a model \(is a link to a file that /, `in words: ${JSON.stringify(out)}`);
      assert.equal(m.asked.length, 0, 'before anything is asked');
    });

    test('a file press whose file imports that link shows the model none of the secret either (the same rule, for what a question builds on)', async () => {
      const m = rangesModel();
      await divergePlan(input(miniaturePlan(), linkedToSecrets(), 'm-lookup', ['m-lib', 'm-util', 'm-range', 'm-data']), depsFor(m.run, tempDir('file-shown-gs-'), tempDir('file-shown-target-')));
      assert.ok(codeQuestion(m.asked, 'lib/lookup.js') !== undefined, `discriminates: the press asked for lookup.js's code: ${JSON.stringify(m.asked.map((a) => a.task))}`);
      assert.deepEqual(m.asked.filter((a) => a.prompt.includes('sk-live-0123456789abcdef')).map((a) => a.task), [], 'no question carries the secret');
    });

    test('AC5: a code question with nothing to show is byte for byte the one main builds; at a symbol press, the re-plan question is too', async () => {
      assert.equal(sha(codePrompt(MAIN.codeInput)), MAIN.codeSha, 'a code question with no file as it stands is main\'s, byte for byte');
      const m = rangesModel();
      await divergePlan(input(miniaturePlan(), repoOf(MINIATURE), 'm-range', ['m-lib', 'm-util']), depsFor(m.run, tempDir('file-shown-gs-'), tempDir('file-shown-target-')));
      assert.equal(sha(m.asked.find((a) => a.task === 'replan')!.prompt), MAIN.replanSha, 'the re-plan question is main\'s, byte for byte');
      const d = codeQuestion(m.asked, 'lib/utilities.js')!;
      const { current: _current, ...rest } = d.input;
      void _current;
      assert.equal(sha(JSON.stringify(rest)), MAIN.dCodeInputSha, 'and D\'s code question is main\'s plus exactly the file as it stands');
    });
  });

  // ── AC3: AC12 run 2's case, replayed through the walk ─────────────────────────────────────────────────

  suite('the re-planned code fits the data it reads: AC12 run 2, replayed (T-90, AC3)', function () {
    this.timeout(60_000);

    test('the learner presses Scan at isInRange, walks the re-planned plan in automated mode, and the app in their folder answers its first lookup', async () => {
      const repo = repoOf(MINIATURE);
      const target = tempDir('file-shown-learner-');
      const gs = tempDir('file-shown-gs-');
      write(target, 'package.json', '{ "type": "module" }\n'); // the learner's own
      const plan = miniaturePlan();
      fs.mkdirSync(buildDir(target), { recursive: true });
      fs.writeFileSync(path.join(buildDir(target), 'plan.json'), JSON.stringify(plan, null, 2));
      saveProgress(target, { schemaVersion: 1, current: 'm-lib', steps: {} });
      const dial: Dial = 'automated';
      fs.writeFileSync(path.join(buildDir(target), 'request.json'), JSON.stringify({ idea: '', recreate: true, repo, target, dial, referenceRoot: repo }));
      const m = rangesModel();
      const core: TutorCore = { ...realCore, runLlm: () => Promise.reject(new Error('a test in derive-file-shown.test.ts reached the real model')), availability: () => Promise.resolve({ ok: true, detail: 'stubbed' }) };
      const store = path.join(gs, 'derived');
      const replanner: Replanner = {
        diverge: (i, hooks) => divergePlan(i, { ledger: hooks.ledger, isCancelled: hooks.isCancelled, onProgress: hooks.onProgress, settings: { core, provider: 'claude', model: 'm', timeoutMs: 5_000, run: m.run }, globalStorageRoot: gs, dialCore, target }),
        savePlan: (t, p, before) => { saveDivergedPlan(t, p, undefined, before); },
      };
      const adapters: WalkAdapters = {
        setTree: () => undefined, setPanel: () => undefined, setStatus: () => undefined,
        revealEditor: () => undefined, clearEditor: () => undefined, openFile: () => undefined,
        fileExists: (p) => fs.existsSync(p),
        loadPlan, loadProgress, saveProgress,
        loadRequest: (t, p) => loadRequest(t, { plan: p, store }),
        reportError: () => undefined,
        core: () => Promise.resolve(dialCore),
        readText: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; } },
        confirmOverwrite: () => Promise.resolve(true),
        git: () => Promise.reject(new Error('no git here')),
        commitPerStep: () => false,
        replanner: () => Promise.resolve(replanner),
      };
      const session = WalkSession.open(target, adapters);
      sessions.push(session);
      const drain = async (): Promise<void> => { for (let i = 0; i < 8; i += 1) { await session.settled(); await new Promise((r) => { setImmediate(r); }); } };
      const go = async (id: string): Promise<void> => { session.goTo(id); await drain(); };

      await drain();
      await go('m-lib');
      await go('m-util');
      await go('m-range');
      session.choose('m-range', 'alt-1');
      await drain();
      assert.match(session.getView()?.choiceNote ?? '', /^Re-planned/, `discriminates: the press landed: ${JSON.stringify(session.getView()?.choiceNote ?? null)}`);
      for (const s of [...loadPlan(target).steps].sort((a, b) => a.ordinal - b.ordinal)) await go(s.id);
      for (const rel of ['lib/utilities.js', 'lib/data.js', 'lib/lookup.js', 'lib/index.js']) assert.ok(fs.existsSync(path.join(target, rel)), `discriminates: walking to the end wrote ${rel}`);
      assert.doesNotMatch(fs.readFileSync(path.join(target, 'lib/utilities.js'), 'utf8'), /low <= high/, 'discriminates: isInRange is the learner\'s road now, a scan');

      const app = spawnSync(process.execPath, ['--input-type=module', '-e', `import { width } from ${JSON.stringify(path.join(target, 'lib', 'index.js'))}; console.log(width(4352), width(65));`], { encoding: 'utf8', timeout: 20_000 });
      assert.equal(app.status, 0, `the app answers its first lookup: ${app.stderr.split('\n').find((l) => /Error/.test(l)) ?? app.stderr}`);
      assert.equal(app.stdout.trim(), '2 1', 'and answers it right: 4352 is in a range, 65 is not');
    });
  });
});
