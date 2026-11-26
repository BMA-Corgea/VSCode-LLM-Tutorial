// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * src/walk/step-protocol.ts — every message the step panel can send, driven through fake
 * `StepEffects` with no webview and no extension host, exactly the split
 * `test/unit/protocol.test.ts` established for the start screen.
 *
 * What these tests are actually guarding:
 *
 *   - **The ends of the walk.** `step:next` on the last step and `step:prev` on the first must
 *     call NOTHING — no wraparound to the other end, no `goTo(null)` sneaking through as a
 *     crash. Each of those tests asserts the whole effects record is still empty, not merely
 *     that `goTo` was not called with some particular id.
 *   - **`step:check` runs the REAL check now (AC5).** T-4's version replied a `step:note`
 *     carrying the honest sentence "Check my work arrives with T-5" and checked nothing. T-5
 *     is that ticket, so the sentence and its reply are gone and the button drives
 *     `effects.runCheck()`. Both halves are asserted: that the effect fires exactly once, and
 *     that NOTHING is posted back — the verdict returns as `StepViewState.check` on the
 *     session's next push and is drawn on the page, so a reply here would be a second, older
 *     answer to the same question. A test that only checked the effect would pass on a
 *     handler that also left the stale placeholder behind.
 *   - **`reproduce:run` routes and does not second-guess (AC6).** It calls `effects.reproduce()`
 *     whether or not the state it is holding still shows an outstanding offer, because the
 *     panel's snapshot can be one push out of date and the session cannot. The session's own
 *     `reproduce()` carries the idempotence.
 *   - **`dial:set` and `skin:set` post NO reply.** The client already shows the radio it was
 *     just clicked on; the host's only job is to remember the choice for the NEXT render. A
 *     reply here would be a second source of truth for something the webview already knows,
 *     and `src/start/protocol.ts`'s own `skin:set` made the same call.
 *   - **Nothing reaches the handler unparsed.** A webview's `postMessage` is untyped at run
 *     time and the panel dispatches into a `void`-ed promise, so a payload that throws inside
 *     the handler becomes an unhandled rejection nobody is listening for. `parseStepMessage`
 *     has to return `null` for every malformed shape below — never throw, never let one past.
 */

import * as assert from 'node:assert/strict';
import { DIALS, type Dial } from '../../src/start/request.js';
import { currentStep, setCurrent, stepDial } from '../../src/walk/model.js';
import {
  MAX_ASK_TEXT, MAX_OPTION_ID, NOTHING_TO_ASK_MESSAGE, askTooLongMessage, handleStepMessage, parseStepMessage,
  type HandleResult, type InboundMessage, type StepEffects, type StepViewState,
} from '../../src/walk/step-protocol.js';
import { fixturePlan, fixtureProgress } from './walk-fixtures.js';

interface Calls {
  goTo: string[];
  openFile: number;
  runCheck: number;
  reproduce: number;
  persistDial: Array<[string, Dial]>;
  /** T-21: every choice that reached the session, as [step id, option id]. */
  choose: Array<[string, string]>;
  /** T-21, T-50: every press refused for coming from a page drawn for another step: [the host's own current step, the press]. */
  refuseStalePress: Array<[string, string]>;
  persistSkin: string[];
  /** T-6: every question that actually reached the session, exactly as it was handed over —
   *  which is how the two refusals below are proved to be refusals and not merely quiet. */
  ask: string[];
  cancelAsk: number;
  /** T-6 review, code finding 6: the retention control the session finally has. */
  clearConversation: number;
  /** T-7: the two the detour adds — the ask that writes an example, and the way back. */
  startDetour: number;
  regenerateDetour: number;
  returnFromDetour: number;
  cancelReplan: number;
}

function noCalls(): Calls {
  return {
    goTo: [], openFile: 0, runCheck: 0, reproduce: 0, persistDial: [], choose: [], refuseStalePress: [], persistSkin: [], ask: [],
    cancelAsk: 0, clearConversation: 0, startDetour: 0, regenerateDetour: 0, returnFromDetour: 0, cancelReplan: 0,
  };
}

const NOTHING: Calls = noCalls();

function fakeEffects(): { effects: StepEffects; calls: Calls } {
  const calls = noCalls();
  const effects: StepEffects = {
    goTo: (stepId) => { calls.goTo.push(stepId); },
    openFile: () => { calls.openFile += 1; },
    runCheck: () => { calls.runCheck += 1; },
    reproduce: () => { calls.reproduce += 1; },
    persistDial: (stepId, dial) => { calls.persistDial.push([stepId, dial]); },
    choose: (stepId, optionId) => { calls.choose.push([stepId, optionId]); },
    refuseStalePress: (stepId, press) => { calls.refuseStalePress.push([stepId, press]); },
    persistSkin: (name) => { calls.persistSkin.push(name); },
    // The one effect in this protocol that can spend money, and it is a recorder here like
    // every other — nothing in this suite has a provider anywhere near it.
    ask: (text) => { calls.ask.push(text); },
    cancelAsk: () => { calls.cancelAsk += 1; },
    clearConversation: () => { calls.clearConversation += 1; },
    startDetour: () => { calls.startDetour += 1; },
    regenerateDetour: () => { calls.regenerateDetour += 1; },
    returnFromDetour: () => { calls.returnFromDetour += 1; },
    cancelReplan: () => { calls.cancelReplan += 1; },
  };
  return { effects, calls };
}

/** Nothing happened at all — the assertion the two "ends of the walk" tests need. Asserted
 *  against the WHOLE record, so a message that quietly grew a second effect fails here. */
function assertNothingCalled(calls: Calls): void {
  assert.deepEqual(calls, NOTHING);
}

/**
 * The exact state the real panel builds: the current step already resolved beside the plan,
 * and the dial already resolved by the session (AC1) rather than re-derived here — `stepDial`
 * is the same function `WalkSession.refresh` uses, so this fixture cannot disagree with what a
 * real push carries.
 */
function stateAt(stepId: string, overrides: Partial<StepViewState> = {}): StepViewState {
  const plan = fixturePlan();
  const progress = setCurrent(fixtureProgress(plan), stepId);
  const step = currentStep(plan, progress);
  assert.ok(step, `the fixture plan should contain a step ${stepId}`);
  return {
    plan, progress, step, fileExists: true, dial: stepDial(progress, stepId), skin: 'system',
    // T-6: a step nobody has asked about has an EMPTY conversation, which is the ordinary
    // state and the one every test below starts from unless it says otherwise.
    // T-7: nothing being written and nothing open — the state that puts the button on the
    // page, and what every test that is not about the detour starts from.
    transcript: [], detour: { generating: false }, ...overrides,
  };
}

/** A press as a suite below writes it by hand: everything the page sends but the step it was drawn for. */
type Unstamped = { type: InboundMessage['type']; payload?: Record<string, unknown> };

/**
 * T-50: a press from the page drawn for `state`'s own step, which is what a real page sends (every press carries the step
 * its page was drawn for). The suites below are about what each press DOES; which page it came from is T-21's and T-50's
 * subject, and those suites call `handleStepMessage` with the step they mean.
 */
function pressFromItsPage(state: StepViewState, message: Unstamped, effects: StepEffects): HandleResult {
  return handleStepMessage(state, { ...message, payload: { ...message.payload, stepId: state.step.id } } as InboundMessage, effects);
}

suite('handleStepMessage — step:next / step:prev (AC2\'s Next and Previous)', () => {
  test('step:next asks the session to go to the next step by ordinal, and does nothing else', () => {
    const { effects, calls } = fakeEffects();
    const result = pressFromItsPage(stateAt('st-2-file-parse'), { type: 'step:next' }, effects);

    assert.deepEqual(calls.goTo, ['st-3-symbol-handle']);
    assert.equal(calls.openFile, 0);
    assert.equal(result.post, undefined, 'navigation is the session\'s job to push back, not a reply from here');
  });

  test('step:prev asks for the previous step by ordinal', () => {
    const { effects, calls } = fakeEffects();
    pressFromItsPage(stateAt('st-3-symbol-handle'), { type: 'step:prev' }, effects);
    assert.deepEqual(calls.goTo, ['st-2-file-parse']);
  });

  test('at the LAST step, step:next calls nothing at all — no wraparound, no goTo(null)', () => {
    const { effects, calls } = fakeEffects();
    const result = pressFromItsPage(stateAt('st-4-symbol-render'), { type: 'step:next' }, effects);

    assertNothingCalled(calls);
    assert.equal(result.post, undefined);
  });

  test('at the FIRST step, step:prev calls nothing at all either', () => {
    const { effects, calls } = fakeEffects();
    const result = pressFromItsPage(stateAt('st-1-shape-src'), { type: 'step:prev' }, effects);

    assertNothingCalled(calls);
    assert.equal(result.post, undefined);
  });

  test('neither one edits the panel\'s state — the session re-pushes it after the move', () => {
    const { effects } = fakeEffects();
    const state = stateAt('st-2-file-parse');
    assert.equal(pressFromItsPage(state, { type: 'step:next' }, effects).state, state, 'the same object back, not a copy');
    assert.equal(pressFromItsPage(state, { type: 'step:prev' }, effects).state, state);
  });
});

suite('handleStepMessage — step:open', () => {
  test('opens the file once, changes nothing, and posts no reply', () => {
    const { effects, calls } = fakeEffects();
    const state = stateAt('st-2-file-parse');
    const result = pressFromItsPage(state, { type: 'step:open' }, effects);

    assert.equal(calls.openFile, 1);
    assert.deepEqual(calls.goTo, []);
    assert.equal(result.state, state);
    assert.equal(result.post, undefined);
  });
});

suite('handleStepMessage — step:check really checks now (AC5)', () => {
  test('drives runCheck exactly once, and drives nothing else', () => {
    const { effects, calls } = fakeEffects();
    pressFromItsPage(stateAt('st-3-symbol-handle'), { type: 'step:check' }, effects);

    assert.deepEqual(calls, { ...NOTHING, runCheck: 1 });
  });

  test('posts NO reply and leaves the state alone — the verdict comes back as a fresh view', () => {
    // The half that fails if T-4's placeholder is left behind beside the real call. There is
    // nothing for a reply to say: `runCheck` records the verdict and refreshes, so the answer
    // arrives as `StepViewState.check` and is DRAWN, in full, rather than summarised into a
    // sentence the page would then be showing beside the report it duplicates.
    const { effects } = fakeEffects();
    const state = stateAt('st-3-symbol-handle');
    const result = pressFromItsPage(state, { type: 'step:check' }, effects);

    assert.equal(result.post, undefined, 'no step:note — and in particular no "arrives with T-5"');
    assert.equal(result.state, state, 'the same object back, not a copy with a note bolted on');
    assert.equal(result.state.note, undefined);
  });

  test('the placeholder sentence is gone from the module entirely', async () => {
    // Asserted against the MODULE rather than against a string this file also owns: the
    // failure being guarded is a stale export surviving the rework, and `CHECK_NOTE` cannot
    // be imported by name any more without failing the build, so the honest probe is that the
    // namespace does not carry it.
    const protocol: Record<string, unknown> = await import('../../src/walk/step-protocol.js');
    assert.ok(!('CHECK_NOTE' in protocol), 'T-5 IS the ticket the placeholder promised; leaving it would be the lie');
  });
});

suite('handleStepMessage — reproduce:run (AC6)', () => {
  test('drives reproduce exactly once, changes nothing, and posts no reply', () => {
    const { effects, calls } = fakeEffects();
    const state = stateAt('st-1-shape-src', { reproduce: { count: 12, done: false } });
    const result = pressFromItsPage(state, { type: 'reproduce:run' }, effects);

    assert.deepEqual(calls, { ...NOTHING, reproduce: 1 });
    assert.equal(result.state, state);
    assert.equal(result.post, undefined);
  });

  test('routes even when the state it is holding shows no outstanding offer', () => {
    // Deliberate: the panel's snapshot can be one push out of date and the session cannot, so
    // "is there anything left to copy" is the session's question — exactly as `goTo` hands
    // over an id the session is free to reject. A guard here would drop a legitimate click
    // that raced a refresh, and would be a second opinion about the learner's own disk.
    for (const state of [
      stateAt('st-1-shape-src'),
      stateAt('st-1-shape-src', { reproduce: { count: 12, done: true } }),
      stateAt('st-1-shape-src', { reproduce: { count: 0, done: false } }),
    ]) {
      const { effects, calls } = fakeEffects();
      pressFromItsPage(state, { type: 'reproduce:run' }, effects);
      assert.equal(calls.reproduce, 1);
    }
  });
});

suite('handleStepMessage — dial:set / skin:set (persist, reply with nothing)', () => {
  test('dial:set persists against the CURRENT step\'s id and posts NO reply', () => {
    const { effects, calls } = fakeEffects();
    const state = stateAt('st-2-file-parse');
    const result = pressFromItsPage(state, { type: 'dial:set', payload: { dial: 'automated' } }, effects);

    assert.deepEqual(calls.persistDial, [['st-2-file-parse', 'automated']]);
    assert.equal(result.post, undefined, 'the radio the learner just clicked is already showing — a reply is a second truth');
    assert.equal(result.state, state, 'the new dial reaches the panel on the session\'s next push, from progress.json');
  });

  test('every dial position goes through, against whichever step is current', () => {
    for (const dial of DIALS) {
      const { effects, calls } = fakeEffects();
      pressFromItsPage(stateAt('st-4-symbol-render'), { type: 'dial:set', payload: { dial } }, effects);
      assert.deepEqual(calls.persistDial, [['st-4-symbol-render', dial]]);
    }
  });

  test('skin:set updates state.skin, persists it, and posts NO reply', () => {
    const { effects, calls } = fakeEffects();
    const state = stateAt('st-1-shape-src');
    const result = pressFromItsPage(state, { type: 'skin:set', payload: { skin: 'gunmetal' } }, effects);

    assert.equal(result.state.skin, 'gunmetal');
    assert.deepEqual(calls.persistSkin, ['gunmetal']);
    assert.equal(result.post, undefined);
    assert.equal(state.skin, 'system', 'the state handed in is left alone');
  });
});

// ── the gate: nothing reaches handleStepMessage unparsed ────────────────────────────────────

suite('replan:cancel — stopping a re-plan (T-22)', () => {
  test('it parses with nothing but the page\'s step, which is kept for T-50\'s check and trusted for nothing else', () => {
    assert.deepEqual(parseStepMessage({ type: 'replan:cancel' }), { type: 'replan:cancel', payload: { stepId: null } });
    assert.deepEqual(parseStepMessage({ type: 'replan:cancel', payload: { stepId: 'x', job: 'y' } }), { type: 'replan:cancel', payload: { stepId: 'x' } });
  });

  test('it asks the session to stop, and nothing else', () => {
    const { effects, calls } = fakeEffects();
    pressFromItsPage(stateAt('st-2-file-parse'), { type: 'replan:cancel' }, effects);
    assert.deepEqual(calls, { ...noCalls(), cancelReplan: 1 });
  });
});

suite('step:choose — the learner takes a road (T-21)', () => {
  const HERE = 'st-4-symbol-render';

  function press(payload: unknown): Calls {
    const { effects, calls } = fakeEffects();
    const parsed = parseStepMessage({ type: 'step:choose', payload });
    if (!parsed) throw new Error(`a press of ${JSON.stringify(payload)} did not parse`);
    handleStepMessage(stateAt(HERE), parsed, effects);
    return calls;
  }

  test('a choice from the page drawn for the current step reaches the session for that step, with nothing else', () => {
    const calls = press({ optionId: 'stream', stepId: HERE });
    assert.deepEqual(calls.choose, [[HERE, 'stream']]);
    assert.deepEqual({ ...calls, choose: [] }, NOTHING);
  });

  test('a choice from a page drawn for ANOTHER step never reaches the session — it is refused, on the host\'s step', () => {
    const calls = press({ optionId: 'stream', stepId: 'st-2-file-parse' });
    assert.deepEqual(calls.choose, [], 'a stale page\'s press must not be recorded anywhere');
    assert.deepEqual(calls.refuseStalePress, [[HERE, 'step:choose']], 'answered on the step the host is on; the page\'s id goes no further');
    assert.deepEqual({ ...calls, refuseStalePress: [] }, NOTHING);
  });

  for (const [label, stepId] of [
    ['no step id at all', undefined],
    ['a step id that is a number', 7],
    ['a step id that is null', null],
    ['a step id that is an object', { id: HERE }],
    ['an empty step id', ''],
  ] as const) {
    test(`${label} is refused like a stale page — never waved through as a match`, () => {
      const calls = press(stepId === undefined ? { optionId: 'stream' } : { optionId: 'stream', stepId });
      assert.deepEqual(calls.choose, [], 'a press that cannot say which step it was for must not be recorded');
      assert.deepEqual(calls.refuseStalePress, [[HERE, 'step:choose']], 'and it is answered, not dropped');
    });
  }

  test('the parser carries the step id for the host to compare, and calls anything but a string no step at all', () => {
    assert.deepEqual(parseStepMessage({ type: 'step:choose', payload: { optionId: 'stream', stepId: 'st-1' } }),
      { type: 'step:choose', payload: { optionId: 'stream', stepId: 'st-1' } });
    assert.deepEqual(parseStepMessage({ type: 'step:choose', payload: { optionId: 'stream' } }),
      { type: 'step:choose', payload: { optionId: 'stream', stepId: null } });
    assert.deepEqual(parseStepMessage({ type: 'step:choose', payload: { optionId: 'stream', stepId: 7 } }),
      { type: 'step:choose', payload: { optionId: 'stream', stepId: null } });
  });

  test('no payload at all is not a step:choose', () => {
    assert.equal(parseStepMessage({ type: 'step:choose' }), null);
  });

  for (const [label, optionId] of [
    ['an option id that is not a string', 7],
    ['an empty option id', ''],
    ['a missing option id', undefined],
    ['an option id longer than any key', 'x'.repeat(MAX_OPTION_ID + 1)],
  ] as const) {
    test(`${label} reaches the session as no option at all, so the page is told why (AC2; re-review F3)`, () => {
      const payload = optionId === undefined ? { stepId: HERE } : { optionId, stepId: HERE };
      assert.deepEqual(parseStepMessage({ type: 'step:choose', payload }), { type: 'step:choose', payload: { optionId: '', stepId: HERE } });
      assert.deepEqual(press(payload).choose, [[HERE, '']], 'the id that will not do is answered by the session, never used as a key');
    });
  }

  test('the longest id a button can post still parses: the parser and the page share one limit (C6)', () => {
    assert.ok(parseStepMessage({ type: 'step:choose', payload: { optionId: 'x'.repeat(MAX_OPTION_ID), stepId: HERE } }));
  });
});

suite('parseStepMessage — malformed input is null, never a throw', () => {
  test('nothing at all, or the wrong kind of thing entirely', () => {
    for (const raw of [null, undefined, 42, 'step:next', true, [], [{ type: 'step:next' }], {}, { type: 7 }, { type: null }]) {
      assert.equal(parseStepMessage(raw), null, `expected null for ${JSON.stringify(raw)}`);
    }
  });

  test('an unknown type, even carrying a payload that would otherwise be fine', () => {
    assert.equal(parseStepMessage({ type: 'step:delete-everything' }), null);
    assert.equal(parseStepMessage({ type: 'dial:reset', payload: { dial: 'manual' } }), null);
    assert.equal(parseStepMessage({ type: 'step:next ' }), null, 'not even a near miss on the type string');
  });

  test('reproduce:run is on the allowlist by NAME, and every near miss is refused', () => {
    // The message that makes this extension copy files into the learner's folder, so the
    // allowlist matters here more than anywhere else on the page. `reproduce:run` carries no
    // payload at all (WHICH files is `plan.reproduce`'s answer, read by the host), which is
    // what makes "exactly the shape it promises" so short a sentence — and every one of these
    // is a shape it does not promise.
    for (const raw of [
      { type: 'reproduce' },
      { type: 'reproduce:' },
      { type: 'reproduce:run ' },
      { type: ' reproduce:run' },
      { type: 'Reproduce:Run' },
      { type: 'reproduce:run:all' },
      { type: 'reproduce:runx' },
      { type: ['reproduce:run'] },
      { type: { toString: () => 'reproduce:run' } },
      [{ type: 'reproduce:run' }],
      'reproduce:run',
      { payload: { files: ['/etc/passwd'] } },
    ]) {
      assert.equal(parseStepMessage(raw), null, `expected null for ${JSON.stringify(raw)}`);
    }
  });

  test('dial:set needs a payload, a real one, carrying a dial that is actually in DIALS', () => {
    for (const raw of [
      { type: 'dial:set' },                                  // no payload at all
      { type: 'dial:set', payload: null },                   // the reviewer's null-payload probe
      { type: 'dial:set', payload: [] },
      { type: 'dial:set', payload: {} },                     // payload, but no dial
      { type: 'dial:set', payload: { dial: 'turbo' } },      // a fourth position that does not exist
      { type: 'dial:set', payload: { dial: 3 } },
      { type: 'dial:set', payload: { dial: null } },
      { type: 'dial:set', payload: { dial: ['manual'] } },
    ]) {
      assert.equal(parseStepMessage(raw), null, `expected null for ${JSON.stringify(raw)}`);
    }
  });

  test('skin:set needs a string skin, and only a string skin', () => {
    for (const raw of [
      { type: 'skin:set' },
      { type: 'skin:set', payload: null },
      { type: 'skin:set', payload: {} },
      { type: 'skin:set', payload: { skin: 42 } },
      { type: 'skin:set', payload: { skin: { name: 'gunmetal' } } },
    ]) {
      assert.equal(parseStepMessage(raw), null, `expected null for ${JSON.stringify(raw)}`);
    }
  });
});

suite('parseStepMessage — every real message still gets through (discriminates)', () => {
  test('the six messages that carry nothing but the page\'s step parse to exactly that, with or without a payload', () => {
    for (const type of ['step:next', 'step:prev', 'step:open', 'step:check', 'reproduce:run', 'tutor:cancel'] as const) {
      assert.deepEqual(parseStepMessage({ type }), { type, payload: { stepId: null } }, 'no page step is no step (T-50)');
      assert.deepEqual(parseStepMessage({ type, payload: { stepId: 'st-2-file-parse', extra: 1 } }), { type, payload: { stepId: 'st-2-file-parse' } },
        'the page\'s step is kept; anything else beside it is dropped');
    }
  });

  test('a payload smuggled onto reproduce:run is DROPPED, not carried through', () => {
    // The parser returns a message it built itself, never the object it was handed — so a
    // crafted `files`/`root` field cannot ride along to whatever reads the message next, even
    // if something downstream one day starts looking for one.
    assert.deepEqual(
      parseStepMessage({ type: 'reproduce:run', payload: { files: ['../../etc/passwd'], root: '/' } }),
      { type: 'reproduce:run', payload: { stepId: null } },
    );
  });

  test('dial:set parses each real dial, and skin:set any string skin', () => {
    for (const dial of DIALS) {
      assert.deepEqual(parseStepMessage({ type: 'dial:set', payload: { dial } }), { type: 'dial:set', payload: { dial, stepId: null } });
    }
    assert.deepEqual(parseStepMessage({ type: 'skin:set', payload: { skin: 'gunmetal', extra: 1 } }), {
      type: 'skin:set', payload: { skin: 'gunmetal', stepId: null },
    });
  });

  test('a parsed message really is accepted by handleStepMessage (the two ends line up)', () => {
    const { effects, calls } = fakeEffects();
    const parsed = parseStepMessage({ type: 'dial:set', payload: { dial: 'scaffolded', stepId: 'st-3-symbol-handle' } });
    assert.ok(parsed);

    handleStepMessage(stateAt('st-3-symbol-handle'), parsed, effects);
    assert.deepEqual(calls.persistDial, [['st-3-symbol-handle', 'scaffolded']]);
  });

  test('and so do the two T-5 messages — parsed here, acted on there', () => {
    for (const [raw, field] of [
      [{ type: 'step:check', payload: { stepId: 'st-2-file-parse' } }, 'runCheck'],
      [{ type: 'reproduce:run', payload: { stepId: 'st-2-file-parse' } }, 'reproduce'],
    ] as const) {
      const { effects, calls } = fakeEffects();
      const parsed = parseStepMessage(raw);
      assert.ok(parsed, `${raw.type} should parse`);
      handleStepMessage(stateAt('st-2-file-parse'), parsed, effects);
      assert.deepEqual(calls, { ...NOTHING, [field]: 1 }, `${raw.type} drives ${field}, and only ${field}`);
    }
  });
});

// ── T-6: the tutor ─────────────────────────────────────────────────────────────────────────

suite('handleStepMessage — tutor:ask sends (AC2)', () => {
  test('hands the question to the session exactly once, and clears any previous refusal', () => {
    const { effects, calls } = fakeEffects();
    const state = stateAt('st-2-file-parse', { note: NOTHING_TO_ASK_MESSAGE });
    const result = pressFromItsPage(state, { type: 'tutor:ask', payload: { text: 'Why not keep it inline?' } }, effects);

    assert.deepEqual(calls, { ...NOTHING, ask: ['Why not keep it inline?'] });
    assert.equal(result.state.note, undefined, 'a refusal left under a question the tutor is answering would be a stale sentence stated confidently');
    assert.deepEqual(result.post, { type: 'step:note', payload: { note: '' } }, 'and the node on the page is cleared without a repaint');
  });

  test('the question is TRIMMED before it is sent — the session stores exactly what it is given', () => {
    const { effects, calls } = fakeEffects();
    pressFromItsPage(stateAt('st-2-file-parse'), { type: 'tutor:ask', payload: { text: '  \n why?  \n\n ' } }, effects);
    assert.deepEqual(calls.ask, ['why?']);
  });

  test('a question exactly at the cap goes through — the boundary is inclusive', () => {
    const { effects, calls } = fakeEffects();
    const text = 'q'.repeat(MAX_ASK_TEXT);
    const result = pressFromItsPage(stateAt('st-2-file-parse'), { type: 'tutor:ask', payload: { text } }, effects);

    assert.deepEqual(calls.ask, [text]);
    assert.equal(result.state.note, undefined);
  });

  test('the caller\'s state is not edited in place', () => {
    const { effects } = fakeEffects();
    const state = stateAt('st-2-file-parse', { note: NOTHING_TO_ASK_MESSAGE });
    pressFromItsPage(state, { type: 'tutor:ask', payload: { text: 'why?' } }, effects);
    assert.equal(state.note, NOTHING_TO_ASK_MESSAGE, 'a new state is returned; the one handed in survives');
  });
});

suite('handleStepMessage — tutor:ask REFUSES, and says so (the note channel\'s producer)', () => {
  test('an empty box is answered, not swallowed — in the state AND in the posted message', () => {
    // Both halves, because the panel needs both. The FIELD is what a later repaint renders
    // (`step-panel.ts` mirrors it out of the returned state); the POST is what puts the
    // sentence on the page right now, without a repaint — which is the whole reason this
    // channel was kept when T-5 deleted its only other producer.
    const { effects, calls } = fakeEffects();
    const result = pressFromItsPage(stateAt('st-2-file-parse'), { type: 'tutor:ask', payload: { text: '' } }, effects);

    assert.deepEqual(calls, NOTHING, 'nothing was asked, so nothing was spent');
    assert.equal(result.state.note, NOTHING_TO_ASK_MESSAGE);
    assert.deepEqual(result.post, { type: 'step:note', payload: { note: NOTHING_TO_ASK_MESSAGE } });
  });

  test('whitespace alone is an empty box — a stray Enter is not a question', () => {
    for (const text of [' ', '\n', '\t\t', '   \n  \n ']) {
      const { effects, calls } = fakeEffects();
      const result = pressFromItsPage(stateAt('st-2-file-parse'), { type: 'tutor:ask', payload: { text } }, effects);
      assert.deepEqual(calls.ask, [], `${JSON.stringify(text)} is not a question`);
      assert.equal(result.state.note, NOTHING_TO_ASK_MESSAGE);
    }
  });

  test('a question past the cap is refused with the COUNT in it, and nothing is sent', () => {
    const { effects, calls } = fakeEffects();
    const text = 'q'.repeat(MAX_ASK_TEXT + 1);
    const result = pressFromItsPage(stateAt('st-2-file-parse'), { type: 'tutor:ask', payload: { text } }, effects);

    assert.deepEqual(calls, NOTHING, 'the cap is a cap on the learner\'s money as much as on this panel\'s work');
    assert.equal(result.state.note, askTooLongMessage(MAX_ASK_TEXT + 1));
    assert.deepEqual(result.post, { type: 'step:note', payload: { note: askTooLongMessage(MAX_ASK_TEXT + 1) } });
    // The exported sentence really does carry the two numbers — a vague "too long" would leave
    // the learner guessing at a limit the page never named.
    assert.match(result.state.note ?? '', new RegExp(String(MAX_ASK_TEXT + 1)));
    assert.match(result.state.note ?? '', new RegExp(String(MAX_ASK_TEXT)));
  });

  test('the LENGTH that is measured is the trimmed one, so padding cannot push a legal question over', () => {
    const { effects, calls } = fakeEffects();
    const text = `${'q'.repeat(MAX_ASK_TEXT)}${' '.repeat(50)}`;
    pressFromItsPage(stateAt('st-2-file-parse'), { type: 'tutor:ask', payload: { text } }, effects);
    assert.equal(calls.ask.length, 1, 'trailing whitespace is not part of the question');
  });
});

suite('handleStepMessage — tutor:cancel (AC4)', () => {
  test('drives cancelAsk once, changes nothing, and posts no reply', () => {
    const { effects, calls } = fakeEffects();
    const state = stateAt('st-2-file-parse', { tutor: { thinking: true } });
    const result = pressFromItsPage(state, { type: 'tutor:cancel' }, effects);

    assert.deepEqual(calls, { ...NOTHING, cancelAsk: 1 });
    assert.equal(result.state, state, 'the spinner comes off on the session\'s push, which is the only thing that knows there was one');
    assert.equal(result.post, undefined);
  });

  test('routes even when the state it holds shows nothing in flight', () => {
    // Same rule as `reproduce:run`: the panel's snapshot can be one push out of date and the
    // session cannot. A guard here would drop a Cancel pressed the instant before a refresh.
    const { effects, calls } = fakeEffects();
    pressFromItsPage(stateAt('st-2-file-parse'), { type: 'tutor:cancel' }, effects);
    assert.equal(calls.cancelAsk, 1);
  });
});

suite('parseStepMessage — the tutor\'s two messages', () => {
  test('tutor:ask carries the text through, and drops anything smuggled beside it', () => {
    assert.deepEqual(
      parseStepMessage({ type: 'tutor:ask', payload: { text: 'why?', provider: 'evil', model: 'expensive' } }),
      { type: 'tutor:ask', payload: { text: 'why?', stepId: null } },
      'the parser returns a message it built itself — a crafted provider cannot ride along to whatever reads it next',
    );
  });

  test('a text that is not a string is null — SHAPE is what this function judges', () => {
    for (const raw of [
      { type: 'tutor:ask' },
      { type: 'tutor:ask', payload: null },
      { type: 'tutor:ask', payload: {} },
      { type: 'tutor:ask', payload: { text: 42 } },
      { type: 'tutor:ask', payload: { text: null } },
      { type: 'tutor:ask', payload: { text: ['why?'] } },
      { type: 'tutor:ask', payload: { text: { toString: 'why?' } } },
    ]) {
      assert.equal(parseStepMessage(raw), null, `expected null for ${JSON.stringify(raw)}`);
    }
  });

  test('an empty or oversized text still PARSES — the refusal belongs to the handler, not here', () => {
    // The split this pair exists to pin. If the parser rejected these, the panel would log one
    // line to an output channel and the learner would watch the button do nothing; because it
    // accepts them, `handleStepMessage` gets to answer with a sentence.
    for (const text of ['', '   ', 'q'.repeat(MAX_ASK_TEXT + 1000)]) {
      assert.deepEqual(parseStepMessage({ type: 'tutor:ask', payload: { text } }), { type: 'tutor:ask', payload: { text, stepId: null } });
    }
  });

  test('and both parse straight into the handler (the two ends line up)', () => {
    const { effects, calls } = fakeEffects();
    const ask = parseStepMessage({ type: 'tutor:ask', payload: { text: 'why?', stepId: 'st-2-file-parse' } });
    assert.ok(ask);
    handleStepMessage(stateAt('st-2-file-parse'), ask, effects);
    assert.deepEqual(calls, { ...NOTHING, ask: ['why?'] });

    const { effects: e2, calls: c2 } = fakeEffects();
    const cancel = parseStepMessage({ type: 'tutor:cancel', payload: {} });
    assert.ok(cancel);
    handleStepMessage(stateAt('st-2-file-parse'), cancel, e2);
    assert.deepEqual(c2, { ...NOTHING, cancelAsk: 1 });
  });
});

suite('handleStepMessage — tutor:clear (T-6 review, code finding 6)', () => {
  test('drives clearConversation once, changes nothing, and posts no reply', () => {
    // Routed and not second-guessed, like `reproduce:run` and `step:check`: what the
    // conversation now IS comes back on the session's own push, as `transcript`, and is drawn.
    // A sentence composed here would be this file guessing at an outcome the session has not
    // decided yet — including the honest "there was nothing to forget".
    const { effects, calls } = fakeEffects();
    const state = stateAt('st-2-file-parse', { transcript: [{ role: 'user', content: 'why?' }] });
    const result = pressFromItsPage(state, { type: 'tutor:clear' }, effects);

    assert.deepEqual(calls, { ...NOTHING, clearConversation: 1 });
    assert.equal(result.state, state);
    assert.equal(result.post, undefined);
  });

  test('routes even when the state it holds shows an empty conversation', () => {
    const { effects, calls } = fakeEffects();
    pressFromItsPage(stateAt('st-2-file-parse'), { type: 'tutor:clear' }, effects);
    assert.deepEqual(calls, { ...NOTHING, clearConversation: 1 });
  });

  test('it parses straight into the handler, payload or none', () => {
    const bare = parseStepMessage({ type: 'tutor:clear' });
    assert.deepEqual(bare, { type: 'tutor:clear', payload: { stepId: null } });
    const withPayload = parseStepMessage({ type: 'tutor:clear', payload: { stepId: 'st-2-file-parse', extra: 1 } });
    assert.deepEqual(withPayload, { type: 'tutor:clear', payload: { stepId: 'st-2-file-parse' } },
      'the page\'s step is kept and the rest dropped, exactly as for the other messages that carry nothing else');

    const { effects, calls } = fakeEffects();
    assert.ok(withPayload);
    handleStepMessage(stateAt('st-2-file-parse'), withPayload, effects);
    assert.deepEqual(calls, { ...NOTHING, clearConversation: 1 });
  });
});

// ── T-7: the detour ─────────────────────────────────────────────────────────────────────────

suite('handleStepMessage — the detour (T-7)', () => {
  test('detour:start routes to the session and changes no state here', () => {
    const { effects, calls } = fakeEffects();
    const before = stateAt('st-2-file-parse');

    const { state, post } = pressFromItsPage(before, { type: 'detour:start' }, effects);

    assert.equal(calls.startDetour, 1, 'the session is asked');
    assert.equal(state, before, 'and this file decides nothing — the answer takes a model call to reach');
    assert.equal(post, undefined, 'so there is no reply to compose either');
    assert.deepEqual({ ...calls, startDetour: 0 }, NOTHING, 'and nothing else happened');
  });

  test('detour:back routes to the session and changes no state here', () => {
    const { effects, calls } = fakeEffects();
    const before = stateAt('st-2-file-parse');

    const { state, post } = pressFromItsPage(before, { type: 'detour:back' }, effects);

    assert.equal(calls.returnFromDetour, 1);
    assert.equal(state, before);
    assert.equal(post, undefined);
    assert.deepEqual({ ...calls, returnFromDetour: 0 }, NOTHING);
  });

  test('detour:regenerate routes to the session and changes no state here (finding 9)', () => {
    // The spec's "regenerate" control, which T-7 shipped without — so the cache had no escape
    // hatch at all. Routed exactly as `detour:start` is, and for the same reason: whether there
    // is a cache entry to bypass is the session's question, and the answer takes a model call.
    const { effects, calls } = fakeEffects();
    const before = stateAt('st-2-file-parse');

    const { state, post } = pressFromItsPage(before, { type: 'detour:regenerate' }, effects);

    assert.equal(calls.regenerateDetour, 1, 'the session is asked');
    assert.equal(state, before, 'and this file decides nothing');
    assert.equal(post, undefined);
    assert.deepEqual({ ...calls, regenerateDetour: 0 }, NOTHING, 'and nothing else happened');
    assert.equal(calls.startDetour, 0, 'in particular it is NOT the same message as detour:start — it forces a miss');
  });

  test('a press with no detour open is ROUTED, not second-guessed here', () => {
    // Whether there is anything to come back from is the session's question: this panel is one
    // push out of date by construction, and a protocol that refused on its own stale picture
    // would be the silent no-op the conventions rule out. The session answers with a sentence.
    const { effects, calls } = fakeEffects();
    pressFromItsPage(stateAt('st-2-file-parse', { detour: { generating: false } }), { type: 'detour:back' }, effects);
    assert.equal(calls.returnFromDetour, 1, 'it still reaches the session');
  });
});

suite('parseStepMessage — the detour\'s three messages (T-7)', () => {
  test('all three are accepted, and rebuilt rather than passed through', () => {
    for (const type of ['detour:start', 'detour:regenerate', 'detour:back'] as const) {
      assert.deepEqual(parseStepMessage({ type }), { type, payload: { stepId: null } }, `${type} is a message this panel speaks`);
      // A payload smuggled alongside a known type is left on the floor — `sanitizeTranscript`'s
      // rebuild-don't-copy rule (T-6 security review), applied here. It matters more for these
      // two than for most: a webview-supplied key for work the host is about to do ON DISK is
      // the exact shape this validator exists to refuse.
      // T-50 keeps the page's step, and only to compare it: a step that is not the host's is refused before any
      // effect, so it can never name the folder, the detour or anything else the host does on disk.
      const smuggled = parseStepMessage({ type, payload: { stepId: '../../etc', dir: '/tmp' } });
      assert.deepEqual(smuggled, { type, payload: { stepId: '../../etc' } }, `${type} carries nothing but the page's step, whatever arrived beside it`);
      const { effects, calls } = fakeEffects();
      assert.ok(smuggled);
      handleStepMessage(stateAt('st-2-file-parse'), smuggled, effects);
      assert.deepEqual(calls, { ...NOTHING, refuseStalePress: [['st-2-file-parse', type]] }, `${type}: a step that is not the host's reaches nothing`);
    }
  });

  test('a near miss is not a message', () => {
    for (const raw of [
      { type: 'detour:starts' },
      { type: 'detour:regenerates' },
      { type: 'detour' },
      { type: 'detour:prev' }, // the NARRATOR's message, not this panel's — different surface
      { type: 'detour:next' },
      { type: ['detour:start'] },
    ]) {
      assert.equal(parseStepMessage(raw), null, `${JSON.stringify(raw)} is dropped`);
    }
  });
});

// ── T-50: one rule for every press ────────────────────────────────────────────────────────────────────────────────────

/**
 * T-50: a press from a page drawn for a step the walk has left acts on nothing, whatever the control (T-21 did it for
 * Choose alone). Every press says which step its page was drawn for; `handleStepMessage` refuses, before any effect, one
 * that names another step or none. Three presses are let through on purpose, each for its reason (the spec,
 * `.autodev/evidence/T-50/refine.md`): the skin is the panel's, not a step's; a Cancel must always reach what is running.
 *
 * Effects are recorded by NAME through a proxy, so a press that reaches any effect at all is seen, whatever it is
 * called, and a refusal is any `refuseStale…` effect called for the host's own step.
 */
suite('T-50: a press from a page for a step the walk has left reaches no effect, whatever the control', () => {
  const HOST = 'st-3-symbol-handle';
  const LEFT = 'st-2-file-parse';

  /** Each press as the step page posts it, drawn for `stepId` (`undefined`: the page named no step). The mapped type
   *  makes a message type added to the protocol without a row here a compile error, so it cannot slip past the rule. */
  const PRESSES: { [K in InboundMessage['type']]: { exempt?: string; raw: (stepId: unknown) => unknown } } = {
    'step:next': { raw: (s) => press('step:next', {}, s) },
    'step:prev': { raw: (s) => press('step:prev', {}, s) },
    'step:open': { raw: (s) => press('step:open', {}, s) },
    'step:check': { raw: (s) => press('step:check', {}, s) },
    'reproduce:run': { raw: (s) => press('reproduce:run', {}, s) },
    'dial:set': { raw: (s) => press('dial:set', { dial: 'automated' }, s) },
    'step:choose': { raw: (s) => press('step:choose', { optionId: 'stream' }, s) },
    'skin:set': { exempt: 'the skin is the panel\'s, not a step\'s', raw: (s) => press('skin:set', { skin: 'dark' }, s) },
    'tutor:ask': { raw: (s) => press('tutor:ask', { text: 'Why an array?' }, s) },
    'tutor:cancel': { exempt: 'a Cancel must always reach what is running', raw: (s) => press('tutor:cancel', {}, s) },
    'tutor:clear': { raw: (s) => press('tutor:clear', {}, s) },
    'replan:cancel': { exempt: 'a Cancel must always reach what is running (T-22: from any step)', raw: (s) => press('replan:cancel', {}, s) },
    'detour:start': { raw: (s) => press('detour:start', {}, s) },
    'detour:regenerate': { raw: (s) => press('detour:regenerate', {}, s) },
    'detour:back': { raw: (s) => press('detour:back', {}, s) },
  };

  function press(type: string, payload: Record<string, unknown>, stepId: unknown): unknown {
    return { type, payload: stepId === undefined ? payload : { ...payload, stepId } };
  }

  /** Every effect called, by name, with its arguments. */
  function anyEffects(): { effects: StepEffects; called: Array<[string, unknown[]]> } {
    const called: Array<[string, unknown[]]> = [];
    const effects = new Proxy({}, {
      get: (_target, name) => (...args: unknown[]) => { called.push([String(name), args]); },
    }) as StepEffects;
    return { effects, called };
  }

  function deliver(raw: unknown): Array<[string, unknown[]]> {
    const parsed = parseStepMessage(raw);
    assert.ok(parsed, `the page's own press did not parse: ${JSON.stringify(raw)}`);
    const { effects, called } = anyEffects();
    handleStepMessage(stateAt(HOST), parsed, effects);
    return called;
  }

  const refusal = ([name, args]: [string, unknown[]]): boolean => name.startsWith('refuseStale') && args[0] === HOST;
  const STALE: Array<[string, unknown]> = [['drawn for a step the walk has left', LEFT], ['naming no step', undefined],
    ['naming a step that is not a string', 7], ['naming an empty step', ''], ['naming the step as null', null]];

  for (const [type, { exempt, raw }] of Object.entries(PRESSES)) {
    if (exempt) continue;
    for (const [how, stepId] of STALE) {
      test(`${type}, ${how}: refused for the host's step, and no other effect is reached`, () => {
        const called = deliver(raw(stepId));
        const reached = called.filter((c) => !refusal(c)).map(([name]) => name);
        assert.deepEqual(reached, [], `a stale ${type} reached ${reached.join(', ')} on the step the learner moved to`);
        assert.equal(called.filter(refusal).length, 1, `and it is answered, in words, on the host's step: ${JSON.stringify(called)}`);
      });
    }
  }

  for (const [type, { exempt, raw }] of Object.entries(PRESSES)) {
    test(`${type} from the page for the host's own step is not refused (the rule refuses only what is stale)`, () => {
      const called = deliver(raw(HOST));
      assert.deepEqual(called.filter(([name]) => name.startsWith('refuseStale')), [], `a current ${type} was refused`);
      if (type !== 'step:choose') assert.ok(called.length >= 1, `a current ${type} reached nothing at all`);
    });
    if (!exempt) continue;
    test(`${type}, drawn for a step the walk has left, is let through on purpose: ${exempt}`, () => {
      const called = deliver(raw(LEFT));
      assert.deepEqual(called.filter(([name]) => name.startsWith('refuseStale')), [], `a stale ${type} was refused`);
      assert.equal(called.length, 1, `a stale ${type} must still reach its one effect: ${JSON.stringify(called)}`);
    });
  }

  test('the parser keeps the page\'s step on every press: a string as it is, anything else as no step', () => {
    for (const [type, { raw }] of Object.entries(PRESSES)) {
      const parsed = parseStepMessage(raw(LEFT)) as { payload?: { stepId?: unknown } } | null;
      assert.equal(parsed?.payload?.stepId, LEFT, `${type}: the page's step was dropped by the parser`);
      const none = parseStepMessage(raw(7)) as { payload?: { stepId?: unknown } } | null;
      assert.equal(none?.payload?.stepId, null, `${type}: a step that is not a string is no step`);
    }
  });
});
