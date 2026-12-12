// 仓库自身的策略：公开仓库只收 public；私有仓库允许 private/unlisted/internal。
// 这是仓库级声明，不靠"发布时忘了传参"来区分，发布端和索引门禁读同一份。

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const REGISTRY_POLICY_FILE = '.packhub-registry.json';
export const REGISTRY_POLICY_API_VERSION = 'packhub.dev/registry-policy/v0';

export type RegistryVisibility = 'public' | 'private';

export interface RegistryPolicy {
  apiVersion: typeof REGISTRY_POLICY_API_VERSION;
  visibility: RegistryVisibility;
}

export interface RegistryPolicyResult {
  ok: boolean;
  policy: RegistryPolicy;
  errors: string[];
}

export const PUBLIC_REGISTRY_POLICY: RegistryPolicy = {
  apiVersion: REGISTRY_POLICY_API_VERSION,
  visibility: 'public',
};

export function readRegistryPolicy(root: string): RegistryPolicyResult {
  const file = join(root, REGISTRY_POLICY_FILE);
  if (!existsSync(file)) return { ok: true, policy: PUBLIC_REGISTRY_POLICY, errors: [] };
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as Partial<RegistryPolicy>;
    if (data.apiVersion !== REGISTRY_POLICY_API_VERSION) {
      return {
        ok: false,
        policy: PUBLIC_REGISTRY_POLICY,
        errors: [`${REGISTRY_POLICY_FILE}: apiVersion 必须是 ${REGISTRY_POLICY_API_VERSION}`],
      };
    }
    if (data.visibility !== 'public' && data.visibility !== 'private') {
      return {
        ok: false,
        policy: PUBLIC_REGISTRY_POLICY,
        errors: [`${REGISTRY_POLICY_FILE}: visibility 只能是 public 或 private`],
      };
    }
    return { ok: true, policy: { apiVersion: REGISTRY_POLICY_API_VERSION, visibility: data.visibility }, errors: [] };
  } catch (err) {
    return {
      ok: false,
      policy: PUBLIC_REGISTRY_POLICY,
      errors: [`${REGISTRY_POLICY_FILE} 不是合法 JSON：${(err as Error).message}`],
    };
  }
}

/** 显式写/改仓库策略。只允许这两个值，调用方负责路径边界。 */
export function writeRegistryPolicy(root: string, visibility: RegistryVisibility): void {
  const policy: RegistryPolicy = { apiVersion: REGISTRY_POLICY_API_VERSION, visibility };
  writeFileSync(join(root, REGISTRY_POLICY_FILE), `${JSON.stringify(policy, null, 2)}\n`, 'utf8');
}

/** 私有仓库收所有可见性；公开仓库只收 public。没写 visibility 的包按 private 处理。 */
export function registryAccepts(policy: RegistryPolicy, visibility: string | undefined): boolean {
  return policy.visibility === 'private' || (visibility ?? 'private') === 'public';
}
