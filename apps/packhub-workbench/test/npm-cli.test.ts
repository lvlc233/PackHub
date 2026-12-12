import { describe, it, expect } from 'vitest';
import { npmCliProposal, parseNpmSpec } from '../npm-cli.ts';

describe('npm CLI 来源识别', () => {
  it('解析 scoped 包与版本，也接受不带版本的输入', () => {
    expect(parseNpmSpec('npm:@larksuite/cli@1.0.101')).toEqual({ name: '@larksuite/cli', version: '1.0.101' });
    expect(parseNpmSpec('npm:@larksuite/cli')).toEqual({ name: '@larksuite/cli', version: undefined });
    expect(parseNpmSpec('npm:')).toBeUndefined();
    expect(parseNpmSpec('npm:bad name@1.0.0')).toBeUndefined();
  });

  it('飞书 CLI 的 bin 映射成 command 部件，版本被钉住', () => {
    const { proposal, issues } = npmCliProposal('npm:@larksuite/cli@1.0.101', {
      version: '1.0.101',
      bin: { 'lark-cli': 'scripts/run.js' },
    });
    expect(issues).toEqual([]);
    expect(proposal).toMatchObject({
      kind: 'command',
      id: 'larksuite-cli',
      from: 'npm:@larksuite/cli@1.0.101',
    });
    expect(proposal?.commands).toEqual([
      expect.objectContaining({ name: 'lark-cli', run: 'scripts/run.js' }),
    ]);
    expect(proposal?.notes.join(' ')).toContain('lark-cli');
    expect(proposal?.summary).toContain('不执行全局安装脚本');
  });

  it('不带版本时用解析到的版本补成 pinned from', () => {
    const { proposal } = npmCliProposal('npm:demo-cli', {
      version: '2.1.0',
      bin: 'bin/cli.js',
    });
    expect(proposal?.from).toBe('npm:demo-cli@2.1.0');
    expect(proposal?.commands[0]?.name).toBe('demo-cli');
    expect(proposal?.commands[0]?.run).toBe('bin/cli.js');
    expect(proposal?.notes.join(' ')).toContain('版本固定为 2.1.0');
  });

  it('没有 bin 的包不能冒充 CLI', () => {
    const { proposal, issues } = npmCliProposal('npm:demo-cli@1.0.0', { version: '1.0.0' });
    expect(proposal).toBeUndefined();
    expect(issues[0]?.code).toBe('npm-cli-bin');
  });
});
