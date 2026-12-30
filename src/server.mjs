/**
 * Zero-dependency Hardened HTTP + WebSocket Server for Drive-A (A:\).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DriveAEngine } from './engine.mjs';
import { WsServer } from './ws.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.bmp': 'image/bmp',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none';";

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function safeTokenMatch(provided, expected) {
  if (!expected || !provided) return false;
  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(String(expected), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Create a complete hardened Drive-A server instance (HTTP + WS + FAT12 Engine).
 */
export function createDriveAServer(opts = {}) {
  const engine = new DriveAEngine(opts);
  const trustProxy = Boolean(opts.trustProxy);
  const adminToken = String(opts.adminToken || '').trim();
  const maxTotalWs = Number(opts.maxTotalWs ?? 300);
  const maxWsPerIp = Number(opts.maxWsPerIp ?? 5);

  // Short-lived single-use sandbox tokens for HTTP-header CSP enforced .HTM execution
  const sandboxTokens = new Map(); // nonce -> { htmlBuf, expiresAt }
  const sandboxSweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of sandboxTokens.entries()) {
      if (v.expiresAt <= now) sandboxTokens.delete(k);
    }
  }, 15000);
  sandboxSweep.unref();

  function mintSandboxUrl(htmlBuf) {
    // Cap pending nonces to prevent memory abuse
    if (sandboxTokens.size > 64) {
      const oldestKey = sandboxTokens.keys().next().value;
      if (oldestKey) sandboxTokens.delete(oldestKey);
    }
    const nonce = crypto.randomBytes(12).toString('hex');
    sandboxTokens.set(nonce, { htmlBuf, expiresAt: Date.now() + 30000 });
    return `/sandbox-app/${nonce}`;
  }

  function getClientIp(req) {
    if (trustProxy) {
      const cf = req.headers['cf-connecting-ip'];
      if (cf) return String(cf).trim();
      const xff = req.headers['x-forwarded-for'];
      if (xff) return String(xff).split(',')[0].trim();
      const xri = req.headers['x-real-ip'];
      if (xri) return String(xri).trim();
    }
    return String(req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
  }

  const server = http.createServer(async (req, res) => {
    const parsed = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsed.pathname;

    // --- Health check ---
    if (pathname === '/healthz' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, era: engine.meta.era, hand: engine.meta.handCount });
    }

    // --- Hidden Admin Emergency Kill-Switch (only active when ADMIN_TOKEN is set) ---
    if (pathname.startsWith('/api/admin/') && req.method === 'POST') {
      if (!adminToken) return sendJson(res, 404, { error: 'Not found' });
      const auth = String(req.headers.authorization || '');
      const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!safeTokenMatch(bearer, adminToken)) {
        return sendJson(res, 401, { error: 'Unauthorized' });
      }
      try {
        const body = await readJsonBody(req);
        if (pathname === '/api/admin/kick') {
          return sendJson(res, 200, engine.adminKickHolder(body.reason || 'admin_kick'));
        }
        if (pathname === '/api/admin/delete') {
          return sendJson(res, 200, engine.adminDeleteFile(body.name));
        }
        if (pathname === '/api/admin/ban') {
          return sendJson(res, 200, engine.banIp(body.ip));
        }
        if (pathname === '/api/admin/unban') {
          return sendJson(res, 200, engine.unbanIp(body.ip));
        }
        return sendJson(res, 404, { error: 'Unknown admin action' });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    // --- HTTP-Header Enforced Offline CSP Sandbox (.HTM folk apps) ---
    const sbMatch = /^\/sandbox-app\/([a-f0-9]{24})$/.exec(pathname);
    if (sbMatch && req.method === 'GET') {
      const entry = sandboxTokens.get(sbMatch[1]);
      if (!entry || entry.expiresAt <= Date.now()) {
        sandboxTokens.delete(sbMatch[1]);
        res.writeHead(404, { ...BASE_SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Sandbox session expired');
      }
      sandboxTokens.delete(sbMatch[1]); // single-use!
      res.writeHead(200, {
        ...BASE_SECURITY_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': SANDBOX_CSP,
        'Cache-Control': 'no-store',
        'Content-Length': entry.htmlBuf.length,
      });
      return res.end(entry.htmlBuf);
    }

    // --- Public API endpoints ---
    if (pathname === '/api/status' && req.method === 'GET') {
      return sendJson(res, 200, engine.getPublicSnapshot());
    }

    if (pathname === '/api/museum' && req.method === 'GET') {
      return sendJson(res, 200, { museum: engine.getMuseumList() });
    }

    const dlMatch = /^\/api\/museum\/(\d+)\/download$/.exec(pathname);
    if (dlMatch && req.method === 'GET') {
      const eraNum = Number(dlMatch[1]);
      const imgFile = engine.getMuseumImagePath(eraNum);
      if (!imgFile) return sendJson(res, 404, { error: 'Archived era not found' });
      const buf = fs.readFileSync(imgFile);
      const padded = String(eraNum).padStart(4, '0');
      res.writeHead(200, {
        ...BASE_SECURITY_HEADERS,
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="drive-a-era-${padded}.img"`,
        'Content-Length': buf.length,
      });
      return res.end(buf);
    }

    const inspectMatch = /^\/api\/museum\/(\d+)\/inspect$/.exec(pathname);
    if (inspectMatch && req.method === 'GET') {
      const info = engine.inspectMuseumEra(Number(inspectMatch[1]));
      if (!info) return sendJson(res, 404, { error: 'Archived era not found' });
      return sendJson(res, 200, info);
    }

    const museumFileMatch = /^\/api\/museum\/(\d+)\/file\/([^/]+)$/.exec(pathname);
    if (museumFileMatch && req.method === 'GET') {
      try {
        const result = engine.readMuseumFile(Number(museumFileMatch[1]), decodeURIComponent(museumFileMatch[2]));
        if (!result) return sendJson(res, 404, { error: 'Archived era not found' });
        return sendJson(res, 200, {
          name: result.name,
          size: result.data.length,
          dataBase64: result.data.toString('base64'),
        });
      } catch (err) {
        return sendJson(res, 404, { error: err.message });
      }
    }

    // --- Static frontend files ---
    let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    rel = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
    const filePath = path.join(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { ...BASE_SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    const body = fs.readFileSync(filePath);
    const extra = ext === '.html' ? { 'X-Frame-Options': 'DENY' } : {};
    res.writeHead(200, {
      ...BASE_SECURITY_HEADERS,
      ...extra,
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(body);
  });

  server.requestTimeout = 15000;
  server.headersTimeout = 10000;

  const wsServer = new WsServer(server, {
    path: '/ws',
    maxTotalConnections: maxTotalWs,
    maxConnectionsPerIp: maxWsPerIp,
    getClientIp,
    isIpBanned: (ip) => engine.isIpBanned(ip),
  });
  const clientsById = new Map();

  // Wire engine broadcasts -> WebSocket clients
  engine.on('public:update', (snapshot) => {
    wsServer.broadcastJson({ type: 'public:update', data: snapshot });
  });
  engine.on('head:pulse', (pulse) => {
    wsServer.broadcastJson({ type: 'head:pulse', data: pulse });
  });
  engine.on('chat:msg', (msg) => {
    wsServer.broadcastJson({ type: 'chat:msg', data: msg });
  });
  engine.on('format:progress', (prog) => {
    wsServer.broadcastJson({ type: 'format:progress', data: prog });
  });
  engine.on('era:ended', (ev) => {
    wsServer.broadcastJson({ type: 'era:ended', data: ev });
  });
  engine.on('queue:status', ({ clientId, position, queueLength }) => {
    clientsById.get(clientId)?.sendJson({ type: 'queue:status', data: { position, queueLength } });
  });
  engine.on('holder:granted', ({ clientId, lease, diskState }) => {
    clientsById.get(clientId)?.sendJson({ type: 'holder:granted', data: { lease, diskState } });
  });
  engine.on('holder:disk_update', ({ clientId, diskState }) => {
    clientsById.get(clientId)?.sendJson({ type: 'holder:disk_update', data: { diskState } });
  });
  engine.on('holder:ejected', ({ clientId, reason, receipt, passTicket }) => {
    clientsById.get(clientId)?.sendJson({
      type: 'holder:ejected',
      data: { reason, receipt, passTicket },
    });
  });
  engine.on('admin:disconnect_client', ({ clientId }) => {
    clientsById.get(clientId)?.close(4003, 'banned');
  });

  wsServer.on('connection', (client) => {
    clientsById.set(client.id, client);
    const sess = engine.registerClient(client.id, { ip: client.ip });

    client.sendJson({
      type: 'welcome',
      data: {
        clientId: client.id,
        callsign: sess.callsign,
        region: sess.region,
        leaseSeconds: engine.leaseSeconds,
        publicState: engine.getPublicSnapshot(),
      },
    });

    client.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      const reqId = msg.reqId || null;
      const fail = (err) => {
        client.sendJson({ type: 'error', reqId, message: err?.message || String(err) });
      };

      try {
        switch (msg.type) {
          case 'hello': {
            const updated = engine.updateIdentity(client.id, {
              callsign: msg.callsign,
              region: msg.region,
            });
            client.sendJson({ type: 'identity:ok', reqId, data: updated });
            break;
          }
          case 'queue:join': {
            if (msg.callsign || msg.region) {
              engine.updateIdentity(client.id, { callsign: msg.callsign, region: msg.region });
            }
            const res = engine.joinQueue(client.id, msg.ticket || null);
            client.sendJson({ type: 'queue:joined', reqId, data: res });
            break;
          }
          case 'queue:leave': {
            engine.leaveQueue(client.id);
            client.sendJson({ type: 'queue:left', reqId });
            break;
          }
          case 'holder:heartbeat': {
            engine.heartbeat(client.id);
            break;
          }
          case 'holder:read_file': {
            const file = engine.readFile(client.id, msg.name);
            const ext = (file.name.split('.')[1] || '').toUpperCase();
            const extra =
              ext === 'HTM' || ext === 'HTML'
                ? { sandboxUrl: mintSandboxUrl(Buffer.from(file.dataBase64, 'base64')) }
                : {};
            client.sendJson({ type: 'holder:file_data', reqId, data: { ...file, ...extra } });
            break;
          }
          case 'holder:write_file': {
            const result = engine.writeFile(client.id, msg.name, msg.dataBase64, {
              isRepair: Boolean(msg.isRepair),
              petFed: Boolean(msg.petFed),
              allowOverwrite: msg.allowOverwrite !== false,
            });
            client.sendJson({ type: 'holder:action_ok', reqId, action: 'write', data: result });
            break;
          }
          case 'holder:delete_file': {
            const result = engine.deleteFile(client.id, msg.name);
            client.sendJson({ type: 'holder:action_ok', reqId, action: 'delete', data: result });
            break;
          }
          case 'holder:undelete_file': {
            const result = engine.undeleteFile(client.id, msg.slot, msg.firstChar);
            client.sendJson({ type: 'holder:action_ok', reqId, action: 'undelete', data: result });
            break;
          }
          case 'holder:read_sector': {
            const sec = engine.readSector(client.id, msg.lba);
            client.sendJson({ type: 'holder:sector_data', reqId, data: sec });
            break;
          }
          case 'holder:format': {
            const result = engine.formatDisk(client.id, {
              mode: msg.mode,
              confirm: msg.confirm,
              label: msg.label,
              epitaph: msg.epitaph,
            });
            client.sendJson({ type: 'holder:action_ok', reqId, action: 'format', data: result });
            break;
          }
          case 'holder:eject': {
            engine.eject(client.id, Boolean(msg.createPassTicket));
            break;
          }
          case 'chat:send': {
            engine.postChat(client.id, msg.text);
            break;
          }
          default:
            break;
        }
      } catch (err) {
        fail(err);
      }
    });

    client.on('close', () => {
      clientsById.delete(client.id);
      engine.disconnectClient(client.id);
    });
  });

  function shutdown() {
    clearInterval(sandboxSweep);
    wsServer.close();
    engine.close();
    return new Promise((resolve) => server.close(() => resolve()));
  }

  return { server, wsServer, engine, shutdown };
}
