/**
 * scripts/patch-extension-storage.mjs
 *
 * Reemplaza ExtensionStorageModule.swift de @bacons/apple-targets para el App Group dinámico
 * (sufijos de iloader), valida la versión exacta del paquete antes de parchear (SEC-11),
 * valida claves con `^[A-Za-z0-9._-]+$` en Swift y fuerza WidgetCenter.shared.reloadAllTimelines().
 *
 * - setSecureFile(key, value, group) -> Bool (ADR 0021): escribe SOLO `<container>/<key>.json`
 *   en los grupos accesibles, atómico, con completeFileProtectionUntilFirstUserAuthentication
 *   y excluido del backup. Sin UserDefaults. Lo usan las credenciales y el snapshot V2.
 * - remove(key, group): borra UserDefaults y el archivo `<key>.json` de cada grupo.
 * - setString / setObject / setArray / setInt: comportamiento heredado (UserDefaults + archivo).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPECTED_APPLE_TARGETS_VERSION = '5.0.0';
const STORAGE_KEY_PATTERN = /^[A-Za-z0-9._-]+$/;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appleTargetsDir = path.resolve(__dirname, '..', 'node_modules', '@bacons', 'apple-targets');
const appleTargetsPkgFile = path.join(appleTargetsDir, 'package.json');
const targetFile = path.join(appleTargetsDir, 'ios', 'ExtensionStorageModule.swift');

export function isValidWidgetStorageKey(key) {
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    key.length <= 128 &&
    key !== '.' &&
    key !== '..' &&
    STORAGE_KEY_PATTERN.test(key)
  );
}

export function validateAppleTargetsVersion(packageJson) {
  const version = packageJson?.version;
  if (version !== EXPECTED_APPLE_TARGETS_VERSION) {
    throw new Error(
      `[patch-extension-storage] Expected @bacons/apple-targets@${EXPECTED_APPLE_TARGETS_VERSION}, found "${String(version)}". Review ExtensionStorageModule.swift before updating EXPECTED_APPLE_TARGETS_VERSION.`
    );
  }
  return true;
}

export const patchedSwiftSource = `import ExpoModulesCore
import Foundation
import WidgetKit

public class ExtensionStorageModule: Module {
    private static func isValidStorageKey(_ key: String) -> Bool {
        guard !key.isEmpty, key.count <= 128, key != ".", key != ".." else {
            return false
        }
        return key.range(of: "^[A-Za-z0-9._-]+$", options: .regularExpression) != nil
    }

    private static func candidateAppGroups(explicitGroup: String?) -> [String] {
        var groups: [String] = []
        if let bundleId = Bundle.main.bundleIdentifier, !bundleId.isEmpty {
            let cleanBase = bundleId.replacingOccurrences(of: ".widgets", with: "")
            let dynamicGroup = "group.\\(cleanBase)"
            groups.append(dynamicGroup)
        }
        if let explicitGroup = explicitGroup, !explicitGroup.isEmpty, !groups.contains(explicitGroup) {
            groups.append(explicitGroup)
        }
        if !groups.contains("group.com.bflow.app") {
            groups.append("group.com.bflow.app")
        }
        return groups
    }

    private static func writeSharedFile(key: String, data: Data, group: String) {
        guard isValidStorageKey(key),
              let containerUrl = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else {
            return
        }
        let fileUrl = containerUrl.appendingPathComponent("\\(key).json")
        try? data.write(to: fileUrl, options: [.atomic])
    }

    /// Archivo protegido del App Group (ADR 0021): solo grupos con contenedor accesible,
    /// escritura atómica, protección hasta el primer desbloqueo (el widget lee con el teléfono
    /// bloqueado) y excluido del backup. Nunca toca UserDefaults.
    private static func writeSecureFile(key: String, data: Data, group: String) -> Bool {
        guard isValidStorageKey(key),
              let containerUrl = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else {
            return false
        }
        var fileUrl = containerUrl.appendingPathComponent("\\(key).json")
        do {
            try data.write(to: fileUrl, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try fileUrl.setResourceValues(values)
            return true
        } catch {
            return false
        }
    }

    public func definition() -> ModuleDefinition {
        Name("ExtensionStorage")

        // Credenciales y snapshot del widget: solo archivo protegido, fuera de UserDefaults y
        // del backup. Devuelve true si se escribió en al menos un App Group accesible.
        Function("setSecureFile") { (key: String, value: String, group: String?) -> Bool in
            guard Self.isValidStorageKey(key) else {
                return false
            }
            let data = Data(value.utf8)
            var wroteAny = false
            for suite in Self.candidateAppGroups(explicitGroup: group) {
                if Self.writeSecureFile(key: key, data: data, group: suite) {
                    wroteAny = true
                }
            }
            return wroteAny
        }

        Function("remove") { (forKey: String, suiteName: String?) in
            guard Self.isValidStorageKey(forKey) else {
                return
            }
            for suite in Self.candidateAppGroups(explicitGroup: suiteName) {
                let defaults = UserDefaults(suiteName: suite)
                defaults?.removeObject(forKey: forKey)
                defaults?.synchronize()
                if let containerUrl = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: suite) {
                    let fileUrl = containerUrl.appendingPathComponent("\\(forKey).json")
                    try? FileManager.default.removeItem(at: fileUrl)
                }
            }
            UserDefaults.standard.removeObject(forKey: forKey)
            UserDefaults.standard.synchronize()
        }

        Function("reloadWidget") { (timeline: String?) in
            if let timeline = timeline, !timeline.isEmpty {
                WidgetCenter.shared.reloadTimelines(ofKind: timeline)
            }
            WidgetCenter.shared.reloadAllTimelines()
        }

        Function("reloadControls") { (kind: String?) in
            if #available(iOS 18.0, *) {
                if let kind = kind {
                    ControlCenter.shared.reloadControls(ofKind: kind)
                } else {
                    ControlCenter.shared.reloadAllControls()
                }
            }
        }

        Function("setArray") { (forKey: String, data: [[String: Any]], suiteName: String?) -> Bool in
            guard Self.isValidStorageKey(forKey) else {
                return false
            }
            do {
                let jsonData = try JSONSerialization.data(withJSONObject: data, options: [])
                for suite in Self.candidateAppGroups(explicitGroup: suiteName) {
                    let defaults = UserDefaults(suiteName: suite)
                    defaults?.set(jsonData, forKey: forKey)
                    defaults?.synchronize()
                    Self.writeSharedFile(key: forKey, data: jsonData, group: suite)
                }
                UserDefaults.standard.set(jsonData, forKey: forKey)
                UserDefaults.standard.synchronize()
                return true
            } catch {
                return false
            }
        }

        Function("setObject") { (forKey: String, data: [String: Any], suiteName: String?) -> Bool in
            guard Self.isValidStorageKey(forKey) else {
                return false
            }
            do {
                let jsonData = try JSONSerialization.data(withJSONObject: data, options: [])
                for suite in Self.candidateAppGroups(explicitGroup: suiteName) {
                    let defaults = UserDefaults(suiteName: suite)
                    defaults?.set(jsonData, forKey: forKey)
                    defaults?.synchronize()
                    Self.writeSharedFile(key: forKey, data: jsonData, group: suite)
                }
                UserDefaults.standard.set(jsonData, forKey: forKey)
                UserDefaults.standard.synchronize()
                return true
            } catch {
                return false
            }
        }

        Function("setInt") { (key: String, value: Int, group: String?) in
            guard Self.isValidStorageKey(key) else {
                return
            }
            for suite in Self.candidateAppGroups(explicitGroup: group) {
                let userDefaults = UserDefaults(suiteName: suite)
                userDefaults?.set(value, forKey: key)
                userDefaults?.synchronize()
            }
            UserDefaults.standard.set(value, forKey: key)
            UserDefaults.standard.synchronize()
        }

        Function("setString") { (key: String, value: String, group: String?) in
            guard Self.isValidStorageKey(key) else {
                return
            }
            let utf8Data = value.data(using: .utf8)
            for suite in Self.candidateAppGroups(explicitGroup: group) {
                let userDefaults = UserDefaults(suiteName: suite)
                userDefaults?.set(value, forKey: key)
                userDefaults?.synchronize()
                if let utf8Data = utf8Data {
                    Self.writeSharedFile(key: key, data: utf8Data, group: suite)
                }
            }
            UserDefaults.standard.set(value, forKey: key)
            UserDefaults.standard.synchronize()
        }

        Function("get") { (key: String, group: String?) -> String? in
            guard Self.isValidStorageKey(key) else {
                return nil
            }
            for suite in Self.candidateAppGroups(explicitGroup: group) {
                if let containerUrl = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: suite) {
                    let fileUrl = containerUrl.appendingPathComponent("\\(key).json")
                    if let fileData = try? Data(contentsOf: fileUrl),
                       let str = String(data: fileData, encoding: .utf8) {
                        return str
                    }
                }
                let userDefaults = UserDefaults(suiteName: suite)
                if let data = userDefaults?.data(forKey: key) {
                    if let jsonObject = try? JSONSerialization.jsonObject(with: data, options: []),
                       let jsonData = try? JSONSerialization.data(withJSONObject: jsonObject, options: [.prettyPrinted]),
                       let str = String(data: jsonData, encoding: .utf8) {
                        return str
                    }
                }
                if let value = userDefaults?.object(forKey: key) {
                    return String(describing: value)
                }
            }
            return nil
        }
    }
}
`;

export function runPatch() {
  if (!fs.existsSync(targetFile)) {
    return false;
  }
  if (!fs.existsSync(appleTargetsPkgFile)) {
    throw new Error('[patch-extension-storage] Missing @bacons/apple-targets/package.json.');
  }
  const packageJson = JSON.parse(fs.readFileSync(appleTargetsPkgFile, 'utf8'));
  validateAppleTargetsVersion(packageJson);
  fs.writeFileSync(targetFile, patchedSwiftSource, 'utf8');
  console.log(
    `[patch-extension-storage] Patched ExtensionStorageModule.swift (@bacons/apple-targets@${EXPECTED_APPLE_TARGETS_VERSION}).`
  );
  return true;
}

const isCliEntry = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isCliEntry) {
  try {
    runPatch();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
