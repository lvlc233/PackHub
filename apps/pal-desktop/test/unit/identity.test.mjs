// 身份标记：纯函数、确定性、一个宿主一个字母组合、不联网。
// 取代旧的 cover.test.mjs（随机几何封面已删除，见 docs/design-system.md §3.2）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFirst, pick } from './_helpers.mjs';

const CANDIDATES = ['renderer/components/monogram.js', 'renderer/monogram.js'];

async function monogramModule() {
  const { mod, picked } = await loadFirst(CANDIDATES);
  const monogram = pick(mod, 'monogram', { modulePath: picked });
  return { mod, picked, monogram };
}

test('monogram：同一个宿主两次输出一致', async () => {
  const { monogram, picked } = await monogramModule();
  const a = monogram('dsh');
  const b = monogram('dsh');
  assert.equal(typeof a, 'string', `${picked}: monogram 应返回字符串`);
  assert.equal(a, b, '同一宿主两次渲染必须完全一致（不允许 Math.random/时间戳参与）');
});

test('monogram：七个宿主给出互不相同的字母组合', async () => {
  const { monogram } = await monogramModule();
  const hosts = ['dsh', 'claude-code', 'codex', 'opencode', 'workbody', 'hermes', 'antigravity'];
  const marks = hosts.map((h) => monogram(h).replace(/<[^>]+>/g, '').trim());
  assert.equal(new Set(marks).size, hosts.length, `宿主的字母组合不应重复，实际 ${marks.join('/')}`);
  for (const mark of marks) assert.match(mark, /^[A-Z0-9?]{1,3}$/, `字母组合应是大写短标记，实际 ${mark}`);
});

test('monogram：未知/空宿主有稳定兜底', async () => {
  const { monogram } = await monogramModule();
  const unknown = monogram('some-other-harness');
  assert.equal(unknown, monogram('some-other-harness'));
  assert.match(unknown.replace(/<[^>]+>/g, '').trim(), /^.{1,3}$/);
  assert.ok(!/NaN|undefined|null/.test(unknown), '兜底不应出现 NaN/undefined/null');
  const empty = monogram('');
  assert.match(empty, /class="tile"/, '空宿主也要渲染 tile');
});

test('monogram：自包含标记，不引用网络资源，带可访问属性', async () => {
  const { monogram } = await monogramModule();
  const html = monogram('claude-code');
  assert.match(html, /^<span[\s>]/, '输出应是内联 span');
  assert.match(html, /class="tile"/);
  assert.match(html, /data-harness="claude-code"/);
  assert.match(html, /aria-hidden="true"/, '纯装饰标记应 aria-hidden，名称由旁边的文本承担');
  assert.doesNotMatch(html, /(?:href|src)\s*=\s*["']https?:/i, '不得引用网络资源');
  assert.doesNotMatch(html, /url\(\s*["']?https?:/i, '不得引用网络资源');
});
