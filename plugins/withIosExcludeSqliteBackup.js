/**
 * plugins/withIosExcludeSqliteBackup.js
 *
 * Config plugin de Expo (flujo CNG): excluye el directorio `Documents/SQLite` (donde
 * `expo-sqlite/kv-store` guarda la caché cifrada de la app) de las copias de seguridad
 * de iCloud / iTunes mediante `URLResourceValues.isExcludedFromBackup = true` (SEC-11).
 *
 * El directorio `ios/` no está en git: sin este plugin la exclusión se perdería en cada
 * `expo prebuild`.
 */

const { withAppDelegate } = require('expo/config-plugins');

const BLOCK_START = '// >>> BFlow exclude SQLite from iCloud backup (plugins/withIosExcludeSqliteBackup.js)';
const BLOCK_END = '// <<< BFlow exclude SQLite from iCloud backup';

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function removeDelimitedBlock(source) {
  const pattern = new RegExp(
    `\\n*[ \\t]*${escapeRegExp(BLOCK_START)}[\\s\\S]*?${escapeRegExp(BLOCK_END)}[ \\t]*\\n?`,
    'g'
  );
  return source.replace(pattern, '\n');
}

function buildSwiftBlock(indent) {
  const i1 = `${indent}  `;
  return [
    `${indent}${BLOCK_START}`,
    `${indent}if let docsUrl = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {`,
    `${i1}var sqliteUrl = docsUrl.appendingPathComponent("SQLite", isDirectory: true)`,
    `${i1}try? FileManager.default.createDirectory(at: sqliteUrl, withIntermediateDirectories: true)`,
    `${i1}var values = URLResourceValues()`,
    `${i1}values.isExcludedFromBackup = true`,
    `${i1}try? sqliteUrl.setResourceValues(values)`,
    `${indent}}`,
    `${indent}${BLOCK_END}`,
  ].join('\n');
}

function buildObjcBlock(indent) {
  const i1 = `${indent}  `;
  return [
    `${indent}${BLOCK_START}`,
    `${indent}NSURL *docsUrl = [[[NSFileManager defaultManager] URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask] firstObject];`,
    `${indent}if (docsUrl != nil) {`,
    `${i1}NSURL *sqliteUrl = [docsUrl URLByAppendingPathComponent:@"SQLite" isDirectory:YES];`,
    `${i1}[[NSFileManager defaultManager] createDirectoryAtURL:sqliteUrl withIntermediateDirectories:YES attributes:nil error:nil];`,
    `${i1}[sqliteUrl setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:nil];`,
    `${indent}}`,
    `${indent}${BLOCK_END}`,
  ].join('\n');
}

/**
 * Inyecta de forma idempotente la exclusión de backup de `Documents/SQLite` en `AppDelegate`.
 */
function configureIosExcludeSqliteBackup(contents, language = 'swift') {
  const normalized = removeDelimitedBlock(String(contents ?? '').replace(/\r\n/g, '\n'));

  if (language === 'swift') {
    const swiftReturn = /^([ \t]*)return\s+super\.application\(/m;
    const match = swiftReturn.exec(normalized);
    if (!match) {
      throw new Error(
        'withIosExcludeSqliteBackup: could not find `return super.application(...)` in AppDelegate.swift.'
      );
    }
    const block = buildSwiftBlock(match[1]);
    return normalized.replace(swiftReturn, `${block}\n$1return super.application(`);
  }

  if (language === 'objc' || language === 'objcpp') {
    const objcReturn = /^([ \t]*)return\s+\[super\s+application:/m;
    const match = objcReturn.exec(normalized);
    if (!match) {
      throw new Error(
        'withIosExcludeSqliteBackup: could not find `return [super application:...]` in AppDelegate.'
      );
    }
    const block = buildObjcBlock(match[1]);
    return normalized.replace(objcReturn, `${block}\n$1return [super application:`);
  }

  throw new Error(`withIosExcludeSqliteBackup: unsupported AppDelegate language "${language}".`);
}

function withIosExcludeSqliteBackup(config) {
  return withAppDelegate(config, (modConfig) => {
    modConfig.modResults.contents = configureIosExcludeSqliteBackup(
      modConfig.modResults.contents,
      modConfig.modResults.language
    );
    return modConfig;
  });
}

module.exports = withIosExcludeSqliteBackup;
module.exports.configureIosExcludeSqliteBackup = configureIosExcludeSqliteBackup;
module.exports.BLOCK_START = BLOCK_START;
module.exports.BLOCK_END = BLOCK_END;
