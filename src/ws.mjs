/**
 * Zero-dependency RFC 6455 WebSocket server using only Node.js built-ins.
 * Supports text/binary frames, fragmented messages, 16/64-bit extended lengths,
 * client masking, ping/pong keepalive, and clean close handshakes.
 */

import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024; // 2 MiB ceiling (covers 1.44MB floppy ops)

function encodeFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export class WsClient extends EventEmitter {
  constructor(socket, req) {
    super();
    this.socket = socket;
    this.req = req;
    this.id = crypto.randomBytes(6).toString('hex');
    this.closed = false;
    this.lastPongAt = Date.now();
    this._buf = Buffer.alloc(0);
    this._fragOpcode = 0;
    this._fragChunks = [];

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._markClosed());
    socket.on('error', () => this._markClosed());
    socket.on('end', () => this._markClosed());
  }

  _markClosed() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }

  sendText(str) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeFrame(0x1, Buffer.from(str, 'utf8')));
      return true;
    } catch {
      this._markClosed();
      return false;
    }
  }

  sendJson(obj) {
    return this.sendText(JSON.stringify(obj));
  }

  ping() {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(0x9, Buffer.alloc(0)));
    } catch {
      this._markClosed();
    }
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    try {
      const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 120);
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      if (!this.socket.destroyed) {
        this.socket.end(encodeFrame(0x8, payload));
      }
    } catch {
      // ignore
    }
    this._markClosed();
  }

  _onData(chunk) {
    if (this.closed) return;
    this._buf = this._buf.length === 0 ? chunk : Buffer.concat([this._buf, chunk]);

    while (this._buf.length >= 2) {
      const b0 = this._buf[0];
      const b1 = this._buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this._buf.length < 4) return;
        payloadLen = this._buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buf.length < 10) return;
        const bigLen = this._buf.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          this.close(1009, 'Message too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.close(1009, 'Message too large');
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalFrameLen = offset + maskLen + payloadLen;
      if (this._buf.length < totalFrameLen) return;

      const maskKey = masked ? this._buf.subarray(offset, offset + 4) : null;
      const payload = Buffer.from(this._buf.subarray(offset + maskLen, totalFrameLen));
      this._buf = this._buf.subarray(totalFrameLen);

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      // Control frames (ping/pong/close)
      if (opcode === 0x8) {
        this.close(1000, 'bye');
        return;
      }
      if (opcode === 0x9) {
        if (!this.socket.destroyed) this.socket.write(encodeFrame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) {
        this.lastPongAt = Date.now();
        continue;
      }

      // Data frames (support fragmentation)
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          this._dispatchData(opcode, payload);
        } else {
          this._fragOpcode = opcode;
          this._fragChunks = [payload];
        }
      } else if (opcode === 0x0) {
        this._fragChunks.push(payload);
        const total = this._fragChunks.reduce((acc, c) => acc + c.length, 0);
        if (total > MAX_PAYLOAD_BYTES) {
          this.close(1009, 'Fragmented message too large');
          return;
        }
        if (fin) {
          const full = Buffer.concat(this._fragChunks);
          const op = this._fragOpcode;
          this._fragOpcode = 0;
          this._fragChunks = [];
          this._dispatchData(op, full);
        }
      }
    }
  }

  _dispatchData(opcode, payload) {
    if (opcode === 0x1) {
      this.emit('message', payload.toString('utf8'));
    } else if (opcode === 0x2) {
      this.emit('binary', payload);
    }
  }
}

export class WsServer extends EventEmitter {
  constructor(
    httpServer,
    {
      path = '/ws',
      pingIntervalMs = 25000,
      maxTotalConnections = 300,
      maxConnectionsPerIp = 5,
      getClientIp = null,
      isIpBanned = null,
    } = {}
  ) {
    super();
    this.path = path;
    this.clients = new Set();
    this.ipCounts = new Map();
    this.maxTotalConnections = maxTotalConnections;
    this.maxConnectionsPerIp = maxConnectionsPerIp;
    this.getClientIp = getClientIp || ((req) => req.socket?.remoteAddress || 'unknown');
    this.isIpBanned = isIpBanned || (() => false);

    httpServer.on('upgrade', (req, socket, head) => {
      const reqPath = (req.url || '/').split('?')[0];
      if (reqPath !== this.path) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const clientIp = this.getClientIp(req);
      if (this.isIpBanned(clientIp)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      if (this.clients.size >= this.maxTotalConnections) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const curIpCount = this.ipCounts.get(clientIp) || 0;
      if (curIpCount >= this.maxConnectionsPerIp) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const key = req.headers['sec-websocket-key'];
      const upgrade = String(req.headers.upgrade || '').toLowerCase();
      if (!key || upgrade !== 'websocket') {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
      );

      const client = new WsClient(socket, req);
      client.ip = clientIp;
      this.clients.add(client);
      this.ipCounts.set(clientIp, curIpCount + 1);
      client.on('close', () => {
        this.clients.delete(client);
        const next = (this.ipCounts.get(clientIp) || 1) - 1;
        if (next <= 0) this.ipCounts.delete(clientIp);
        else this.ipCounts.set(clientIp, next);
      });
      this.emit('connection', client, req);
      if (head && head.length > 0) {
        client._onData(head);
      }
    });

    this._pingTimer = setInterval(() => {
      const now = Date.now();
      for (const client of this.clients) {
        if (now - client.lastPongAt > pingIntervalMs * 2.5) {
          client.close(1001, 'heartbeat timeout');
        } else {
          client.ping();
        }
      }
    }, pingIntervalMs);
    this._pingTimer.unref();
  }

  broadcastJson(obj, excludeId = null) {
    const raw = JSON.stringify(obj);
    for (const client of this.clients) {
      if (excludeId && client.id === excludeId) continue;
      client.sendText(raw);
    }
  }

  close() {
    clearInterval(this._pingTimer);
    for (const client of this.clients) {
      client.close(1001, 'server shutdown');
    }
    this.clients.clear();
  }
}
