import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDriveAServer } from '../src/server.mjs';
import { DISK_SIZE } from '../src/fat12.mjs';

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];

    ws.addEventListener('message', (ev) => {
      const parsed = JSON.parse(String(ev.data));
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(parsed)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(parsed);
        }
      }
    });

    ws.addEventListener('open', () => {
      resolve({
        ws,
        messages,
        send(obj) {
          ws.send(JSON.stringify(obj));
        },
        waitFor(pred, timeoutMs = 4000) {
          const hit = messages.find(pred);
          if (hit) {
            messages.splice(messages.indexOf(hit), 1);
            return Promise.resolve(hit);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('WS waitFor timeout')), timeoutMs);
            waiters.push({ pred, resolve: res, timer });
          });
        },
        close() {
          ws.close();
        },
      });
    });

    ws.addEventListener('error', (err) => reject(err));
  });
}

test('End-to-end WebSocket lease, spectator privacy, conflict guard, HTTP CSP sandbox, FORMAT /U & Museum', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-a-test-'));
  const app = createDriveAServer({
    dataDir: tmpDir,
    leaseSeconds: 60,
    writeProtectSeconds: 0,
    minFormatHoldSeconds: 0,
    formatStepMs: 5,
    bitRotGraceHands: 1,
    ejectCooldownSeconds: 0,
    maxWsPerIp: 10,
    adminToken: 'super-secret-admin-key',
  });

  await new Promise((res) => app.server.listen(0, '127.0.0.1', res));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  const c1 = await openWs(wsUrl);
  const c2 = await openWs(wsUrl);

  try {
    const w1 = await c1.waitFor((m) => m.type === 'welcome');
    const w2 = await c2.waitFor((m) => m.type === 'welcome');
    app.engine.sessions.get(w1.data.clientId).ip = '10.0.0.1';
    app.engine.sessions.get(w2.data.clientId).ip = '10.0.0.2';

    assert.equal(w1.data.publicState.era, 1);
    assert.equal(w1.data.publicState.sectorMap.length, 2880);
    assert.equal(w2.data.publicState.files, undefined);

    // Public HTTP status & security headers audit
    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get('x-content-type-options'), 'nosniff');
    const statusJson = await statusRes.json();
    assert.equal(statusJson.files, undefined);
    assert.equal(statusJson.deletedGhosts, undefined);

    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.headers.get('x-frame-options'), 'DENY');

    // Client 1 inserts floppy
    c1.send({ type: 'queue:join', callsign: 'ALICE', region: 'TOKYO' });
    const granted1 = await c1.waitFor((m) => m.type === 'holder:granted');
    assert.equal(granted1.data.lease.callsign, 'ALICE');
    assert.ok(granted1.data.diskState.files.some((f) => f.name === 'PET.HTM'));
    assert.equal(granted1.data.diskState.deletedGhosts.length, 1);
    assert.equal(granted1.data.diskState.deletedGhosts[0].ghostName, '?EY.TXT');

    // Verify HTTP-header enforced CSP sandbox URL for PET.HTM (single-use!)
    c1.send({ type: 'holder:read_file', reqId: 'pet1', name: 'PET.HTM' });
    const petData = await c1.waitFor((m) => m.type === 'holder:file_data' && m.reqId === 'pet1');
    assert.ok(petData.data.sandboxUrl.startsWith('/sandbox-app/'));
    const sbRes = await fetch(`${baseUrl}${petData.data.sandboxUrl}`);
    assert.equal(sbRes.status, 200);
    assert.match(sbRes.headers.get('content-security-policy') || '', /default-src 'none'/);
    const sbRes2 = await fetch(`${baseUrl}${petData.data.sandboxUrl}`);
    assert.equal(sbRes2.status, 404);

    // Client 2 joins queue -> must wait at position 1
    c2.send({ type: 'queue:join', callsign: 'BOB', region: 'BERLIN' });
    const q2 = await c2.waitFor((m) => m.type === 'queue:joined');
    assert.equal(q2.data.granted, false);
    assert.equal(q2.data.position, 1);

    // Client 2 MUST be rejected if trying to read a file while not holder
    c2.send({ type: 'holder:read_file', reqId: 'bad1', name: 'README.TXT' });
    const err2 = await c2.waitFor((m) => m.type === 'error' && m.reqId === 'bad1');
    assert.match(err2.message, /do not currently hold/i);

    // Client 1 resurrects ?EY.TXT via UNDELETE!
    const ghostSlot = granted1.data.diskState.deletedGhosts[0].slot;
    c1.send({ type: 'holder:undelete_file', reqId: 'u1', slot: ghostSlot, firstChar: 'K' });
    const uOk = await c1.waitFor((m) => m.type === 'holder:action_ok' && m.reqId === 'u1');
    assert.equal(uOk.data.name, 'KEY.TXT');

    // Client 1 writes a new file & verifies conflict guard rejects silent overwrite
    c1.send({
      type: 'holder:write_file',
      reqId: 'w1',
      name: 'HELLO.TXT',
      dataBase64: Buffer.from('HI FROM ALICE', 'utf8').toString('base64'),
      allowOverwrite: false,
    });
    const wOk = await c1.waitFor((m) => m.type === 'holder:action_ok' && m.reqId === 'w1');
    assert.equal(wOk.data.name, 'HELLO.TXT');

    c1.send({
      type: 'holder:write_file',
      reqId: 'w_dup',
      name: 'HELLO.TXT',
      dataBase64: Buffer.from('CLOBBER', 'utf8').toString('base64'),
      allowOverwrite: false,
    });
    const wDupErr = await c1.waitFor((m) => m.type === 'error' && m.reqId === 'w_dup');
    assert.match(wDupErr.message, /FILE_EXISTS/);

    // Client 1 ejects -> gets receipt AND Client 2 automatically receives holder:granted!
    c1.send({ type: 'holder:eject', createPassTicket: false });
    const ejected1 = await c1.waitFor((m) => m.type === 'holder:ejected');
    assert.equal(ejected1.data.receipt.callsign, 'ALICE');
    assert.ok(ejected1.data.receipt.filesUndeleted.includes('KEY.TXT'));
    assert.ok(ejected1.data.receipt.filesWritten.includes('HELLO.TXT'));

    const granted2 = await c2.waitFor((m) => m.type === 'holder:granted');
    assert.equal(granted2.data.lease.callsign, 'BOB');
    assert.ok(granted2.data.diskState.files.some((f) => f.name === 'HELLO.TXT'));

    // Client 2 invokes dramatic FORMAT A: /U!
    c2.send({
      type: 'holder:format',
      reqId: 'fmt1',
      mode: 'unconditional',
      confirm: 'FORMAT A: /U',
      label: 'ERA-TWO',
      epitaph: 'Dust to dust across 80 cylinders.',
    });
    const fmtAck = await c2.waitFor((m) => m.type === 'holder:action_ok' && m.reqId === 'fmt1');
    assert.equal(fmtAck.data.streaming, true);

    const eraEnded = await c1.waitFor((m) => m.type === 'era:ended', 5000);
    assert.equal(eraEnded.data.archivedEra.era, 1);
    assert.equal(eraEnded.data.newEra, 2);

    // Download archived Era #1 .img & verify exact 1.44MB FAT12 size
    const dlRes = await fetch(`${baseUrl}/api/museum/1/download`);
    assert.equal(dlRes.status, 200);
    const imgBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(imgBuf.length, DISK_SIZE);
    assert.equal(imgBuf[510], 0x55);
    assert.equal(imgBuf[511], 0xaa);

    const inspRes = await fetch(`${baseUrl}/api/museum/1/inspect`);
    assert.equal(inspRes.status, 200);
    const insp = await inspRes.json();
    assert.ok(insp.files.some((f) => f.name === 'HELLO.TXT'));
    assert.ok(insp.files.some((f) => f.name === 'KEY.TXT'));
  } finally {
    c1.close();
    c2.close();
    await app.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Security guards: per-IP WS cap, anti-monopoly queue, Pass-to-Friend ticket, Admin kick/ban/delete, Museum quota & Restart persistence', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-a-sec-'));
  const ADMIN = 'test-admin-secret-999';
  const app = createDriveAServer({
    dataDir: tmpDir,
    leaseSeconds: 60,
    writeProtectSeconds: 0,
    minFormatHoldSeconds: 0,
    ejectCooldownSeconds: 20,
    maxWsPerIp: 2,
    maxMuseumEras: 2,
    adminToken: ADMIN,
  });

  await new Promise((res) => app.server.listen(0, '127.0.0.1', res));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  const c1 = await openWs(wsUrl);
  const c2 = await openWs(wsUrl);

  try {
    const w1 = await c1.waitFor((m) => m.type === 'welcome');
    const w2 = await c2.waitFor((m) => m.type === 'welcome');

    // 3rd WebSocket from same IP (127.0.0.1) MUST be rejected with 429!
    await assert.rejects(() => openWs(wsUrl));

    // Same IP anti-monopoly: c1 takes disk, c2 (same IP 127.0.0.1) tries to queue -> rejected!
    c1.send({ type: 'queue:join', callsign: 'SOLO1' });
    await c1.waitFor((m) => m.type === 'holder:granted');
    c2.send({ type: 'queue:join', reqId: 'mono1', callsign: 'SOLO2' });
    const monoErr = await c2.waitFor((m) => m.type === 'error' && m.reqId === 'mono1');
    assert.match(monoErr.message, /already holds/i);

    // Give c2 a distinct IP so we can test Pass-to-Friend ticket & Admin API
    app.engine.sessions.get(w1.data.clientId).ip = '10.1.1.1';
    app.engine.sessions.get(w2.data.clientId).ip = '10.1.1.2';

    // Write a test file, then verify Admin delete removes it cleanly
    c1.send({
      type: 'holder:write_file',
      reqId: 'badfile',
      name: 'SPAM.TXT',
      dataBase64: Buffer.from('bad content').toString('base64'),
    });
    await c1.waitFor((m) => m.type === 'holder:action_ok' && m.reqId === 'badfile');

    // Wrong admin token -> 401
    const badAuth = await fetch(`${baseUrl}/api/admin/delete`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'SPAM.TXT' }),
    });
    assert.equal(badAuth.status, 401);

    // Valid admin token deletes SPAM.TXT
    const okDel = await fetch(`${baseUrl}/api/admin/delete`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'SPAM.TXT' }),
    });
    assert.equal(okDel.status, 200);
    assert.equal(app.engine.disk.findFile('SPAM.TXT'), null);

    // Eject with Pass-to-Friend Ticket -> c2 redeems it and gets disk immediately!
    c1.send({ type: 'holder:eject', createPassTicket: true });
    const ej1 = await c1.waitFor((m) => m.type === 'holder:ejected');
    assert.ok(ej1.data.passTicket?.code);

    c2.send({ type: 'queue:join', callsign: 'FRIEND', ticket: ej1.data.passTicket.code });
    const gr2 = await c2.waitFor((m) => m.type === 'holder:granted');
    assert.equal(gr2.data.lease.callsign, 'FRIEND');

    // Museum quota pruning: format 3 quick eras -> only latest 2 eras retained on disk!
    for (let i = 1; i <= 3; i++) {
      c2.send({
        type: 'holder:format',
        reqId: `qf${i}`,
        mode: 'quick',
        confirm: 'FORMAT A: /Y',
        epitaph: `Era ${i} end`,
      });
      await c2.waitFor((m) => m.type === 'holder:action_ok' && m.reqId === `qf${i}`);
    }
    assert.equal(app.engine.getMuseumList().length, 2);
    assert.equal(app.engine.getMuseumImagePath(1), null); // pruned!
    assert.ok(app.engine.getMuseumImagePath(2));
    assert.ok(app.engine.getMuseumImagePath(3));

    // Write persistent marker before admin kick & server restart
    c2.send({
      type: 'holder:write_file',
      reqId: 'persist1',
      name: 'KEEP.TXT',
      dataBase64: Buffer.from('SURVIVED RESTART').toString('base64'),
    });
    await c2.waitFor((m) => m.type === 'holder:action_ok' && m.reqId === 'persist1');

    // Admin kick ejects c2
    const kickRes = await fetch(`${baseUrl}/api/admin/kick`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'moderation' }),
    });
    assert.equal(kickRes.status, 200);
    const kicked = await c2.waitFor((m) => m.type === 'holder:ejected');
    assert.equal(kicked.data.reason, 'moderation');

    // Admin ban blocks c2's IP
    const banRes = await fetch(`${baseUrl}/api/admin/ban`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip: '10.1.1.2' }),
    });
    assert.equal(banRes.status, 200);
    assert.equal(app.engine.isIpBanned('10.1.1.2'), true);

    c1.close();
    c2.close();
    await app.shutdown();

    // Cold restart on the same dataDir -> verify Era #4, KEEP.TXT, Museum & ban list persisted!
    const app2 = createDriveAServer({ dataDir: tmpDir });
    try {
      assert.equal(app2.engine.meta.era, 4);
      assert.equal(app2.engine.disk.readFile('KEEP.TXT').toString('utf8'), 'SURVIVED RESTART');
      assert.equal(app2.engine.getMuseumList().length, 2);
      assert.equal(app2.engine.isIpBanned('10.1.1.2'), true);
    } finally {
      await app2.shutdown();
    }
  } finally {
    try { c1.close(); } catch {}
    try { c2.close(); } catch {}
    try { await app.shutdown(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
