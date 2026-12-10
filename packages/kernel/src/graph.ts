import type { Issue, Manifest, ResourceSpec } from './types.ts';
import { checkSource, parseSource } from './ref.ts';
import { deepMerge, isPlainObject } from './util.ts';
import { RESOURCE_KINDS } from './kinds.ts';
import { ISSUE_CODES } from './issueCodes.ts';

export interface Graph {
  /** 安装顺序：清单顺序。资源之间没有运行期或安装期的依赖关系。 */
  order: string[];
  resources: Map<string, ResourceSpec>;
  /** 没进计划的资源：integration.exclude 明确排除 */
  excluded: { resource: string; reason: string }[];
}

/**
 * 资源与整合校验。
 *
 * 不做能力依赖图：`needs` / `provides` / `optional` 已从格式里删除。
 * 资源装不装由作者选择决定；某个资源缺了什么，是资源自身的问题，不是 Pack 负责管理的事。
 */
export function validateGraph(manifest: Manifest): { graph: Graph; issues: Issue[] } {
  const issues: Issue[] = [];
  const resources = new Map<string, ResourceSpec>();
  const excluded: Graph['excluded'] = [];

  // 补丁必须指向真实存在的资源，否则写了等于没写
  for (const [i, m] of (manifest.modify ?? []).entries()) {
    if (!manifest.resources.some((r) => r.id === m.resource)) {
      issues.push({
        code: ISSUE_CODES.modifyUnknownResource,
        severity: 'error',
        message: `modify[${i}] 指向不存在的资源：${m.resource}`,
      });
      continue;
    }
    // 参数补丁只对真有参数面的类型有意义；其余类型的正文不吃这一口
    if (isPlainObject(m.with)) {
      const type = manifest.resources.find((r) => r.id === m.resource)?.type;
      if (type && RESOURCE_KINDS[type].paramPatch === null) {
        issues.push({
          code: ISSUE_CODES.modifyInvalid,
          severity: 'error',
          message: `modify[${i}]：${m.resource} 是 ${type}，没有可合并的参数；改正文请用 file / at`,
        });
      }
    }
  }

  // 重复 id 在所有资源上查
  const seen = new Set<string>();
  for (const r of manifest.resources) {
    if (seen.has(r.id)) {
      issues.push({ code: ISSUE_CODES.duplicateResourceId, severity: 'error', message: `资源 id 重复：${r.id}` });
    }
    seen.add(r.id);
  }

  // 参数补丁：`modify` 里 with 是对象的那些，并进资源自己的参数（mcp / tool 用得上）。
  // 文件类修改不在这儿做——它要等资源落点算出来，在 plan 里生成动作。
  const paramPatches = new Map<string, Record<string, unknown>>();
  for (const [i, m] of (manifest.modify ?? []).entries()) {
    if (!isPlainObject(m.with)) continue;
    if (m.file || m.at) {
      issues.push({
        code: ISSUE_CODES.modifyInvalid,
        severity: 'error',
        message: `modify[${i}] 的参数补丁不能带 file / at：那是文件修改的字段`,
      });
      continue;
    }
    paramPatches.set(
      m.resource,
      deepMerge(paramPatches.get(m.resource) ?? {}, m.with) as Record<string, unknown>,
    );
  }

  manifest.resources.forEach((raw, index) => {
    const at = `resources[${index}]`;
    const patch = paramPatches.get(raw.id);
    // 参数补丁并到哪儿由 kind 表决定：mcp 并 config，tool2 并 env（值 String() 化）；
    // null 的 kind 在上一轮已经报了 modify-invalid，这里保持与旧实现一致的兜底
    const res: ResourceSpec = !patch
      ? raw
      : RESOURCE_KINDS[raw.type].paramPatch === 'env'
        ? {
            ...raw,
            env: {
              ...(raw.env ?? {}),
              ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, String(v)])),
            },
          }
        : { ...raw, config: deepMerge(raw.config ?? {}, patch) as Record<string, unknown> };
    resources.set(res.id, res);
    const parsed = parseSource(res.source);
    issues.push(...checkSource(parsed, res.integrity, `${at}.source`));
  });

  // 整合层：内核自己解释 exclude / tune，不依赖作者编译器的产出。
  const integration = manifest.integration;
  if (integration) {
    for (const [i, item] of (integration.exclude ?? []).entries()) {
      if (manifest.guide?.part === item.part) {
        issues.push({
          code: ISSUE_CODES.integrationInvalid,
          severity: 'error',
          message: `integration.exclude[${i}] 不能排除入口指南：${item.part}`,
        });
        continue;
      }
      // 作者编译器已经把被排除的资源从 resources 里拿掉了；这里再见到它说明是
      // 手写清单或旧清单，内核自己补一次。已经不在集合里也照样记进 excluded。
      if (!resources.has(item.part)) {
        excluded.push({
          resource: item.part,
          reason: item.reason ? `integration-exclude: ${item.reason}` : 'integration-exclude',
        });
        continue;
      }
      resources.delete(item.part);
      excluded.push({
        resource: item.part,
        reason: item.reason ? `integration-exclude: ${item.reason}` : 'integration-exclude',
      });
    }
    for (const [i, item] of (integration.tune ?? []).entries()) {
      const res = resources.get(item.part);
      if (!res) {
        issues.push({
          code: ISSUE_CODES.integrationUnknownPart,
          severity: 'error',
          message: `integration.tune[${i}] 指向不存在的资源：${item.part}${excluded.some((e) => e.resource === item.part) ? '（它已被排除）' : ''}`,
        });
        continue;
      }
      if (res.type !== 'mcp') {
        issues.push({
          code: ISSUE_CODES.integrationInvalid,
          severity: 'error',
          message: `integration.tune[${i}]：只有 mcp 有参数面，${item.part} 是 ${res.type}`,
        });
        continue;
      }
      resources.set(res.id, {
        ...res,
        config: deepMerge(res.config ?? {}, item.config) as Record<string, unknown>,
      });
    }
  }

  // 排除之后，补丁不能还落在已经不在集合里的资源上
  for (const [i, m] of (manifest.modify ?? []).entries()) {
    if (!resources.has(m.resource) && manifest.resources.some((r) => r.id === m.resource)) {
      issues.push({
        code: ISSUE_CODES.integrationInvalid,
        severity: 'error',
        message: `modify[${i}] 指向被排除的资源：${m.resource}`,
      });
    }
  }

  // 同一 locator 两个不同 pin → 冲突（宁严不松）
  const byLocator = new Map<string, { pin?: string; id: string }[]>();
  for (const res of resources.values()) {
    const parsed = parseSource(res.source);
    if (parsed.kind === 'local' || parsed.kind === 'http') continue;
    const list = byLocator.get(parsed.locator) ?? [];
    list.push({ pin: parsed.pin, id: res.id });
    byLocator.set(parsed.locator, list);
  }
  for (const [locator, entries] of byLocator) {
    const pins = new Set(entries.map((e) => e.pin));
    if (entries.length > 1 && pins.size > 1) {
      issues.push({
        code: ISSUE_CODES.pinConflict,
        severity: 'error',
        message: `${locator} 在不同资源里锁到不同版本：${entries
          .map((e) => `${e.id}@${e.pin ?? '<无>'}`)
          .join(', ')}；把它们钉到同一个版本再打包`,
      });
    }
  }

  // 安装顺序 = 清单顺序。没有依赖边，也没有拓扑排序。
  return { graph: { order: [...resources.keys()], resources, excluded }, issues };
}
