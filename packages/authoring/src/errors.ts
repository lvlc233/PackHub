// 作者面的问题：每条都要能指到「文件 / 行 / 字段 / 修法」。
// G3 的 probes.json 直接断言这四样，所以这里不写自由文案。

export interface AuthorIssue {
  code: string;
  /** 相对包目录的文件名（通常是 pack.yaml） */
  file: string;
  /** 1 起的行号；指不到具体行时用 1 */
  line: number;
  /** 作者能认的字段：bogus / ownerOverride / transport / commands[0].run / from / needs … */
  field: string;
  message: string;
  /** 给作者照做的下一步；可以省略 */
  fix?: string;
  severity: 'error' | 'warning';
}

export class IssueList {
  readonly items: AuthorIssue[] = [];

  add(issue: Omit<AuthorIssue, 'severity'> & { severity?: 'error' | 'warning' }): void {
    this.items.push({ severity: 'error', ...issue });
  }

  error(issue: Omit<AuthorIssue, 'severity'>): void {
    this.add({ ...issue, severity: 'error' });
  }

  warn(issue: Omit<AuthorIssue, 'severity'>): void {
    this.add({ ...issue, severity: 'warning' });
  }

  get errors(): AuthorIssue[] {
    return this.items.filter((i) => i.severity === 'error');
  }

  get warnings(): AuthorIssue[] {
    return this.items.filter((i) => i.severity === 'warning');
  }

  get ok(): boolean {
    return this.errors.length === 0;
  }
}
