// 检查上游更新：只比对 pin 与最新版本，不改文件；单项失败不影响其它项。

import { describe, expect, it } from 'vitest';
import { checkUpstream, parseOrigin } from '../upstream.ts';

const SHA_OLD = '344e1265eb8e49525a91340dd59dd67fccfc031c';
const SHA_NEW = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('parseOrigin', () => {
  it('解析 github 与 npm 的 pin', () => {
    expect(parseOrigin(`github:o/r/skills/x@${SHA_OLD}`)).toEqual({ kind: 'github', target: 'o/r/skills/x', pin: SHA_OLD });
    expect(parseOrigin('npm:@scope/pkg@1.2.3')).toEqual({ kind: 'npm', target: '@scope/pkg', pin: '1.2.3' });
    expect(parseOrigin('github:o/r@main')).toBeUndefined();
    expect(parseOrigin('./resources/skills/x')).toBeUndefined();
  });
});

describe('checkUpstream', () => {
  it('github commit 变化时报告 outdated', async () => {
    const statuses = await checkUpstream(
      [{ id: 'x', origin: `github:o/r/skills/x@${SHA_OLD}` }],
      { json: async () => ({ sha: SHA_NEW }) },
    );
    expect(statuses).toHaveLength(1);
    expect(statuses[0]!.outdated).toBe(true);
    expect(statuses[0]!.latest).toBe(SHA_NEW);
    expect(statuses[0]!.pinned).toBe(SHA_OLD);
  });

  it('github commit 相同时不报告更新', async () => {
    const statuses = await checkUpstream(
      [{ id: 'x', origin: `github:o/r/skills/x@${SHA_OLD}` }],
      { json: async () => ({ commit: { sha: SHA_OLD } }) },
    );
    expect(statuses[0]!.outdated).toBe(false);
  });

  it('github 短 pin 按前 7 位比对', async () => {
    const statuses = await checkUpstream(
      [{ id: 'x', origin: `github:o/r/skills/x@${SHA_OLD.slice(0, 7)}` }],
      { json: async () => ({ sha: SHA_OLD }) },
    );
    expect(statuses[0]!.outdated).toBe(false);
  });

  it('npm 版本变化时报告 outdated', async () => {
    const statuses = await checkUpstream(
      [{ id: 'y', origin: 'npm:@scope/pkg@1.2.3' }],
      { json: async () => ({ version: '1.3.0' }) },
    );
    expect(statuses[0]!.outdated).toBe(true);
    expect(statuses[0]!.latest).toBe('1.3.0');
  });

  it('单项失败记录 error，不拖垮其它项', async () => {
    const statuses = await checkUpstream(
      [
        { id: 'bad', origin: 'github:o/r/x@main' },
        { id: 'net', origin: 'github:o/r/y@' + SHA_OLD },
        { id: 'ok', origin: 'npm:pkg@1.0.0' },
      ],
      {
        json: async (url) => {
          if (url.includes('registry.npmjs.org')) return { version: '1.0.0' };
          if (url.includes('api.github.com')) return { sha: SHA_OLD };
          throw new Error('network down');
        },
      },
    );
    expect(statuses.map((s) => s.id)).toEqual(['bad', 'net', 'ok']);
    expect(statuses[0]!.error).toContain('格式不支持');
    expect(statuses[1]!.error).toBeUndefined();
    expect(statuses[1]!.outdated).toBe(false);
    expect(statuses[2]!.outdated).toBe(false);
  });

  it('网络异常单独立 error，后续项照常检查', async () => {
    let calls = 0;
    const statuses = await checkUpstream(
      [
        { id: 'fail', origin: 'npm:pkg-a@1.0.0' },
        { id: 'ok', origin: 'npm:pkg-b@1.0.0' },
      ],
      {
        json: async () => {
          calls += 1;
          if (calls === 1) throw new Error('network down');
          return { version: '1.1.0' };
        },
      },
    );
    expect(statuses[0]!.error).toContain('network down');
    expect(statuses[1]!.outdated).toBe(true);
  });
});
