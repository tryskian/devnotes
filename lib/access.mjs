import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function pageOrigin(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return url.origin;
  } catch { return null; }
}

export async function loadAccess(directory, port) {
  const path = join(directory, 'access.json');
  try {
    await writeFile(path, `${JSON.stringify({ token: randomBytes(32).toString('hex'), origins: [] })}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  await chmod(path, 0o600);
  const settings = JSON.parse(await readFile(path, 'utf8'));
  if (!/^[a-f0-9]{64}$/.test(settings.token) || !Array.isArray(settings.origins)
    || settings.origins.some((value) => pageOrigin(value) !== value)) {
    throw new Error('Invalid local access settings. Restore access.json from a trusted backup.');
  }
  const local = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const hosts = new Set([...local].map((value) => new URL(value).host));
  const origins = new Set(settings.origins);
  const token = settings.token;
  return {
    token,
    origins: () => [...origins],
    validHost: (request) => hosts.has(request.headers.host),
    localRequest: (request) => !request.headers.origin || local.has(request.headers.origin),
    allowedOrigin: (origin) => !origin || local.has(origin) || origins.has(origin),
    authenticated(request) {
      const value = request.headers.authorization || '';
      const expected = `Bearer ${token}`;
      return Buffer.byteLength(value) === Buffer.byteLength(expected)
        && timingSafeEqual(Buffer.from(value), Buffer.from(expected));
    },
    async update(origin, allow) {
      const next = new Set(origins);
      if (allow) next.add(origin); else next.delete(origin);
      await writeFile(path, `${JSON.stringify({ token, origins: [...next] }, null, 2)}\n`, { mode: 0o600 });
      origins.clear();
      for (const item of next) origins.add(item);
    },
  };
}

export function captureUrl(value, origins) {
  const origin = pageOrigin(value);
  if (!origin || !origins.includes(origin)) throw new Error('Page is not approved for capture.');
  return new URL(value).href;
}

export function localServiceOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || !url.port) {
    throw new Error('DevNotes API must be an HTTP loopback address with an explicit port.');
  }
  // Use a literal loopback address even when the operator supplied localhost.
  return `http://127.0.0.1:${url.port}`;
}
