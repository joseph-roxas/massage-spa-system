import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { app, loggedIn } from './helpers';

const PASSWORD = 'correct horse battery'; // the helper's default login
const CODE = 'test-4821';

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare(`DELETE FROM vault_code`), env.DB.prepare(`DELETE FROM audit_log WHERE entity = 'vault_code'`)]);
});

describe('Vault Code', () => {
  it('shows the code to the owner and the Receptionist after their own password', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    expect(await (await desk.get('/vault')).json()).toEqual({ updatedAt: null, ready: true });
    expect((await desk.post('/vault/reveal', { password: PASSWORD })).status).toBe(404);

    expect((await admin.send('PUT', '/vault', { code: CODE })).status).toBe(200);
    const about = await (await desk.get('/vault')).text();
    expect(about).not.toContain(CODE);
    for (const who of [admin, desk]) {
      const res = await who.post('/vault/reveal', { password: PASSWORD });
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({ code: CODE });
    }

    const wrong = await desk.post('/vault/reveal', { password: 'not it' });
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).not.toContain(CODE);

    const { log } = (await (await admin.get('/vault/log')).json()) as { log: { what: string }[] };
    expect(log.map((l) => l.what)).toEqual(['wrong_password', 'viewed', 'viewed', 'changed']);
  });

  it('never stores or logs the readable code', async () => {
    const admin = await loggedIn('super_admin');
    await admin.send('PUT', '/vault', { code: CODE });
    await admin.post('/vault/reveal', { password: PASSWORD });
    const saved = await env.DB.prepare(`SELECT * FROM vault_code`).all();
    const logged = await env.DB.prepare(`SELECT * FROM audit_log WHERE entity = 'vault_code'`).all();
    expect(saved.results).toHaveLength(1);
    expect(logged.results).toHaveLength(2);
    for (const text of [JSON.stringify(saved.results), JSON.stringify(logged.results)]) {
      expect(text).not.toContain(CODE);
      expect(text).not.toContain(btoa(CODE));
    }
  });

  it('lets only the owner change it or see who looked', async () => {
    const desk = await loggedIn('receptionist');
    expect((await desk.send('PUT', '/vault', { code: CODE })).status).toBe(403);
    expect((await desk.get('/vault/log')).status).toBe(403);
    expect((await app.request('https://spa.test/api/v1/vault', {}, env)).status).toBe(401);
  });

  it('says so when the key is missing or has changed', async () => {
    const admin = await loggedIn('super_admin');
    await admin.send('PUT', '/vault', { code: CODE });
    const ask = (method: string, path: string, body: unknown, key: string | undefined) =>
      app.request(`https://spa.test/api/v1${path}`, { method, headers: { cookie: admin.cookie!, 'content-type': 'application/json' }, body: JSON.stringify(body) }, { ...env, VAULT_KEY: key });
    const about = await app.request('https://spa.test/api/v1/vault', { headers: { cookie: admin.cookie! } }, { ...env, VAULT_KEY: undefined });
    expect(await about.json()).toMatchObject({ ready: false });
    expect((await ask('PUT', '/vault', { code: CODE }, undefined)).status).toBe(503);
    expect((await ask('POST', '/vault/reveal', { password: PASSWORD }, undefined)).status).toBe(503);
    expect((await ask('POST', '/vault/reveal', { password: PASSWORD }, 'another-key-another-key-another-key')).status).toBe(409);
  });
});
