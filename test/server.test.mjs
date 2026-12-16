import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

delete process.env.SMARTSPECTRA_API_KEY;
const { server } = await import('../server.mjs');
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const post = (path, body) => fetch(base + path, { method: 'POST', body: JSON.stringify(body) });

test('serves the game page', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Before we turn anything on/);
});

test('camera / clip need explicit consent', async () => {
  assert.equal((await post('/start', { source: 'camera' })).status, 403);
  assert.equal((await post('/start', { source: 'file', clip: 'x.mp4' })).status, 403);
});

test('path traversal is refused', async () => {
  const r = await fetch(base + '/..%2fserver.mjs');
  assert.equal(r.status, 404);
});

test('simulated mode streams frames over SSE without a key', async () => {
  const frames = await new Promise((resolve, reject) => {
    const got = [];
    const req = http.get(base + '/events', (res) => {
      res.setEncoding('utf8');
      let buf = '';
      res.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          if (block.startsWith('event: hello')) {
            assert.match(block, /"hasKey":false/);
            post('/start', { source: 'sim' });
          }
          if (block.startsWith('event: frame')) {
            got.push(JSON.parse(block.split('data: ')[1]));
            if (got.length === 3) { req.destroy(); resolve(got); }
          }
        }
      });
    });
    req.on('error', (e) => { if (got.length < 3) reject(e); });
    setTimeout(() => reject(new Error('timeout')), 5000);
  });
  assert.equal(frames[0].simulated, true);
  assert.ok(frames[2].breathTrace.length > 0);
  await post('/stop', {});
});
