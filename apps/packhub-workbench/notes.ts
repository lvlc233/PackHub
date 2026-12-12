import { createHash } from 'node:crypto';

/** 轻量「随手记」：一段文字落成一个 md 资源。标题只用来命名，类型固定是 doc。 */
export interface NewNote {
  id: string;
  file: string;
  text: string;
  title: string;
}

function noteSlug(value: string): string {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'note';
}

/** 同一标题+内容也每次拿到不同 id，避免覆盖；时间+随机量进哈希，不依赖调用方协调。 */
export function newNote(title: string, content: string, now = Date.now(), salt = Math.random().toString(36).slice(2)): NewNote {
  const cleanTitle = String(title ?? '').trim().slice(0, 120);
  const cleanContent = String(content ?? '').slice(0, 200_000);
  const seed = `${cleanTitle}\n${cleanContent}\n${now}\n${salt}`;
  const tag = createHash('sha1').update(seed).digest('hex').slice(0, 7);
  const id = `${noteSlug(cleanTitle)}-${tag}`;
  const heading = cleanTitle || '随手记';
  const text = cleanContent.trim() ? `# ${heading}\n\n${cleanContent.trim()}\n` : `# ${heading}\n`;
  return { id, file: `${id}.md`, text, title: heading };
}
