'use strict';

/**
 * 只读目录扫描：在一个目录下按深度找三类 PAL 候选——
 *   instance：目录里有 instance.json；
 *   pack：目录里有 packhub.yaml；
 *   environment：目录里有 .packhub/state.json（装过 Pack 的环境）。
 *
 * 规则照 PAL 的 scan.ts：目录本身算第 0 层，默认往下一共 2 层；不进 node_modules / .git / .hg / .svn / .packhub；
 * 不跟随符号链接；只读不写。packhub.yaml 只做 best-effort 的 metadata.name/version 提取
 * （没有 YAML 解析器，也不假装有：拿不到就只给路径）。
 */

const { readdirSync, readFileSync, statSync } = require('node:fs');
const path = require('node:path');

const DEFAULT_SCAN_DEPTH = 2;
const MANIFEST_FILE = 'packhub.yaml';
const STATE_DIR = '.packhub';
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const INSTANCE_FILE = 'instance.json';
const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', STATE_DIR]);

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFile(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function readText(file) {
  try {
    return { text: readFileSync(file, 'utf8') };
  } catch (err) {
    return { problem: `读不了：${err.message}` };
  }
}

function errorText(err) {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 从 packhub.yaml 里抠 metadata.name / metadata.version。
 * 不是 YAML 解析器：只认「metadata:」块里更深的 name / version 标量行；锚点、行内对象等复杂写法
 * 拿不到就不给，不编造。manifest 的权威解析在 PAL 自己那边（adopt 时由它读）。
 */
function readManifestIdentity(file) {
  const read = readText(file);
  if (read.text === undefined) return { problem: `${MANIFEST_FILE} ${read.problem}` };
  let inMetadata = false;
  let metadataIndent = -1;
  let name;
  let version;
  for (const rawLine of read.text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    const key = line.trim().match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!key) continue;
    if (!inMetadata) {
      if (key[1] === 'metadata' && (key[2] === '' || key[2].trim() === '')) {
        inMetadata = true;
        metadataIndent = indent;
      }
      continue;
    }
    if (indent <= metadataIndent) {
      inMetadata = false;
      continue;
    }
    const value = key[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    if (key[1] === 'name' && value && name === undefined) name = value;
    if (key[1] === 'version' && value && version === undefined) version = value;
  }
  const problems = [];
  if (!name) problems.push('清单里没有 metadata.name');
  if (!version) problems.push('清单里没有 metadata.version');
  return {
    ...(name ? { name } : {}),
    ...(version ? { version } : {}),
    ...(problems.length > 0 ? { problem: problems.join('；') } : {}),
  };
}

function readInstanceEntry(dir, file) {
  const base = { path: dir, kind: 'instance', file };
  const read = readText(file);
  if (read.text === undefined) return { ...base, broken: true, problem: `instance.json ${read.problem ?? '读不了'}` };
  let data;
  try {
    data = JSON.parse(read.text);
  } catch (err) {
    return { ...base, broken: true, problem: `instance.json 不是合法 JSON：${errorText(err)}` };
  }
  if (!isObject(data)) return { ...base, broken: true, problem: 'instance.json 内容不是一个对象' };
  if (typeof data.id !== 'string' || !data.id.trim()) return { ...base, broken: true, problem: 'instance.json 缺少 id' };
  if (typeof data.name !== 'string' || !data.name.trim()) return { ...base, broken: true, problem: 'instance.json 缺少 name' };
  const packValue = isObject(data.pack) ? data.pack : undefined;
  const packName = typeof packValue?.name === 'string' ? packValue.name : undefined;
  const packVersion = typeof packValue?.version === 'string' ? packValue.version : undefined;
  return {
    ...base,
    name: data.name,
    ...(typeof data.harness === 'string' && data.harness ? { harness: data.harness } : {}),
    ...(packName ? { pack: { name: packName, version: packVersion ?? '0.0.0' } } : {}),
  };
}

function readPackEntry(dir, file) {
  const identity = readManifestIdentity(file);
  return {
    path: dir,
    kind: 'pack',
    file,
    ...(identity.name ? { name: identity.name } : {}),
    ...(identity.version ? { version: identity.version } : {}),
    ...(identity.problem ? { problem: identity.problem } : {}),
  };
}

function readEnvironmentEntry(dir, file) {
  const base = { path: dir, kind: 'environment', file, packs: 0 };
  const read = readText(file);
  if (read.text === undefined) return { ...base, problem: `${STATE_FILE} ${read.problem ?? '读不了'}` };
  let data;
  try {
    data = JSON.parse(read.text);
  } catch (err) {
    return { ...base, problem: `${STATE_FILE} 不是合法 JSON：${errorText(err)}` };
  }
  if (!isObject(data)) return { ...base, problem: `${STATE_FILE} 内容不是对象` };
  if (!isObject(data.packs)) return { ...base, problem: `${STATE_FILE} 里没有 packs 对象` };
  return {
    ...base,
    packs: Object.keys(data.packs).length,
    ...(typeof data.apiVersion === 'string' ? { apiVersion: data.apiVersion } : {}),
  };
}

/**
 * 扫一个目录（只读）。返回 { root, depth, candidates, problems, summary }：
 *   candidates[].path 是候选所在目录（实例/Pack 是含标记文件的目录，环境是 .packhub 的父目录）；
 *   summary 给出三类各自的数量与问题数，界面直接用。
 * 目录不存在/不是目录会抛 Error（code = invalid-input 由调用方补）。
 */
function scanDirectory(root, options = {}) {
  const start = path.resolve(String(root || ''));
  const depth = options.depth === undefined ? DEFAULT_SCAN_DEPTH : options.depth;
  if (!Number.isInteger(depth) || depth < 0) {
    const err = new Error(`扫描深度要 0 或正整数：${String(options.depth)}`);
    err.code = 'invalid-input';
    throw err;
  }
  let stat;
  try {
    stat = statSync(start);
  } catch (err) {
    const message = err && err.code === 'ENOENT' ? `目录不存在：${start}` : `读不了目录：${start}：${errorText(err)}`;
    const bad = new Error(message);
    bad.code = 'invalid-input';
    throw bad;
  }
  if (!stat.isDirectory()) {
    const err = new Error(`不是目录：${start}`);
    err.code = 'invalid-input';
    throw err;
  }

  const entries = [];
  const problems = [];
  const seen = new Set();
  const queue = [{ dir: start, level: 0 }];

  while (queue.length > 0) {
    const current = queue.shift();
    const key = pathKey(current.dir);
    if (seen.has(key)) continue;
    seen.add(key);

    const instanceFile = path.join(current.dir, INSTANCE_FILE);
    if (isFile(instanceFile)) entries.push(readInstanceEntry(current.dir, instanceFile));
    const packFile = path.join(current.dir, MANIFEST_FILE);
    if (isFile(packFile)) entries.push(readPackEntry(current.dir, packFile));
    const stateFile = path.join(current.dir, STATE_FILE);
    if (isFile(stateFile)) entries.push(readEnvironmentEntry(current.dir, stateFile));

    if (current.level >= depth) continue;
    let children;
    try {
      children = readdirSync(current.dir, { withFileTypes: true });
    } catch (err) {
      problems.push({ dir: current.dir, reason: `读不了目录：${errorText(err)}` });
      continue;
    }
    for (const child of children) {
      if (!child.isDirectory()) continue; // 符号链接不算目录，不跟
      if (SKIP_DIRS.has(child.name.toLowerCase())) continue;
      queue.push({ dir: path.join(current.dir, child.name), level: current.level + 1 });
    }
  }

  entries.sort((a, b) => pathKey(a.path).localeCompare(pathKey(b.path)) || a.kind.localeCompare(b.kind));
  problems.sort((a, b) => pathKey(a.dir).localeCompare(pathKey(b.dir)));

  const summary = { total: entries.length, instance: 0, pack: 0, environment: 0, broken: 0, problems: problems.length };
  for (const entry of entries) {
    summary[entry.kind] = (summary[entry.kind] || 0) + 1;
    if (entry.broken) summary.broken += 1;
  }
  return { root: start, depth, candidates: entries, problems, summary };
}

/** 路径比较键：Windows 大小写不敏感，分隔符统一成 /。 */
function pathKey(value) {
  const full = path.resolve(value).replace(/\\/g, '/');
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

module.exports = {
  DEFAULT_SCAN_DEPTH,
  MANIFEST_FILE,
  STATE_FILE,
  INSTANCE_FILE,
  SKIP_DIRS,
  pathKey,
  readManifestIdentity,
  scanDirectory,
};
