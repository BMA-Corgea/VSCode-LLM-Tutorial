// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * T-50: a press as the Current Step page sends it, with the step the page was drawn for, through the panel's real
 * message seam (`StepViewProvider.dispatchForTest`, the same `onMessage` the webview's listener calls). The page on
 * screen is drawn for the panel's current step, so that is the step a press from it names. A test about a page the walk
 * has LEFT names that other step itself, through `dispatchForTest`.
 *
 * Test-only. Nothing under `test/` ships (`.vscodeignore`).
 */

import type { StepViewProvider } from '../../src/walk/step-panel.js';
import type { OutboundMessage } from '../../src/walk/step-protocol.js';

export function pressOnPage(panel: StepViewProvider, message: { type: string; payload?: Record<string, unknown> }): OutboundMessage | undefined {
  const stepId = panel.getStateForTest()?.step.id ?? null;
  return panel.dispatchForTest({ ...message, payload: { ...message.payload, stepId } });
}
