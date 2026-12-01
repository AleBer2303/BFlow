/**
 * plugins/__tests__/withAndroidReleaseSigning.test.js
 *
 * Pruebas unitarias y de contrato contra la plantilla real de Expo para
 * `plugins/withAndroidReleaseSigning.js` (SEC-01, ADR 0042).
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const withAndroidReleaseSigning = require('../withAndroidReleaseSigning');

const {
  configureAndroidReleaseSigning,
  findNamedBlock,
  SIGNING_CONFIG_START,
  SIGNING_CONFIG_END,
  RELEASE_GUARD_START,
  RELEASE_GUARD_END,
  DEBUG_RELEASE_SIGNING_ENV,
} = withAndroidReleaseSigning;

const repoRoot = path.resolve(__dirname, '..', '..');

function loadExpoTemplateAppBuildGradle() {
  const templateTgz = path.join(repoRoot, 'node_modules', 'expo', 'template.tgz');
  return execFileSync('tar', ['-xzOf', templateTgz, 'package/android/app/build.gradle'], {
    encoding: 'utf8',
  });
}

function extractReleaseBuildTypeBlock(gradleSource) {
  const buildTypes = findNamedBlock(gradleSource, 'buildTypes');
  expect(buildTypes).not.toBeNull();
  const inner = gradleSource.slice(buildTypes.openBraceIndex, buildTypes.closeBraceIndex + 1);
  const release = findNamedBlock(inner, 'release');
  expect(release).not.toBeNull();
  return inner.slice(release.openBraceIndex, release.closeBraceIndex + 1);
}

function extractDebugBuildTypeBlock(gradleSource) {
  const buildTypes = findNamedBlock(gradleSource, 'buildTypes');
  expect(buildTypes).not.toBeNull();
  const inner = gradleSource.slice(buildTypes.openBraceIndex, buildTypes.closeBraceIndex + 1);
  const debug = findNamedBlock(inner, 'debug');
  expect(debug).not.toBeNull();
  return inner.slice(debug.openBraceIndex, debug.closeBraceIndex + 1);
}

function countOccurrences(text, fragment) {
  return text.split(fragment).length - 1;
}

describe('configureAndroidReleaseSigning', () => {
  const templateGradle = loadExpoTemplateAppBuildGradle();

  it('configura signingConfigs.release y reemplaza signingConfigs.debug en buildTypes.release por defecto', () => {
    const result = configureAndroidReleaseSigning(templateGradle);

    expect(result).toContain(SIGNING_CONFIG_START);
    expect(result).toContain(SIGNING_CONFIG_END);
    expect(result).toContain("System.getenv('ANDROID_KEYSTORE_PATH') ?: 'upload-keystore.jks'");
    expect(result).toContain("System.getenv('ANDROID_KEYSTORE_PASSWORD')");
    expect(result).toContain("System.getenv('ANDROID_KEY_ALIAS')");
    expect(result).toContain("System.getenv('ANDROID_KEY_PASSWORD')");

    const releaseBlock = extractReleaseBuildTypeBlock(result);
    expect(releaseBlock).toContain('signingConfig signingConfigs.release');
    expect(releaseBlock).not.toContain('signingConfigs.debug');

    const debugBlock = extractDebugBuildTypeBlock(result);
    expect(debugBlock).toContain('signingConfig signingConfigs.debug');

    expect(result).toContain(RELEASE_GUARD_START);
    expect(result).toContain('gradle.taskGraph.whenReady');
    expect(result).toContain(RELEASE_GUARD_END);
  });

  it('es idempotente cuando se aplica multiples veces', () => {
    const once = configureAndroidReleaseSigning(templateGradle);
    const twice = configureAndroidReleaseSigning(once);

    expect(twice).toBe(once);
    expect(countOccurrences(twice, SIGNING_CONFIG_START)).toBe(1);
    expect(countOccurrences(twice, SIGNING_CONFIG_END)).toBe(1);
    expect(countOccurrences(twice, RELEASE_GUARD_START)).toBe(1);
    expect(countOccurrences(twice, RELEASE_GUARD_END)).toBe(1);
  });

  it('mantiene signingConfigs.debug y omite el guard cuando allowDebugReleaseSigning es true (solo E2E)', () => {
    const result = configureAndroidReleaseSigning(templateGradle, {
      allowDebugReleaseSigning: true,
    });

    expect(result).toContain(SIGNING_CONFIG_START);
    const releaseBlock = extractReleaseBuildTypeBlock(result);
    expect(releaseBlock).toContain('signingConfig signingConfigs.debug');
    expect(releaseBlock).not.toContain('signingConfigs.release');
    expect(result).not.toContain(RELEASE_GUARD_START);
  });

  it('respeta la variable de entorno BFLOW_ALLOW_DEBUG_RELEASE_SIGNING=true', () => {
    const previous = process.env[DEBUG_RELEASE_SIGNING_ENV];
    process.env[DEBUG_RELEASE_SIGNING_ENV] = 'true';
    try {
      const result = configureAndroidReleaseSigning(templateGradle);
      const releaseBlock = extractReleaseBuildTypeBlock(result);
      expect(releaseBlock).toContain('signingConfig signingConfigs.debug');
      expect(result).not.toContain(RELEASE_GUARD_START);
    } finally {
      if (previous === undefined) {
        delete process.env[DEBUG_RELEASE_SIGNING_ENV];
      } else {
        process.env[DEBUG_RELEASE_SIGNING_ENV] = previous;
      }
    }
  });

  it('transiciona limpiamente entre modo E2E y modo release', () => {
    const e2eGradle = configureAndroidReleaseSigning(templateGradle, {
      allowDebugReleaseSigning: true,
    });
    const releaseGradle = configureAndroidReleaseSigning(e2eGradle, {
      allowDebugReleaseSigning: false,
    });

    expect(releaseGradle).toBe(configureAndroidReleaseSigning(templateGradle));
    expect(extractReleaseBuildTypeBlock(releaseGradle)).not.toContain('signingConfigs.debug');
  });

  it('inserta signingConfig si buildTypes.release no lo declaraba previamente', () => {
    const minimalGradle = [
      'android {',
      '    signingConfigs {',
      '        debug {',
      "            storeFile file('debug.keystore')",
      '        }',
      '    }',
      '    buildTypes {',
      '        release {',
      '            minifyEnabled true',
      '        }',
      '    }',
      '}',
    ].join('\n');

    const result = configureAndroidReleaseSigning(minimalGradle);
    const releaseBlock = extractReleaseBuildTypeBlock(result);
    expect(releaseBlock).toContain('signingConfig signingConfigs.release');
    expect(releaseBlock).toContain('minifyEnabled true');
  });

  it('falla en cerrado si falta signingConfigs o buildTypes.release', () => {
    expect(() =>
      configureAndroidReleaseSigning('android {\n  buildTypes {\n    release {}\n  }\n}')
    ).toThrow(/signingConfigs/);
    expect(() =>
      configureAndroidReleaseSigning('android {\n  signingConfigs {\n    debug {}\n  }\n}')
    ).toThrow(/buildTypes/);
    expect(() =>
      configureAndroidReleaseSigning(
        'android {\n  signingConfigs {\n    debug {}\n  }\n  buildTypes {\n    debug {}\n  }\n}'
      )
    ).toThrow(/buildTypes\.release/);
  });
});

describe('withAndroidReleaseSigning', () => {
  it('modifica modResults.contents via withAppBuildGradle', async () => {
    const templateGradle = loadExpoTemplateAppBuildGradle();
    const config = withAndroidReleaseSigning({ name: 'BFlow', slug: 'bflow' });
    const appBuildGradleMod = config.mods.android.appBuildGradle;

    expect(typeof appBuildGradleMod).toBe('function');

    const modResult = await appBuildGradleMod({
      ...config,
      modRequest: {
        projectRoot: repoRoot,
        platformProjectRoot: repoRoot,
        modName: 'appBuildGradle',
        platform: 'android',
        introspect: false,
      },
      modResults: {
        path: 'android/app/build.gradle',
        language: 'groovy',
        contents: templateGradle,
      },
    });

    const releaseBlock = extractReleaseBuildTypeBlock(modResult.modResults.contents);
    expect(releaseBlock).toContain('signingConfig signingConfigs.release');
    expect(releaseBlock).not.toContain('signingConfigs.debug');
  });

  it('falla en cerrado si el archivo no es Groovy', async () => {
    const config = withAndroidReleaseSigning({ name: 'BFlow', slug: 'bflow' });
    const appBuildGradleMod = config.mods.android.appBuildGradle;

    await expect(
      appBuildGradleMod({
        ...config,
        modRequest: {
          projectRoot: repoRoot,
          platformProjectRoot: repoRoot,
          modName: 'appBuildGradle',
          platform: 'android',
          introspect: false,
        },
        modResults: {
          path: 'android/app/build.gradle.kts',
          language: 'kt',
          contents: '',
        },
      })
    ).rejects.toThrow(/Groovy/);
  });

  it('esta registrado en app.json', () => {
    const appConfig = JSON.parse(fs.readFileSync(path.join(repoRoot, 'app.json'), 'utf8'));
    expect(appConfig.expo.plugins).toContain('./plugins/withAndroidReleaseSigning');
  });
});
