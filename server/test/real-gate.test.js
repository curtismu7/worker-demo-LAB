import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { installNetguard } from '../src/netguard.js';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';

// /api/auth/real/start and /api/auth/real/credentials reach PingFederate. They must answer 409 mock_mode in Mock
// BEFORE any network access, even when PingFederate is configured; in Real (MODE=local) they still work.
const PF = { PF_AUTH_CLIENT_ID: 'c', PF_AUTH_CLIENT_SECRET: 's', PF_AUTH_REDIRECT_URI: 'http://127.0.0.1/cb' };
const post = (app, url, body = {}) => request(app).post(url).set('Origin', 'http://127.0.0.1').set('Host', '127.0.0.1').send(body);

describe('real sign-in routes are gated by the current mode', () => {
  let stub; let hits; let pfUrl; let guard;
  beforeAll(async () => {
    hits = [];
    stub = http.createServer((req, res) => {
      hits.push(`${req.method} ${req.url}`);
      res.setHeader('content-type', 'application/json');
      if (req.url.startsWith('/.well-known/')) return res.end(JSON.stringify({ authorization_endpoint: `${pfUrl}/as/authorization.oauth2`, token_endpoint: `${pfUrl}/as/token.oauth2` }));
      return res.end(JSON.stringify({ id: 'flow123456', status: 'USERNAME_PASSWORD_REQUIRED' }));
    });
    await new Promise((r) => stub.listen(0, '127.0.0.1', r));
    pfUrl = `http://127.0.0.1:${stub.address().port}`;
    guard = installNetguard();
  });
  afterAll(async () => { guard.restore(); await new Promise((r) => stub.close(r)); });

  it('Mock: both routes answer 409 mock_mode with zero network attempts, even with PingFederate configured and reachable', async () => {
    // A name the netguard would refuse and record, and a loopback stub it would let through: neither may be touched.
    for (const url of ['http://pf.example.invalid', pfUrl]) {
      hits.length = 0; guard.attempts.length = 0;
      const app = createApp({ cfg: config({ MODE: 'mock', PF_URL: url, ...PF }) });
      expect((await request(app).get('/api/info')).body.realAvailable).toBe(true); // the gate is the mode, not availability
      const start = await post(app, '/api/auth/real/start');
      const creds = await post(app, '/api/auth/real/credentials', { username: 'u', password: 'p' });
      expect([start.status, creds.status]).toEqual([409, 409]);
      expect(start.body.error).toBe('mock_mode'); expect(creds.body.error).toBe('mock_mode');
      expect(guard.attempts).toEqual([]);
      expect(hits).toEqual([]);
    }
  });

  it('Mock switched to Real at run time: the routes open; back to Mock they close again', async () => {
    const app = createApp({ cfg: config({ MODE: 'mock', PF_URL: pfUrl, ...PF }) });
    expect((await post(app, '/api/auth/real/start')).status).toBe(409);
    expect((await post(app, '/api/mode', { source: 'real' })).status).toBe(200);
    expect((await post(app, '/api/auth/real/start')).status).toBe(200);
    expect((await post(app, '/api/mode', { source: 'mock' })).status).toBe(200);
    expect((await post(app, '/api/auth/real/start')).status).toBe(409);
  });

  it('Real: start reaches PingFederate (the loopback stub) and returns the flow status', async () => {
    hits.length = 0;
    const app = createApp({ cfg: config({ MODE: 'local', PF_URL: pfUrl, ...PF }) });
    const res = await post(app, '/api/auth/real/start');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, status: 'USERNAME_PASSWORD_REQUIRED' });
    expect(hits.length).toBe(2);
  });

  it('Real: credentials without a started sign-in still reach the sign-in code (409 no_run), not the mock gate', async () => {
    const app = createApp({ cfg: config({ MODE: 'local', PF_URL: pfUrl, ...PF }) });
    const res = await post(app, '/api/auth/real/credentials', { username: 'u', password: 'p' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('no_run');
  });

  it('Real but PingFederate not configured: still the existing 409 conflict, not mock_mode', async () => {
    const app = createApp({ cfg: config({ MODE: 'local' }) });
    const res = await post(app, '/api/auth/real/start');
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('conflict');
  });
});
