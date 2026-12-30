/**
 * Drive-A State Machine & Single-Holder Lease Controller.
 *
 * Manages:
 *  - Persistent real 1.44MB FAT12 disk image (data/era_current.img)
 *  - Single-holder exclusive lease, FIFO queue, and 10-min Pass-to-Friend tickets
 *  - Authentic magnetic Bit-Rot across hands + Transcribe/Repair
 *  - Write-protect guard & dramatic 80-cylinder FORMAT A: /U streaming
 *  - Era Museum (.img archives mountable in DOSBox)
 *  - IRC waiting-room ring buffer & zero-leak spectator telemetry
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  CYLINDERS,
  DISK_SIZE,
  Fat12Disk,
  lbaToChs,
  normalize83Name,
} from './fat12.mjs';
import { seedEraZero } from './seed.mjs';

const MAX_CHAT_HISTORY = 80;
const MAX_CHAT_LEN = 240;

function sanitizeCallsign(raw) {
  const clean = String(raw || '')
    .trim()
    .replace(/[^\w\u4e00-\u9fa5\-_.]/g, '')
    .slice(0, 18);
  return clean || `GUEST-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function sanitizeRegion(raw) {
  const clean = String(raw || '')
    .trim()
    .replace(/[^\w\u4e00-\u9fa5 \-,]/g, '')
    .slice(0, 18);
  return clean || 'EARTH';
}

export class DriveAEngine extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.dataDir = path.resolve(opts.dataDir || path.join(process.cwd(), 'data'));
    this.museumDir = path.join(this.dataDir, 'museum');
    this.imgPath = path.join(this.dataDir, 'era_current.img');
    this.statePath = path.join(this.dataDir, 'state.json');

    this.leaseSeconds = Number(opts.leaseSeconds ?? 300); // 5 min default
    this.idleSeconds = Number(opts.idleSeconds ?? 90);
    this.writeProtectSeconds = Number(opts.writeProtectSeconds ?? 21600); // 6h default
    this.minFormatHoldSeconds = Number(opts.minFormatHoldSeconds ?? 60);
    this.bitRotGraceHands = Number(opts.bitRotGraceHands ?? 5);
    this.formatStepMs = Number(opts.formatStepMs ?? 300); // 80 * 300ms = 24s sweep
    this.passTicketSeconds = Number(opts.passTicketSeconds ?? 600); // 10 min
    this.maxMuseumEras = Number(opts.maxMuseumEras ?? 100);
    this.ejectCooldownSeconds = Number(opts.ejectCooldownSeconds ?? 30);
    this.maxOpsPerMinute = Number(opts.maxOpsPerMinute ?? 45);

    fs.mkdirSync(this.museumDir, { recursive: true });

    // Runtime volatile session state
    this.sessions = new Map(); // clientId -> { clientId, ip, callsign, region, lastChatAt, opTimestamps }
    this.holder = null;
    this.queue = []; // array of clientIds
    this.ipCooldownUntil = new Map(); // ip -> epochMs
    this.passTicket = null; // { code, createdByHand, createdByCallsign, expiresAt }
    this.formatJob = null; // { cylinder, timer, epitaph, label, byCallsign, byHand, clientId }

    this._loadOrInit();

    this._tickTimer = setInterval(() => this._tick(), 1000);
    this._tickTimer.unref();
  }

  _loadOrInit() {
    const hasImg = fs.existsSync(this.imgPath) && fs.statSync(this.imgPath).size === DISK_SIZE;
    const hasState = fs.existsSync(this.statePath);

    if (hasImg && hasState) {
      const saved = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      this.meta = {
        era: saved.era || 1,
        eraStartedAt: saved.eraStartedAt || Date.now(),
        handCount: saved.handCount || 0,
        eraHands: saved.eraHands || 0,
        totalWrites: saved.totalWrites || 0,
        totalDeletes: saved.totalDeletes || 0,
        totalRepairs: saved.totalRepairs || 0,
        totalUndeletes: saved.totalUndeletes || 0,
        fileMeta: saved.fileMeta || {},
        museum: saved.museum || [],
        bannedIps: Array.isArray(saved.bannedIps) ? saved.bannedIps : [],
        chat: Array.isArray(saved.chat) ? saved.chat.slice(-MAX_CHAT_HISTORY) : [],
      };
      const buf = fs.readFileSync(this.imgPath);
      this.disk = new Fat12Disk(buf, {
        allocCursor: saved.allocCursor || 2,
        onSectorActivity: (ev) => this._onSectorActivity(ev),
      });
    } else {
      this.meta = {
        era: 1,
        eraStartedAt: Date.now(),
        handCount: 0,
        eraHands: 0,
        totalWrites: 0,
        totalDeletes: 0,
        totalRepairs: 0,
        totalUndeletes: 0,
        fileMeta: {},
        museum: [],
        bannedIps: [],
        chat: [
          {
            id: crypto.randomBytes(4).toString('hex'),
            ts: Date.now(),
            callsign: 'SYSOP',
            region: 'A:\\',
            text: 'Era #1 initialized on a fresh 1.44MB FAT12 floppy. Insert disk to explore.',
            system: true,
          },
        ],
      };
      this.disk = new Fat12Disk(null, {
        onSectorActivity: (ev) => this._onSectorActivity(ev),
      });
      seedEraZero(this.disk);
      for (const f of this.disk.listFiles()) {
        this.meta.fileMeta[f.name] = {
          createdHand: 0,
          lastTouchedHand: 0,
          rotCount: 0,
          creator: 'GENESIS',
        };
      }
      this._persist();
    }
  }

  _persist() {
    const tmpImg = `${this.imgPath}.tmp`;
    fs.writeFileSync(tmpImg, this.disk.toBuffer());
    fs.renameSync(tmpImg, this.imgPath);

    const tmpState = `${this.statePath}.tmp`;
    fs.writeFileSync(
      tmpState,
      JSON.stringify(
        {
          ...this.meta,
          allocCursor: this.disk.allocCursor,
        },
        null,
        2
      )
    );
    fs.renameSync(tmpState, this.statePath);
  }

  _onSectorActivity({ op, lbas }) {
    const sample = lbas.slice(0, 48);
    const chs = sample.length > 0 ? lbaToChs(sample[sample.length - 1]) : lbaToChs(0);
    this.emit('head:pulse', {
      op,
      lbas: sample,
      chs,
      byCallsign: this.holder ? this.holder.callsign : 'SYSTEM',
      ts: Date.now(),
    });
  }

  _pushSystemChat(text) {
    const msg = {
      id: crypto.randomBytes(4).toString('hex'),
      ts: Date.now(),
      callsign: 'SYSOP',
      region: 'A:\\',
      text,
      system: true,
    };
    this.meta.chat.push(msg);
    if (this.meta.chat.length > MAX_CHAT_HISTORY) {
      this.meta.chat = this.meta.chat.slice(-MAX_CHAT_HISTORY);
    }
    this.emit('chat:msg', msg);
  }

  /** Register a connected client session. */
  registerClient(clientId, { callsign, region, ip = 'unknown' } = {}) {
    const sess = {
      clientId,
      ip,
      callsign: sanitizeCallsign(callsign),
      region: sanitizeRegion(region),
      lastChatAt: 0,
      opTimestamps: [],
    };
    this.sessions.set(clientId, sess);
    this._emitPublicUpdate();
    return sess;
  }

  isIpBanned(ip) {
    return Boolean(ip && this.meta.bannedIps && this.meta.bannedIps.includes(ip));
  }

  banIp(ip) {
    const clean = String(ip || '').trim();
    if (!clean) throw new Error('IP required');
    if (!this.meta.bannedIps.includes(clean)) {
      this.meta.bannedIps.push(clean);
      this._persist();
    }
    // Kick any active sessions or holder from this IP
    for (const [cid, sess] of [...this.sessions.entries()]) {
      if (sess.ip === clean) {
        this.emit('admin:disconnect_client', { clientId: cid });
        this.disconnectClient(cid);
      }
    }
    return { banned: clean, totalBanned: this.meta.bannedIps.length };
  }

  unbanIp(ip) {
    const clean = String(ip || '').trim();
    this.meta.bannedIps = this.meta.bannedIps.filter((x) => x !== clean);
    this._persist();
    return { unbanned: clean, totalBanned: this.meta.bannedIps.length };
  }

  adminKickHolder(reason = 'admin_kick') {
    if (!this.holder) return { kicked: false };
    const info = { callsign: this.holder.callsign, ip: this.holder.ip, handNumber: this.holder.handNumber };
    this._releaseHolder(reason, false);
    return { kicked: true, ...info };
  }

  adminDeleteFile(rawName) {
    const deleted = this.disk.deleteFile(rawName);
    this._pushSystemChat(`SYSOP removed A:\\${deleted.name} for policy moderation.`);
    this._persist();
    this._emitHolderDiskUpdate();
    this._emitPublicUpdate();
    return { name: deleted.name, size: deleted.size };
  }

  updateIdentity(clientId, { callsign, region } = {}) {
    const sess = this.sessions.get(clientId);
    if (!sess) return null;
    if (callsign !== undefined) sess.callsign = sanitizeCallsign(callsign);
    if (region !== undefined) sess.region = sanitizeRegion(region);
    if (this.holder && this.holder.clientId === clientId) {
      this.holder.callsign = sess.callsign;
      this.holder.region = sess.region;
    }
    this._emitPublicUpdate();
    return sess;
  }

  disconnectClient(clientId) {
    this.sessions.delete(clientId);
    const qIdx = this.queue.indexOf(clientId);
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1);
      this._notifyQueuePositions();
    }
    if (this.holder && this.holder.clientId === clientId) {
      // If unconditional format sweep is in progress, let it finish cleanly!
      if (!this.formatJob) {
        this._releaseHolder('disconnected', false);
      }
    } else {
      this._emitPublicUpdate();
    }
  }

  /** Join queue (or immediately take disk if free or valid passTicket). */
  joinQueue(clientId, ticketCode = null) {
    const sess = this.sessions.get(clientId);
    if (!sess) throw new Error('Unknown session');
    if (this.isIpBanned(sess.ip)) throw new Error('IP is banned');
    if (this.holder && this.holder.clientId === clientId) {
      return { granted: true, position: 0 };
    }

    const now = Date.now();
    // Anti-monopoly: prevent same IP from hogging multiple slots when others are waiting
    const hasActiveCrowd = Boolean(this.holder || this.queue.length > 0);
    if (hasActiveCrowd && sess.ip && sess.ip !== 'unknown') {
      if (this.holder && this.holder.ip === sess.ip) {
        throw new Error('Another tab from your IP already holds A:\\');
      }
      const alreadyQueuedFromIp = this.queue.some((cid) => cid !== clientId && this.sessions.get(cid)?.ip === sess.ip);
      if (alreadyQueuedFromIp) {
        throw new Error('Your IP already has a seat in the floppy queue');
      }
      const cdUntil = this.ipCooldownUntil.get(sess.ip) || 0;
      if (cdUntil > now) {
        const left = Math.ceil((cdUntil - now) / 1000);
        throw new Error(`Give other strangers a turn — cooldown ${left}s remaining`);
      }
    }
    const validTicket =
      ticketCode &&
      this.passTicket &&
      this.passTicket.expiresAt > now &&
      this.passTicket.code.toUpperCase() === String(ticketCode).trim().toUpperCase();

    if (validTicket) {
      this.passTicket = null;
      this._pushSystemChat(`${sess.callsign} redeemed a Pass-to-Friend relay ticket!`);
      // Remove if already queued, jump straight to front
      const existing = this.queue.indexOf(clientId);
      if (existing >= 0) this.queue.splice(existing, 1);
      this.queue.unshift(clientId);
    } else if (!this.queue.includes(clientId)) {
      this.queue.push(clientId);
    }

    if (!this.holder && !this.formatJob) {
      this._grantNextInQueue();
      return { granted: this.holder?.clientId === clientId, position: 0 };
    }

    this._notifyQueuePositions();
    this._emitPublicUpdate();
    return { granted: false, position: this.queue.indexOf(clientId) + 1 };
  }

  leaveQueue(clientId) {
    const idx = this.queue.indexOf(clientId);
    if (idx >= 0) {
      this.queue.splice(idx, 1);
      this._notifyQueuePositions();
      this._emitPublicUpdate();
    }
  }

  _grantNextInQueue() {
    if (this.holder || this.formatJob) return;
    while (this.queue.length > 0) {
      const nextId = this.queue.shift();
      const sess = this.sessions.get(nextId);
      if (!sess) continue;

      const now = Date.now();
      this.meta.handCount += 1;
      this.meta.eraHands += 1;
      this.holder = {
        clientId: nextId,
        ip: sess.ip,
        callsign: sess.callsign,
        region: sess.region,
        handNumber: this.meta.handCount,
        eraHandNumber: this.meta.eraHands,
        startedAt: now,
        expiresAt: now + this.leaseSeconds * 1000,
        lastActiveAt: now,
        stats: {
          bytesWritten: 0,
          bytesDeleted: 0,
          filesWritten: [],
          filesDeleted: [],
          filesRepaired: [],
          filesUndeleted: [],
          petFed: false,
          formatted: null,
        },
      };

      // Simulate drive spin-up reading boot + root dir
      this._onSectorActivity({ op: 'READ', lbas: [0, 1, 19, 20] });
      this._pushSystemChat(
        `Hand #${this.holder.handNumber} (${this.holder.callsign} · ${this.holder.region}) inserted A:\\ into their drive.`
      );
      this._persist();

      this.emit('holder:granted', {
        clientId: nextId,
        lease: this._publicHolderView(),
        diskState: this.getHolderDiskState(),
      });
      this._notifyQueuePositions();
      this._emitPublicUpdate();
      return;
    }
    this._emitPublicUpdate();
  }

  _notifyQueuePositions() {
    for (let i = 0; i < this.queue.length; i++) {
      this.emit('queue:status', {
        clientId: this.queue[i],
        position: i + 1,
        queueLength: this.queue.length,
      });
    }
  }

  heartbeat(clientId) {
    if (this.holder && this.holder.clientId === clientId) {
      this.holder.lastActiveAt = Date.now();
    }
  }

  _assertHolder(clientId, countRate = false) {
    if (!this.holder || this.holder.clientId !== clientId) {
      throw new Error('You do not currently hold the A:\\ floppy disk');
    }
    if (this.formatJob) {
      throw new Error('FORMAT A: /U is currently wiping cylinders — please wait');
    }
    const now = Date.now();
    this.holder.lastActiveAt = now;
    if (countRate && this.maxOpsPerMinute > 0) {
      const sess = this.sessions.get(clientId);
      if (sess) {
        sess.opTimestamps = sess.opTimestamps.filter((t) => now - t < 60000);
        if (sess.opTimestamps.length >= this.maxOpsPerMinute) {
          throw new Error('Rate limit: slow down disk write/delete operations');
        }
        sess.opTimestamps.push(now);
      }
    }
    return this.holder;
  }

  /** Apply realistic Bit-Rot to aging files between hands. */
  _applyMagneticBitRot() {
    const files = this.disk.listFiles();
    for (const f of files) {
      const m = this.meta.fileMeta[f.name] || {
        createdHand: this.meta.handCount,
        lastTouchedHand: this.meta.handCount,
        rotCount: 0,
        creator: 'UNKNOWN',
      };
      this.meta.fileMeta[f.name] = m;
      const age = this.meta.handCount - m.lastTouchedHand;
      if (age >= this.bitRotGraceHands && (age - this.bitRotGraceHands) % 2 === 0) {
        const res = this.disk.applyBitRotToFile(f.name, 1);
        if (res.flipped > 0) {
          m.rotCount = (m.rotCount || 0) + res.flipped;
        }
      }
    }
  }

  /** Eject disk voluntarily or on timeout, build receipt & optional pass-ticket. */
  eject(clientId, createPassTicket = false) {
    this._assertHolder(clientId);
    return this._releaseHolder('ejected', createPassTicket);
  }

  _releaseHolder(reason, createPassTicket = false) {
    const prev = this.holder;
    if (!prev) return null;
    this.holder = null;
    if (prev.ip && prev.ip !== 'unknown' && this.ejectCooldownSeconds > 0) {
      this.ipCooldownUntil.set(prev.ip, Date.now() + this.ejectCooldownSeconds * 1000);
    }

    let passTicket = null;
    if (createPassTicket && this.queue.length === 0) {
      const code = crypto.randomBytes(3).toString('hex').toUpperCase();
      this.passTicket = {
        code,
        createdByHand: prev.handNumber,
        createdByCallsign: prev.callsign,
        expiresAt: Date.now() + this.passTicketSeconds * 1000,
      };
      passTicket = { ...this.passTicket };
    }

    // Apply magnetic bit-rot after disk leaves the drive (unless just formatted)
    if (!prev.stats.formatted) {
      this._applyMagneticBitRot();
    }

    const durationSec = Math.max(1, Math.round((Date.now() - prev.startedAt) / 1000));
    const receipt = {
      era: this.meta.era,
      handNumber: prev.handNumber,
      callsign: prev.callsign,
      region: prev.region,
      durationSec,
      reason,
      ...prev.stats,
      diskStats: this.disk.getStats(),
      ejectedAt: Date.now(),
    };

    this._pushSystemChat(
      `Hand #${prev.handNumber} (${prev.callsign}) ejected A:\\ (+${prev.stats.bytesWritten}B / -${prev.stats.bytesDeleted}B).`
    );
    this._persist();

    this.emit('holder:ejected', {
      clientId: prev.clientId,
      reason,
      receipt,
      passTicket,
    });

    // If a pass-ticket was minted and nobody queued, hold open for friend; otherwise advance queue
    if (!passTicket) {
      this._grantNextInQueue();
    } else {
      this._emitPublicUpdate();
    }
    return { receipt, passTicket };
  }

  // --- Holder Filesystem Operations ---

  readFile(clientId, rawName) {
    this._assertHolder(clientId);
    const { fullName } = normalize83Name(rawName);
    const data = this.disk.readFile(fullName);
    const m = this.meta.fileMeta[fullName] || { createdHand: 0, lastTouchedHand: 0, rotCount: 0, creator: 'UNKNOWN' };
    return {
      name: fullName,
      dataBase64: data.toString('base64'),
      size: data.length,
      rotCount: m.rotCount || 0,
      ageHands: Math.max(0, this.meta.handCount - (m.lastTouchedHand || 0)),
      creator: m.creator || 'UNKNOWN',
    };
  }

  writeFile(clientId, rawName, dataBase64, { isRepair = false, petFed = false, allowOverwrite = true } = {}) {
    const h = this._assertHolder(clientId, true);
    const buf = Buffer.from(String(dataBase64 || ''), 'base64');
    if (buf.length > DISK_SIZE) {
      throw new Error('File exceeds 1.44MB floppy capacity');
    }
    const { fullName } = normalize83Name(rawName);
    const existed = this.disk.findFile(fullName);
    if (existed && !allowOverwrite) {
      throw new Error(`FILE_EXISTS: A:\\${fullName} already exists`);
    }
    const res = this.disk.writeFile(fullName, buf);

    const prevMeta = this.meta.fileMeta[fullName];
    this.meta.fileMeta[fullName] = {
      createdHand: prevMeta ? prevMeta.createdHand : h.handNumber,
      lastTouchedHand: h.handNumber,
      rotCount: 0,
      creator: prevMeta ? prevMeta.creator : h.callsign,
      lastEditor: h.callsign,
    };

    if (isRepair) {
      this.meta.totalRepairs += 1;
      if (!h.stats.filesRepaired.includes(fullName)) h.stats.filesRepaired.push(fullName);
    } else {
      this.meta.totalWrites += 1;
      h.stats.bytesWritten += buf.length;
      if (!h.stats.filesWritten.includes(fullName)) h.stats.filesWritten.push(fullName);
    }
    if (petFed || fullName === 'PET.DAT') {
      h.stats.petFed = true;
    }

    this._persist();
    this._emitHolderDiskUpdate();
    this._emitPublicUpdate();
    return { ...res, existed: Boolean(existed), isRepair };
  }

  deleteFile(clientId, rawName) {
    const h = this._assertHolder(clientId, true);
    const deleted = this.disk.deleteFile(rawName);
    this.meta.totalDeletes += 1;
    h.stats.bytesDeleted += deleted.size;
    if (!h.stats.filesDeleted.includes(deleted.name)) h.stats.filesDeleted.push(deleted.name);

    this._persist();
    this._emitHolderDiskUpdate();
    this._emitPublicUpdate();
    return { name: deleted.name, size: deleted.size, firstLba: deleted.lbas[0] || -1 };
  }

  undeleteFile(clientId, slot, firstChar) {
    const h = this._assertHolder(clientId, true);
    const res = this.disk.undeleteFile(Number(slot), firstChar);
    this.meta.totalUndeletes += 1;
    this.meta.fileMeta[res.name] = {
      createdHand: h.handNumber,
      lastTouchedHand: h.handNumber,
      rotCount: 0,
      creator: `UNDELETED BY ${h.callsign}`,
    };
    if (!h.stats.filesUndeleted.includes(res.name)) h.stats.filesUndeleted.push(res.name);

    this._persist();
    this._emitHolderDiskUpdate();
    this._emitPublicUpdate();
    return res;
  }

  readSector(clientId, lba) {
    this._assertHolder(clientId);
    const sec = this.disk.readSector(Number(lba));
    return {
      ...sec,
      dataBase64: sec.data.toString('base64'),
    };
  }

  // --- FORMAT A: (Quick & Unconditional /U) ---

  getWriteProtectRemainingSec() {
    const elapsed = Math.floor((Date.now() - this.meta.eraStartedAt) / 1000);
    return Math.max(0, this.writeProtectSeconds - elapsed);
  }

  getFormatHoldRemainingSec() {
    if (!this.holder) return this.minFormatHoldSeconds;
    const elapsed = Math.floor((Date.now() - this.holder.startedAt) / 1000);
    return Math.max(0, this.minFormatHoldSeconds - elapsed);
  }

  _archiveCurrentEra(mode, byCallsign, byHand, epitaph) {
    const eraNum = this.meta.era;
    const stats = this.disk.getStats();
    const files = this.disk.listFiles();
    const padded = String(eraNum).padStart(4, '0');
    const archiveImgPath = path.join(this.museumDir, `era_${padded}.img`);
    const archiveMetaPath = path.join(this.museumDir, `era_${padded}.json`);

    // Identify oldest surviving artifact
    let oldestFile = null;
    for (const f of files) {
      const m = this.meta.fileMeta[f.name];
      const age = m ? Math.max(0, this.meta.handCount - m.createdHand) : 0;
      if (!oldestFile || age > oldestFile.survivedHands) {
        oldestFile = { name: f.name, size: f.size, survivedHands: age, creator: m?.creator || 'UNKNOWN' };
      }
    }

    const record = {
      era: eraNum,
      startedAt: this.meta.eraStartedAt,
      endedAt: Date.now(),
      totalHands: this.meta.eraHands,
      finalUsedBytes: stats.usedBytes,
      finalFileCount: files.length,
      fileNames: files.map((f) => f.name),
      oldestFile,
      formatMode: mode,
      endedByCallsign: byCallsign,
      endedByHand: byHand,
      epitaph: String(epitaph || 'A new era begins.').slice(0, 280),
      imgFile: `era_${padded}.img`,
    };

    fs.writeFileSync(archiveImgPath, this.disk.toBuffer());
    fs.writeFileSync(archiveMetaPath, JSON.stringify(record, null, 2));
    this.meta.museum.unshift(record);
    // Enforce museum disk quota (prune oldest archived .img files beyond maxMuseumEras)
    while (this.maxMuseumEras > 0 && this.meta.museum.length > this.maxMuseumEras) {
      const oldest = this.meta.museum.pop();
      if (oldest?.imgFile) {
        const oldImg = path.join(this.museumDir, oldest.imgFile);
        const oldJson = oldImg.replace(/\.img$/, '.json');
        try { fs.rmSync(oldImg, { force: true }); } catch {}
        try { fs.rmSync(oldJson, { force: true }); } catch {}
      }
    }
    return record;
  }

  formatDisk(clientId, { mode = 'quick', confirm = '', label = 'DRIVE-A', epitaph = '' } = {}) {
    const h = this._assertHolder(clientId);

    const wpLeft = this.getWriteProtectRemainingSec();
    if (wpLeft > 0) {
      throw new Error(`WRITE-PROTECT TAB LOCKED: Unlock in ${wpLeft}s to prevent instant griefing.`);
    }
    const holdLeft = this.getFormatHoldRemainingSec();
    if (holdLeft > 0) {
      throw new Error(`Hold A:\\ for ${holdLeft}s more before invoking FORMAT A:.`);
    }

    const isUnconditional = mode === 'unconditional' || String(confirm).trim().toUpperCase() === 'FORMAT A: /U';
    const expectedConfirm = isUnconditional ? 'FORMAT A: /U' : 'FORMAT A: /Y';
    if (String(confirm).trim().toUpperCase() !== expectedConfirm) {
      throw new Error(`Confirmation mismatch: type exactly "${expectedConfirm}"`);
    }

    const cleanEpitaph = String(epitaph || 'Silence returns to the magnetic dust.').trim().slice(0, 280);
    const cleanLabel = String(label || 'DRIVE-A').trim().toUpperCase().replace(/[^A-Z0-9 _-]/g, '').slice(0, 11) || 'DRIVE-A';

    // Freeze & archive the dying era BEFORE destroying it!
    const archived = this._archiveCurrentEra(
      isUnconditional ? 'UNCONDITIONAL (/U)' : 'QUICK (/Q)',
      h.callsign,
      h.handNumber,
      cleanEpitaph
    );

    const finishFormat = () => {
      const nextEra = this.meta.era + 1;
      const epitaphTxt = [
        `=== ERA #${nextEra} — BORN FROM THE ASHES OF ERA #${archived.era} ===`,
        `Previous era ended by: Hand #${h.handNumber} (${h.callsign} · ${h.region})`,
        `Method: ${archived.formatMode}`,
        `Date: ${new Date().toISOString()}`,
        '',
        'EPITAPH:',
        cleanEpitaph,
        '',
        isUnconditional
          ? 'Every sector 0..2879 was overwritten with 0xF6. Nothing remains.'
          : 'Quick format only cleared FAT1/FAT2 & Root Dir. Check HEXVIEW for ghosts...',
        '',
      ].join('\r\n');

      this.disk.writeFile('EPITAPH.TXT', epitaphTxt);
      this.meta.era = nextEra;
      this.meta.eraStartedAt = Date.now();
      this.meta.eraHands = 1;
      this.meta.fileMeta = {
        'EPITAPH.TXT': {
          createdHand: h.handNumber,
          lastTouchedHand: h.handNumber,
          rotCount: 0,
          creator: h.callsign,
        },
      };
      h.stats.formatted = {
        mode: archived.formatMode,
        archivedEra: archived.era,
        wipedBytes: archived.finalUsedBytes,
        wipedFiles: archived.finalFileCount,
        epitaph: cleanEpitaph,
      };
      this.formatJob = null;
      this._persist();

      this._pushSystemChat(
        `🔥 ERA #${archived.era} ENDED by ${h.callsign} via ${archived.formatMode}! "${cleanEpitaph}" — Era #${nextEra} begins.`
      );
      this.emit('era:ended', {
        archivedEra: archived,
        newEra: nextEra,
        epitaph: cleanEpitaph,
        byCallsign: h.callsign,
      });
      this._emitHolderDiskUpdate();
      this._emitPublicUpdate();
    };

    if (!isUnconditional) {
      this.disk.formatQuick(cleanLabel);
      finishFormat();
      return { mode: 'quick', archivedEra: archived.era, newEra: this.meta.era };
    }

    // Unconditional FORMAT A: /U — dramatic 80-cylinder 0xF6 sweep!
    // Extend holder lease so it never times out mid-format
    h.expiresAt = Math.max(h.expiresAt, Date.now() + CYLINDERS * this.formatStepMs + 30000);
    this._pushSystemChat(
      `⚠️ ALARM! ${h.callsign} initiated FORMAT A: /U! Sweeping 80 cylinders with 0xF6...`
    );

    let cyl = 0;
    this.formatJob = {
      cylinder: 0,
      byCallsign: h.callsign,
      byHand: h.handNumber,
      clientId,
      timer: null,
    };

    const step = () => {
      if (!this.formatJob) return;
      const lbas = this.disk.wipeCylinder(cyl);
      this.formatJob.cylinder = cyl;
      this.emit('format:progress', {
        cylinder: cyl,
        total: CYLINDERS,
        lbas,
        byCallsign: h.callsign,
      });
      cyl += 1;
      if (cyl < CYLINDERS) {
        this.formatJob.timer = setTimeout(step, this.formatStepMs);
      } else {
        this.disk.finalizeHeadersAfterWipe(cleanLabel);
        finishFormat();
      }
    };
    this.formatJob.timer = setTimeout(step, this.formatStepMs);
    this._emitPublicUpdate();
    return { mode: 'unconditional', streaming: true, cylinders: CYLINDERS, archivedEra: archived.era };
  }

  // --- IRC Waiting Room Chat ---

  postChat(clientId, text) {
    const sess = this.sessions.get(clientId);
    if (!sess) throw new Error('Unknown session');
    const now = Date.now();
    if (now - sess.lastChatAt < 1200) {
      throw new Error('Slow down — 1 message every 1.2s in #drive-a-lobby');
    }
    const clean = String(text || '').trim().replace(/\s+/g, ' ').slice(0, MAX_CHAT_LEN);
    if (!clean) return null;
    sess.lastChatAt = now;

    const msg = {
      id: crypto.randomBytes(4).toString('hex'),
      ts: now,
      callsign: sess.callsign,
      region: sess.region,
      text: clean,
      system: false,
      isHolder: Boolean(this.holder && this.holder.clientId === clientId),
    };
    this.meta.chat.push(msg);
    if (this.meta.chat.length > MAX_CHAT_HISTORY) {
      this.meta.chat = this.meta.chat.slice(-MAX_CHAT_HISTORY);
    }
    this._persist();
    this.emit('chat:msg', msg);
    return msg;
  }

  // --- Museum Inspection ---

  getMuseumList() {
    return this.meta.museum;
  }

  getMuseumImagePath(eraNum) {
    const padded = String(Number(eraNum)).padStart(4, '0');
    const file = path.join(this.museumDir, `era_${padded}.img`);
    if (!fs.existsSync(file)) return null;
    return file;
  }

  inspectMuseumEra(eraNum) {
    const imgFile = this.getMuseumImagePath(eraNum);
    if (!imgFile) return null;
    const record = this.meta.museum.find((m) => m.era === Number(eraNum)) || null;
    const disk = new Fat12Disk(fs.readFileSync(imgFile));
    return {
      record,
      stats: disk.getStats(),
      sectorMap: disk.getSectorMapString(),
      files: disk.listFiles(),
      deletedGhosts: disk.listDeletedGhosts(),
    };
  }

  readMuseumFile(eraNum, rawName) {
    const imgFile = this.getMuseumImagePath(eraNum);
    if (!imgFile) return null;
    const disk = new Fat12Disk(fs.readFileSync(imgFile));
    const { fullName } = normalize83Name(rawName);
    const data = disk.readFile(fullName);
    return { name: fullName, data };
  }

  // --- Snapshots & Tick ---

  _publicHolderView() {
    if (!this.holder) return null;
    return {
      callsign: this.holder.callsign,
      region: this.holder.region,
      handNumber: this.holder.handNumber,
      eraHandNumber: this.holder.eraHandNumber,
      startedAt: this.holder.startedAt,
      expiresAt: this.holder.expiresAt,
    };
  }

  getPublicSnapshot() {
    const now = Date.now();
    if (this.passTicket && this.passTicket.expiresAt <= now) {
      this.passTicket = null;
    }
    return {
      era: this.meta.era,
      eraStartedAt: this.meta.eraStartedAt,
      handCount: this.meta.handCount,
      eraHands: this.meta.eraHands,
      stats: this.disk.getStats(),
      sectorMap: this.disk.getSectorMapString(),
      holder: this._publicHolderView(),
      queueLength: this.queue.length,
      onlineCount: this.sessions.size,
      writeProtectRemainingSec: this.getWriteProtectRemainingSec(),
      passTicketActive: Boolean(this.passTicket),
      formatting: this.formatJob
        ? { cylinder: this.formatJob.cylinder, total: CYLINDERS, byCallsign: this.formatJob.byCallsign }
        : null,
      chat: this.meta.chat,
      museum: this.meta.museum.slice(0, 20),
    };
  }

  getHolderDiskState() {
    const files = this.disk.listFiles().map((f) => {
      const m = this.meta.fileMeta[f.name] || {
        createdHand: 0,
        lastTouchedHand: 0,
        rotCount: 0,
        creator: 'UNKNOWN',
      };
      return {
        ...f,
        createdHand: m.createdHand,
        lastTouchedHand: m.lastTouchedHand,
        ageHands: Math.max(0, this.meta.handCount - (m.lastTouchedHand || 0)),
        rotCount: m.rotCount || 0,
        creator: m.creator || 'UNKNOWN',
      };
    });
    return {
      era: this.meta.era,
      handCount: this.meta.handCount,
      stats: this.disk.getStats(),
      files,
      deletedGhosts: this.disk.listDeletedGhosts(),
      writeProtectRemainingSec: this.getWriteProtectRemainingSec(),
      formatHoldRemainingSec: this.getFormatHoldRemainingSec(),
    };
  }

  _emitPublicUpdate() {
    this.emit('public:update', this.getPublicSnapshot());
  }

  _emitHolderDiskUpdate() {
    if (this.holder) {
      this.emit('holder:disk_update', {
        clientId: this.holder.clientId,
        diskState: this.getHolderDiskState(),
      });
    }
  }

  _tick() {
    const now = Date.now();
    if (this.passTicket && this.passTicket.expiresAt <= now) {
      this.passTicket = null;
      this._pushSystemChat('An unclaimed Pass-to-Friend ticket expired. A:\\ returned to the public queue.');
      if (!this.holder && !this.formatJob) {
        this._grantNextInQueue();
      } else {
        this._emitPublicUpdate();
      }
    }
    if (this.holder && !this.formatJob) {
      if (now >= this.holder.expiresAt) {
        this._releaseHolder('lease_expired', false);
      } else if (now - this.holder.lastActiveAt >= this.idleSeconds * 1000) {
        this._releaseHolder('idle_timeout', false);
      }
    }
  }

  close() {
    clearInterval(this._tickTimer);
    if (this.formatJob?.timer) clearTimeout(this.formatJob.timer);
    this._persist();
  }
}
