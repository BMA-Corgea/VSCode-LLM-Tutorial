// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * T-182: a re-plan's code question is shown the files it builds on (`shownContent`, T-22), never one the extension
 * withholds from a model. A file is withheld by its real name too: a link named like code to a credentials file is the
 * credentials file (T-92: `config.ts -> .env` is `.env`), as the tutor and the reproduce copy already ask. Found by
 * T-90's blind review (MF2), driven there on `main`: a file press at a file that imports `lib/utilities.js -> ../.env`
 * sent the credentials, whole, in that file's code question.
 *
 * The real engine (`divergePlan`), the real `AskLedger`, cache and repo-tour's real `extract`, a scripted model, and
 * `core.runLlm` poisoned. No test spends a token.
 */

import * as assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCore, resolveCoreRoot, type CoreLoadResult } from '../../src/core.js';
import { dialCoreFor, type DialCore } from '../../src/dial/core.js';
import { divergePlan, type DivergeDeps } from '../../src/derive/diverge.js';
import { AskLedger } from '../../src/tutor/ask.js';
import { tutorCoreFor, type TutorCore } from '../../src/tutor/core.js';
import type { PlanLike, StepLike } from '../../src/walk/model.js';

suite('derive-shown-links', () => {
  let realCore: TutorCore;
  let dialCore: DialCore;
  const made: string[] = [];
  const ledgers: AskLedger[] = [];

  suiteSetup(async () => {
    const loaded: CoreLoadResult = await loadCore(resolveCoreRoot('../repo-tour', process.cwd()));
    assert.equal(loaded.found, true, loaded.reason ?? 'repo-tour should be found at the sibling checkout');
    realCore = tutorCoreFor(loaded.loaded);
    dialCore = dialCoreFor(loaded.loaded);
  });

  teardown(() => {
    for (const l of ledgers.splice(0)) l.close();
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function tempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    made.push(dir);
    return dir;
  }

  const SECRET = 'sk-live-0123456789abcdef';

  const options = () => [
    { id: 'author', label: 'What the author did', consequence: 'as written', taken: true },
    { id: 'alt-1', label: 'Another road', consequence: 'something else', taken: false },
  ];

  function step(id: string, ordinal: number, kind: StepLike['kind'], file: string, dependsOn: string[] = []): StepLike {
    return {
      id, ordinal, chapter: 'lib', kind,
      decision: { question: `${id}?`, options: options(), authorChoice: 'author', chosen: null, why: 'because', whySource: 'interpret' },
      target: { file },
      scaffold: { loadBearing: kind === 'file' ? [{ startLine: 1, endLine: 1 }] : [], boilerplate: [] },
      dependsOn,
      witness: { sha: null, date: null, subject: null },
    };
  }

  /** `lookup.js` stands on `utilities.js`, which is a link to the credentials file beside the repository's code. */
  function linkedPlan(): PlanLike {
    return {
      schemaVersion: 1, source: { kind: 'repo', root: '/somewhere/linked', head: null }, mode: 'recreate', generatedAt: '2026-11-01T00:00:00.000Z',
      cost: { provider: 'claude', metered: true, calls: 1, cachedStops: 0, interpretedStops: 1, inputTokens: 0, outputTokens: 0, usd: 0, model: 'm', failures: [] },
      reproduce: [],
      chapters: [{ key: 'lib', title: 'lib', subtitle: 's', tierPath: 'lib' }],
      steps: [
        step('k-lib', 1, 'shape', 'lib'),
        step('k-util', 2, 'file', 'lib/utilities.js'),
        step('k-lookup', 3, 'file', 'lib/lookup.js', ['k-util']),
        step('k-index', 4, 'file', 'lib/index.js', ['k-lookup']),
      ],
    };
  }

  function linkedRepo(): string {
    const root = tempDir('shown-links-repo-');
    fs.mkdirSync(path.join(root, 'lib'));
    fs.writeFileSync(path.join(root, '.env'), `API_KEY=${SECRET}\n`);
    fs.symlinkSync('../.env', path.join(root, 'lib', 'utilities.js'));
    fs.writeFileSync(path.join(root, 'lib', 'lookup.js'), "import { isInRange } from './utilities.js';\nexport const isWide = (v) => isInRange([4352, 4447], v);\n");
    fs.writeFileSync(path.join(root, 'lib', 'index.js'), "import { isWide } from './lookup.js';\nexport const width = (v) => (isWide(v) ? 2 : 1);\n");
    return root;
  }

  interface Asked { task: string; path: string; prompt: string }

  function scriptedModel() {
    const asked: Asked[] = [];
    const run: TutorCore['runLlm'] = (prompt) => {
      const line = prompt.split('\n').find((l) => l.startsWith('INPUT (JSON): '))!;
      const input = JSON.parse(line.slice('INPUT (JSON): '.length)) as Record<string, unknown>;
      const file = (input['node'] as { path?: string } | undefined)?.path ?? '';
      asked.push({ task: String(input['task']), path: file, prompt });
      let text: string;
      if (input['task'] === 'code') {
        text = JSON.stringify({ content: `export const from = ${JSON.stringify(file)};\n` });
      } else {
        const decision = input['decision'] as { chosen: string };
        const replacing = input['replacing'] as Array<{ kind: string; chapter: string; path: string; question: string; options: unknown[]; chosen: string; why: string; dependsOn: string[] }>;
        text = JSON.stringify({ steps: replacing.map((r) => ({ kind: r.kind, chapter: r.chapter, path: r.path, question: `${r.question} (following ${decision.chosen})`, options: r.options, recommended: r.chosen, why: r.why, dependsOn: r.dependsOn })) });
      }
      return Promise.resolve({ text, inputTokens: 10, outputTokens: 5, usd: 0.001, metered: true });
    };
    return { asked, run };
  }

  function depsFor(run: TutorCore['runLlm']): DivergeDeps {
    const ledger = new AskLedger();
    ledgers.push(ledger);
    const core: TutorCore = { ...realCore, runLlm: () => Promise.reject(new Error('a test in derive-shown-links.test.ts reached the real model')), availability: () => Promise.resolve({ ok: true, detail: 'stubbed' }) };
    return { ledger, globalStorageRoot: tempDir('shown-links-gs-'), target: tempDir('shown-links-target-'), dialCore, settings: { core, provider: 'claude', model: 'm', timeoutMs: 5_000, run }, now: () => new Date('2026-11-26T00:00:00.000Z') };
  }

  suite('a re-plan never shows the model a file it builds on that is a link to a credentials file (T-182)', function () {
    this.timeout(60_000);

    test('a file press at a file that imports a link to .env puts the secret in no question', async () => {
      const m = scriptedModel();
      await divergePlan({ plan: linkedPlan(), referenceRoot: linkedRepo(), derivedRoot: null, stepId: 'k-lookup', answer: 'alt-1', walked: new Set(['k-lib', 'k-util']) }, depsFor(m.run));
      assert.ok(m.asked.some((a) => a.task === 'code' && a.path === 'lib/lookup.js'), `discriminates: the press asked for lookup.js's code, which stands on the link: ${JSON.stringify(m.asked.map((a) => `${a.task}:${a.path}`))}`);
      assert.deepEqual(m.asked.filter((a) => a.prompt.includes(SECRET)).map((a) => `${a.task}:${a.path}`), [], 'no question carries the secret');
    });

    test('an ordinary file it builds on is still shown, whole', async () => {
      const m = scriptedModel();
      const repo = linkedRepo();
      fs.rmSync(path.join(repo, 'lib', 'utilities.js'));
      fs.writeFileSync(path.join(repo, 'lib', 'utilities.js'), 'export const isInRange = (ranges, v) => ranges.includes(v);\n');
      await divergePlan({ plan: linkedPlan(), referenceRoot: repo, derivedRoot: null, stepId: 'k-lookup', answer: 'alt-1', walked: new Set(['k-lib', 'k-util']) }, depsFor(m.run));
      const q = m.asked.find((a) => a.task === 'code' && a.path === 'lib/lookup.js');
      assert.ok(q?.prompt.includes('ranges.includes(v)'), 'discriminates: a file it builds on that is not withheld is shown, as before');
    });
  });
});
