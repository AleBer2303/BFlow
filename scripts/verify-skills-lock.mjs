#!/usr/bin/env node
/**
 * scripts/verify-skills-lock.mjs
 *
 * Verifica la integridad de `.agents/skills/<skill>` frente a `skills-lock.json` (SEC-12).
 * Calcula el SHA-256 determinístico (orden POSIX con `localeCompare(..., 'en')`,
 * probando contenido en LF y CRLF para compatibilidad Windows/Linux CI).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

function walkSkillFiles(dir, baseDir = dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkSkillFiles(fullPath, baseDir));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, fullPath).split(path.sep).join('/');
      files.push({ rel, fullPath });
    }
  }
  return files.sort((a, b) => a.rel.localeCompare(b.rel, 'en'));
}

export function computeSkillHashes(skillDir) {
  const files = walkSkillFiles(skillDir);
  const hashRaw = crypto.createHash('sha256');
  const hashLf = crypto.createHash('sha256');
  const hashCrlf = crypto.createHash('sha256');

  for (const file of files) {
    const raw = fs.readFileSync(file.fullPath);
    const text = raw.toString('utf8');
    hashRaw.update(file.rel);
    hashRaw.update(raw);
    hashLf.update(file.rel);
    hashLf.update(text.replace(/\r\n/g, '\n'));
    hashCrlf.update(file.rel);
    hashCrlf.update(text.replace(/\r?\n/g, '\r\n'));
  }

  return {
    fileCount: files.length,
    raw: hashRaw.digest('hex'),
    lf: hashLf.digest('hex'),
    crlf: hashCrlf.digest('hex'),
  };
}

export function verifySkillsLock(rootDir = process.cwd()) {
  const lockPath = path.resolve(rootDir, 'skills-lock.json');
  if (!fs.existsSync(lockPath)) {
    throw new Error('Missing skills-lock.json');
  }

  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  if (lock?.version !== 1 || typeof lock.skills !== 'object' || lock.skills === null) {
    throw new Error('Invalid skills-lock.json structure');
  }

  const verified = [];
  for (const [skillName, entry] of Object.entries(lock.skills)) {
    if (!SKILL_NAME_PATTERN.test(skillName) || skillName === '.' || skillName === '..') {
      throw new Error(`Invalid skill name in skills-lock.json: "${skillName}"`);
    }
    const expectedHash = entry?.computedHash;
    if (typeof expectedHash !== 'string' || !SHA256_HEX_PATTERN.test(expectedHash)) {
      throw new Error(`Invalid computedHash for skill "${skillName}"`);
    }

    const skillDir = path.resolve(rootDir, '.agents', 'skills', skillName);
    if (!fs.existsSync(skillDir) || !fs.statSync(skillDir).isDirectory()) {
      throw new Error(`Missing skill directory: .agents/skills/${skillName}`);
    }

    const hashes = computeSkillHashes(skillDir);
    if (
      hashes.raw !== expectedHash &&
      hashes.lf !== expectedHash &&
      hashes.crlf !== expectedHash
    ) {
      throw new Error(
        `Integrity mismatch for skill "${skillName}": expected ${expectedHash}, got raw=${hashes.raw}, lf=${hashes.lf}, crlf=${hashes.crlf}`
      );
    }
    verified.push({ skillName, fileCount: hashes.fileCount });
  }

  return verified;
}

const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const verified = verifySkillsLock();
    console.log(`✅ skills-lock.json verified (${verified.length} skills).`);
  } catch (err) {
    console.error(`❌ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
