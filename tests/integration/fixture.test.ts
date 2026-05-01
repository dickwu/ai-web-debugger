import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { start, type FixtureHandle } from '../fixtures/debug-site/server.js';

// PNG magic bytes: \x89 P N G \r \n \x1a \n
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('debug-site fixture', () => {
  let fixture: FixtureHandle;

  beforeAll(async () => {
    fixture = await start({ port: 0 }); // OS assigns a random free port
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it('GET /api/ok returns 200 with correct JSON', async () => {
    const res = await fetch(`${fixture.url}/api/ok`);
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; data: { id: number } };
    expect(body.ok).toBe(true);
    expect(body.data.id).toBe(42);
  });

  it('GET /api/fail returns 500', async () => {
    const res = await fetch(`${fixture.url}/api/fail`);
    expect(res.status).toBe(500);
    const body = await res.json() as { error: string; message: string };
    expect(body.error).toBe('bad_things');
  });

  it('GET /api/secret body contains the four redactor-target keys', async () => {
    const res = await fetch(`${fixture.url}/api/secret`);
    expect(res.status).toBe(200);
    const body = await res.json() as {
      token: string;
      user: string;
      apiKey: string;
      payment: { password: string };
    };
    expect(body).toHaveProperty('token');
    expect(body).toHaveProperty('user');
    expect(body).toHaveProperty('apiKey');
    expect(body.payment).toHaveProperty('password');
  });

  it('GET /api/binary returns image/png with PNG magic bytes', async () => {
    const res = await fetch(`${fixture.url}/api/binary`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/png');
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 8)).toEqual(PNG_MAGIC);
  });

  it('GET /api/large returns more than 2 MB', async () => {
    const res = await fetch(`${fixture.url}/api/large`);
    expect(res.status).toBe(200);
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.byteLength).toBeGreaterThan(2 * 1024 * 1024);
  });

  it('all responses include X-Fixture: debug-site header', async () => {
    const res = await fetch(`${fixture.url}/api/ok`);
    expect(res.headers.get('x-fixture')).toBe('debug-site');
  });

  it('GET / returns 200 HTML', async () => {
    const res = await fetch(`${fixture.url}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
  });

  it('GET /static/api.json returns the static JSON artifact', async () => {
    const res = await fetch(`${fixture.url}/static/api.json`);
    expect(res.status).toBe(200);
    const body = await res.json() as { hello: string };
    expect(body.hello).toBe('world');
  });
});
