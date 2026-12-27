import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function fixture(name, url) {
  const path = resolve(repoRoot, 'tmp', 'compat-fixtures', name);
  try { return await readFile(path, 'utf8'); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const source = await response.text();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, source);
  return source;
}

export async function browserHarness() {
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (pathname === '/') {
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end('<!doctype html><title>p5.export compatibility</title>');
        return;
      }
      const path = resolve(repoRoot, `.${pathname}`);
      if (!path.startsWith(`${repoRoot}/`)) throw new Error('Invalid path');
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };
      res.setHeader('content-type', types[extname(path)] || 'application/octet-stream');
      res.end(await readFile(path));
    } catch {
      res.statusCode = 404;
      res.end('Not found');
    }
  });
  await new Promise((resolveReady, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveReady);
  });
  let browser;
  try {
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
    try {
      browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    } catch (error) {
      if (executablePath || process.platform !== 'darwin') throw error;
      browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    }
  } catch (error) {
    server.close();
    throw error;
  }
  return {
    browser,
    url: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await browser.close();
      await new Promise(resolveClose => server.close(resolveClose));
    }
  };
}
