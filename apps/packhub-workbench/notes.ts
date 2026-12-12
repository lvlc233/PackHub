import { createHash } from 'node:crypto';

/** 轻量「创建 md」：用户给的是显示名（可中文、可改），id 是系统 slug（ASCII、稳定）。 */
export interface NewNote {
  id: string;
  name: string;
  file: string;
  text: string;
}

function noteSlug(value: string): string {
  // 中文等非 ASCII 名字压不出合法 id，回退到 note；调用方在 hash 里保留唯一性。
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'note';
}

/** 显示名原样保留在正文 H1；id 从名字 slug，时间+随机进 hash 保证每次新建都不覆盖。 */
export function newNote(name: string, content: string, now = Date.now(), salt = Math.random().toString(36).slice(2)): NewNote {
  const cleanName = String(name ?? '').trim().slice(0, 120) || '未命名资料';
  const cleanContent = String(content ?? '').slice(0, 200_000);
  const seed = `${cleanName}\n${cleanContent}\n${now}\n${salt}`;
  const tag = createHash('sha1').update(seed).digest('hex').slice(0, 7);
  const id = `${noteSlug(cleanName)}-${tag}`;
  const text = cleanContent.trim() ? `# ${cleanName}\n\n${cleanContent.trim()}\n` : `# ${cleanName}\n`;
  return { id, name: cleanName, file: `${id}.md`, text };
}

/** 改显示名：只重写正文 H1，保留其余内容；id 与文件名都不动。 */
export function renameNoteText(text: string, name: string): string {
  const cleanName = String(name ?? '').trim().slice(0, 120) || '未命名资料';
  const lines = String(text ?? '').split(/\r?\n/);
  if (lines[0]?.startsWith('# ')) lines[0] = `# ${cleanName}`;
  else lines.unshift(`# ${cleanName}`);
  return lines.join('\n');
}
