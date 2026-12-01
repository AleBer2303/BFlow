/**
 * scripts/web-deploy-guards.test.mjs
 *
 * Guardias de despliegue Web y Firebase Hosting (SEC-07):
 * 1. `scripts/check-build-env.mjs` rechaza `EXPO_PUBLIC_BFLOW_DEMO=1|true`, variables
 *    faltantes y placeholders (`your_api_key`, `your-project-id`).
 * 2. `firebase.json` declara cabeceras HTTP de seguridad, Cache-Control, `ignore` sin
 *    excluir `dist/assets/node_modules/**` ni exponer `*.map`, y rewrites que no
 *    responden `200 OK` con `/index.html` para rutas faltantes de `/assets/**` o `/_expo/**`.
 * 3. `package.json` ejecuta `check-build-env.mjs` en `web:deploy` con `firebase-tools` fijado.
 *
 *   node --test scripts/web-deploy-guards.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { minimatch } from 'minimatch';
import {
  REQUIRED_BUILD_ENV,
  findMissingBuildEnv,
  findPlaceholderBuildEnv,
  isDemoFlagEnabled,
  loadBuildEnv,
  parseDotEnvContent,
  validateBuildEnv,
} from './check-build-env.mjs';

const rootDir = process.cwd();
const checkBuildEnvPath = path.resolve(rootDir, 'scripts/check-build-env.mjs');

const VALID_FIREBASE_ENV = {
  EXPO_PUBLIC_FIREBASE_API_KEY: 'AIzaSyRealPublicBrowserKey123456',
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'bflow-deaeb',
  EXPO_PUBLIC_FIREBASE_APP_ID: '1:1234567890:web:abcdef123456',
};

function withTempDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bflow-env-guard-'));
  try {
    return run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runCheckBuildEnvSubprocess(envOverrides, cwd) {
  const execInDir = (targetDir) =>
    spawnSync(process.execPath, [checkBuildEnvPath], {
      cwd: targetDir,
      env: {
        PATH: process.env.PATH ?? '',
        ...envOverrides,
      },
      encoding: 'utf8',
    });
  return cwd ? execInDir(cwd) : withTempDir(execInDir);
}

test('check-build-env rechaza EXPO_PUBLIC_BFLOW_DEMO=1 o true (unidad y subproceso)', () => {
  for (const demoValue of ['1', 'true', ' TRUE ', ' 1 ']) {
    assert.equal(isDemoFlagEnabled({ EXPO_PUBLIC_BFLOW_DEMO: demoValue }), true);
    const result = validateBuildEnv({
      ...VALID_FIREBASE_ENV,
      EXPO_PUBLIC_BFLOW_DEMO: demoValue,
    });
    assert.equal(result.ok, false);
    assert.equal(result.demoModeEnabled, true);
  }

  const proc = runCheckBuildEnvSubprocess({
    ...VALID_FIREBASE_ENV,
    EXPO_PUBLIC_BFLOW_DEMO: '1',
  });
  assert.equal(proc.status, 1);
  assert.match(proc.stderr, /EXPO_PUBLIC_BFLOW_DEMO/);
});

test('check-build-env rechaza placeholders your_api_key y your-project-id', () => {
  const placeholderCases = [
    { EXPO_PUBLIC_FIREBASE_API_KEY: 'your_api_key' },
    { EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'your-project-id' },
    { EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: 'https://your-project-id.firebaseapp.com' },
  ];

  for (const extra of placeholderCases) {
    const env = { ...VALID_FIREBASE_ENV, ...extra };
    const placeholders = findPlaceholderBuildEnv(env);
    assert.ok(placeholders.length > 0, `Debe detectar placeholder en ${JSON.stringify(extra)}`);
    const result = validateBuildEnv(env);
    assert.equal(result.ok, false);
  }

  const proc = runCheckBuildEnvSubprocess({
    ...VALID_FIREBASE_ENV,
    EXPO_PUBLIC_FIREBASE_API_KEY: 'your_api_key',
  });
  assert.equal(proc.status, 1);
  assert.match(proc.stderr, /plantilla/);
});

test('check-build-env rechaza variables obligatorias faltantes y pasa con entorno válido', () => {
  assert.deepEqual(findMissingBuildEnv({}), REQUIRED_BUILD_ENV);
  const missingProc = runCheckBuildEnvSubprocess({});
  assert.equal(missingProc.status, 1);

  const okResult = validateBuildEnv({
    ...VALID_FIREBASE_ENV,
    EXPO_PUBLIC_BFLOW_DEMO: '0',
  });
  assert.equal(okResult.ok, true);

  const okProc = runCheckBuildEnvSubprocess(VALID_FIREBASE_ENV);
  assert.equal(okProc.status, 0);
  assert.match(okProc.stdout, /Configuración de Firebase presente/);
});

test('check-build-env carga .env y .env.local con precedencia process.env > .env.local > .env', () => {
  assert.deepEqual(
    parseDotEnvContent(
      '# comentario\nEXPO_PUBLIC_FIREBASE_API_KEY="AIzaSyQuoted"\nexport EXPO_PUBLIC_FIREBASE_PROJECT_ID=bflow-deaeb\n'
    ),
    {
      EXPO_PUBLIC_FIREBASE_API_KEY: 'AIzaSyQuoted',
      EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'bflow-deaeb',
    }
  );

  withTempDir((dir) => {
    fs.writeFileSync(
      path.join(dir, '.env'),
      [
        'EXPO_PUBLIC_FIREBASE_API_KEY=AIzaSyFromDotEnv',
        'EXPO_PUBLIC_FIREBASE_PROJECT_ID=bflow-deaeb',
        'EXPO_PUBLIC_FIREBASE_APP_ID=1:123:web:abc',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(dir, '.env.local'),
      'EXPO_PUBLIC_FIREBASE_PROJECT_ID=bflow-local-override\n',
      'utf8'
    );

    const merged = loadBuildEnv({
      cwd: dir,
      env: { EXPO_PUBLIC_FIREBASE_APP_ID: '1:999:web:proc' },
    });
    assert.equal(merged.EXPO_PUBLIC_FIREBASE_API_KEY, 'AIzaSyFromDotEnv');
    assert.equal(merged.EXPO_PUBLIC_FIREBASE_PROJECT_ID, 'bflow-local-override');
    assert.equal(merged.EXPO_PUBLIC_FIREBASE_APP_ID, '1:999:web:proc');

    const okProc = runCheckBuildEnvSubprocess({}, dir);
    assert.equal(okProc.status, 0);

    // También detecta EXPO_PUBLIC_BFLOW_DEMO=1 definido en .env
    fs.appendFileSync(path.join(dir, '.env'), '\nEXPO_PUBLIC_BFLOW_DEMO=1\n', 'utf8');
    const demoProc = runCheckBuildEnvSubprocess({}, dir);
    assert.equal(demoProc.status, 1);
    assert.match(demoProc.stderr, /EXPO_PUBLIC_BFLOW_DEMO/);
  });
});

test('firebase.json declara cabeceras de seguridad, Cache-Control, ignore y rewrites seguros', () => {
  const firebaseConfig = JSON.parse(fs.readFileSync(path.resolve(rootDir, 'firebase.json'), 'utf8'));
  const hosting = firebaseConfig.hosting;
  assert.ok(hosting, 'firebase.json debe declarar hosting');

  // ignore: conserva dist/assets/node_modules/** y excluye node_modules/** raíz y **/*.map
  assert.ok(hosting.ignore.includes('node_modules/**'));
  assert.ok(hosting.ignore.includes('**/*.map'));
  assert.equal(hosting.ignore.includes('**/node_modules/**'), false);

  // headers globales
  const globalHeadersEntry = hosting.headers.find((entry) => entry.source === '**');
  assert.ok(globalHeadersEntry, 'Debe existir regla de headers para "**"');
  const headerMap = Object.fromEntries(
    globalHeadersEntry.headers.map((item) => [item.key, item.value])
  );
  assert.equal(headerMap['X-Frame-Options'], 'DENY');
  assert.equal(headerMap['X-Content-Type-Options'], 'nosniff');
  assert.equal(headerMap['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.equal(headerMap['Permissions-Policy'], 'camera=(), microphone=(), geolocation=()');

  const csp = headerMap['Content-Security-Policy'] ?? '';
  for (const directive of [
    "default-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    'script-src',
    'connect-src',
    'frame-src',
  ]) {
    assert.ok(csp.includes(directive), `CSP debe incluir ${directive}`);
  }

  // Cache-Control
  const indexCache = hosting.headers.find((entry) => entry.source === '/index.html');
  assert.equal(indexCache?.headers?.[0]?.key, 'Cache-Control');
  assert.equal(indexCache?.headers?.[0]?.value, 'no-cache');

  const staticCache = hosting.headers.find((entry) => entry.source === '/_expo/static/**');
  assert.equal(staticCache?.headers?.[0]?.key, 'Cache-Control');
  assert.equal(staticCache?.headers?.[0]?.value, 'public, max-age=31536000, immutable');

  // rewrites: rutas SPA caen a /index.html; /assets/** y /_expo/** faltantes no
  assert.equal(hosting.rewrites.length, 1);
  const rewrite = hosting.rewrites[0];
  assert.equal(rewrite.destination, '/index.html');
  assert.notEqual(rewrite.source, '**');

  for (const spaRoute of ['/', '/budget', '/budget/oct']) {
    assert.equal(minimatch(spaRoute, rewrite.source), true, `${spaRoute} debe hacer match con rewrite`);
  }
  for (const assetRoute of [
    '/assets/missing.png',
    '/assets/node_modules/icon.png',
    '/_expo/static/js/app.js',
    '/_expo/missing.js',
  ]) {
    assert.equal(
      minimatch(assetRoute, rewrite.source),
      false,
      `${assetRoute} no debe hacer rewrite a /index.html`
    );
  }
});

test('package.json web:deploy valida el entorno antes de exportar y fija versión exacta de firebase-tools', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(rootDir, 'package.json'), 'utf8'));
  const webDeploy = pkg.scripts?.['web:deploy'] ?? '';

  const checkIdx = webDeploy.indexOf('node scripts/check-build-env.mjs');
  const exportIdx = webDeploy.indexOf('npm run web:export');
  assert.ok(checkIdx >= 0, 'web:deploy debe ejecutar node scripts/check-build-env.mjs');
  assert.ok(exportIdx > checkIdx, 'check-build-env.mjs debe ejecutarse antes de web:export');
  assert.match(webDeploy, /firebase-tools@\d+\.\d+\.\d+/);

  // Verificación rápida de sintaxis de scripts/check-build-env.mjs
  execFileSync(process.execPath, ['--check', checkBuildEnvPath]);
});
