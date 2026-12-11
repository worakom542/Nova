'use strict';

// Run with:  npm test      (needs no Discord token and no internet)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { Store } = require('../src/store');
const { KeyService } = require('../src/keys');
const { createApi } = require('../src/api');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-key-test-'));
const payloadFile = path.join(tmp, 'payload.lua');
fs.writeFileSync(payloadFile, 'print("hello from the protected script")');

const cfg = {
  keyPrefix: 'NOVA',
  freeKeyHours: 24,
  getKeyCooldownMinutes: 60,
  requireHwid: true,
  hwidResetCooldownHours: 24,
  hwidResetsPerMonth: 2,
  rateLimitPerMinute: 30,
  failLimit: 4,
  trustProxy: false,
  serveScript: true,
  payloadFile,
};

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  ok   ${name}`);
    })
    .catch((err) => {
      console.error(`  FAIL ${name}\n       ${err.message}`);
      process.exitCode = 1;
    });
}

function get(port, urlPath) {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      })
      .on('error', reject);
  });
}

(async () => {
  const file = path.join(tmp, 'db.json');
  const store = new Store(file);
  const keys = new KeyService(store, cfg);
  const HWID_A = 'device-aaaaaaaa';
  const HWID_B = 'device-bbbbbbbb';

  console.log('keys');
  await test('keys look like NOVA-XXXX-XXXX-XXXX-XXXX and are unique', () => {
    const seen = new Set();
    for (let i = 0; i < 500; i += 1) {
      const k = keys.createKey({ hours: 1 }).key;
      assert.match(k, /^NOVA(-[A-HJ-NP-Z2-9]{4}){4}$/);
      assert.ok(!seen.has(k));
      seen.add(k);
    }
  });

  await test('/getkey gives one key, and the same one again while it is active', () => {
    const a = keys.issueFreeKey('user1');
    assert.ok(a.ok && !a.existing);
    const b = keys.issueFreeKey('user1');
    assert.ok(b.ok && b.existing);
    assert.strictEqual(a.record.key, b.record.key);
  });

  await test('a new free key respects the cooldown after the old one expired', () => {
    const first = keys.activeKeyOf('user1');
    first.expiresAt = Date.now() - 1000; // expire it
    const again = keys.issueFreeKey('user1');
    assert.strictEqual(again.ok, false);
    assert.strictEqual(again.reason, 'cooldown');
    keys.user('user1').lastFreeAt = 0; // pretend the cooldown is over
    assert.ok(keys.issueFreeKey('user1').ok);
  });

  await test('validate: ok, binds the device, rejects another device', () => {
    const rec = keys.createKey({ hours: 5, ownerId: 'user2' });
    const ok = keys.validate(rec.key.toLowerCase(), HWID_A);
    assert.ok(ok.ok);
    assert.ok(ok.expires > Date.now() / 1000);
    assert.ok(rec.hwid && rec.hwid !== HWID_A, 'the device id is stored hashed');
    assert.ok(keys.validate(rec.key, HWID_A).ok);
    const other = keys.validate(rec.key, HWID_B);
    assert.strictEqual(other.reason, 'hwid_mismatch');
  });

  await test('validate: wrong, empty and missing-device cases', () => {
    assert.strictEqual(keys.validate('NOVA-NOPE', HWID_A).reason, 'invalid');
    assert.strictEqual(keys.validate('', HWID_A).reason, 'missing');
    const rec = keys.createKey({ hours: 1 });
    assert.strictEqual(keys.validate(rec.key, '').reason, 'hwid_required');
  });

  await test('validate: expired key is rejected', () => {
    const rec = keys.createKey({ hours: 1 });
    rec.expiresAt = Date.now() - 5000;
    assert.strictEqual(keys.validate(rec.key, HWID_A).reason, 'expired');
  });

  await test('start-on-first-use keys begin counting at the first check', () => {
    const rec = keys.createKey({ hours: 2, startOnFirstUse: true });
    assert.strictEqual(rec.expiresAt, null);
    const res = keys.validate(rec.key, HWID_A);
    assert.ok(res.ok);
    assert.ok(rec.expiresAt > Date.now() + 1.9 * 3600e3 && rec.expiresAt < Date.now() + 2.1 * 3600e3);
  });

  await test('lifetime keys never expire and can not be extended', () => {
    const rec = keys.createKey({ type: 'lifetime', hours: null });
    const res = keys.validate(rec.key, HWID_A);
    assert.ok(res.ok && res.expires === null);
    assert.strictEqual(keys.extend(rec.key, 5).reason, 'lifetime');
  });

  await test('revoke / unrevoke / delete', () => {
    const rec = keys.createKey({ hours: 3 });
    keys.revoke(rec.key, 'chargeback');
    const res = keys.validate(rec.key, HWID_A);
    assert.strictEqual(res.reason, 'revoked');
    assert.match(res.message, /chargeback/);
    keys.unrevoke(rec.key);
    assert.ok(keys.validate(rec.key, HWID_A).ok);
    keys.deleteKey(rec.key);
    assert.strictEqual(keys.validate(rec.key, HWID_A).reason, 'invalid');
  });

  await test('blacklisting the owner blocks their keys until removed', () => {
    const rec = keys.createKey({ hours: 3, ownerId: 'baduser' });
    keys.blacklist('baduser', 'sharing keys');
    assert.strictEqual(keys.validate(rec.key, HWID_A).reason, 'blacklisted');
    assert.strictEqual(keys.issueFreeKey('baduser').reason, 'blacklisted');
    keys.unblacklist('baduser');
    assert.ok(keys.validate(rec.key, HWID_A).ok);
  });

  await test('extend adds time (also to a key that has not started yet)', () => {
    const started = keys.createKey({ hours: 1 });
    const before = started.expiresAt;
    keys.extend(started.key, 2);
    assert.ok(Math.abs(started.expiresAt - (before + 2 * 3600e3)) < 5);
    const pending = keys.createKey({ hours: 1, startOnFirstUse: true });
    keys.extend(pending.key, 2);
    assert.strictEqual(pending.durationMs, 3 * 3600e3);
  });

  await test('device resets: works, then cooldown, then the monthly limit', () => {
    const issued = keys.issueFreeKey('resetuser').record;
    keys.validate(issued.key, HWID_A);
    assert.ok(issued.hwid);
    assert.ok(keys.resetHwid('resetuser').ok);
    assert.strictEqual(issued.hwid, null);
    keys.validate(issued.key, HWID_B); // new device
    assert.strictEqual(keys.resetHwid('resetuser').reason, 'cooldown');
    keys.user('resetuser').hwidResets = [Date.now() - 25 * 3600e3, Date.now() - 26 * 3600e3]; // two resets, both old enough
    assert.strictEqual(keys.resetHwid('resetuser').reason, 'limit');
  });

  await test('redeem links a staff key to a member (and not twice)', () => {
    const rec = keys.createKey({ type: 'premium', hours: 10 });
    assert.ok(keys.redeem('buyer', rec.key).ok);
    assert.strictEqual(rec.ownerId, 'buyer');
    assert.strictEqual(keys.redeem('someoneElse', rec.key).reason, 'taken');
  });

  await test('stats + cleanup', () => {
    const s = keys.stats();
    assert.ok(s.total > 500 && s.active > 0 && s.lifetime >= 1);
    const old = keys.createKey({ hours: 1 });
    old.expiresAt = Date.now() - 40 * 24 * 3600e3;
    assert.ok(keys.cleanup() >= 1);
    assert.ok(!keys.getKey(old.key));
  });

  await test('the database survives a restart', () => {
    store.flush();
    const reloaded = new KeyService(new Store(file), cfg);
    assert.strictEqual(reloaded.stats().total, keys.stats().total);
  });

  console.log('web api');
  const api = createApi({ keys, cfg });
  const port = await api.listen(0);

  await test('GET /api/ping', async () => {
    const res = await get(port, '/api/ping');
    assert.strictEqual(res.status, 200);
    assert.ok(JSON.parse(res.body).ok);
  });

  await test('GET /api/validate: accepts a good key, rejects a bad one', async () => {
    const rec = keys.createKey({ hours: 4 });
    const good = await get(port, `/api/validate?key=${rec.key}&hwid=${HWID_A}`);
    assert.strictEqual(good.status, 200);
    const body = JSON.parse(good.body);
    assert.ok(body.ok && body.expires > 0);
    const bad = await get(port, `/api/validate?key=NOVA-XXXX&hwid=${HWID_A}`);
    assert.strictEqual(bad.status, 200);
    assert.strictEqual(JSON.parse(bad.body).reason, 'invalid');
  });

  await test('GET /api/script: only valid keys get the script', async () => {
    const rec = keys.createKey({ hours: 4 });
    const yes = await get(port, `/api/script?key=${rec.key}&hwid=${HWID_A}`);
    assert.strictEqual(yes.status, 200);
    assert.match(yes.body, /protected script/);
    const no = await get(port, `/api/script?key=NOVA-NOPE-NOPE-NOPE-NOPE&hwid=${HWID_A}`);
    assert.strictEqual(no.status, 403);
    assert.ok(!/protected script/.test(no.body));
  });

  await test('too many wrong keys from one address get blocked', async () => {
    let last;
    for (let i = 0; i < cfg.failLimit + 2; i += 1) last = await get(port, `/api/validate?key=NOVA-WRONG-${i}&hwid=${HWID_A}`);
    assert.strictEqual(last.status, 429);
    const rec = keys.createKey({ hours: 4 });
    const stillBlocked = await get(port, `/api/validate?key=${rec.key}&hwid=${HWID_A}`);
    assert.strictEqual(stillBlocked.status, 429);
  });

  await test('unknown paths are 404', async () => {
    assert.strictEqual((await get(port, '/nothing')).status, 404);
  });

  await api.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} tests passed${process.exitCode ? ' - SOME FAILED' : ''}`);
})();
