/**
 * scripts/check-src-tests-guard.test.mjs
 *
 * Pruebas unitarias y de CLI para `scripts/check-src-tests-guard.mjs` (SEC-08).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  evaluateChangedFiles,
  runSrcTestsGuard,
  validateBaseRef,
} from './check-src-tests-guard.mjs';

const scriptPath = path.resolve(process.cwd(), 'scripts/check-src-tests-guard.mjs');

test('validateBaseRef acepta referencias git válidas y rechaza opciones o metacaracteres', () => {
  assert.equal(validateBaseRef('origin/main'), 'origin/main');
  assert.equal(validateBaseRef('HEAD~1'), 'HEAD~1');
  assert.equal(validateBaseRef('security-audit'), 'security-audit');
  assert.equal(validateBaseRef('refs/heads/release/v1.0'), 'refs/heads/release/v1.0');

  assert.throws(() => validateBaseRef(''), /Invalid git baseRef/);
  assert.throws(() => validateBaseRef('   '), /Invalid git baseRef/);
  assert.throws(() => validateBaseRef('--output=/tmp/pwn'), /Invalid git baseRef/);
  assert.throws(() => validateBaseRef('-n'), /Invalid git baseRef/);
  assert.throws(() => validateBaseRef('origin/main; rm -rf /'), /Invalid git baseRef/);
  assert.throws(() => validateBaseRef('origin/main\n--help'), /Invalid git baseRef/);
});

test('runSrcTestsGuard falla si hay cambios en src/ sin tests y pasa si hay tests o skip flag', () => {
  const failResult = runSrcTestsGuard({
    baseRef: 'origin/main',
    execGit: (args) => {
      if (args[0] === 'log') return 'feat: update budget';
      return 'src/domain/budget/calc.ts\n';
    },
  });
  assert.equal(failResult.status, 'failed');
  assert.deepEqual(failResult.srcNonTestChanges, ['src/domain/budget/calc.ts']);

  const passResult = runSrcTestsGuard({
    baseRef: 'origin/main',
    execGit: (args) => {
      if (args[0] === 'log') return 'feat: update budget';
      return 'src/domain/budget/calc.ts\nsrc/domain/budget/__tests__/calc.test.ts\n';
    },
  });
  assert.equal(passResult.status, 'passed');

  const skipResult = runSrcTestsGuard({
    baseRef: 'origin/main',
    execGit: (args) => {
      if (args[0] === 'log') return 'chore: docs [skip-test-guard]';
      throw new Error('git diff should not run when skipped');
    },
  });
  assert.equal(skipResult.status, 'skipped');
});

test('evaluateChangedFiles reconoce tests de scripts y archivos bajo __tests__', () => {
  const { srcNonTestChanges, testChanges } = evaluateChangedFiles([
    'src/app/index.tsx',
    'scripts/workflow-guards.test.mjs',
  ]);
  assert.deepEqual(srcNonTestChanges, ['src/app/index.tsx']);
  assert.deepEqual(testChanges, ['scripts/workflow-guards.test.mjs']);
});

test('check-src-tests-guard.mjs falla en cerrado (exit 1) cuando git diff falla', () => {
  assert.throws(
    () => {
      execFileSync(process.execPath, [scriptPath, 'nonexistent-ref-xyz-12345'], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
    },
    (error) => error.status === 1
  );
});

test('check-src-tests-guard.mjs usa execFileSync y no execSync', () => {
  const source = fs.readFileSync(scriptPath, 'utf8');
  assert.ok(source.includes('execFileSync'));
  assert.doesNotMatch(source, /\bexecSync\b/);
});
