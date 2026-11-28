import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { once } from 'node:events';

async function freePort() { const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port; }
const devnotesPort = await freePort();
const targetPort = await freePort();
const devnotesOrigin = `http://127.0.0.1:${devnotesPort}`;
const targetOrigin = `http://127.0.0.1:${targetPort}`;
const executablePath = process.env.DEVNOTES_CHROMIUM_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dataDirectory = await mkdtemp(join(tmpdir(), 'devnotes-external-page-'));

const child = spawn(process.execPath, ['server.mjs'], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env,
    ANNOTATION_PORT: String(devnotesPort),
    ANNOTATION_DATA_DIR: dataDirectory,
  },
  stdio: 'ignore',
});
const target = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html><html><head><title>External keyboard canvas</title></head><body><main><h1>Outside the portfolio</h1><p>Interactive host fixture.</p></main><script>addEventListener('keydown',event=>{if(event.key===' ')event.preventDefault();});</script></body></html>`);
});
await new Promise((resolve) => target.listen(targetPort, '127.0.0.1', resolve));

async function waitForServer() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { if ((await fetch(`${devnotesOrigin}/health`)).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('DevNotes test server did not start');
}

let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath });
  await waitForServer();
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  await page.goto(devnotesOrigin, { waitUntil: 'networkidle' });
  await page.locator('#access-origin').fill(targetOrigin);
  await page.getByRole('button', {name:'Allow site', exact:true}).click();
  await page.waitForFunction((origin) => document.querySelector('#access-list').textContent.includes(origin), targetOrigin);
  const loader = await page.getByRole('link', {name:'Load DevNotes', exact:true}).getAttribute('href');
  const {token} = JSON.parse(await readFile(join(dataDirectory, 'access.json'), 'utf8'));
  await page.goto(targetOrigin, { waitUntil: 'networkidle' });
  const unauthenticated = await page.evaluate(async (origin) => (await fetch(origin+'/api/notes')).status, devnotesOrigin);
  assert.equal(unauthenticated, 401);
  await page.evaluate((bookmarklet) => { location.href = bookmarklet; }, loader);
  await page.waitForFunction(() => window.__devNotes && document.querySelector('#devnotes').shadowRoot.querySelector('.count').textContent === '0');
  const preferences = await page.evaluate(async ({origin,token}) => {
    const response = await fetch(origin+'/api/preferences', {headers:{Authorization:'Bearer '+token}});
    return response.status;
  }, {origin:devnotesOrigin, token});
  assert.equal(preferences, 200);
  await page.waitForFunction(() => Boolean(window.__devNotes));
  await page.locator('#devnotes').evaluate((host) => {
    const root = host.shadowRoot;
    root.querySelector('.editor').hidden = false;
    root.querySelector('#lia-note').focus();
  });
  await page.keyboard.type('spaces stay inside devnotes');
  const value = await page.locator('#devnotes').evaluate((host) => host.shadowRoot.querySelector('#lia-note').value);
  assert.equal(value, 'spaces stay inside devnotes');

  await page.addScriptTag({ url: `${devnotesOrigin}/beta3.js` });
  await page.waitForFunction(() => window.__devNotesBeta3?.state().layers > 0);
  const beta3 = await page.evaluate(() => window.__devNotesBeta3.state());
  assert.ok(beta3.layers > 0);
  assert.equal(beta3.sourceUrl, `${targetOrigin}/`);

  console.log(JSON.stringify({ authenticatedLoader: true, approvedOrigin: true, unauthenticatedBlocked: true, spaces: true, beta3Layers: beta3.layers, sourceUrl: beta3.sourceUrl }, null, 2));
} finally {
  await browser?.close();
  target.close();
  child.kill();
  if(child.exitCode===null)await once(child,'exit');
  await rm(dataDirectory, { recursive: true, force: true });
}
