import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { captureUrl, localServiceOrigin } from '../lib/access.mjs';

test('notebook access requires a capability, approved origin and local host', async (context) => {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const directory = await mkdtemp(join(tmpdir(), 'devnotes-access-'));
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: {...process.env, ANNOTATION_PORT: String(port), ANNOTATION_DATA_DIR: directory},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  context.after(async () => {
    child.kill();
    if (child.exitCode === null) await once(child, 'exit');
    await rm(directory, {recursive: true, force: true});
  });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('server exited'); })]);
  const {token} = JSON.parse(await readFile(join(directory, 'access.json'), 'utf8'));
  assert.equal((await stat(join(directory, 'access.json'))).mode & 0o777, 0o600);
  const auth = {Authorization: `Bearer ${token}`};
  const page = 'http://127.0.0.1:4331';
  const raw = (path, headers) => new Promise((resolve, reject) => {
    const req = httpRequest(`${origin}${path}`, {headers}, (res) => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject); req.end();
  });
  assert.equal((await fetch(`${origin}/api/notes`)).status, 401);
  assert.equal((await fetch(`${origin}/api/notes`, {headers:{Authorization:'Bearer wrong'}})).status, 401);
  assert.equal(await raw('/api/notes', {...auth, Host:'untrusted.example'}), 403);
  for (const method of ['GET', 'DELETE', 'OPTIONS']) {
    const denied = await fetch(`${origin}/api/notes`, {method, headers:{...auth, Origin:'https://untrusted.example'}});
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
  }
  const dashboard = await fetch(`${origin}/`, {headers:{Origin:page}});
  assert.equal(dashboard.status, 403);
  assert.ok(!(await dashboard.text()).includes(token));
  const crossSite = await fetch(`${origin}/`, {headers:{'Sec-Fetch-Site':'cross-site'}});
  assert.equal(crossSite.status, 403);
  const script = await fetch(`${origin}/client.js`);
  assert.ok(!(await script.text()).includes(token));
  const allow = await fetch(`${origin}/api/access`, {method:'POST', headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({origin:page})});
  assert.equal(allow.status, 200);
  const allowed = await fetch(`${origin}/api/notes`, {headers:{...auth,Origin:page}});
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('access-control-allow-origin'), page);
  assert.equal((await fetch(`${origin}/api/notes`, {headers:{Origin:page}})).status, 401);
  assert.equal((await fetch(`${origin}/api/access`, {headers:{...auth,Origin:page}})).status, 403);
  const preflight = await fetch(`${origin}/api/notes`, {method:'OPTIONS',headers:{Origin:page,'Access-Control-Request-Method':'DELETE','Access-Control-Request-Headers':'Authorization'}});
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /Authorization/);
  await fetch(`${origin}/api/access`, {method:'DELETE',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({origin:page})});
  assert.equal((await fetch(`${origin}/api/notes`, {headers:{...auth,Origin:page}})).status, 403);
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'access.json'), 'utf8')).origins, []);
});

test('capture only accepts approved HTTP origins', () => {
  const allowed = ['http://127.0.0.1:4331'];
  assert.equal(captureUrl('http://127.0.0.1:4331/work/', allowed), 'http://127.0.0.1:4331/work/');
  for (const value of ['file:///tmp/example.png', 'http://untrusted.example/', 'http://127.0.0.1:9999/', 'http://user:pass@127.0.0.1:4331/']) {
    assert.throws(() => captureUrl(value, allowed));
  }
});

test('capture credentials only go to a literal loopback service', () => {
  assert.equal(localServiceOrigin('http://localhost:4347'), 'http://127.0.0.1:4347');
  for (const value of ['https://external.example:4347', 'http://external.example:4347', 'http://127.0.0.1:4347/redirect', 'http://user:pass@127.0.0.1:4347', 'file:///tmp/notes', 'http://127.0.0.1:4347?target=remote']) {
    assert.throws(() => localServiceOrigin(value));
  }
});
