/**
 * scripts/check-build-env.mjs
 *
 * Corta un build de publicación que no trae la configuración de Firebase (ADR 0027).
 * El código ya no lleva un proyecto por defecto: sin estas variables el binario arrancaría sin
 * poder iniciar sesión, y es mejor que falle el workflow.
 *
 *   node scripts/check-build-env.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const REQUIRED_BUILD_ENV = [
  'EXPO_PUBLIC_FIREBASE_API_KEY',
  'EXPO_PUBLIC_FIREBASE_PROJECT_ID',
  'EXPO_PUBLIC_FIREBASE_APP_ID',
];

export const OPTIONAL_BUILD_ENV = [
  'EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN',
  'EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET',
  'EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID',
];

export const PLACEHOLDER_FRAGMENTS = ['your_api_key', 'your-project-id'];

const DOTENV_FILES = ['.env', '.env.local'];

/** Parsea líneas `KEY=VALUE` de un archivo `.env` (ignora comentarios y líneas vacías). */
export function parseDotEnvContent(content) {
  const parsed = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const withoutExport = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }
    let value = withoutExport.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

/**
 * Carga variables desde `.env` y `.env.local` igual que Expo CLI, con precedencia:
 * `env` (proceso) > `.env.local` > `.env`.
 */
export function loadBuildEnv({ env = process.env, cwd = process.cwd() } = {}) {
  const fromFiles = {};
  for (const fileName of DOTENV_FILES) {
    const filePath = path.join(cwd, fileName);
    if (fs.existsSync(filePath)) {
      Object.assign(fromFiles, parseDotEnvContent(fs.readFileSync(filePath, 'utf8')));
    }
  }
  return { ...fromFiles, ...env };
}

export function isDemoFlagEnabled(env = process.env) {
  const raw = (env.EXPO_PUBLIC_BFLOW_DEMO ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

export function findMissingBuildEnv(env = process.env) {
  return REQUIRED_BUILD_ENV.filter((name) => !env[name] || env[name].trim().length === 0);
}

export function findPlaceholderBuildEnv(env = process.env) {
  return Object.keys(env).filter((name) => {
    if (!name.startsWith('EXPO_PUBLIC_FIREBASE_')) {
      return false;
    }
    const normalized = (env[name] ?? '').trim().toLowerCase();
    if (!normalized) {
      return false;
    }
    return PLACEHOLDER_FRAGMENTS.some((fragment) => normalized.includes(fragment));
  });
}

export function validateBuildEnv(env = process.env) {
  const demoModeEnabled = isDemoFlagEnabled(env);
  const missing = findMissingBuildEnv(env);
  const placeholders = findPlaceholderBuildEnv(env);
  const errors = [];

  if (demoModeEnabled) {
    errors.push(
      'EXPO_PUBLIC_BFLOW_DEMO está activado; un build de publicación o despliegue nunca puede ejecutarse en modo vitrina.'
    );
  }
  if (missing.length > 0) {
    errors.push(
      `Faltan variables de Firebase para compilar: ${missing.join(', ')}.\n` +
        'Defínelas en GitHub → Settings → Secrets and variables → Actions → Variables (o en tu entorno local).'
    );
  }
  if (placeholders.length > 0) {
    errors.push(
      `Variables de Firebase con valores de plantilla sin reemplazar: ${placeholders.join(', ')}.`
    );
  }

  return {
    ok: errors.length === 0,
    demoModeEnabled,
    missing,
    placeholders,
    errors,
  };
}

function main() {
  const result = validateBuildEnv(loadBuildEnv());
  if (!result.ok) {
    for (const error of result.errors) {
      console.error(error);
    }
    process.exit(1);
  }
  console.log('Configuración de Firebase presente para el build.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
