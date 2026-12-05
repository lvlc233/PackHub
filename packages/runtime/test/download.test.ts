import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { download, FetchError, resolveDownloadUrl } from '../src/download.ts';

const BODY = Buffer.from('packhub-integrity-fixture\n'.repeat(64));
const SHA256 = `sha256-${createHash('sha256').update(BODY).digest('base64')}`;

let server: Server;
let base = '';
let work = '';

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'packhub-dl-'));
  server = createServer((req, res) => {
    if (req.url === '/file.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(BODY);
      return;
    }
    if (req.url === '/slow') {
      // 先发头与一小段体，再卡住：fetch 已返回响应，读取阶段被 timeout 打断。
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write(BODY.subarray(0, 8));
      const timer = setTimeout(() => res.end(BODY.subarray(8)), 300);
      res.on('close', () => clearTimeout(timer));
      return;
    }
    if (req.url === '/big') {
      // 分块发，验证上限是按块累计的，而不是只看 content-length。
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write(BODY.subarray(0, 32));
      res.end(BODY.subarray(32));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const addr = server.address();
  if (addr && typeof addr === 'object') base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  rmSync(work, { recursive: true, force: true });
});

describe('resolveDownloadUrl', () => {
  it('npm → registry 元数据地址', () => {
    expect(resolveDownloadUrl('npm:left-pad@1.3.0').url).toBe(
      'https://registry.npmjs.org/left-pad/1.3.0',
    );
  });

  it('github → codeload tar.gz', () => {
    expect(resolveDownloadUrl('github:o/r/skills/x@abc123').url).toBe(
      'https://codeload.github.com/o/r/tar.gz/abc123',
    );
  });

  it('pypi 明确报不支持', () => {
    expect(() => resolveDownloadUrl('pypi:foo@1.0')).toThrow(FetchError);
  });
});

describe('download', () => {
  it('内容与 integrity 匹配时落盘', async () => {
    const dest = join(work, 'a.txt');
    const res = await download(`${base}/file.txt`, dest, SHA256);
    expect(res.integrity).toBe(SHA256);
    expect(readFileSync(dest).equals(BODY)).toBe(true);
  });

  it('integrity 不匹配时抛错且不留下错误文件', async () => {
    const dest = join(work, 'b.txt');
    const wrong = `sha256-${createHash('sha256').update('other').digest('base64')}`;
    await expect(download(`${base}/file.txt`, dest, wrong)).rejects.toThrow(/完整性校验失败/);
    expect(existsSync(dest)).toBe(false);
  });

  it('404 报 http-status', async () => {
    await expect(download(`${base}/missing.txt`, join(work, 'c.txt'))).rejects.toMatchObject({
      code: 'http-status',
    });
  });

  it('慢响应超过 timeoutMs 抛 network 超时且不留半份文件', async () => {
    const dest = join(work, 'slow.bin');
    const err = await download(`${base}/slow`, dest, undefined, { timeoutMs: 50 }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(FetchError);
    expect((err as FetchError).code).toBe('network');
    expect((err as Error).message).toMatch(/超时/);
    expect(existsSync(dest)).toBe(false);
  });

  it('响应体超过 maxBytes 抛 too-large 且不留半份文件', async () => {
    const dest = join(work, 'big.bin');
    const err = await download(`${base}/big`, dest, undefined, { maxBytes: 16 }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(FetchError);
    expect((err as FetchError).code).toBe('too-large');
    expect((err as Error).message).toMatch(/上限/);
    expect(existsSync(dest)).toBe(false);
  });

  it('上限之内照常落盘（maxBytes 与 timeoutMs 显式给足）', async () => {
    const dest = join(work, 'ok.bin');
    const res = await download(`${base}/file.txt`, dest, SHA256, {
      timeoutMs: 5_000,
      maxBytes: BODY.length,
    });
    expect(res.bytes).toBe(BODY.length);
    expect(existsSync(dest)).toBe(true);
  });
});
