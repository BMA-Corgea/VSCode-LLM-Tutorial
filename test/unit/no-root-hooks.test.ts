// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * T-191: mocha's TDD UI makes a `setup()` or `teardown()` written at a file's top level a hook of the RUN's root suite,
 * so it runs around every test of every file. dial-check's and tutor-context's `setup()` rewrote their fixtures before
 * every test of the run, and one slow write under load aborted a whole unit run as "1 failing" (a run of 2026-11-26,
 * stopped at 292 of 2487); thirteen files' top-level `teardown()` ran after every test the same way. A file's hooks
 * belong to a suite of its own.
 *
 * The root suite is the run's: in a full unit run it holds every unit file's hooks, so this pin reads them all. Run with
 * no other file, it has nothing to read, and says so.
 */

import * as assert from 'node:assert/strict';

interface HookLike {
  fn?: { toString(): string };
}
interface RootLike {
  suites: unknown[];
  _beforeEach: HookLike[];
  _afterEach: HookLike[];
}

suite('no unit file registers a hook that runs around every test of the run (T-191)', () => {
  test('the run\'s root suite has no before-each or after-each hook', function () {
    let at = this.test?.parent;
    assert.ok(at !== undefined, 'a test has a suite');
    while (at.parent !== undefined) at = at.parent;
    const root = at as unknown as RootLike;
    assert.ok(root.suites.length > 1, `this pin reads the run's root suite, so it needs the other unit files in the run (the root holds ${root.suites.length} suite)`);
    const shown = (hooks: HookLike[]): string[] => hooks.map((h) => (h.fn?.toString() ?? '').replace(/\s+/g, ' ').slice(0, 100));
    assert.deepEqual(
      { beforeEach: shown(root._beforeEach), afterEach: shown(root._afterEach) },
      { beforeEach: [], afterEach: [] },
      'a setup() or teardown() at a file\'s top level runs around every test of every file',
    );
  });
});
