import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configPath, defaultRegistryIndex, listRegistries, upsertRegistry } from '../src/index.ts';

const dirs: string[] = [];
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-cfg-'));
  dirs.push(dir);
  process.env.PACKHUB_HOME = dir;
  return dir;
}

afterEach(() => {
  delete process.env.PACKHUB_HOME;
  delete process.env.PACKHUB_INDEX;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('默认 registry 配置', () => {
  it('PACKHUB_INDEX 优先于配置文件', () => {
    const dir = home();
    writeFileSync(
      configPath(),
      JSON.stringify({ registries: [{ name: 'corp', url: 'https://corp/index.json' }], defaultRegistry: 'corp' }),
      'utf8',
    );
    expect(defaultRegistryIndex()).toBe('https://corp/index.json');
    process.env.PACKHUB_INDEX = 'https://env/index.json';
    expect(defaultRegistryIndex()).toBe('https://env/index.json');
  });

  it('只有一个 registry 时直接用它；没有就返回 undefined', () => {
    const dir = home();
    expect(defaultRegistryIndex()).toBeUndefined();
    writeFileSync(
      configPath(),
      JSON.stringify({ registries: [{ name: 'only', url: 'https://only/index.json' }] }),
      'utf8',
    );
    expect(defaultRegistryIndex()).toBe('https://only/index.json');
    // 只读：读配置不会在 home 里多写出别的文件
    expect(readdirSync(dir)).toEqual(['config.json']);
  });

  it('坏配置按空处理，不炸', () => {
    home();
    writeFileSync(configPath(), '{not json', 'utf8');
    expect(defaultRegistryIndex()).toBeUndefined();
  });

  it('显式登记仓库保留其它字段，只在要求时改默认仓库', () => {
    home();
    writeFileSync(
      configPath(),
      JSON.stringify({
        apiVersion: 'packhub.dev/config/v0',
        registries: [{ name: 'corp', url: 'https://corp/index.json' }],
        defaultRegistry: 'corp',
        extra: { keep: true },
      }),
      'utf8',
    );
    upsertRegistry({ name: 'local', url: 'D:/repo/index.json', mode: 'local', root: 'D:/repo' });
    let raw = JSON.parse(readFileSync(configPath(), 'utf8'));
    expect(raw.defaultRegistry).toBe('corp');
    expect(raw.apiVersion).toBe('packhub.dev/config/v0');
    expect(raw.extra).toEqual({ keep: true });
    expect(raw.registries).toHaveLength(2);
    expect(raw.registries.find((r: { name: string }) => r.name === 'local')).toMatchObject({ mode: 'local', root: 'D:/repo' });

    upsertRegistry({ name: 'local', url: 'D:/repo/index.json', mode: 'local', root: 'D:/repo' }, { setDefault: true });
    raw = JSON.parse(readFileSync(configPath(), 'utf8'));
    expect(raw.registries).toHaveLength(2);
    expect(raw.defaultRegistry).toBe('local');
    expect(defaultRegistryIndex()).toBe('D:/repo/index.json');
    expect(listRegistries().find((r) => r.name === 'local')?.default).toBe(true);
  });
});
