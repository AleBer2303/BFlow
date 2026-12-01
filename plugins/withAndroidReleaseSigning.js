/**
 * plugins/withAndroidReleaseSigning.js
 *
 * Config plugin de Expo (flujo CNG): configura `signingConfigs.release` en
 * `android/app/build.gradle` leyendo las variables de entorno de firma
 * (`ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`,
 * `ANDROID_KEY_PASSWORD`) y asigna `signingConfig signingConfigs.release` a
 * `buildTypes.release` por defecto (SEC-01, ADR 0042).
 *
 * En el flujo E2E sobre emulador (`e2e.yml`), `BFLOW_ALLOW_DEBUG_RELEASE_SIGNING=true`
 * mantiene explícitamente `signingConfigs.debug` en `buildTypes.release` sin publicar
 * artefactos. En builds de release normales, la ausencia de keystore o credenciales
 * falla en cerrado durante la evaluación del grafo de tareas de Gradle.
 */

const { withAppBuildGradle } = require('expo/config-plugins');

const SIGNING_CONFIG_START = '// >>> BFlow release signing config (plugins/withAndroidReleaseSigning.js)';
const SIGNING_CONFIG_END = '// <<< BFlow release signing config';
const RELEASE_GUARD_START = '// >>> BFlow release signing guard (plugins/withAndroidReleaseSigning.js)';
const RELEASE_GUARD_END = '// <<< BFlow release signing guard';
const DEBUG_RELEASE_SIGNING_ENV = 'BFLOW_ALLOW_DEBUG_RELEASE_SIGNING';

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function removeDelimitedBlock(source, startMarker, endMarker) {
  const pattern = new RegExp(
    `\\n*[ \\t]*${escapeRegExp(startMarker)}[\\s\\S]*?${escapeRegExp(endMarker)}[ \\t]*\\n?`,
    'g'
  );
  return source.replace(pattern, '\n');
}

/**
 * Localiza un bloque Groovy `blockName { ... }` respetando llaves balanceadas,
 * cadenas y comentarios a partir de `fromIndex`.
 */
function findNamedBlock(source, blockName, fromIndex = 0) {
  const pattern = new RegExp(`(^|\\n)([ \\t]*)${escapeRegExp(blockName)}\\s*\\{`, 'g');
  pattern.lastIndex = fromIndex;
  const match = pattern.exec(source);
  if (!match) return null;

  const indent = match[2];
  const openBraceIndex = match.index + match[0].length - 1;
  let depth = 0;
  let i = openBraceIndex;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      i += 1;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (inSingle) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i += 1;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      i += 1;
      continue;
    }

    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return {
          indent,
          openBraceIndex,
          closeBraceIndex: i,
        };
      }
    }
    i += 1;
  }

  return null;
}

function buildReleaseSigningConfigBlock(baseIndent) {
  const i1 = `${baseIndent}    `;
  const i2 = `${i1}    `;
  const i3 = `${i2}    `;
  return [
    `${i1}${SIGNING_CONFIG_START}`,
    `${i1}release {`,
    `${i2}def keystorePath = System.getenv('ANDROID_KEYSTORE_PATH') ?: 'upload-keystore.jks'`,
    `${i2}def keystorePassword = System.getenv('ANDROID_KEYSTORE_PASSWORD')`,
    `${i2}def releaseKeyAlias = System.getenv('ANDROID_KEY_ALIAS')`,
    `${i2}def releaseKeyPassword = System.getenv('ANDROID_KEY_PASSWORD')`,
    `${i2}if (keystorePath && keystorePassword && releaseKeyAlias && releaseKeyPassword) {`,
    `${i3}storeFile file(keystorePath)`,
    `${i3}storePassword keystorePassword`,
    `${i3}keyAlias releaseKeyAlias`,
    `${i3}keyPassword releaseKeyPassword`,
    `${i2}}`,
    `${i1}}`,
    `${i1}${SIGNING_CONFIG_END}`,
  ].join('\n');
}

function buildReleaseSigningGuardBlock() {
  return [
    RELEASE_GUARD_START,
    'gradle.taskGraph.whenReady { taskGraph ->',
    '    def isReleaseTask = taskGraph.allTasks.any { task ->',
    "        task.name.toLowerCase().contains('release')",
    '    }',
    '    if (isReleaseTask) {',
    "        def keystorePath = System.getenv('ANDROID_KEYSTORE_PATH') ?: 'upload-keystore.jks'",
    '        def keystoreFile = file(keystorePath)',
    '        def missing = []',
    '        if (!keystoreFile.exists()) missing << "ANDROID_KEYSTORE_PATH (${keystoreFile.absolutePath})"',
    "        if (!System.getenv('ANDROID_KEYSTORE_PASSWORD')) missing << 'ANDROID_KEYSTORE_PASSWORD'",
    "        if (!System.getenv('ANDROID_KEY_ALIAS')) missing << 'ANDROID_KEY_ALIAS'",
    "        if (!System.getenv('ANDROID_KEY_PASSWORD')) missing << 'ANDROID_KEY_PASSWORD'",
    '        if (!missing.isEmpty()) {',
    '            throw new GradleException("BFlow Android release signing misconfigured (SEC-01). Missing: ${missing.join(\', \')}.")',
    '        }',
    '    }',
    '}',
    RELEASE_GUARD_END,
  ].join('\n');
}

/**
 * Configura `signingConfigs.release` y `buildTypes.release.signingConfig` de forma
 * idempotente sobre el contenido de `android/app/build.gradle`.
 */
function configureAndroidReleaseSigning(contents, options = {}) {
  const allowDebugReleaseSigning =
    options.allowDebugReleaseSigning ?? process.env[DEBUG_RELEASE_SIGNING_ENV] === 'true';

  let next = String(contents ?? '').replace(/\r\n/g, '\n');
  next = removeDelimitedBlock(next, SIGNING_CONFIG_START, SIGNING_CONFIG_END);
  next = removeDelimitedBlock(next, RELEASE_GUARD_START, RELEASE_GUARD_END);

  const signingConfigsBlock = findNamedBlock(next, 'signingConfigs');
  if (!signingConfigsBlock) {
    throw new Error('withAndroidReleaseSigning: could not find signingConfigs { ... } in android/app/build.gradle.');
  }

  const signingInsert = `\n${buildReleaseSigningConfigBlock(signingConfigsBlock.indent)}\n${signingConfigsBlock.indent}`;
  const beforeSigningClose = next.slice(0, signingConfigsBlock.closeBraceIndex).replace(/[ \t]*$/, '');
  const afterSigningClose = next.slice(signingConfigsBlock.closeBraceIndex);
  next = `${beforeSigningClose}${signingInsert}${afterSigningClose}`;

  const buildTypesBlock = findNamedBlock(next, 'buildTypes');
  if (!buildTypesBlock) {
    throw new Error('withAndroidReleaseSigning: could not find buildTypes { ... } in android/app/build.gradle.');
  }

  const buildTypesInner = next.slice(buildTypesBlock.openBraceIndex, buildTypesBlock.closeBraceIndex + 1);
  const releaseRelBlock = findNamedBlock(buildTypesInner, 'release');
  if (!releaseRelBlock) {
    throw new Error('withAndroidReleaseSigning: could not find buildTypes.release { ... } in android/app/build.gradle.');
  }

  const releaseAbsOpen = buildTypesBlock.openBraceIndex + releaseRelBlock.openBraceIndex;
  const releaseAbsClose = buildTypesBlock.openBraceIndex + releaseRelBlock.closeBraceIndex;
  const releaseBody = next.slice(releaseAbsOpen + 1, releaseAbsClose);

  const targetSigningLine = allowDebugReleaseSigning
    ? 'signingConfig signingConfigs.debug // BFlow E2E emulator signing only'
    : 'signingConfig signingConfigs.release';

  const signingLineRegex = /^([ \t]*)signingConfig\s+signingConfigs\.(?:debug|release).*$/m;
  let updatedReleaseBody;
  if (signingLineRegex.test(releaseBody)) {
    updatedReleaseBody = releaseBody.replace(signingLineRegex, `$1${targetSigningLine}`);
  } else {
    const innerIndent = `${releaseRelBlock.indent}    `;
    updatedReleaseBody = `\n${innerIndent}${targetSigningLine}${releaseBody}`;
  }

  next = `${next.slice(0, releaseAbsOpen + 1)}${updatedReleaseBody}${next.slice(releaseAbsClose)}`.trimEnd();

  if (!allowDebugReleaseSigning) {
    next = `${next}\n\n${buildReleaseSigningGuardBlock()}`;
  }

  return `${next}\n`;
}

function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language !== 'groovy') {
      throw new Error(
        `withAndroidReleaseSigning: expected Groovy build.gradle, received "${modConfig.modResults.language}".`
      );
    }
    modConfig.modResults.contents = configureAndroidReleaseSigning(modConfig.modResults.contents);
    return modConfig;
  });
}

module.exports = withAndroidReleaseSigning;
module.exports.configureAndroidReleaseSigning = configureAndroidReleaseSigning;
module.exports.findNamedBlock = findNamedBlock;
module.exports.SIGNING_CONFIG_START = SIGNING_CONFIG_START;
module.exports.SIGNING_CONFIG_END = SIGNING_CONFIG_END;
module.exports.RELEASE_GUARD_START = RELEASE_GUARD_START;
module.exports.RELEASE_GUARD_END = RELEASE_GUARD_END;
module.exports.DEBUG_RELEASE_SIGNING_ENV = DEBUG_RELEASE_SIGNING_ENV;
