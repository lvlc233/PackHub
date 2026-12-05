'use strict';

/**
 * PAL 数据目录解析：PACKHUB_HOME → location 指针 → 便携 data → 系统默认。
 *
 * 顺序与 PAL 的 paths.ts 完全一致（四条候选，先命中先赢）：
 *   1. PACKHUB_HOME 环境变量；
 *   2. `pal config --home` 写下的指针（默认 %LOCALAPPDATA%\PackHub\location.json，
 *      可用 PACKHUB_LOCATION_FILE 覆盖；只接受绝对路径）；
 *   3. 便携：打包形态 pal.cjs 同级 data/，程序目录可写时才用；
 *   4. 系统默认：Windows %LOCALAPPDATA%\PackHub，其它平台 ~/.packhub。
 *
 * chooseDataHome / chainOf 是纯函数（文件系统输入由调用方给），qa 直接测；
 * dataHomeInfo() 才去读真实环境与指针文件。
 */

const { accessSync, constants, readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');

const HOME_ENV = 'PACKHUB_HOME';
const LOCATION_ENV = 'PACKHUB_LOCATION_FILE';
const SOURCE_LABEL = {
  env: `环境变量 ${HOME_ENV}`,
  pointer: '自定义（location.json 指针）',
  portable: '便携（程序目录旁 data/）',
  default: '系统默认',
};

function localAppData() {
  const value = (process.env.LOCALAPPDATA || '').trim();
  return value ? path.resolve(value) : path.join(homedir(), 'AppData', 'Local');
}

function defaultDataHome() {
  return process.platform === 'win32' ? path.join(localAppData(), 'PackHub') : path.join(homedir(), '.packhub');
}

/** location 指针文件位置：固定在 LOCALAPPDATA\PackHub，不跟数据目录走（否则改目录后找不到指针）。 */
function locationFile() {
  const override = (process.env[LOCATION_ENV] || '').trim();
  return override ? path.resolve(override) : path.join(localAppData(), 'PackHub', 'location.json');
}

function isAbsolutePath(value) {
  return typeof value === 'string' && value.trim() !== '' && path.isAbsolute(value.trim());
}

/**
 * 纯函数：按优先级选数据目录。
 * input = { env?, pointer?, portable?, portableWritable?, fallback }，返回 { path, source }。
 * 相对路径的指针按「没设」处理（PAL 也不解析相对路径）。
 */
function chooseDataHome(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const env = typeof source.env === 'string' ? source.env.trim() : '';
  if (env) return { path: path.resolve(env), source: 'env' };

  const pointer = typeof source.pointer === 'string' ? source.pointer.trim() : '';
  if (pointer && path.isAbsolute(pointer)) return { path: path.resolve(pointer), source: 'pointer' };

  if (typeof source.portable === 'string' && source.portable && source.portableWritable === true) {
    return { path: path.resolve(source.portable), source: 'portable' };
  }

  const fallback = typeof source.fallback === 'string' && source.fallback ? source.fallback : defaultDataHome();
  return { path: path.resolve(fallback), source: 'default' };
}

/**
 * 数据目录决策链（设置页要能解释「为什么用了这个目录」）：按优先级四条，used 标命中项。
 * path 为 null 表示这条候选不存在/不成立。
 */
function chainOf(input = {}) {
  const chosen = chooseDataHome(input);
  const env = typeof input.env === 'string' && input.env.trim() ? path.resolve(input.env.trim()) : null;
  const pointer = isAbsolutePath(input.pointer) ? path.resolve(input.pointer.trim()) : null;
  const portable = typeof input.portable === 'string' && input.portable ? path.resolve(input.portable) : null;
  return [
    {
      source: 'env',
      label: SOURCE_LABEL.env,
      path: env,
      used: chosen.source === 'env',
      detail: env ? undefined : `没有设置 ${HOME_ENV}`,
    },
    {
      source: 'pointer',
      label: SOURCE_LABEL.pointer,
      path: pointer,
      used: chosen.source === 'pointer',
      detail: pointer ? undefined : `没有可用的指针（${locationFile()}）`,
    },
    {
      source: 'portable',
      label: SOURCE_LABEL.portable,
      path: portable,
      used: chosen.source === 'portable',
      writable: input.portableWritable === true,
      detail: portable ? undefined : '不是打包形态（没有 pal.cjs）',
    },
    {
      source: 'default',
      label: SOURCE_LABEL.default,
      path: path.resolve(input.fallback || defaultDataHome()),
      used: chosen.source === 'default',
    },
  ];
}

function canWrite(dir) {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** 读 location 指针；坏 JSON / 非对象 / 非字符串 home 都当没设。 */
function readPointerHome(file = locationFile()) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return data && typeof data === 'object' && typeof data.home === 'string' ? data.home : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 便携候选：只有打包形态 pal.cjs 才有「程序目录旁 data/」；
 * npm 全局垫片（.cmd/.exe）旁边没有这个概念，不能把 npm 目录误认成数据目录。
 */
function portableCandidate(palPath) {
  if (typeof palPath !== 'string' || !/[\\/]pal\.cjs$/i.test(palPath)) return undefined;
  return path.join(path.dirname(palPath), 'data');
}

/** 真实环境下的数据目录决策：返回 { path, source, chain }。 */
function dataHomeInfo() {
  const { resolvePalPath } = require('./pal');
  let palPath;
  try {
    palPath = resolvePalPath();
  } catch {
    palPath = undefined;
  }
  const portable = portableCandidate(palPath);
  const input = {
    env: process.env[HOME_ENV],
    pointer: readPointerHome(),
    ...(portable ? { portable } : {}),
    portableWritable: portable !== undefined && canWrite(path.dirname(portable)),
    fallback: defaultDataHome(),
  };
  const chosen = chooseDataHome(input);
  return { path: chosen.path, source: chosen.source, chain: chainOf(input) };
}

module.exports = {
  HOME_ENV,
  LOCATION_ENV,
  SOURCE_LABEL,
  defaultDataHome,
  locationFile,
  chooseDataHome,
  chainOf,
  readPointerHome,
  portableCandidate,
  dataHomeInfo,
};
