'use strict';

/**
 * 读本机已登记仓库里的包列表，给安装页「选仓库 → 选包」用。
 *
 * 只读：不写配置、不下载、不执行包里的任何东西。仓库条目与 @packhub/runtime 的
 * config.ts 同形（name/url/mode/root/visibility）；url 指向仓库根下的 index.json。
 * 找不到配置、仓库不存在、索引损坏都返回空数组，不抛给界面——安装页会显示「没有包」。
 */

const { readFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function configFile(home) {
  return path.join(home || process.env.PACKHUB_HOME || path.join(os.homedir(), '.packhub'), 'config.json');
}

function readRegistries(home) {
  try {
    const cfg = JSON.parse(readFileSync(configFile(home), 'utf8'));
    return Array.isArray(cfg.registries) ? cfg.registries : [];
  } catch {
    return [];
  }
}

/** 返回指定仓库的包列表；找不到仓库返回 []。 */
function listPacks(registryName, home) {
  const name = String(registryName || '').trim();
  if (!name) return [];
  const reg = readRegistries(home).find((r) => r && r.name === name);
  if (!reg || typeof reg.url !== 'string') return [];
  let index;
  try {
    index = JSON.parse(readFileSync(reg.url, 'utf8'));
  } catch {
    return [];
  }
  const packs = Array.isArray(index.packs) ? index.packs : [];
  return packs
    .filter((p) => p && typeof p.name === 'string')
    .map((p) => ({
      name: p.name,
      title: typeof p.title === 'string' && p.title.trim() ? p.title : p.name,
      description: typeof p.description === 'string' ? p.description : '',
      latest: typeof p.latest === 'string' ? p.latest : '',
      visibility: typeof p.visibility === 'string' ? p.visibility : 'public',
    }));
}

module.exports = { configFile, readRegistries, listPacks };
