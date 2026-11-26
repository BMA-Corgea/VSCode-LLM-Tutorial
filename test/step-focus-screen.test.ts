// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * T-172, in the real host: the Current Step panel's three dial radios and its skin picker as VS Code 1.145 draws them
 * under keyboard focus, read from inside the real page (`test/support/screen.ts`), the way T-110's test reads the Start
 * form's (`test/start-fields-screen.test.ts`).
 *
 * Each control is reached the way a Tab reaches it: the tutor's text box always shows `:focus-visible`, and focus moved
 * by script from an element that showed it shows it too (Chromium's heuristic). Whether each control shows
 * `:focus-visible` is read and asserted, so the outline read is the keyboard one, not a guess.
 *
 * Under System the outline is VS Code's 1 px `focusBorder`, the expected colour resolved in the page from the variable
 * VS Code set, so the test holds in whatever theme the host runs. Then the page's own picker switches to Dark (repo-tour's
 * base sheet: no outline on a focused field) and to Classic (its own dotted ring, 3px in): each control keeps what its
 * skin draws. Two named skins, because an unscoped rule for the picker would lose to Classic's own and show only under
 * Dark. The panel is put back on the skin it had before the test.
 */

import * as assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../src/extension.js';
import { Screen, sleep } from './support/screen.js';
import { writeFixtureTarget } from './unit/walk-fixtures.js';

const TITLE = 'Build Tutorials: Step';
const SKIN_KEY = 'buildTutorials.skin';
const RADIOS = ['dial-manual', 'dial-scaffolded', 'dial-automated'];
const CONTROLS = [...RADIOS, 'skinpick'];
/** N1, the Start form's number: VS Code's own checkbox ring sits 2px out (T-172's build evidence). */
const RADIO_OFFSET = '2px';

interface Control { visible: boolean; outline: string }
interface Reading { skin: string | null; want: string; controls: Record<string, Control> }

const READ = `(async () => {
  const probe = document.createElement('span');
  probe.style.color = 'var(--vscode-focusBorder)';
  document.body.appendChild(probe);
  const want = getComputedStyle(probe).color;
  probe.remove();
  const settle = () => new Promise((r) => setTimeout(r, 250)); // the base sheet's own .13 s transition settles
  const box = document.getElementById('tutor-input');
  const out = {};
  for (const id of ${JSON.stringify(CONTROLS)}) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (box && !box.disabled) { box.focus(); await settle(); }
    el.focus();
    await settle();
    const cs = getComputedStyle(el);
    out[id] = { visible: el.matches(':focus-visible'), outline: [cs.outlineStyle, cs.outlineWidth, cs.outlineColor, cs.outlineOffset].join(' ') };
    el.blur();
  }
  return { skin: document.documentElement.getAttribute('data-theme'), want, controls: out };
})()`;

/** Chooses a skin in the page's own picker, as a learner does: its change handler sets the theme and tells the host. */
function PICK(skin: string): string {
  return `(() => {
    const pick = document.getElementById('skinpick');
    if (!pick) return 'no picker';
    pick.value = ${JSON.stringify(skin)};
    if (pick.value !== ${JSON.stringify(skin)}) return 'no such skin in the picker';
    pick.dispatchEvent(new Event('change'));
    return 'ok';
  })()`;
}

const themeOf = (skin: string): string | null => (skin === 'system' ? null : skin);

suite('T-172: the Current Step panel\'s dial radios and skin picker in the real host', function () {
  this.timeout(120_000);

  test('keyboard focus on each draws VS Code\'s 1 px focusBorder outline under System; under Dark and Classic each keeps its skin\'s own', async () => {
    const ext = vscode.extensions.getExtension<ExtensionApi>('bma-corgea.build-tutorials');
    assert.ok(ext);
    const api = await ext.activate();
    const was = api._context.globalState.get<string>(SKIN_KEY);
    const screen = await Screen.open(api._context);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't172-screen-'));
    let found: string | null | undefined;
    const read = screen.reader<Reading>(TITLE, READ);
    const pick = (skin: string): Promise<string> => screen.reader<string>(TITLE, PICK(skin))();
    /** The page under `skin`, every control read with keyboard focus; switched through the picker when it is not. */
    const under = async (skin: string): Promise<Reading> => {
      let r = await read();
      if (r.skin !== themeOf(skin)) assert.equal(await pick(skin), 'ok', `the picker could not choose ${skin}`);
      const deadline = Date.now() + 20_000;
      r = await read();
      while ((r.skin !== themeOf(skin) || Object.values(r.controls).some((c) => !c.visible)) && Date.now() < deadline) { await sleep(300); r = await read(); }
      assert.equal(r.skin, themeOf(skin), `the panel is under ${skin}: ${JSON.stringify(r)}`);
      assert.deepEqual(Object.keys(r.controls).sort(), [...CONTROLS].sort(), `${skin}: the three radios and the picker are on the page: ${JSON.stringify(r)}`);
      for (const [id, c] of Object.entries(r.controls)) {
        assert.ok(c.visible, `${skin}: ${id} did not show keyboard focus (:focus-visible), so its outline was not read as a Tab leaves it: ${JSON.stringify(r)}`);
      }
      return r;
    };
    try {
      writeFixtureTarget(dir);
      await api._walk.openAt(dir);
      await vscode.commands.executeCommand('buildTutorials.decisions.focus');
      await vscode.commands.executeCommand('buildTutorials.step.focus');
      const session = api._walk.session();
      assert.ok(session);
      await session.settled();
      found = (await read()).skin;

      const system = await under('system');
      for (const [id, c] of Object.entries(system.controls)) {
        const offset = id === 'skinpick' ? '-1px' : RADIO_OFFSET;
        assert.equal(c.outline, `solid 1px ${system.want} ${offset}`, `${id}: the keyboard-focus outline is VS Code's focusBorder: ${JSON.stringify(system)}`);
      }

      const dark = await under('dark');
      for (const [id, c] of Object.entries(dark.controls)) {
        assert.match(c.outline, /^none /, `${id}: under Dark the base sheet draws no outline on a focused field, and the System rule must not either: ${JSON.stringify(dark)}`);
      }

      const classic = await under('classic');
      for (const [id, c] of Object.entries(classic.controls)) {
        assert.equal(c.outline, 'dotted 1px rgb(0, 0, 0) -3px', `${id}: under Classic its own dotted ring, not the System rule's: ${JSON.stringify(classic)}`);
      }
    } finally {
      // Back to the skin the panel had, through its own picker, so no later test meets a skin it did not choose. The wait
      // is for the host to have taken that choice (its write made, as this host reads it), not for the write to be stored.
      if (found !== undefined) {
        const back = found ?? 'system';
        if (await pick(back).catch(() => 'unreadable') === 'ok') {
          const deadline = Date.now() + 5_000;
          while (api._context.globalState.get<string>(SKIN_KEY) !== back && Date.now() < deadline) await sleep(100);
        }
      }
      screen.close();
      api._walk.session()?.dispose();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('workbench.view.explorer');
      // Then the stored choice as it was. VS Code echoes each global-state write back to this host, and an echo of the
      // picker's write that lands after this one replaces it (T-172 review N-C): so it is read back once things settle,
      // and written again if it moved.
      await api._context.globalState.update(SKIN_KEY, was);
      await sleep(1_500);
      if (api._context.globalState.get<string>(SKIN_KEY) !== was) await api._context.globalState.update(SKIN_KEY, was);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
