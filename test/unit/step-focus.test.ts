// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * T-172 (T-110's step-panel half): under System, the Current Step panel's three dial radios and its skin picker draw
 * VS Code's 1 px `focusBorder` outline on KEYBOARD focus, with the same rules and the same numbers as the Start form's
 * (T-110, `test/unit/start-fields.test.ts`). Before, the base sheet's glow was all a Tab showed on them: 1.30 to
 * 1.48:1 against the background on Dark Modern (T-52's review, F2).
 *
 * Under System only: a named skin keeps the focus look its own sheet gives. The rules are read with
 * `./css-rules.ts`, which keeps a selector's descendant spaces (T-52's review, F1; T-111 is the older helpers that
 * squeeze them). The real host reads the computed outline as well (`test/step-focus-screen.test.ts`).
 */

import * as assert from 'node:assert/strict';
import { renderStartHtml, type SkinsModule } from '../../src/start/view.js';
import { emptyRequest } from '../../src/start/request.js';
import { renderStepHtml } from '../../src/walk/step-view.js';
import type { StepViewState } from '../../src/walk/step-protocol.js';
import { stepDial } from '../../src/walk/model.js';
import { cssOf, declarationsFor } from './css-rules.js';
import { fixturePlan, fixtureProgress } from './walk-fixtures.js';

const FAKE_SKINS: SkinsModule = {
  SKINS: [
    { name: 'system', label: 'System', note: 'follow the editor' },
    { name: 'dark', label: 'Dark', note: 'always dark' },
  ],
  baseCss: () => ':root{--bg:#fff}',
  alternateCss: () => '',
};

const SYSTEM = ':root:not([data-theme])';
const RADIOS = '.dial input[type=radio]';
const PICKER = '.panel-foot .skinpick';

/**
 * What each control's System rule declares, the same on both pages. N1 and N3 of T-110's review, settled for both pages
 * together from a capture of each (T-172's build evidence): VS Code's own checkbox ring sits 2px out
 * (`.monaco-workbench input[type=checkbox]:focus`), so the small controls' does. The radio's ring stays square: Chromium
 * resets a native radio's border, its radius included, so `border-radius:50%` computes to 0px and changes nothing, and
 * VS Code's own webview sheet draws the same square ring on a radio. The picker's is inset like a field's (T-52), as VS
 * Code's `select:focus` is.
 */
const WANT: Record<string, Record<string, string>> = {
  [RADIOS]: { outline: '1px solid var(--focus)', 'outline-offset': '2px' },
  [PICKER]: { outline: '1px solid var(--focus)', 'outline-offset': '-1px' },
};

/**
 * The only focus rules a named skin gets on this page, both older than this ticket and the same in every skin by design:
 * the tutor box's outline (T-43) and a sideways-scrolling code block's (F-10).
 */
const UNSCOPED_FOCUS = ['.tutor-input:focus', '.turn-text pre.tutor-code:focus-visible'];

/** `property:value;…` as a map, so two rules (or one rule split in two) compare by what they declare. */
function props(decls: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of decls.split(';')) {
    const i = d.indexOf(':');
    if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim();
  }
  return out;
}

/** Every selector on the page that names a focus state, each one as `cssOf` leaves it. */
function focusSelectors(css: string): string[] {
  return [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) => m[1]!.split(',').map((s) => s.trim())).filter((s) => s.includes(':focus'));
}

function stateAt(id: string, overrides: Partial<StepViewState> = {}): StepViewState {
  const plan = fixturePlan();
  const progress = fixtureProgress(plan);
  const step = plan.steps.find((s) => s.id === id);
  assert.ok(step, `the fixture plan should have a step ${id}`);
  return { plan, progress, step, fileExists: true, dial: stepDial(progress, id), skin: 'system', transcript: [], detour: { generating: false }, ...overrides };
}

function stepPage(overrides: Partial<StepViewState> = {}): string {
  return renderStepHtml(stateAt('st-1-shape-src', overrides), FAKE_SKINS);
}

function startPage(): string {
  return renderStartHtml({ request: emptyRequest(), problems: {}, skin: 'system', building: false, refusedInARow: 0 }, FAKE_SKINS);
}

const QUESTION = { role: 'user' as const, content: 'Why an array?' };
const ANSWER = { role: 'assistant' as const, content: 'An array lets the parser look ahead.\n\n```ts\nconst t = tokenize(line);\n```' };
const PASS_REPORT = { symbols: [{ name: 'tokenize', kind: 'function', status: 'present' }], imports: [], parseErrors: 0, ok: true };
const FAIL_REPORT = { symbols: [{ name: 'Token', kind: 'interface', status: 'missing' }], imports: [], parseErrors: 0, ok: false };

/** The panel in the states that add controls or lines of their own: every one must keep the same three radios and one picker. */
function pagesInEveryState(): Array<[string, string]> {
  return [
    ['idle', stepPage()],
    ['file missing', stepPage({ fileExists: false })],
    ['shape', stepPage({ shape: { signatures: ['export function tokenize(line: string): Token[] {'], imports: ["import { parse } from '../parse.js';"] } })],
    ['check passed', stepPage({ check: { summary: 'every part is there', report: PASS_REPORT } } as Partial<StepViewState>)],
    ['check failed, again', stepPage({ check: { summary: '1 export missing: Token', report: FAIL_REPORT }, checkAgain: 'Nothing changed since the last check.' } as Partial<StepViewState>)],
    ['tutor answered', stepPage({ transcript: [QUESTION, ANSWER], tutor: { thinking: false } })],
    ['tutor thinking', stepPage({ transcript: [QUESTION], tutor: { thinking: true, stage: 'sending' } })],
    ['detour writing', stepPage({ detour: { generating: true } })],
    ['detour open', stepPage({ detour: { generating: false, open: { stepId: 'st-1-shape-src', title: 'A vending machine' } } })],
    ['notes', stepPage({ writeNote: 'kept your file', choiceNote: 'that road is not on this step', referenceNote: 'no reference file is read here', reproduce: { count: 2, done: false } })],
  ];
}

/** The page's markup without its sheets and script, so a word in a rule or in the script is not read as a control. */
function markup(html: string): string {
  return html.replace(/<style[^>]*>[\s\S]*?<\/style>/g, '').replace(/<script[^>]*>[\s\S]*?<\/script>/g, '');
}

suite('T-172: the Current Step panel\'s dial radios and skin picker show VS Code\'s focus outline under System', () => {
  test('under System each draws VS Code\'s 1 px focusBorder outline on :focus-visible, and nothing else (the base sheet\'s glow alone measured 1.30 to 1.48:1)', () => {
    const css = cssOf(stepPage());
    for (const control of [RADIOS, PICKER]) {
      const decls = declarationsFor(css, `${SYSTEM} ${control}:focus-visible`);
      assert.notEqual(decls, '', `${control}: no System rule on :focus-visible in the step panel's sheet`);
      assert.deepEqual(props(decls), WANT[control], `${control}: the System rule declares ${decls}`);
    }
  });

  test('the same rules and numbers as the Start form\'s, property by property, so a control looks the same on both pages', () => {
    const step = cssOf(stepPage());
    const start = cssOf(startPage());
    for (const control of [RADIOS, PICKER]) {
      const onStart = props(declarationsFor(start, `${SYSTEM} ${control}:focus-visible`));
      const onStep = props(declarationsFor(step, `${SYSTEM} ${control}:focus-visible`));
      assert.ok(Object.keys(onStart).length > 0 && Object.keys(onStep).length > 0, `${control}: discriminates, both pages have the rule: ${JSON.stringify({ onStart, onStep })}`);
      assert.deepEqual(onStep, onStart, `${control}: the step panel and the Start form disagree`);
    }
  });

  test('a named skin keeps its own: no unscoped focus rule for these controls, and the page\'s only unscoped focus rules are the two older ones', () => {
    const css = cssOf(stepPage());
    for (const control of [RADIOS, PICKER]) {
      assert.equal(declarationsFor(css, `${control}:focus-visible`), '', `${control}: an unscoped :focus-visible rule`);
      assert.equal(declarationsFor(css, `${control}:focus`), '', `${control}: an unscoped :focus rule`);
    }
    // Whatever the selector (T-110 review S1): an extra `.skinpick:focus-visible` or `fieldset.dial input:focus` passed
    // the two checks above, and a named skin would get it.
    const found = focusSelectors(css);
    assert.ok(found.some((s) => s.startsWith(`${SYSTEM} `)), `discriminates, the System focus rules were found: ${JSON.stringify(found)}`);
    const unscoped = found.filter((s) => !s.startsWith(`${SYSTEM} `));
    assert.deepEqual([...unscoped].sort(), [...UNSCOPED_FOCUS].sort(), `a focus rule a named skin would get: ${JSON.stringify(unscoped)}`);
  });

  test('the selectors reach exactly the three dial radios and the skin picker, in every state the panel draws, and the panel has no checkbox', () => {
    for (const [state, html] of pagesInEveryState()) {
      const body = markup(html);
      const dial = /<fieldset class="dial">([\s\S]*?)<\/fieldset>/.exec(body)?.[1] ?? '';
      assert.deepEqual([...dial.matchAll(/<input type="radio" name="dial" id="(dial-[a-z]+)"/g)].map((m) => m[1]), ['dial-manual', 'dial-scaffolded', 'dial-automated'],
        `${state}: the three dial radios sit in fieldset.dial`);
      // Whatever the attribute order (T-172 review N-A): a radio written `<input name="x" type="radio">` counts too.
      assert.equal([...body.matchAll(/<input\b[^>]*\btype="radio"/g)].length, 3, `${state}: and there is no other radio on the page`);
      assert.match(body, /<div class="panel-foot"><select class="skinpick" id="skinpick"/, `${state}: the skin picker sits in .panel-foot`);
      assert.equal([...body.matchAll(/<select\b/g)].length, 1, `${state}: and there is no other select on the page`);
      assert.doesNotMatch(body, /type="checkbox"/, `${state}: a checkbox here would need the Start form's checkbox rule too`);
    }
  });
});
