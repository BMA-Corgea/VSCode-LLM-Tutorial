// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * T-42: does the REAL Current Step panel keep the outcome of a press in view?
 *
 * T-16 measured every state headless, where each one is a fresh page, so it could not see what a
 * press does to the scroll position once VS Code replaces the webview's `html`. It added a one-shot
 * reveal and said plainly that this was unverified where it matters. These tests are that check:
 * the real panel, the real presses, and every reading taken from inside the page
 * (`test/support/screen.ts`). They run in the `screen` host, the one launched with a DevTools port.
 *
 * What is real: the panel, its page and script, the walk, `check`. What is not: the model, which is
 * the tutor stand-in (`_walk.useTutorCore`), so nothing here spends a token.
 *
 * The step is made tall on purpose. On a step that fits the panel, every outcome is on screen
 * whatever the code does and these tests would prove nothing, so each one first proves the page is
 * taller than the panel. "Fully in view" rather than "intersects": measured without the reveal, the
 * detour's box still clips the panel's edge, and "intersects" passes on that defect.
 *
 * "In view" means a person can see it. `innerText` and `checkVisibility` rather than `textContent`
 * and geometry alone, because a verdict that has been hidden by CSS has a perfectly good box.
 *
 * Each test reads the panel before the press and again after it (T-15's rule: compare consecutive
 * frames). What must have changed is stated by the reading before and the condition waited for after.
 * That is the FIRST press of each control. The SECOND identical check is T-73's test, below.
 */

import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../src/extension.js';
import type { LlmReply, TutorCore } from '../src/tutor/core.js';
import type { PlanLike } from '../src/walk/model.js';
import { CHECK_HEADING, DETOUR_WAITING_MESSAGE } from '../src/walk/step-view.js';
import { Screen, sleep } from './support/screen.js';
import { repoTourShapedPlan, writeFixtureTarget } from './unit/walk-fixtures.js';
import { recordBuiltHere } from './support/built-here.js';

const TITLE = 'Build Tutorials: Step';
const STEP = 'st-4-symbol-render';
const ANSWER = 'An answer the tutor gave, in place of a model.';
const FIXTURE_FILES = ['src/parse.ts', 'src/api/routes.ts', 'src/api/render.ts'];

interface Box { top: number; bottom: number; height: number; fullyInView: boolean; words: string }
interface NewestTurn { top: number; bottom: number; words: string }
interface WaitingLine { visible: boolean; insideTheBox: boolean; fullyInView: boolean }
/** `y` is read only to go into a failure's message, where it says where the panel had got to. */
interface Reading { y: number; panelHeight: number; pageHeight: number; outcome: Box | null; summary: string | null; newestTurn: NewestTurn | null; thinking: WaitingLine | null; step: string | null; writeNote: string | null; page: number }

/** What is on screen, from inside the page: where it is scrolled to, and where the outcome is. */
const READ = (outcomeId: string): string => `(() => {
  const panelHeight = window.innerHeight;
  const element = document.getElementById(${JSON.stringify(outcomeId)});
  const box = element ? element.getBoundingClientRect() : null;
  // innerText, not textContent: it leaves out what a person cannot see.
  const words = (el) => (el.innerText || '').replace(/\\s+/g, ' ').trim();
  const visible = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const within = (b) => b.height > 0 && b.top >= 0 && b.bottom <= panelHeight;
  const summary = element ? element.querySelector('.check-summary') : null;
  const waiting = document.getElementById('tutor-thinking');
  const log = document.querySelector('ul.tutor-log');
  const newest = log ? log.lastElementChild : null;
  const turn = newest ? newest.getBoundingClientRect() : null;
  return {
    y: Math.round(window.scrollY),
    panelHeight,
    pageHeight: document.documentElement.scrollHeight,
    outcome: box ? {
      top: Math.round(box.top), bottom: Math.round(box.bottom), height: Math.round(box.height),
      fullyInView: visible(element) && within(box),
      words: words(element),
    } : null,
    summary: summary && visible(summary) ? words(summary) : null,
    newestTurn: turn ? {
      top: Math.round(turn.top), bottom: Math.round(turn.bottom),
      words: words(newest),
    } : null,
    thinking: waiting ? {
      visible: visible(waiting),
      insideTheBox: element ? element.contains(waiting) : false,
      fullyInView: within(waiting.getBoundingClientRect()),
    } : null,
    step: (document.getElementById('step-main') || { getAttribute: () => null }).getAttribute('data-step-id'),
    writeNote: document.getElementById('write-note') ? words(document.getElementById('write-note')) : null,
    // Which document this is: every repaint is a new one (T-83).
    page: Math.round(performance.timeOrigin),
  };
})()`;

function tallPlan(): PlanLike {
  const plan = repoTourShapedPlan();
  const step = plan.steps.find((s) => s.id === STEP);
  assert.ok(step, `the fixture plan has no step ${STEP}`);
  step.decision.why = Array.from({ length: 40 }, (_unused, i) => `Reason ${i + 1}: this sentence is here to make the step as long as a real one, so what comes after its buttons starts below the first screen.`).join(' ');
  return plan;
}

/** A tutorial the tutor can be asked about, beside its reference: `WalkSession.beginAsk` needs `request.json`. */
async function tallTutorial(dirs: string[], exports = 0): Promise<string> {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 't42-target-'));
  const reference = fs.mkdtempSync(path.join(os.tmpdir(), 't42-reference-'));
  dirs.push(target, reference);
  writeFixtureTarget(target, tallPlan());
  for (const rel of FIXTURE_FILES) {
    const to = path.join(reference, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(target, rel), to);
  }
  // T-123 (T-83 review 4): a file with many exports, the same in the learner's folder and the reference, so the verdict
  // lists every one of them and is taller than the panel.
  if (exports > 0) {
    const many = Array.from({ length: exports }, (_unused, i) => `export function part${i + 1}(): number { return ${i + 1}; }`).join('\n');
    for (const root of [target, reference]) fs.appendFileSync(path.join(root, 'src/api/render.ts'), `\n${many}\n`);
  }
  fs.writeFileSync(
    path.join(target, '.repo-tour', 'build', 'request.json'),
    `${JSON.stringify({ idea: '', recreate: true, repo: reference, referenceRoot: reference, target, dial: 'manual' }, null, 2)}\n`,
  );
  // T-92: what the Start build records, or the walk rightly reads no reference for this request.
  await recordBuiltHere(target, reference);
  return target;
}

interface Drive {
  /** Scrolls until the button is on screen, as a person must before pressing it, and reads the panel. */
  atButton: (button: string, outcomeId: string) => Promise<Reading>;
  click: (button: string) => Promise<void>;
  /** Waits until `ok` holds for this outcome and the panel has stopped moving, then reads it. */
  whenShown: (outcomeId: string, ok: (r: Reading) => boolean, what: string) => Promise<Reading>;
  type: (text: string) => Promise<void>;
  /** What the stand-in does when it is called: a test holds the answer back, or never gives one. */
  modelReplies: (how: () => Promise<LlmReply>) => void;
}

/** Fully in view cannot hold for an outcome taller than the panel, whatever the code does. Said as
 *  that, so a short panel does not read as a defect in the product. */
function assertTheOutcomeCanFit(reading: Reading): void {
  assert.ok(reading.outcome && reading.outcome.height <= reading.panelHeight,
    `this panel (${reading.panelHeight} px) cannot judge "fully in view": the outcome is taller than it: ${JSON.stringify(reading)}`);
}

function assertTallPage(reading: Reading): void {
  assert.ok(reading.pageHeight > 2 * reading.panelHeight,
    `the page (${reading.pageHeight} px) is not much taller than the panel (${reading.panelHeight} px): every outcome is on screen whatever the code does, and this test proves nothing`);
}

suite('T-42: the real panel keeps the outcome of a press in view', function () {
  this.timeout(120_000);

  // T-123 (T-83 review 6): a test mocha abandons at its timeout never reaches drive()'s `finally`, so the slowed git would
  // stay on PATH for every test after it. The suite's teardown runs whether the test passed, failed or timed out.
  let shimmedFrom: string | undefined;
  teardown(() => {
    if (shimmedFrom !== undefined) { process.env.PATH = shimmedFrom; shimmedFrom = undefined; }
  });

  /** `refuseTheCommit` (T-83): the walk's git is a machine's with no identity, as GitHub's runner is, so the
   *  commit a passing check makes is refused on any machine. Each call is also 0.3 s slower, so the refusal is
   *  drawn by a repaint of its own after the verdict's, as it is on CI, and never merged into the verdict's. */
  async function drive(body: (d: Drive) => Promise<void>, options: { refuseTheCommit?: boolean; exports?: number } = {}): Promise<void> {
    const ext = vscode.extensions.getExtension<ExtensionApi>('bma-corgea.build-tutorials');
    assert.ok(ext);
    const api = await ext.activate();
    const screen = await Screen.open(api._context);
    const dirs: string[] = [];
    let restorePath: string | undefined;
    try {
      if (options.refuseTheCommit) {
        const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
        const shim = fs.mkdtempSync(path.join(os.tmpdir(), 't83-git-'));
        dirs.push(shim);
        fs.writeFileSync(path.join(shim, 'git'), `#!/bin/sh\nsleep 0.3\nGIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 exec ${JSON.stringify(realGit)} "$@"\n`, { mode: 0o755 });
        restorePath = process.env.PATH;
        shimmedFrom = restorePath;
        process.env.PATH = `${shim}${path.delimiter}${process.env.PATH ?? ''}`;
      }
      await api._walk.openAt(await tallTutorial(dirs, options.exports ?? 0));
      await vscode.commands.executeCommand('buildTutorials.step.focus');
      const session = api._walk.session();
      assert.ok(session, 'opening the walk should leave a session behind');
      await session.settled();
      session.goTo(STEP);

      const core = await api._walk.tutorCore();
      assert.ok(core, 'repo-tour should load, or there is no tutor to stand in for');
      let reply: () => Promise<LlmReply> = () => Promise.reject(new Error('T-42: a test forgot to say what the model does'));
      const standIn: TutorCore = {
        ...core,
        availability: () => Promise.resolve({ ok: true, detail: 'a stubbed provider probe' }),
        runLlm: () => reply(),
      };
      api._walk.useTutorCore(standIn);

      const onPage = (expression: string): Promise<unknown> => screen.reader<unknown>(TITLE, expression)();
      const read = (outcomeId: string): Promise<Reading> => screen.reader<Reading>(TITLE, READ(outcomeId))();

      // The right step's page, before anything is pressed on it.
      const deadline = Date.now() + 20_000;
      let first = await read('outcome-check');
      while (first.step !== STEP && Date.now() < deadline) {
        await sleep(100);
        first = await read('outcome-check');
      }
      assert.equal(first.step, STEP, 'the panel never showed the step under test');

      await body({
        atButton: async (button, outcomeId) => {
          await onPage(`document.getElementById(${JSON.stringify(button)}).scrollIntoView({ block: 'end' })`);
          await sleep(400); // the page's own listener keeps its place 150 ms after a scroll
          return read(outcomeId);
        },
        click: async (button) => { await onPage(`document.getElementById(${JSON.stringify(button)}).click()`); },
        whenShown: async (outcomeId, ok, what) => {
          const shownBy = Date.now() + 30_000;
          let now = await read(outcomeId);
          while (!ok(now) && Date.now() < shownBy) {
            await sleep(100);
            now = await read(outcomeId);
          }
          assert.ok(ok(now), `${what} never appeared: the panel showed ${JSON.stringify(now)}`);
          // Stopped moving: two readings in a row the same. A repaint and a scroll both take time.
          for (let i = 0; i < 40; i++) {
            await sleep(150);
            const next = await read(outcomeId);
            if (JSON.stringify(next) === JSON.stringify(now)) return next;
            now = next;
          }
          return assert.fail(`the panel never stopped moving after ${what}: last ${JSON.stringify(now)}`);
        },
        type: async (text) => { await onPage(`document.getElementById('tutor-input').value = ${JSON.stringify(text)}`); },
        modelReplies: (how) => { reply = how; },
      });
    } finally {
      if (restorePath !== undefined) { process.env.PATH = restorePath; shimmedFrom = undefined; }
      api._walk.useTutorCore(undefined);
      api._walk.session()?.dispose();
      screen.close();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('workbench.view.explorer');
      for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  test('AC1 + AC4: Check my work — the verdict is fully in view, where the button was just pressed', () => drive(async ({ atButton, click, whenShown }) => {
    const before = await atButton('btn-check', 'outcome-check');
    assertTallPage(before);
    assert.equal(before.outcome, null, 'there is no verdict before the first check');

    await click('btn-check');
    // Compared without case: `innerText` is what is drawn, and the heading is drawn in capitals.
    const after = await whenShown('outcome-check', (r) => r.outcome?.words.toLowerCase().startsWith(CHECK_HEADING.toLowerCase()) === true, 'the verdict');

    assertTheOutcomeCanFit(after);
    assert.ok(after.outcome?.fullyInView, `the check's verdict is not fully in the panel: ${JSON.stringify(after)}`);
    assert.ok((after.summary ?? '') !== '', `the verdict does not say what the check found: ${JSON.stringify(after)}`);
  }));

  // T-83: CI's one red. GitHub's runner has no git identity, so the commit a passing check makes is refused,
  // and the refusal is drawn by a SECOND repaint, about 0.3 s after the verdict's, as the write note under the
  // dial: above the verdict. The reveal had been spent on the first repaint, so the verdict slid 70 px down,
  // out of the panel. Waited for until that second repaint is on screen, so it cannot pass on the first.
  test("T-83: Check my work — the verdict stays fully in view when the commit after it is refused (no git identity, as on GitHub's runner)", function () {
    if (process.platform === 'win32') this.skip(); // the slowed git is a sh script
    return drive(async ({ atButton, click, whenShown }) => {
    const before = await atButton('btn-check', 'outcome-check');
    assertTallPage(before);
    assert.equal(before.outcome, null, 'there is no verdict before the first check');

    await click('btn-check');
    const verdict = (r: Reading): boolean => r.outcome?.words.toLowerCase().startsWith(CHECK_HEADING.toLowerCase()) === true;
    const first = await whenShown('outcome-check', verdict, 'the verdict');
    const after = await whenShown('outcome-check', (r) => verdict(r) && (r.writeNote ?? '').includes('was not committed'), 'the verdict, with the refused commit drawn above it');
    assert.notEqual(after.page, first.page, `the refused commit was drawn in the verdict's own repaint, so this run did not test a repaint after it: ${JSON.stringify({ first, after })}`);

    assertTheOutcomeCanFit(after);
    assert.ok(after.outcome?.fullyInView, `the check's verdict slid out of the panel when the refused commit was drawn above it: ${JSON.stringify(after)}`);
    }, { refuseTheCommit: true });
  });

  // T-123 (T-83 review 4): T-83's DONE WHEN (b), the too-tall case, on the real panel: a verdict taller than the panel (a
  // file with 120 exports) keeps its TOP in view, and where the reveal left it, through the refused commit's repaint drawn
  // above it. "In view" alone is not red on T-83's defect (the top stays in view either way, as T-123's spec says);
  // "where the reveal left it" is (T-123's review, 5).
  test('T-123: a verdict taller than the panel keeps its top in view when the commit after it is refused', function () {
    if (process.platform === 'win32') this.skip(); // the slowed git is a sh script
    return drive(async ({ atButton, click, whenShown }) => {
      const before = await atButton('btn-check', 'outcome-check');
      assertTallPage(before);
      await click('btn-check');
      const verdict = (r: Reading): boolean => r.outcome?.words.toLowerCase().startsWith(CHECK_HEADING.toLowerCase()) === true;
      const first = await whenShown('outcome-check', verdict, 'the verdict');
      const after = await whenShown('outcome-check', (r) => verdict(r) && (r.writeNote ?? '').includes('was not committed'), 'the verdict, with the refused commit drawn above it');
      assert.notEqual(after.page, first.page, `the refused commit was drawn in the verdict's own repaint, so this run did not test a repaint after it: ${JSON.stringify({ first, after })}`);
      assert.ok(after.outcome && after.outcome.height > after.panelHeight,
        `discriminates: the verdict (${after.outcome?.height} px) fits the panel (${after.panelHeight} px), so this is not the too-tall case: ${JSON.stringify(after)}`);
      assert.ok(after.outcome.top >= 0 && after.outcome.top < after.panelHeight, `the too-tall verdict's top is not in view: ${JSON.stringify(after)}`);
      // And where the reveal left it (T-123 review 5): without the hold the lines drawn above push it down, still in view.
      assert.ok(first.outcome && Math.abs(after.outcome.top - first.outcome.top) <= 1,
        `the too-tall verdict's top moved from where the reveal left it (${first.outcome?.top} px) to ${after.outcome.top} px when the refused commit was drawn above it: ${JSON.stringify({ first, after })}`);
    }, { refuseTheCommit: true, exports: 120 });
  });

  // T-73 (MVP item 9): the SECOND press, with nothing changed. The check finds the same answer; before T-73 the host
  // pushed the same page, the panel skipped the repaint, and the panel was exactly as it was: a control that looks
  // dead. T-15's rule: a press says something new where the eye is. So the verdict's own WORDS change on each press
  // (an attribute nobody sees would not do), and the verdict is fully in view after each, from the button, as a
  // person presses it.
  test('T-73: a second and a third Check my work with nothing changed each say so inside the verdict, and the verdict stays fully in view', () => drive(async ({ atButton, click, whenShown }) => {
    const verdict = (r: Reading): boolean => r.outcome?.words.toLowerCase().startsWith(CHECK_HEADING.toLowerCase()) === true;
    assertTallPage(await atButton('btn-check', 'outcome-check'));
    await click('btn-check');
    await whenShown('outcome-check', verdict, 'the verdict');

    for (const press of [2, 3]) {
      const was = await atButton('btn-check', 'outcome-check');
      await click('btn-check');
      const now = await whenShown('outcome-check', (r) => verdict(r) && r.outcome?.words !== was.outcome?.words, `press ${press}'s answer, changed`);
      assert.ok(now.outcome?.words.includes(`(${press} in a row on this step)`), `press ${press} did not say how many times the same answer has come back: ${JSON.stringify(now)}`);
      assertTheOutcomeCanFit(now);
      assert.ok(now.outcome?.fullyInView, `press ${press}'s verdict is not fully in the panel: ${JSON.stringify(now)}`);
    }
  }));

  // The answer is held back on purpose. A real ask paints at least twice — waiting, then the answer —
  // and the reveal is one-shot, so the first paint spends it; a stand-in that answered at once
  // sometimes merged those paints and sometimes did not, which is a flake and not the real path.
  //
  // Unlike Check and the detour, this one does not depend on the reveal (measured: T-42's build
  // evidence): the ask box is where the person just pressed, and the answer is drawn in place. It
  // pins that a repaint leaves them there. A repaint that moves the page away is what turns it red.
  test('AC2 + AC4: Ask — the waiting line is fully in view, and the answer starts on screen when it comes', () => drive(async ({ atButton, click, modelReplies, type, whenShown }) => {
    let answerNow: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => { answerNow = resolve; });
    modelReplies(async () => {
      await answered;
      return { text: ANSWER, inputTokens: 0, outputTokens: 0, usd: 0, metered: false };
    });
    const before = await atButton('btn-tutor-ask', 'outcome-tutor');
    assertTallPage(before);
    assert.equal(before.thinking, null, 'nothing is being asked before the press');
    assert.equal(before.newestTurn, null, 'there is no conversation before the first question');

    await type('why this?');
    await click('btn-tutor-ask');
    const waiting = await whenShown('outcome-tutor', (r) => r.thinking?.visible === true, 'the waiting line');
    assertTheOutcomeCanFit(waiting);
    assert.ok(waiting.outcome?.fullyInView, `the ask box is not fully in the panel: ${JSON.stringify(waiting)}`);
    assert.ok(waiting.thinking?.insideTheBox, `the waiting line is not in the ask box: ${JSON.stringify(waiting)}`);
    assert.ok(waiting.thinking?.fullyInView, `the waiting line is not fully in the panel: ${JSON.stringify(waiting)}`);

    answerNow();
    const after = await whenShown('outcome-tutor', (r) => r.newestTurn?.words.includes(ANSWER) === true, 'the answer');
    const turn = after.newestTurn;
    assert.ok(turn && turn.top >= 0 && turn.top < after.panelHeight, `the answer does not start on screen: ${JSON.stringify(after)}`);
  }));

  test('AC3 + AC4: Show me an unrelated example — "writing an example…" is fully in view', () => drive(async ({ atButton, click, modelReplies, whenShown }) => {
    modelReplies(() => new Promise<LlmReply>(() => undefined)); // the example stays "writing"
    const before = await atButton('btn-detour-start', 'outcome-detour');
    assertTallPage(before);
    assert.equal(before.outcome?.words.includes(DETOUR_WAITING_MESSAGE), false, 'nothing is being written before the press');

    await click('btn-detour-start');
    const after = await whenShown('outcome-detour', (r) => r.outcome?.words.includes(DETOUR_WAITING_MESSAGE) === true, 'the waiting line');

    assertTheOutcomeCanFit(after);
    assert.ok(after.outcome?.fullyInView, `"${DETOUR_WAITING_MESSAGE}" is not fully in the panel: ${JSON.stringify(after)}`);
  }));
});
