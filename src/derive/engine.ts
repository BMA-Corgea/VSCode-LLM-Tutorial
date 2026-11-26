// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The derivation engine (T-17): an idea becomes a plan the walk already renders, and an answer
 * that differs from the recommendation re-derives the steps that follow from it.
 *
 * The technique, the two entry points and the honesty rule are the spec's
 * (`.autodev/specs/T-17-derivation-engine.md` in the ledger) and the plan's design decisions.
 * This file is the orchestration only. Every question goes through `askOnce` (`./ask.ts`), the one
 * door. The graph arithmetic is `./graph.ts`'s, the plan is `assemblePlan`'s, and the files are
 * written by `writeReferenceTree`.
 *
 * ── Two entry points, and one of them is made of the other ─────────────────────────────────
 *
 *   - `replanPlan(state, step, answer, prefix)` is the walk's door (T-18 for an answer in Mode A,
 *     T-22 for a divergence). It keeps the walked prefix and everything the decision does not
 *     reach VERBATIM, decisions and code alike. It re-plans the rest of the decision's downstream,
 *     rewrites the code for the decision and the new steps, and writes a NEW tree. The state it was
 *     handed is never modified, which is the substrate plan versions stand on (T-22, T-14).
 *   - `derivePlan(idea, answers)` outlines the idea, folds the SAME internal step over the answers
 *     in plan order, with the steps before each one as its prefix — exactly what a learner
 *     answering in order does — and then writes each file once, for the decisions that stand. So
 *     when every step of that walk would have succeeded, one call to `derivePlan` equals a walk of
 *     `replanPlan` calls, byte for byte, and the suite pins it. (A walk can be refused at a step
 *     `derivePlan` never writes code for, because it writes code at each step; the reverse cannot
 *     happen.)
 *
 * ── The honesty rule ──────────────────────────────────────────────────────────────────────────
 *
 * A replan is shown the decision's own ancestors and the outside steps the old downstream stood
 * on (`externalDependencies`). So every step it produces is given `dependsOn` on the decision AND
 * on each of those outside steps. The edges are added here and never trusted to the model. That
 * keeps a step's recorded dependencies a superset of what shaped it, which is what lets AC-A1's
 * second clause hold: a step that was never shown a decision cannot change when it changes.
 *
 * No `vscode` import — see `./types.ts`.
 */

import fs from 'node:fs';
import { isBuiltin } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { DialCore, FileRecord } from '../dial/core.js';
import { languageOf } from '../dial/core.js';
import { writeTextAtomic } from '../dial/writer.js';
import { askOnce, newTally, type AskTally, type DeriveAskDeps } from './ask.js';
import { assemblePlan, lineCountOf, stepIdFor, type DeriveCost, type DerivedPlan, type ExtractLike } from './assemble.js';
import { ancestorsOf, externalDependencies, insertInOrder, keptBy } from './graph.js';
import {
  codePrompt, outlinePrompt, parseChapter, parseCodeReply, parseNode, parseOutlineReply, parseReplanReply, quote, replanPrompt, unsoundCodeText, validatePlan, whyForRoad, withChapterEdges,
  type DecisionForPrompt, type DependencyForPrompt, type ReplanReply, type ShownStep,
} from './prompt.js';
import { PYTHON_STDLIB_MODULES } from './python-stdlib.js';
import { codeOnly } from './source-scan.js';
import { writeReferenceTree, type DerivedFile } from './tree.js';
import { DERIVE_LIMITS, isDeriveRefusal, KEEPS_AUTHORS_ROAD, type CodeLanguage, type DeriveLanguage, type DeriveRefusal, type DerivedChapter, type DerivedNode } from './types.js';

export interface DeriveDeps extends DeriveAskDeps {
  /** repo-tour's `extract`, the same slice the dial's check uses */
  dialCore: Pick<DialCore, 'extract'>;
  /** the learner's folder — only its PATH is used, to key the tree; nothing is written there */
  target: string;
  /** for the progress notification T-20 shows; never required */
  onProgress?: (message: string) => void;
  /** a fixed clock for tests; the plan's `generatedAt` */
  now?: () => Date;
}

export interface DeriveRequest {
  idea: string;
  /** the learner's answers, by step id — applied in plan order, as a learner gives them */
  answers?: Readonly<Record<string, string>>;
}

/**
 * Everything a later replan needs: what the plan was derived from and what it holds. Plain data
 * (a `Record`, not a `Map`) so T-22 can keep each version of it on disk as it stands.
 */
export interface DerivationState {
  idea: string;
  title: string;
  language: DeriveLanguage;
  entry: string;
  chapters: DerivedChapter[];
  /** in plan order */
  nodes: DerivedNode[];
  /** each file node's code, by path */
  files: Record<string, string>;
  /** the learner's answers, by step id */
  answers: Record<string, string>;
}

export type DeriveOutcome =
  | { ok: true; plan: DerivedPlan; referenceRoot: string; files: DerivedFile[]; state: DerivationState }
  | { ok: false; reason: string; cost: DeriveCost };

/** What the plan's `cost.model` says when no model ran: the cache holds answers, not who gave them. */
const ALL_FROM_CACHE = 'none: every answer came from the cache';

export function costOf(tally: AskTally, deps: Pick<DeriveDeps, 'settings'>): DeriveCost {
  const fromCacheOnly = tally.calls === 0 && tally.cachedStops > 0;
  return {
    provider: fromCacheOnly ? 'none' : deps.settings.provider,
    model: fromCacheOnly ? ALL_FROM_CACHE : deps.settings.model,
    metered: tally.unmetered === 0,
    calls: tally.calls,
    cachedStops: tally.cachedStops,
    interpretedStops: tally.interpretedStops,
    inputTokens: tally.inputTokens,
    outputTokens: tally.outputTokens,
    usd: tally.usd,
    failures: [...tally.failures],
  };
}

function refuse(sentence: string): DeriveRefusal {
  return { refused: sentence };
}

function effectiveOption(node: DerivedNode, answers: Readonly<Record<string, string>>): DerivedNode['options'][number] {
  const answer = answers[stepIdFor(node)];
  return node.options.find((o) => o.id === answer) ?? node.options.find((o) => o.id === node.recommended)!;
}

/** A node's `why` is the reason for its recommended option: beside another one it is not sent (`whyForRoad`). */
function whyOn(node: DerivedNode, chosenId: string): string {
  return whyForRoad(node.why, chosenId, node.recommended, node.options.find((o) => o.id === node.recommended)?.label);
}

function decisionOf(node: DerivedNode, answers: Readonly<Record<string, string>>): DecisionForPrompt {
  const chosen = effectiveOption(node, answers);
  return { path: node.path, question: node.question, chosen: { label: chosen.label, consequence: chosen.consequence }, why: whyOn(node, chosen.id) };
}

function shownStepOf(node: DerivedNode, answers: Readonly<Record<string, string>>): ShownStep {
  const chosen = effectiveOption(node, answers).id;
  return {
    kind: node.kind, chapter: node.chapter, path: node.path, question: node.question, options: node.options,
    chosen, why: whyOn(node, chosen), dependsOn: node.dependsOn,
  };
}

/**
 * Why a derived file may not stand, by repo-tour's own reading of it, or `null`. It must parse
 * cleanly. Every relative import must resolve to a file the node declares it depends on: the code
 * prompt showed it only those files, so an import of anything else is a guess at an API it never
 * saw. A JavaScript bare import must be one of Node's own modules (there is nothing to install).
 *
 * **This is a correctness check, never a sandbox.** It keeps the plan's graph true and the app
 * able to start. It does not make the code safe: a Node built-in can run a process or open a
 * socket, and the file runs as the learner the moment they run it. What the learner is told about
 * that belongs to the tickets that show it to them: T-61 tells them, and refuses by name what a
 * model's file may not reach for (`runsAsTheLearner`), which is an intent check, never a sandbox.
 */
export function unsoundFileReason(
  extract: ExtractLike, allowedFiles: ReadonlySet<string>, language: CodeLanguage, plannedFiles: ReadonlySet<string> = allowedFiles, rules: ImportRules = MODE_A_IMPORTS,
): string | null {
  if (extract.parseErrors > 0) return `does not parse (${extract.parseErrors} syntax error${extract.parseErrors === 1 ? '' : 's'})`;
  const importerDir = path.posix.dirname(extract.path);
  for (const imp of extract.imports) {
    if (language === 'python') {
      // `python3 -m cli.main` makes `cli` the top package: one dot is `cli`, and a second climbs out.
      const dots = leadingDots(imp.raw);
      if (rules.pythonRunsAsModule && dots > importerDir.split('/').length) return `imports ${quote(imp.raw)}, which climbs above the top of the app, so Python refuses it at startup`;
      // `from . import x`: the names after `import` are the real imports (`undeclaredPythonImport`).
      if (dots > 0 && dots === imp.raw.length && imp.resolved === null) continue;
    }
    if (imp.resolved !== null) {
      if (!allowedFiles.has(imp.resolved)) return `imports ${quote(imp.raw)}, a file it does not depend on`;
      // repo-tour's resolver tries extensions and index files the way a bundler does. Node's ES
      // module loader does not, and this is the file the learner runs under Node.
      if (language === 'javascript' && rules.nodeEsmSpecifiers && path.posix.normalize(path.posix.join(importerDir, imp.raw)) !== imp.resolved) {
        return `imports ${quote(imp.raw)}, which Node cannot load: an ES module names a file in full, as ${quote(path.posix.relative(importerDir, imp.resolved))}`;
      }
      continue;
    }
    if (imp.raw.startsWith('.')) {
      // T-90 (the foreman's ruling on its review's MF1): a file that is not code (a stylesheet) that this file depends on is
      // inside the plan. The extract reads code only, so its import never resolves; named by its path, it is let through.
      const named = path.posix.normalize(path.posix.join(importerDir, imp.raw));
      if (languageOf(named) === undefined && allowedFiles.has(named)) continue;
      return `imports ${quote(imp.raw)}, which is not one of its dependencies' files`;
    }
    if (language !== 'python') {
      if (!isBuiltin(imp.raw) && !rules.allowsPackage(packageOf(imp.raw))) return `imports the package ${quote(imp.raw)}, which would need installing`;
      continue;
    }
    const top = imp.raw.split('.')[0] ?? '';
    if (!rules.pythonRunsAsModule) {
      if (!PYTHON_STDLIB_MODULES.has(top) && !rules.allowsPackage(top)) return `imports the package ${quote(imp.raw)}, which would need installing`;
      continue;
    }
    // A Python name with no dots in front reads like a package. It may be a file beside this one.
    const sibling = path.posix.join(importerDir, `${imp.raw.replace(/\./g, '/')}.py`);
    // A standard-library name beside a file of the same name is still the standard library: the
    // app starts from its top folder, so the file beside it does not shadow it.
    if (plannedFiles.has(sibling) && !PYTHON_STDLIB_MODULES.has(top)) {
      return `imports ${quote(imp.raw)}, a name that only works when this file is run directly; this app is run from its top folder, so it must import ${quote(sibling.slice(0, -3).replace(/\//g, '.'))}`;
    }
  }
  return null;
}

/** The package a bare JavaScript specifier names: `@scope/pkg/deep` is `@scope/pkg`, `lodash/fp` is `lodash`. */
function packageOf(raw: string): string {
  const parts = raw.split('/');
  return raw.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0] ?? raw;
}

/**
 * What a file's imports are held to. Mode A's values are the default (`MODE_A_IMPORTS`): the file is
 * a fresh ES module or Python script, run directly, with nothing installed. A real repository (T-22)
 * passes `REPO_IMPORTS`: it has its own loader, its own packages and its own way of starting.
 */
export interface ImportRules {
  /** Node's ES module loader runs this file, so a specifier has to name its file exactly. */
  nodeEsmSpecifiers: boolean;
  /** The file is an ES module, so `require` does not exist in it. */
  esModulesOnly: boolean;
  /** Python starts this app from its top folder as a module, so a bare sibling or a climb cannot work. */
  pythonRunsAsModule: boolean;
  /** Whether a package that is not the language's own may be imported. */
  allowsPackage(name: string): boolean;
}

export const MODE_A_IMPORTS: ImportRules = { nodeEsmSpecifiers: true, esModulesOnly: true, pythonRunsAsModule: true, allowsPackage: () => false };
export const REPO_IMPORTS: ImportRules = { nodeEsmSpecifiers: false, esModulesOnly: false, pythonRunsAsModule: false, allowsPackage: () => false };

function leadingDots(raw: string): number {
  return /^\.*/.exec(raw)?.[0].length ?? 0;
}

/**
 * A dynamic import of anything but one plain quoted string, in JavaScript (`codeOnly` has blanked
 * the string, so a plain one reads as `''`). A plain string is `extract`'s to read. A backtick is
 * not: repo-tour reads only ordinary strings, so it is as invisible as an expression. A method
 * written `db.import(x)` is not an import; one defined as `{ import(x) {…} }` is refused, a limit
 * of reading this lexically.
 */
const COMPUTED_JS_IMPORT = /(?<![.\w$])import\s*\((?!\s*(?:''|"")\s*[,)])/;
const JS_REQUIRE = /(?<![.\w$])require\s*\(/;
const COMPUTED_IMPORT = 'uses a computed import, which nothing here can follow: a file of this app imports only what it names';

/**
 * Why a file reaches for code nothing here can see, or cannot run, or `null`. `extract` reads
 * plain string imports only, so a computed one is a dependency the plan's graph cannot know about,
 * and a replan would then keep a file it should have re-derived. Takes `codeOnly`'s text, so a
 * sentence about an import is fine. Lexical on purpose, and part of the correctness check above:
 * not a sandbox.
 */
function computedImportReason(code: string, language: CodeLanguage, rules: ImportRules): string | null {
  if (language === 'python') return /\b__import__\s*\(|\bimportlib\b/.test(code) ? COMPUTED_IMPORT : null;
  if (COMPUTED_JS_IMPORT.test(code) || /\bcreateRequire\b/.test(code)) return COMPUTED_IMPORT;
  if (!rules.esModulesOnly) return /(?<![.\w$])require\s*\((?!\s*(?:''|"")\s*[,)])/.test(code) ? COMPUTED_IMPORT : null;
  return JS_REQUIRE.test(code) ? 'uses require, which an ES module does not have, so the file would fail as soon as it runs' : null;
}

const PY_FROM_IMPORT = /^[ \t]*from[ \t]+(\.*[A-Za-z_][\w.]*|\.+)[ \t]+import[ \t]+(\([^)]*\)|[^\n]*)/gm;
const PY_IMPORT = /^[ \t]*import[ \t]+([^\n]+)/gm;

/** The path a Python module name stands for from the top folder, or `null` if it climbs out. */
function pythonModulePath(name: string, importerDir: string): string | null {
  const dots = leadingDots(name);
  const rest = name.slice(dots).replace(/\./g, '/');
  if (dots === 0) return rest;
  let base = importerDir;
  for (let i = 1; i < dots; i += 1) {
    if (base === '.') return null;
    base = path.posix.dirname(base);
  }
  return rest.length === 0 ? base : path.posix.join(base, rest);
}

/**
 * A Python import of a file of this plan that the step does not declare. `extract` keeps only the
 * module part of `from core import tally`, and does not look far inside nested code, so the names
 * are read here from the file's own text. Takes `codeOnly`'s text.
 */
function undeclaredPythonImport(code: string, importer: string, allowed: ReadonlySet<string>, planned: ReadonlySet<string>): string | null {
  const dir = path.posix.dirname(importer);
  const undeclared = (file: string): boolean => planned.has(file) && !allowed.has(file) && file !== importer;
  const said = (name: string): string => `imports ${quote(name)}, a file it does not depend on`;
  for (const match of code.matchAll(PY_FROM_IMPORT)) {
    const module = match[1]!;
    const base = pythonModulePath(module, dir);
    if (base === null) continue; // a climb out is `unsoundFileReason`'s to say
    const names = match[2]!.replace(/[()]/g, ' ').split(',').map((n) => n.trim().split(/\s+/)[0] ?? '').filter((n) => n.length > 0 && n !== '*');
    const onlyDots = /^\.+$/.test(module);
    if (!onlyDots && [`${base}.py`, `${base}/__init__.py`].some(undeclared)) return said(module);
    const init = path.posix.join(base, '__init__.py');
    for (const name of names) {
      const file = path.posix.join(base, `${name}.py`);
      if (undeclared(file)) return said(name);
      if (onlyDots && !allowed.has(file) && !allowed.has(init)) return `imports ${quote(name)} from ${quote(module)}, which is not one of its dependencies' files`;
    }
  }
  for (const match of code.matchAll(PY_IMPORT)) {
    for (const part of match[1]!.split(',')) {
      const name = part.trim().split(/\s+/)[0] ?? '';
      if (name.length === 0) continue;
      const base = name.replace(/\./g, '/');
      if ([`${base}.py`, `${base}/__init__.py`].some(undeclared)) return said(name);
    }
  }
  return null;
}

/** Run repo-tour's `extract` over the derived files, from a scratch folder this call made. */
export async function extractAll(core: Pick<DialCore, 'extract'>, files: readonly DerivedFile[]): Promise<Map<string, ExtractLike> | string> {
  let scratch: string | undefined;
  try {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'derive-extract-'));
    const records: FileRecord[] = [];
    for (const f of files) {
      // Contained, lexically and on disk: `writeTextAtomic` proves the destination is really
      // inside the scratch folder before a byte moves. The paths were checked when they were
      // parsed, but this write runs BEFORE the tree writer's own check, so it must not be the
      // place a bad path gets through first.
      const abs = path.join(scratch, ...f.path.split('/'));
      writeTextAtomic(abs, f.content, scratch);
      const language = languageOf(f.path);
      if (language === undefined) return `${f.path} has no grammar`;
      records.push({
        path: f.path, repo: '', bytes: Buffer.byteLength(f.content, 'utf8'), loc: lineCountOf(f.content), language,
        sha256: '', classification: 'source', signals: ['build-tutorials-derive'], binary: false,
      });
    }
    const { extracts } = await core.extract(scratch, records);
    const out = new Map<string, ExtractLike>();
    for (const e of extracts as ExtractLike[]) out.set(e.path, e);
    return out;
  } catch (err) {
    return `repo-tour could not read the derived files: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown error'}`;
  } finally {
    if (scratch !== undefined) fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * T-61 (b), ruled 2026-11-17: what a file a MODEL wrote may not reach for, whatever the repository's own code imports. The
 * author's code may use these; a model's may not, because what the model is shown of a stranger's repository can carry an
 * instruction (T-22's security review). `http` and `https` stay allowed: a tiny web server is a legitimate idea, and Node's
 * global `fetch` reaches the network whatever the imports say.
 *
 * **An intent check, never a sandbox.** It catches a model that reaches for one of these by name, innocently or on a
 * planted instruction; it cannot catch code that hides what it does. The learner is told to read every model-written file
 * before they run it (T-61 a), and that is the defence that holds.
 *
 * **What it does not refuse, and what it still does.** A definition of one of these names, a name the module binds
 * itself, and a type-only import are not refused (T-61's code review, SF2). JSX text is read as code, so a page whose
 * prose names `eval(` or `Function(` is refused, and an apostrophe in JSX text opens a string for the rest of its line,
 * so a call after it on that line is not read (SF3): no lexical reading tells JSX text from code.
 */
const RUNS_PROGRAMS = 'which starts other programs';
const RUNS_TEXT = 'which runs text as code';
const OPENS_SOCKETS = 'which opens network connections of its own';
const REACHES_IN = 'which reaches into the runtime';
const REFUSED_NODE_MODULES: ReadonlyMap<string, string> = new Map([
  ['child_process', RUNS_PROGRAMS], ['cluster', RUNS_PROGRAMS], ['worker_threads', RUNS_PROGRAMS],
  ['vm', RUNS_TEXT], ['repl', RUNS_TEXT], ['inspector', REACHES_IN], ['dgram', OPENS_SOCKETS], ['net', OPENS_SOCKETS], ['tls', OPENS_SOCKETS],
]);
const REFUSED_PYTHON_MODULES: ReadonlyMap<string, string> = new Map([
  ['subprocess', RUNS_PROGRAMS], ['multiprocessing', RUNS_PROGRAMS], ['pty', RUNS_PROGRAMS],
  ['socket', OPENS_SOCKETS], ['ctypes', REACHES_IN],
]);
/** The calls that do the same with no import at all, read on `codeOnly`'s text (so a comment or a string is not one). */
const REFUSED_JS_CALLS: ReadonlyArray<{ re: RegExp; name: string; what: string }> = [
  { re: /(?<![.\w$])process\s*\.\s*binding\s*\(/, name: 'process.binding', what: REACHES_IN },
  { re: /(?<![.\w$])process\s*\.\s*dlopen\s*\(/, name: 'process.dlopen', what: REACHES_IN },
  { re: /(?<![.\w$])eval\s*\(/, name: 'eval', what: RUNS_TEXT },
  { re: /(?<![.\w$])Function\s*\(/, name: 'Function', what: RUNS_TEXT },
];
const REFUSED_PY_CALLS: ReadonlyArray<{ re: RegExp; name: string; what: string }> = [
  // A `def` or `class` of the name is its definition, not a call (T-61's code review, SF2).
  { re: /(?<![.\w])(?<!\b(?:def|class)\s+)eval\s*\(/, name: 'eval', what: RUNS_TEXT },
  { re: /(?<![.\w])(?<!\b(?:def|class)\s+)exec\s*\(/, name: 'exec', what: RUNS_TEXT },
  { re: /(?<![.\w])(?<!\b(?:def|class)\s+)compile\s*\(/, name: 'compile', what: RUNS_TEXT },
  { re: /(?<![.\w])os\s*\.\s*system\s*\(|\bfrom\s+os\s+import\b[^\n]*\bsystem\b/, name: 'os.system', what: RUNS_PROGRAMS },
  { re: /(?<![.\w])os\s*\.\s*popen\s*\(|\bfrom\s+os\s+import\b[^\n]*\bpopen\b/, name: 'os.popen', what: RUNS_PROGRAMS },
  { re: /(?<![.\w])os\s*\.\s*exec\w*\s*\(|\bfrom\s+os\s+import\b[^\n]*\bexec\w*\b/, name: 'os.exec', what: RUNS_PROGRAMS },
  { re: /(?<![.\w])os\s*\.\s*(?:posix_)?spawn\w*\s*\(|\bfrom\s+os\s+import\b[^\n]*\b(?:posix_)?spawn\w*\b/, name: 'os.spawn', what: RUNS_PROGRAMS },
  // T-61's security review, SF1: the named forms the first list missed. asyncio itself is ordinary async Python.
  { re: /(?<![.\w])os\s*\.\s*fork\w*\s*\(|\bfrom\s+os\s+import\b[^\n]*\bfork\w*\b/, name: 'os.fork', what: RUNS_PROGRAMS },
  { re: /(?<![.\w])asyncio\s*\.\s*create_subprocess_(?:exec|shell)\s*\(|\bfrom\s+asyncio\s+import\b[^\n]*\bcreate_subprocess_\w*/, name: 'asyncio.create_subprocess', what: RUNS_PROGRAMS },
  { re: /(?<![.\w])asyncio\s*\.\s*open_(?:unix_)?connection\s*\(/, name: 'asyncio.open_connection', what: OPENS_SOCKETS },
  { re: /(?<![.\w])asyncio\s*\.\s*start_(?:unix_)?server\s*\(/, name: 'asyncio.start_server', what: OPENS_SOCKETS },
];
/** A `require` of one of the refused modules, read on the file's own text (`codeOnly` blanks the name). */
const JS_REQUIRE_OF = /(?<![.\w$])require\s*\(\s*(['"`])((?:node:)?([\w/]+))\1\s*\)/g;
const REFUSED_TAIL = `code a model writes may not, ${KEEPS_AUTHORS_ROAD}`;

/** Every module a Python file's own text imports, at any depth (`codeOnly`'s text, so a docstring's line is not one). */
function pythonImportsInText(code: string): string[] {
  const names: string[] = [];
  for (const m of code.matchAll(PY_IMPORT)) {
    for (const part of (m[1] ?? '').split(',')) {
      const name = (part.trim().split(/\s+as\s+/)[0] ?? '').trim();
      if (name !== '') names.push(name);
    }
  }
  for (const m of code.matchAll(PY_FROM_IMPORT)) {
    const name = m[1] ?? '';
    if (name !== '' && !name.startsWith('.')) names.push(name);
  }
  return names;
}

/**
 * The names a Python module binds at its top level (a `def`, a `class`, an assignment, a top-level import's name), so a
 * bare call to one is the module's own and not the builtin: `from re import compile` then `compile(r"x+")` (SF2). Only
 * the top level: a method `def eval(self)` binds no bare `eval`, and an import inside a function binds it only there.
 */
function pythonBoundNames(code: string): Set<string> {
  const names = new Set<string>();
  for (const m of code.matchAll(/^(?:async[ \t]+)?(?:def|class)[ \t]+(\w+)/gm)) names.add(m[1] ?? '');
  for (const m of code.matchAll(/^(\w+)[ \t]*(?::[^=\n]*)?=(?!=)/gm)) names.add(m[1] ?? '');
  for (const m of code.matchAll(/^from[ \t]+(\.*[A-Za-z_][\w.]*|\.+)[ \t]+import[ \t]+(\([^)]*\)|[^\n]*)/gm)) {
    if ((m[1] ?? '') === 'builtins') continue;
    for (const part of (m[2] ?? '').replace(/[()]/g, ' ').split(',')) {
      const bits = part.trim().split(/\s+as\s+/);
      const name = (bits[1] ?? bits[0] ?? '').trim();
      if (name !== '') names.add(name);
    }
  }
  for (const m of code.matchAll(/^import[ \t]+([^\n]+)/gm)) {
    for (const part of (m[1] ?? '').split(',')) {
      const alias = part.trim().split(/\s+as\s+/)[1];
      if (alias !== undefined && alias.trim() !== '') names.add(alias.trim());
    }
  }
  return names;
}

/** The index of the `)` that closes the `(` at `open`, or -1. On `codeOnly`'s text, so a string's parenthesis is not one. */
function closingParen(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '(') depth += 1;
    else if (code[i] === ')') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

/** Whether `index` starts a class or interface member: after `{`, `}`, `;` or `,`, and any modifiers. */
function atMemberStart(code: string, index: number): boolean {
  let before = code.slice(Math.max(0, index - 300), index);
  for (;;) {
    before = before.replace(/\s+$/, '');
    const word = /(?:^|[^\w$])(public|private|protected|static|async|readonly|override|abstract|declare)$/.exec(before);
    if (word === null) break;
    before = before.slice(0, before.length - (word[1] ?? '').length);
  }
  return before === '' || /[{};,]$/.test(before);
}

/**
 * Whether `re` finds a real call in JavaScript's code-only text. `NAME(...) {` on one line is a method's definition, and
 * `NAME(...): T;` at the start of a member is a signature; neither is a call (SF2). `c ? eval(a) : b` still is one.
 */
function jsCalls(code: string, re: RegExp): boolean {
  for (const m of code.matchAll(new RegExp(re.source, `${re.flags}g`))) {
    const close = closingParen(code, m.index + m[0].length - 1);
    if (close !== -1) {
      const eol = code.indexOf('\n', close + 1);
      const rest = code.slice(close + 1, eol === -1 ? code.length : eol);
      if (/^[ \t]*(?::[^;{}=]*)?\{/.test(rest)) continue;
      if (/^[ \t]*:[^;{}=]*;/.test(rest) && atMemberStart(code, m.index)) continue;
    }
    return true;
  }
  return false;
}

/**
 * Whether offset `at` of the file's own text is code, not inside a string or a comment. `codeOnly` drops a string's
 * contents and a comment, so its offsets are not the file's; it reads the text up to `at` with a marker put there, and
 * keeps the marker only where code stands.
 */
function isCodeAt(content: string, at: number, language: CodeLanguage): boolean {
  return codeOnly(`${content.slice(0, at)}\u0000`, language).endsWith('\u0000');
}

const JS_FROM_CLAUSE = /\b(import|export)\b([^;'"`]*?)\bfrom\s*(['"])([^'"\n]+)\3/g;

/**
 * Whether every statement in the file that names `spec` as its module imports or re-exports only types, which
 * TypeScript erases: `import type { AddressInfo } from 'node:net'`, `import { type Socket } from 'net'` (SF2). Fails
 * closed: no such statement found, an empty `{}`, or one value import among them, and the module counts as loaded.
 */
function onlyTypesFrom(content: string, spec: string, language: CodeLanguage): boolean {
  let found = false;
  for (const m of content.matchAll(JS_FROM_CLAUSE)) {
    if (m[4] !== spec) continue;
    // Only where the code itself has the statement: a comment that quotes one is not one.
    if (!isCodeAt(content, m.index, language)) continue;
    found = true;
    const clause = (m[2] ?? '').trim();
    const specs = /^\{[^}]*\}$/.test(clause) ? clause.slice(1, -1).split(',').map((s) => s.trim()).filter((s) => s !== '') : [];
    const typeOnly = /^type\b/.test(clause) || (specs.length > 0 && specs.every((s) => /^type\s/.test(s)));
    if (!typeOnly) return false;
  }
  return found;
}

function runsAsTheLearner(extract: ExtractLike, content: string, code: string, language: CodeLanguage): string | null {
  const refused = language === 'python' ? REFUSED_PYTHON_MODULES : REFUSED_NODE_MODULES;
  // repo-tour's `extract` reads the imports it reaches. It does not reach a Python import more than four blocks deep,
  // nor TypeScript's import-equals form, so the file's own text is read for both as well (T-61's code review, MF1, SF1).
  for (const imp of extract.imports) {
    if (imp.resolved !== null || imp.raw.startsWith('.')) continue;
    const name = language === 'python' ? (imp.raw.split('.')[0] ?? '') : (imp.raw.replace(/^node:/, '').split('/')[0] ?? '');
    const what = refused.get(name);
    if (what !== undefined && !(language !== 'python' && onlyTypesFrom(content, imp.raw, language))) return `imports ${quote(imp.raw)}, ${what}: ${REFUSED_TAIL}`;
  }
  if (language === 'python') {
    for (const raw of pythonImportsInText(code)) {
      const what = REFUSED_PYTHON_MODULES.get(raw.split('.')[0] ?? '');
      if (what !== undefined) return `imports ${quote(raw)}, ${what}: ${REFUSED_TAIL}`;
    }
  } else {
    for (const m of content.matchAll(JS_REQUIRE_OF)) {
      const what = REFUSED_NODE_MODULES.get((m[3] ?? '').split('/')[0] ?? '');
      // Only where the code itself has a require there: a comment or a string that quotes one is not one.
      if (what !== undefined && isCodeAt(content, m.index, language)) return `requires ${quote(m[2] ?? '')}, ${what}: ${REFUSED_TAIL}`;
    }
  }
  const bound = language === 'python' ? pythonBoundNames(code) : new Set<string>();
  // A from-import wrapped in parentheses across lines, as black and ruff write it, is read as one line (SF3).
  const flat = language === 'python'
    ? code.replace(/\bfrom(\s+[\w.]+\s+)import\s*\(([^)]*)\)/g, (_m, mod: string, names: string) => `from${mod}import ${names.replace(/\s+/g, ' ')}`)
    : code;
  for (const { re, name, what } of language === 'python' ? REFUSED_PY_CALLS : REFUSED_JS_CALLS) {
    if (bound.has(name)) continue;
    if (language === 'python' ? re.test(flat) : jsCalls(code, re)) return `calls ${name}, ${what}: ${REFUSED_TAIL}`;
  }
  return null;
}

/** Why `node`'s file may not stand, from repo-tour's reading of it and its own text, or `null`. */
export function refusalForFile(
  node: Pick<DerivedNode, 'path'>, content: string, extract: ExtractLike | undefined, allowedFiles: ReadonlySet<string>, plannedFiles: ReadonlySet<string>, language: CodeLanguage, rules: ImportRules = MODE_A_IMPORTS,
): DeriveRefusal | null {
  if (extract === undefined) return refuse(`repo-tour returned no reading of ${node.path}`);
  const code = codeOnly(content, language);
  const unsound = unsoundFileReason(extract, allowedFiles, language, plannedFiles, rules)
    ?? computedImportReason(code, language, rules)
    ?? (language === 'python' ? undeclaredPythonImport(code, node.path, allowedFiles, plannedFiles) : null)
    ?? runsAsTheLearner(extract, content, code, language);
  return unsound === null ? null : refuse(`the derived file ${node.path} ${unsound}`);
}

/**
 * The deeper half of judging a code reply: repo-tour's own parser over the real file. It runs
 * inside the door (`askOnce`'s `parse`), so a reply that fails here is never cached, and the next
 * press asks again instead of being handed the same refusal for free, forever.
 *
 * It reads every file the plan names, with a file not written yet as an empty placeholder, because
 * that is exactly what the finished tree will hold: an import resolves here as it will there, so
 * nothing later can refuse a reply this accepted. This is the only place a new file is judged.
 */
async function refusalForCode(state: DerivationState, node: DerivedNode, content: string, deps: DeriveDeps): Promise<DeriveRefusal | null> {
  const fileNodes = state.nodes.filter((n) => n.kind === 'file');
  const tree = fileNodes.map((n) => ({ path: n.path, content: n.path === node.path ? content : state.files[n.path] ?? '' }));
  const extracts = await extractAll(deps.dialCore, tree);
  if (typeof extracts === 'string') return refuse(extracts);
  const planned = new Set(fileNodes.map((n) => n.path));
  const allowed = new Set(node.dependsOn.filter((p) => planned.has(p)));
  return refusalForFile(node, content, extracts.get(node.path), allowed, planned, state.language);
}

/**
 * Write the code of the file nodes in `paths`, in plan order, into `state.files` (the caller's
 * working copy). Each code prompt holds exactly the node's chapter decision and the decisions and
 * files it declares it depends on.
 */
async function writeCode(state: DerivationState, paths: ReadonlySet<string>, deps: DeriveDeps, tally: AskTally): Promise<DeriveRefusal | null> {
  const byPath = new Map(state.nodes.map((n) => [n.path, n] as const));
  const todo = state.nodes.filter((n) => n.kind === 'file' && paths.has(n.path));
  for (const [i, node] of todo.entries()) {
    deps.onProgress?.(`writing ${node.path} (${i + 1} of ${todo.length})…`);
    const chapter = byPath.get(node.chapter);
    if (chapter === undefined) return refuse(`${node.path} belongs to a chapter the plan does not have`);
    const dependencies: DependencyForPrompt[] = [];
    for (const p of node.dependsOn) {
      if (p === node.chapter) continue;
      const d = byPath.get(p);
      if (d === undefined) return refuse(`${node.path} depends on ${p}, which is not in the plan`);
      const content = d.kind === 'file' ? state.files[d.path] : undefined;
      if (d.kind === 'file' && content === undefined) return refuse(`${node.path} depends on ${p}, whose code is not written yet`);
      dependencies.push({ ...decisionOf(d, state.answers), ...(content === undefined ? {} : { content }) });
    }
    const prompt = codePrompt({
      idea: state.idea, title: state.title, language: state.language,
      chapter: decisionOf(chapter, state.answers),
      node: { ...decisionOf(node, state.answers), isEntry: node.path === state.entry },
      dependencies,
    });
    const code = await askOnce(deps, `derive:code:${stepIdFor(node)}`, prompt, async (t) => {
      const reply = parseCodeReply(t, node.path);
      if (isDeriveRefusal(reply)) return reply;
      return (await refusalForCode(state, node, reply.content, deps)) ?? reply;
    }, tally);
    if (isDeriveRefusal(code)) return code;
    state.files[node.path] = code.content;
  }
  return null;
}

/**
 * Read every file with repo-tour's own parser (the plan's scaffold ranges come from that reading),
 * then write the tree. It judges nothing: every new file was judged where it came in (`writeCode`),
 * and a kept one at the state door. A refusal this late would land after those replies were cached.
 */
async function readAndWriteTree(state: DerivationState, deps: DeriveDeps): Promise<{ extracts: Map<string, ExtractLike>; root: string } | DeriveRefusal> {
  const files: DerivedFile[] = [];
  for (const n of state.nodes.filter((node) => node.kind === 'file')) {
    const content = state.files[n.path];
    if (content === undefined) return refuse(`${n.path} has no code`);
    files.push({ path: n.path, content });
  }
  const extracts = await extractAll(deps.dialCore, files);
  if (typeof extracts === 'string') return refuse(extracts);
  const tree = writeReferenceTree(deps.globalStorageRoot, deps.target, state.title, files);
  if (isDeriveRefusal(tree)) return tree;
  return { extracts, root: tree.root };
}

/**
 * Why the code a stored state holds may not stand, or `null`: the second half of the state door,
 * asked before anything is spent. A kept file is judged against what it declares, not against the
 * plan's file list, which a replan may have added to since the file was written and accepted.
 */
async function unsoundStoredCode(state: DerivationState, deps: DeriveDeps): Promise<string | null> {
  const fileNodes = state.nodes.filter((n) => n.kind === 'file');
  const extracts = await extractAll(deps.dialCore, fileNodes.map((n) => ({ path: n.path, content: state.files[n.path]! })));
  if (typeof extracts === 'string') return extracts;
  const planned = new Set(fileNodes.map((n) => n.path));
  for (const node of fileNodes) {
    const allowed = new Set(node.dependsOn.filter((p) => planned.has(p)));
    const refused = refusalForFile(node, state.files[node.path]!, extracts.get(node.path), allowed, allowed, state.language);
    if (refused !== null) return refused.refused;
  }
  return null;
}

function finish(state: DerivationState, checked: { extracts: Map<string, ExtractLike>; root: string }, tally: AskTally, deps: DeriveDeps): DeriveOutcome {
  const plan = assemblePlan({
    idea: state.idea, title: state.title, language: state.language, chapters: state.chapters,
    nodes: state.nodes, answers: state.answers, files: new Map(Object.entries(state.files)),
    extracts: checked.extracts, cost: costOf(tally, deps),
    generatedAt: (deps.now?.() ?? new Date()).toISOString(),
  });
  const files = state.nodes.filter((n) => n.kind === 'file').map((n) => ({ path: n.path, content: state.files[n.path]! }));
  return { ok: true, plan, referenceRoot: checked.root, files, state };
}

interface MergedReplan {
  nodes: DerivedNode[];
  chapters: DerivedChapter[];
  entry: string;
  /** the steps this replan created, with the edges the honesty rule owes them */
  fresh: DerivedNode[];
}

/**
 * Merge a parsed replan into the plan, or say why it cannot be. Pure, and run inside the door
 * (`askOnce`'s `parse`), so a replan that parses and cannot be merged is never cached.
 */
function mergeReplan(
  prev: DerivationState, reply: ReplanReply, decisionPath: string, externals: readonly string[], kept: ReadonlySet<string>, replaced: ReadonlySet<string>,
): MergedReplan | DeriveRefusal {
  const known = new Set(prev.chapters.map((c) => c.key));
  for (const c of reply.chapters) {
    if (known.has(c.key)) return refuse(`the replan lists a new chapter "${c.key}" that the plan already has`);
  }
  // The honesty rule — see the header. Owed edges first, then the model's own, without repeats.
  const owed = [decisionPath, ...externals];
  const fresh = reply.nodes.map((n) => ({ ...n, dependsOn: [...new Set([...owed, ...n.dependsOn])] }));
  const keptFolded = new Set(prev.nodes.filter((n) => kept.has(n.path)).map((n) => n.path.toLowerCase()));
  for (const n of fresh) {
    if (keptFolded.has(n.path.toLowerCase())) return refuse(`the replan returned a step at ${JSON.stringify(n.path)}, which is a step this plan keeps`);
  }
  const nodes = insertInOrder(prev.nodes.filter((n) => kept.has(n.path)), fresh);
  // The entry moves only if the step that held it was replaced: a replan that re-creates it at the
  // same path keeps it; one that drops the path must name the new one.
  let entry = prev.entry;
  if (replaced.has(prev.entry)) {
    const recreated = nodes.some((n) => n.path === prev.entry && n.kind === 'file');
    const named = reply.entry;
    if (named !== null) entry = named;
    else if (!recreated) return refuse('the replan replaced the file that starts the app without naming a new one');
  }
  const used = new Set(nodes.map((n) => n.chapter));
  const chapters = [...prev.chapters, ...reply.chapters].filter((c) => used.has(c.key));
  const problem = validatePlan(chapters, nodes, entry);
  if (problem !== null) return refuse(`the replanned steps do not make a plan: ${problem.refused}`);
  return { nodes, chapters, entry, fresh };
}

/**
 * The step both entry points share: record `answer` at `decisionPath`; if it changes what that
 * decision shapes, re-plan its downstream (minus the kept set) and, when `writeCodeNow`, rewrite
 * the code it reaches. Works on a COPY of `prev`, which is never modified.
 *
 * `derivePlan` passes `writeCodeNow: false` and writes every file once at the end, as the spec
 * orders it: nothing about a replan needs code, so writing it per answer only pays for files a
 * later answer throws away. A walk has no "end" to wait for, so `replanPlan` writes as it goes.
 */
async function replanCore(
  prev: DerivationState, decisionPath: string, answer: string, prefix: ReadonlySet<string>, deps: DeriveDeps, tally: AskTally, writeCodeNow: boolean,
): Promise<DerivationState | DeriveRefusal> {
  const node = prev.nodes.find((n) => n.path === decisionPath);
  if (node === undefined) return refuse(`there is no step at ${JSON.stringify(decisionPath)} in this plan`);
  if (!node.options.some((o) => o.id === answer)) return refuse(`${JSON.stringify(answer)} is not one of the options at ${JSON.stringify(decisionPath)}`);
  const id = stepIdFor(node);
  const before = effectiveOption(node, prev.answers).id;
  const state: DerivationState = {
    ...prev, chapters: [...prev.chapters], nodes: [...prev.nodes], files: { ...prev.files }, answers: { ...prev.answers, [id]: answer },
  };
  if (answer === before) return state; // recorded; nothing it shapes can change

  const { kept, replaced } = keptBy(prev.nodes, decisionPath, prefix);
  const rewrite = new Set<string>(node.kind === 'file' ? [node.path] : []);
  if (replaced.size > 0) {
    deps.onProgress?.(`re-planning the steps after ${decisionPath}…`);
    const externals = externalDependencies(prev.nodes, decisionPath, replaced);
    const inside = ancestorsOf(prev.nodes, [decisionPath]);
    inside.delete(decisionPath);
    const shownPaths = new Set([...inside, ...externals]);
    const prompt = replanPrompt({
      idea: prev.idea, title: prev.title, language: prev.language, entry: prev.entry, chapters: prev.chapters,
      decision: { ...shownStepOf(node, state.answers), recommended: node.recommended },
      shown: prev.nodes.filter((n) => shownPaths.has(n.path)).map((n) => shownStepOf(n, state.answers)),
      replacing: prev.nodes.filter((n) => replaced.has(n.path)).map((n) => shownStepOf(n, state.answers)),
    });
    const merged = await askOnce(deps, `derive:replan:${id}`, prompt, (t) => {
      const reply = parseReplanReply(t, prev.language);
      return isDeriveRefusal(reply) ? reply : mergeReplan(prev, reply, decisionPath, externals, kept, replaced);
    }, tally);
    if (isDeriveRefusal(merged)) return merged;
    state.nodes = merged.nodes;
    state.chapters = merged.chapters;
    state.entry = merged.entry;
    for (const p of replaced) delete state.files[p];
    for (const n of merged.fresh) if (n.kind === 'file') rewrite.add(n.path);
  }
  if (!writeCodeNow) return state;
  const wrote = await writeCode(state, rewrite, deps, tally);
  if (wrote !== null) return wrote;
  return state;
}

/** Why a derivation may not start, or `null`. Checked before anything can be spent. */
/**
 * T-61 (d), ruled 2026-11-17: the providers whose command line runs with no tools. repo-tour runs `claude` with `--tools ''`
 * in an empty folder, and `ollama` is a local HTTP call; `codex` runs in a read-only sandbox, which is still a shell that
 * can read any file the learner can, while it is shown a stranger's repository. Mode A's derivation and a re-plan run only
 * on these. (The tutor, the detour and the Start build under such a provider are T-160's.)
 */
export const PROVIDERS_WITHOUT_TOOLS: ReadonlySet<string> = new Set(['claude', 'ollama']);

/** Why `what` will not run on `provider`, or `null` when the provider runs with no tools. */
export function providerRefusal(provider: unknown, what: string): string | null {
  if (typeof provider === 'string' && PROVIDERS_WITHOUT_TOOLS.has(provider)) return null;
  return `the model provider is ${JSON.stringify(String(provider).slice(0, 40))}, whose command line can run tools on this machine (codex's read-only sandbox is a shell that can read your files), and ${what} runs only on a provider with none: claude or ollama. Nothing was asked`;
}

function startRefusal(deps: DeriveDeps): string | null {
  const tools = providerRefusal(deps.settings.provider, 'a derivation');
  if (tools !== null) return tools;
  // An empty model does not mean "the default" further down: `resolveTutorChoice` turns it into
  // the provider's STRONGEST model, so a caller that passed the raw setting would quietly buy
  // the expensive one. The caller resolves it, as `src/extension.ts`'s `resolveLlmSettings` does.
  const model = deps.settings.model as unknown;
  if (typeof model !== 'string' || model.trim().length === 0) return 'the derivation names no model, so nothing was asked';
  return null;
}

function ideaRefusal(idea: unknown): string | null {
  if (typeof idea !== 'string' || idea.trim().length === 0) return 'there is no idea to plan, so nothing was asked';
  if (idea.length > DERIVE_LIMITS.maxIdeaChars) {
    return `the idea is ${idea.length} characters, more than the ${DERIVE_LIMITS.maxIdeaChars} this engine plans from, so nothing was asked`;
  }
  return null;
}

export function thrownSentence(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 200) : 'unknown error';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Why a state handed in from OUTSIDE may not be replanned, or `null`. T-22 will keep each version
 * of a `DerivationState` on disk, so a state reaching `replanPlan` is model output re-entering from
 * a file. That makes it a second door exactly as the cache is (T-7), so it is judged by the FIRST
 * door's own functions rather than a shorter list of its own: every chapter and step goes back
 * through the parser, and must come out exactly as it went in, because a stored state can only
 * hold what the parser produced. Then the whole-plan rules, then the code.
 *
 * Total on purpose: anything the parser cannot read is a sentence here, never a throw further on.
 */
export function unsoundStateReason(state: DerivationState): string | null {
  const s = state as unknown;
  if (!isPlainRecord(s)) return 'it is not a plan state';
  const language = s['language'];
  if (language !== 'javascript' && language !== 'python') return 'it names a language this engine does not write';
  const idea = ideaRefusal(s['idea']);
  if (idea !== null) return idea;
  const title = s['title'];
  if (typeof title !== 'string' || title.trim().length === 0 || title.length > DERIVE_LIMITS.maxTitleChars) return 'its title is not a title this engine could have written';
  const { chapters, nodes, files, answers, entry } = s;
  if (!Array.isArray(chapters) || !Array.isArray(nodes) || !isPlainRecord(files) || !isPlainRecord(answers) || typeof entry !== 'string') {
    return 'it is missing one of its chapters, steps, files, answers or entry';
  }
  if (chapters.length > DERIVE_LIMITS.maxChapters) return `it has ${chapters.length} chapters, more than ${DERIVE_LIMITS.maxChapters}`;
  if (nodes.length > DERIVE_LIMITS.maxSteps) return `it has ${nodes.length} steps, more than ${DERIVE_LIMITS.maxSteps}`;

  const parsedChapters: DerivedChapter[] = [];
  for (const [i, raw] of chapters.entries()) {
    const parsed = parseChapter(raw, i);
    if (isDeriveRefusal(parsed)) return parsed.refused;
    if (JSON.stringify(parsed) !== JSON.stringify(raw)) return `its chapter ${i + 1} is not what the parser would have kept`;
    parsedChapters.push(parsed);
  }
  const parsedNodes: DerivedNode[] = [];
  for (const [i, raw] of nodes.entries()) {
    const parsed = parseNode(raw, i, language);
    if (isDeriveRefusal(parsed)) return parsed.refused;
    parsedNodes.push(parsed);
  }
  // The chapter edge is one the engine owes every file step, so a stored step must already carry it.
  const edged = withChapterEdges(parsedNodes);
  for (const [i, n] of edged.entries()) {
    if (JSON.stringify(n) !== JSON.stringify(nodes[i])) return `its step ${i + 1} is not what the parser would have kept`;
  }
  const problem = validatePlan(parsedChapters, edged, entry);
  if (problem !== null) return problem.refused;

  const filePaths = new Set(edged.filter((n) => n.kind === 'file').map((n) => n.path));
  for (const [p, content] of Object.entries(files)) {
    if (!filePaths.has(p)) return `it holds code for ${JSON.stringify(p.slice(0, 60))}, which is not one of its file steps`;
    const unsound = unsoundCodeText(content, p);
    if (unsound !== null) return unsound;
  }
  for (const p of filePaths) {
    if (typeof files[p] !== 'string') return `it holds no code for ${JSON.stringify(p.slice(0, 60))}, one of its file steps`;
  }
  for (const value of Object.values(answers)) {
    if (typeof value !== 'string') return 'one of its answers is not text';
  }
  return null;
}

/**
 * The walk's door: the learner answered `stepId` with `answer`; `prefixStepIds` are the steps they
 * have walked, kept verbatim whatever the answer reaches. Returns the NEW plan and its new tree;
 * `prev` is untouched.
 */
export async function replanPlan(
  prev: DerivationState, stepId: string, answer: string, prefixStepIds: readonly string[], deps: DeriveDeps,
): Promise<DeriveOutcome> {
  const tally = newTally();
  const fail = (reason: string): DeriveOutcome => ({ ok: false, reason, cost: costOf(tally, deps) });
  try {
    const refused = startRefusal(deps);
    if (refused !== null) return fail(refused);
    const unsound = unsoundStateReason(prev) ?? await unsoundStoredCode(prev, deps);
    if (unsound !== null) return fail(`the plan handed in cannot be replanned: ${unsound}`);
    const byId = new Map(prev.nodes.map((n) => [stepIdFor(n), n] as const));
    const node = byId.get(stepId);
    if (node === undefined) return fail(`there is no step ${JSON.stringify(stepId)} in this plan`);
    const prefix = new Set<string>();
    for (const pid of prefixStepIds) {
      const p = byId.get(pid);
      if (p !== undefined) prefix.add(p.path);
    }
    const next = await replanCore(prev, node.path, answer, prefix, deps, tally, true);
    if (isDeriveRefusal(next)) return fail(next.refused);
    const checked = await readAndWriteTree(next, deps);
    if (isDeriveRefusal(checked)) return fail(checked.refused);
    return finish(next, checked, tally, deps);
  } catch (err) {
    return fail(`the replan stopped unexpectedly: ${thrownSentence(err)}`);
  }
}

/**
 * Derive a plan, and its reference tree, from an idea and the learner's answers. The answers are
 * applied in plan order with the steps before each as its prefix — `replanPlan`'s own step, so one
 * call here equals a walk of calls there (see the header).
 */
export async function derivePlan(request: DeriveRequest, deps: DeriveDeps): Promise<DeriveOutcome> {
  const tally = newTally();
  const fail = (reason: string): DeriveOutcome => ({ ok: false, reason, cost: costOf(tally, deps) });
  try {
    const refused = startRefusal(deps) ?? ideaRefusal(request.idea);
    if (refused !== null) return fail(refused);

    deps.onProgress?.('laying out the decisions…');
    const outline = await askOnce(deps, 'derive:outline', outlinePrompt(request.idea), parseOutlineReply, tally);
    if (isDeriveRefusal(outline)) return fail(outline.refused);

    let state: DerivationState = {
      idea: request.idea, title: outline.title, language: outline.language, entry: outline.entry,
      chapters: outline.chapters, nodes: outline.nodes, files: {}, answers: {},
    };

    const answers = request.answers ?? {};
    const applied = new Set<string>();
    for (let i = 0; i < state.nodes.length; i += 1) {
      const node = state.nodes[i]!;
      const id = stepIdFor(node);
      const answer = answers[id];
      if (answer === undefined) continue;
      applied.add(id);
      const prefix = new Set(state.nodes.slice(0, i).map((n) => n.path));
      const next = await replanCore(state, node.path, answer, prefix, deps, tally, false);
      if (isDeriveRefusal(next)) return fail(next.refused);
      state = next;
    }
    const stray = Object.keys(answers).filter((id) => !applied.has(id));
    if (stray.length > 0) {
      return fail(`${stray.length === 1 ? 'an answer matches' : `${stray.length} answers match`} no step in this plan (${JSON.stringify(stray[0]!.slice(0, 40))}), so nothing was written`);
    }

    // The code comes last and once, for the decisions that stand (the spec's order).
    const wrote = await writeCode(state, new Set(state.nodes.map((n) => n.path)), deps, tally);
    if (wrote !== null) return fail(wrote.refused);

    const checked = await readAndWriteTree(state, deps);
    if (isDeriveRefusal(checked)) return fail(checked.refused);
    return finish(state, checked, tally, deps);
  } catch (err) {
    return fail(`the derivation stopped unexpectedly: ${thrownSentence(err)}`);
  }
}
