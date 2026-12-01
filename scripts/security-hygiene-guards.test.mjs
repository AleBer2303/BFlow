/**
 * scripts/security-hygiene-guards.test.mjs
 *
 * Guardias de scripts e higiene de repositorio (SEC-11 y SEC-12):
 * 1. `package.json` fija `@bacons/apple-targets` a versión exacta (sin `^`/`~`) y
 *    `scripts/patch-extension-storage.mjs` valida esa versión y la regex `^[A-Za-z0-9._-]+$` en Swift.
 * 2. `targets/widgets/WidgetSharedStorage.swift` valida `^[A-Za-z0-9._-]+$` para `key`.
 * 3. `firebase.json` no expone correo personal en `supportEmail`.
 * 4. Si existe `.vscode/mcp.json`, no contiene claves hardcodeadas y cualquier `X-Goog-Api-Key` usa `${input:...}` con `"password": true`.
 * 5. `.gitignore` excluye keystores, certificados, artefactos móviles y credenciales admin.
 * 6. `scripts/setup-claude.sh` pasa rutas Windows por variables de entorno sin interpolar en PowerShell.
 * 7. `scripts/verify-skills-lock.mjs` valida integridad de `skills-lock.json` y detecta alteraciones.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EXPECTED_APPLE_TARGETS_VERSION,
  isValidWidgetStorageKey,
  patchedSwiftSource,
  validateAppleTargetsVersion,
} from './patch-extension-storage.mjs';
import { verifySkillsLock } from './verify-skills-lock.mjs';

const rootDir = process.cwd();

test('package.json fija @bacons/apple-targets y patch-extension-storage valida versión y clave Swift', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(rootDir, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies['@bacons/apple-targets'], EXPECTED_APPLE_TARGETS_VERSION);
  assert.match(EXPECTED_APPLE_TARGETS_VERSION, /^\d+\.\d+\.\d+$/);

  assert.equal(validateAppleTargetsVersion({ version: EXPECTED_APPLE_TARGETS_VERSION }), true);
  assert.throws(() => validateAppleTargetsVersion({ version: '9.9.9' }), /Expected @bacons\/apple-targets/);

  assert.equal(isValidWidgetStorageKey('bflow_widget_snapshot_v2'), true);
  assert.equal(isValidWidgetStorageKey('bflow.auth-1'), true);
  assert.equal(isValidWidgetStorageKey('../evil'), false);
  assert.equal(isValidWidgetStorageKey('..'), false);
  assert.equal(isValidWidgetStorageKey('a/b'), false);
  assert.equal(isValidWidgetStorageKey(''), false);

  assert.ok(patchedSwiftSource.includes('^[A-Za-z0-9._-]+$'));
  assert.ok(patchedSwiftSource.includes('isValidStorageKey'));

  const swiftShared = fs.readFileSync(
    path.resolve(rootDir, 'targets/widgets/WidgetSharedStorage.swift'),
    'utf8'
  );
  assert.ok(swiftShared.includes('^[A-Za-z0-9._-]+$'));
  assert.ok(swiftShared.includes('isValidStorageKey'));
});

test('firebase.json, .vscode/mcp.json y .gitignore cumplen higiene SEC-12', () => {
  const firebaseJson = JSON.parse(fs.readFileSync(path.resolve(rootDir, 'firebase.json'), 'utf8'));
  const supportEmail = firebaseJson?.auth?.providers?.googleSignIn?.supportEmail ?? '';
  assert.ok(supportEmail.length > 0);
  assert.equal(supportEmail.includes('gmail.com'), false);

  const mcpPath = path.resolve(rootDir, '.vscode/mcp.json');
  if (fs.existsSync(mcpPath)) {
    const rawMcp = fs.readFileSync(mcpPath, 'utf8');
    assert.equal(rawMcp.includes('YOUR-API-KEY'), false);
    const mcpJson = JSON.parse(rawMcp);
    const stitchKey = mcpJson?.servers?.stitch?.headers?.['X-Goog-Api-Key'];
    if (stitchKey !== undefined) {
      assert.match(stitchKey, /^\$\{input:[a-z0-9-]+\}$/);
      assert.equal(mcpJson.inputs?.[0]?.password, true);
    }
  }

  const gitignore = fs.readFileSync(path.resolve(rootDir, '.gitignore'), 'utf8');
  for (const pattern of [
    '*.keystore',
    '*.jks',
    '*.p12',
    '*.pfx',
    '*.pem',
    '*.key',
    '*.mobileprovision',
    '*.apk',
    '*.aab',
    '*firebase-adminsdk*.json',
    'service-account*.json',
    'e2e-artifacts/',
  ]) {
    assert.ok(gitignore.includes(pattern), `.gitignore debe incluir ${pattern}`);
  }
});

test('scripts/setup-claude.sh evita interpolación de rutas dentro de comandos PowerShell', () => {
  const script = fs.readFileSync(path.resolve(rootDir, 'scripts/setup-claude.sh'), 'utf8');
  assert.ok(script.includes('BFLOW_WIN_PATH="$win_path"'));
  assert.ok(script.includes('BFLOW_WIN_TARGET="$win_target"'));
  assert.ok(script.includes('$env:BFLOW_WIN_PATH'));
  assert.equal(script.includes("'$win_path'"), false);
  assert.equal(script.includes("'$win_target'"), false);
});

test('verify-skills-lock.mjs pasa en el repo y detecta alteraciones', () => {
  const verified = verifySkillsLock(rootDir);
  assert.ok(verified.length >= 4);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bflow-skills-lock-'));
  try {
    const skillDir = path.join(tmpDir, '.agents', 'skills', 'demo-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# Demo\n', 'utf8');
    fs.writeFileSync(
      path.join(tmpDir, 'skills-lock.json'),
      JSON.stringify({
        version: 1,
        skills: {
          'demo-skill': {
            computedHash: '0'.repeat(64),
          },
        },
      }),
      'utf8'
    );
    assert.throws(() => verifySkillsLock(tmpDir), /Integrity mismatch/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
