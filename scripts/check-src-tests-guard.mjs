#!/usr/bin/env node
/**
 * scripts/check-src-tests-guard.mjs
 *
 * Heuristic CI guard: Fails if files under `src/` were modified in a PR/range
 * without any corresponding test file (`__tests__` or `*.test.*`) being added or updated.
 * Bypassable only when commit message or PR explicitly includes `[skip-test-guard]`.
 */

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SAFE_GIT_REF = /^[A-Za-z0-9._/~^-]+$/;

/**
 * Valida la referencia git base para evitar inyección de shell o de opciones (`-...`)
 * al invocar `git diff --name-only <baseRef>...HEAD --`.
 */
export function validateBaseRef(rawRef) {
  const ref = String(rawRef ?? '').trim();
  if (!ref || ref.startsWith('-') || !SAFE_GIT_REF.test(ref)) {
    throw new Error(`Invalid git baseRef: "${rawRef}"`);
  }
  return ref;
}

export function evaluateChangedFiles(changedFiles) {
  const srcNonTestChanges = changedFiles.filter(
    (file) => file.startsWith('src/') && !file.includes('__tests__/') && !/\.test\.[jt]sx?$/.test(file)
  );

  const testChanges = changedFiles.filter(
    (file) => file.includes('__tests__/') || /\.test\.m?[jt]sx?$/.test(file)
  );

  return { srcNonTestChanges, testChanges };
}

function defaultExecGit(args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

export function runSrcTestsGuard({ baseRef = 'HEAD~1', execGit = defaultExecGit } = {}) {
  const validatedRef = validateBaseRef(baseRef);
  const commitMsg = execGit(['log', '-1', '--pretty=%B']);
  if (commitMsg.includes('[skip-test-guard]')) {
    return { status: 'skipped', reason: 'skip-test-guard', srcNonTestChanges: [], testChanges: [] };
  }

  const diffOutput = execGit(['diff', '--name-only', `${validatedRef}...HEAD`, '--']);
  const changedFiles = diffOutput
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const { srcNonTestChanges, testChanges } = evaluateChangedFiles(changedFiles);
  if (srcNonTestChanges.length > 0 && testChanges.length === 0) {
    return { status: 'failed', srcNonTestChanges, testChanges };
  }

  return { status: 'passed', srcNonTestChanges, testChanges };
}

function main() {
  const baseRef = process.argv[2] || 'HEAD~1';
  try {
    const result = runSrcTestsGuard({ baseRef });
    if (result.status === 'skipped') {
      console.log('ℹ️ [skip-test-guard] detected in commit message. Skipping heuristic check.');
      process.exit(0);
    }
    if (result.status === 'failed') {
      console.error('❌ CI Heuristic Guard Failed: Files in `src/` were modified without updating or adding tests:');
      result.srcNonTestChanges.forEach((f) => console.error(`   - ${f}`));
      process.exit(1);
    }
    console.log('✅ CI Heuristic Guard Passed.');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`❌ CI Heuristic Guard Failed: Could not compute git range diff (${message}).`);
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
