/**
 * Real bit-exact 3.5" 1.44MB IBM FAT12 floppy disk engine.
 *
 * Geometry: 80 cylinders x 2 heads x 18 sectors/track = 2,880 sectors x 512 bytes = 1,474,560 bytes.
 * Layout:
 *   LBA 0       : Boot Sector / BPB (0x55 0xAA signature, mountable in DOSBox / Linux / macOS)
 *   LBA 1..9    : FAT #1 (12-bit packed entries)
 *   LBA 10..18  : FAT #2 (mirror)
 *   LBA 19..32  : Root Directory (224 entries x 32 bytes)
 *   LBA 33..2879: Data Area (2,847 clusters, cluster 2..2848)
 */

export const SECTOR_SIZE = 512;
export const CYLINDERS = 80;
export const HEADS = 2;
export const SECTORS_PER_TRACK = 18;
export const TOTAL_SECTORS = CYLINDERS * HEADS * SECTORS_PER_TRACK; // 2880
export const DISK_SIZE = TOTAL_SECTORS * SECTOR_SIZE; // 1,474,560

export const RESERVED_SECTORS = 1;
export const FAT_COUNT = 2;
export const SECTORS_PER_FAT = 9;
export const FAT1_START_SECTOR = RESERVED_SECTORS; // 1
export const FAT2_START_SECTOR = FAT1_START_SECTOR + SECTORS_PER_FAT; // 10
export const ROOT_START_SECTOR = FAT2_START_SECTOR + SECTORS_PER_FAT; // 19
export const ROOT_ENTRIES = 224;
export const ROOT_SECTORS = (ROOT_ENTRIES * 32) / SECTOR_SIZE; // 14
export const DATA_START_SECTOR = ROOT_START_SECTOR + ROOT_SECTORS; // 33
export const TOTAL_CLUSTERS = TOTAL_SECTORS - DATA_START_SECTOR; // 2847
export const MIN_CLUSTER = 2;
export const MAX_CLUSTER = MIN_CLUSTER + TOTAL_CLUSTERS - 1; // 2848
export const USABLE_BYTES = TOTAL_CLUSTERS * SECTOR_SIZE; // 1,457,664

export const ATTR_READ_ONLY = 0x01;
export const ATTR_HIDDEN = 0x02;
export const ATTR_SYSTEM = 0x04;
export const ATTR_VOLUME_ID = 0x08;
export const ATTR_DIRECTORY = 0x10;
export const ATTR_ARCHIVE = 0x20;

export const FORMAT_FILL_BYTE = 0xf6; // Historic MS-DOS FORMAT fill byte

/** Convert LBA (0..2879) to physical floppy CHS coordinates. */
export function lbaToChs(lba) {
  const safe = Math.max(0, Math.min(TOTAL_SECTORS - 1, lba | 0));
  const cylinder = Math.floor(safe / (HEADS * SECTORS_PER_TRACK));
  const rem = safe % (HEADS * SECTORS_PER_TRACK);
  const head = Math.floor(rem / SECTORS_PER_TRACK);
  const sector = (rem % SECTORS_PER_TRACK) + 1;
  return { lba: safe, cylinder, head, sector };
}

export function clusterToLba(cluster) {
  return DATA_START_SECTOR + (cluster - MIN_CLUSTER);
}

export function lbaToCluster(lba) {
  return lba >= DATA_START_SECTOR ? lba - DATA_START_SECTOR + MIN_CLUSTER : -1;
}

/** Encode a JS Date into DOS 16-bit time & date fields. */
export function encodeDosDateTime(date = new Date()) {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/** Decode DOS 16-bit time & date fields into ISO timestamp string. */
export function decodeDosDateTime(dosTime, dosDate) {
  const year = 1980 + ((dosDate >> 9) & 0x7f);
  const month = Math.max(1, Math.min(12, (dosDate >> 5) & 0x0f));
  const day = Math.max(1, Math.min(31, dosDate & 0x1f));
  const hours = Math.min(23, (dosTime >> 11) & 0x1f);
  const minutes = Math.min(59, (dosTime >> 5) & 0x3f);
  const seconds = Math.min(58, (dosTime & 0x1f) * 2);
  return new Date(Date.UTC(year, month - 1, day, hours, minutes, seconds)).toISOString();
}

const VALID_83_CHAR = /[^A-Z0-9_\-~!#$%^&(){}]/g;

/**
 * Normalize an arbitrary filename into strict DOS 8.3 uppercase format.
 * Returns { name8, ext3, fullName } or throws if completely empty.
 */
export function normalize83Name(rawName) {
  const cleaned = String(rawName || '')
    .trim()
    .replace(/^.*[\\/]/, '')
    .toUpperCase();
  if (!cleaned) {
    throw new Error('Filename cannot be empty');
  }
  const dotIdx = cleaned.lastIndexOf('.');
  let base = dotIdx >= 0 ? cleaned.slice(0, dotIdx) : cleaned;
  let ext = dotIdx >= 0 ? cleaned.slice(dotIdx + 1) : '';
  base = base.replace(VALID_83_CHAR, '').slice(0, 8);
  ext = ext.replace(VALID_83_CHAR, '').slice(0, 3);
  if (!base) {
    base = 'FILE';
  }
  const name8 = base.padEnd(8, ' ');
  const ext3 = ext.padEnd(3, ' ');
  const fullName = ext ? `${base}.${ext}` : base;
  return { name8, ext3, fullName };
}

function decode83FromEntry(buf, off) {
  const rawBase = buf.subarray(off, off + 8).toString('latin1').trimEnd();
  const rawExt = buf.subarray(off + 8, off + 11).toString('latin1').trimEnd();
  return rawExt ? `${rawBase}.${rawExt}` : rawBase;
}

/**
 * Real x86 16-bit boot stub (starts at offset 0x3E) that prints:
 * "A:\ - THE INTERNET'S ONLY 1.44MB FLOPPY\r\n" and halts.
 */
function buildBootSector(volumeLabel = 'DRIVE-A', serialNumber = 0x19950824) {
  const boot = Buffer.alloc(SECTOR_SIZE, 0x00);
  // Jump over BPB to 0x3E (JMP SHORT 0x3C; NOP)
  boot[0] = 0xeb;
  boot[1] = 0x3c;
  boot[2] = 0x90;
  // OEM Name (8 bytes)
  boot.write('DRIVE-A ', 3, 8, 'ascii');
  // BIOS Parameter Block (BPB)
  boot.writeUInt16LE(SECTOR_SIZE, 11); // Bytes per sector
  boot[13] = 1; // Sectors per cluster
  boot.writeUInt16LE(RESERVED_SECTORS, 14); // Reserved sectors
  boot[16] = FAT_COUNT; // Number of FATs
  boot.writeUInt16LE(ROOT_ENTRIES, 17); // Max root directory entries
  boot.writeUInt16LE(TOTAL_SECTORS, 19); // Total sectors (16-bit)
  boot[21] = 0xf0; // Media descriptor (3.5" 1.44MB)
  boot.writeUInt16LE(SECTORS_PER_FAT, 22); // Sectors per FAT
  boot.writeUInt16LE(SECTORS_PER_TRACK, 24); // Sectors per track
  boot.writeUInt16LE(HEADS, 26); // Number of heads
  boot.writeUInt32LE(0, 28); // Hidden sectors
  boot.writeUInt32LE(0, 32); // Total sectors (32-bit, 0 since < 65536)
  // Extended Boot Record (FAT12)
  boot[36] = 0x00; // Drive number (floppy A:)
  boot[37] = 0x00; // Reserved
  boot[38] = 0x29; // Extended boot signature
  boot.writeUInt32LE(serialNumber >>> 0, 39); // Volume serial number
  const label11 = String(volumeLabel || 'DRIVE-A')
    .toUpperCase()
    .replace(/[^A-Z0-9 _-]/g, '')
    .slice(0, 11)
    .padEnd(11, ' ');
  boot.write(label11, 43, 11, 'ascii');
  boot.write('FAT12   ', 54, 8, 'ascii');

  // Minimal 16-bit real-mode boot code at offset 0x3E:
  // cli; xor ax,ax; mov ds,ax; mov si,0x7c58; loop: lodsb; test al,al; jz halt; mov ah,0x0e; int 0x10; jmp loop; halt: hlt; jmp halt
  const code = Buffer.from([
    0xfa, // cli
    0x31, 0xc0, // xor ax, ax
    0x8e, 0xd8, // mov ds, ax
    0xbe, 0x58, 0x7c, // mov si, 0x7c58
    0xac, // lodsb
    0x84, 0xc0, // test al, al
    0x74, 0x06, // jz +6 (halt)
    0xb4, 0x0e, // mov ah, 0x0e
    0xcd, 0x10, // int 0x10
    0xeb, 0xf5, // jmp -11 (loop)
    0xf4, // hlt
    0xeb, 0xfd, // jmp -3 (halt)
  ]);
  code.copy(boot, 0x3e);
  const msg = "A:\\ - THE INTERNET'S ONLY 1.44MB FLOPPY\r\nNOT A BOOTABLE DISK.\r\n\0";
  boot.write(msg, 0x58, 'ascii');

  // Boot signature
  boot[510] = 0x55;
  boot[511] = 0xaa;
  return boot;
}

export class Fat12Disk {
  /**
   * @param {Buffer} [buffer] Optional existing 1,474,560-byte image
   * @param {{ allocCursor?: number, onSectorActivity?: (ev: {op: string, lbas: number[]}) => void }} [opts]
   */
  constructor(buffer = null, opts = {}) {
    if (buffer) {
      if (buffer.length !== DISK_SIZE) {
        throw new Error(`Invalid FAT12 image size: expected ${DISK_SIZE}, got ${buffer.length}`);
      }
      this.img = Buffer.from(buffer);
    } else {
      this.img = Buffer.alloc(DISK_SIZE, 0x00);
      this.formatFull('DRIVE-A');
    }
    this.allocCursor = opts.allocCursor || MIN_CLUSTER;
    this.onSectorActivity = opts.onSectorActivity || null;
  }

  _emit(op, lbas) {
    if (this.onSectorActivity && lbas.length > 0) {
      this.onSectorActivity({ op, lbas });
    }
  }

  /** Export raw 1,474,560-byte Buffer (valid FAT12 .img). */
  toBuffer() {
    return Buffer.from(this.img);
  }

  /** Read 12-bit FAT entry for cluster `c`. */
  getFatEntry(c) {
    if (c < 0 || c > MAX_CLUSTER) {
      throw new RangeError(`Cluster out of range: ${c}`);
    }
    const fatBase = FAT1_START_SECTOR * SECTOR_SIZE;
    const off = Math.floor((c * 3) / 2);
    const b0 = this.img[fatBase + off];
    const b1 = this.img[fatBase + off + 1];
    return (c & 1) === 0 ? b0 | ((b1 & 0x0f) << 8) : (b0 >> 4) | (b1 << 4);
  }

  /** Write 12-bit FAT entry to BOTH FAT #1 and FAT #2. */
  setFatEntry(c, value) {
    if (c < 0 || c > MAX_CLUSTER) {
      throw new RangeError(`Cluster out of range: ${c}`);
    }
    const v = value & 0x0fff;
    const off = Math.floor((c * 3) / 2);
    const bases = [FAT1_START_SECTOR * SECTOR_SIZE, FAT2_START_SECTOR * SECTOR_SIZE];
    for (const base of bases) {
      if ((c & 1) === 0) {
        this.img[base + off] = v & 0xff;
        this.img[base + off + 1] = (this.img[base + off + 1] & 0xf0) | ((v >> 8) & 0x0f);
      } else {
        this.img[base + off] = (this.img[base + off] & 0x0f) | ((v & 0x0f) << 4);
        this.img[base + off + 1] = (v >> 4) & 0xff;
      }
    }
  }

  /** Follow a cluster chain safely (guards against corrupt/cyclic FAT). */
  getClusterChain(firstCluster) {
    const chain = [];
    if (!firstCluster || firstCluster < MIN_CLUSTER || firstCluster > MAX_CLUSTER) {
      return chain;
    }
    const seen = new Set();
    let cur = firstCluster;
    while (cur >= MIN_CLUSTER && cur <= MAX_CLUSTER && !seen.has(cur) && chain.length < TOTAL_CLUSTERS) {
      seen.add(cur);
      chain.push(cur);
      const next = this.getFatEntry(cur);
      if (next >= 0xff8 || next === 0x000 || next === 0xff7) {
        break;
      }
      cur = next;
    }
    return chain;
  }

  /** Write volume label directory entry into slot 0. */
  _writeVolumeLabelEntry(volumeLabel = 'DRIVE-A', date = new Date()) {
    const off = ROOT_START_SECTOR * SECTOR_SIZE;
    this.img.fill(0x00, off, off + 32);
    const label11 = String(volumeLabel || 'DRIVE-A')
      .toUpperCase()
      .replace(/[^A-Z0-9 _-]/g, '')
      .slice(0, 11)
      .padEnd(11, ' ');
    this.img.write(label11, off, 11, 'ascii');
    this.img[off + 11] = ATTR_VOLUME_ID;
    const { dosTime, dosDate } = encodeDosDateTime(date);
    this.img.writeUInt16LE(dosTime, off + 22);
    this.img.writeUInt16LE(dosDate, off + 24);
  }

  /**
   * Unconditional full format (writes 0xF6 across data area, rebuilds BPB/FAT/Root).
   */
  formatFull(volumeLabel = 'DRIVE-A', serialNumber = Date.now() & 0xffffffff) {
    const boot = buildBootSector(volumeLabel, serialNumber);
    boot.copy(this.img, 0);
    // Clear FAT1, FAT2, Root Dir
    this.img.fill(0x00, FAT1_START_SECTOR * SECTOR_SIZE, DATA_START_SECTOR * SECTOR_SIZE);
    // Fill Data area with classic MS-DOS 0xF6
    this.img.fill(FORMAT_FILL_BYTE, DATA_START_SECTOR * SECTOR_SIZE, DISK_SIZE);
    // Initialize reserved FAT entries 0 & 1
    this.setFatEntry(0, 0xff0);
    this.setFatEntry(1, 0xfff);
    this._writeVolumeLabelEntry(volumeLabel);
    this.allocCursor = MIN_CLUSTER;
    this._emit('ERASE', [0, 1, 10, 19]);
  }

  /**
   * Quick format: clears FAT1/FAT2 and Root Directory entries, leaving data sectors
   * 33..2879 physically untouched so forensic hex viewers can still see ghosts!
   */
  formatQuick(volumeLabel = 'DRIVE-A', serialNumber = Date.now() & 0xffffffff) {
    const boot = buildBootSector(volumeLabel, serialNumber);
    boot.copy(this.img, 0);
    this.img.fill(0x00, FAT1_START_SECTOR * SECTOR_SIZE, DATA_START_SECTOR * SECTOR_SIZE);
    this.setFatEntry(0, 0xff0);
    this.setFatEntry(1, 0xfff);
    this._writeVolumeLabelEntry(volumeLabel);
    this.allocCursor = MIN_CLUSTER;
    const touched = [];
    for (let s = 0; s < DATA_START_SECTOR; s++) touched.push(s);
    this._emit('ERASE', touched);
  }

  /**
   * Wipe a single physical cylinder (0..79, 36 sectors) with 0xF6 for live FORMAT A: /U streaming.
   * Returns the array of LBA sectors wiped in that cylinder.
   */
  wipeCylinder(cylinder) {
    if (cylinder < 0 || cylinder >= CYLINDERS) {
      throw new RangeError(`Invalid cylinder: ${cylinder}`);
    }
    const startLba = cylinder * HEADS * SECTORS_PER_TRACK;
    const lbas = [];
    for (let i = 0; i < HEADS * SECTORS_PER_TRACK; i++) {
      const lba = startLba + i;
      this.img.fill(FORMAT_FILL_BYTE, lba * SECTOR_SIZE, (lba + 1) * SECTOR_SIZE);
      lbas.push(lba);
    }
    this._emit('ERASE', lbas);
    return lbas;
  }

  /** Finalize FAT12 headers after all 80 cylinders have been wiped. */
  finalizeHeadersAfterWipe(volumeLabel = 'DRIVE-A', serialNumber = Date.now() & 0xffffffff) {
    const boot = buildBootSector(volumeLabel, serialNumber);
    boot.copy(this.img, 0);
    this.img.fill(0x00, FAT1_START_SECTOR * SECTOR_SIZE, DATA_START_SECTOR * SECTOR_SIZE);
    this.setFatEntry(0, 0xff0);
    this.setFatEntry(1, 0xfff);
    this._writeVolumeLabelEntry(volumeLabel);
    this.allocCursor = MIN_CLUSTER;
    this._emit('WRITE', [0, 1, 10, 19]);
  }

  /** Read volume label from BPB / root entry. */
  getVolumeLabel() {
    return this.img.subarray(43, 54).toString('ascii').trim();
  }

  /** Return all active files in Root Directory. */
  listFiles() {
    const files = [];
    const rootBase = ROOT_START_SECTOR * SECTOR_SIZE;
    for (let slot = 0; slot < ROOT_ENTRIES; slot++) {
      const off = rootBase + slot * 32;
      const firstByte = this.img[off];
      if (firstByte === 0x00) break;
      if (firstByte === 0xe5) continue;
      const attr = this.img[off + 11];
      if (attr & ATTR_VOLUME_ID || attr & ATTR_DIRECTORY || attr === 0x0f) continue;

      const name = decode83FromEntry(this.img, off);
      const dosTime = this.img.readUInt16LE(off + 22);
      const dosDate = this.img.readUInt16LE(off + 24);
      const firstCluster = this.img.readUInt16LE(off + 26);
      const size = this.img.readUInt32LE(off + 28);
      const clusters = this.getClusterChain(firstCluster);
      const lbas = clusters.map(clusterToLba);

      files.push({
        slot,
        name,
        size,
        allocatedBytes: clusters.length * SECTOR_SIZE,
        firstCluster,
        clusters,
        lbas,
        attr,
        modifiedAt: decodeDosDateTime(dosTime, dosDate),
      });
    }
    return files;
  }

  /** Find an active file by 8.3 name (case-insensitive). */
  findFile(rawName) {
    const { fullName } = normalize83Name(rawName);
    return this.listFiles().find((f) => f.name === fullName) || null;
  }

  /** Read raw file bytes from disk (emits READ sector telemetry). */
  readFile(rawName) {
    const file = this.findFile(rawName);
    if (!file) {
      throw new Error(`File not found: ${rawName}`);
    }
    if (file.size === 0 || file.clusters.length === 0) {
      this._emit('READ', [ROOT_START_SECTOR + Math.floor((file.slot * 32) / SECTOR_SIZE)]);
      return Buffer.alloc(0);
    }
    const out = Buffer.alloc(file.size);
    let written = 0;
    const touched = [ROOT_START_SECTOR + Math.floor((file.slot * 32) / SECTOR_SIZE)];
    for (const c of file.clusters) {
      const lba = clusterToLba(c);
      touched.push(lba);
      const toCopy = Math.min(SECTOR_SIZE, file.size - written);
      this.img.copy(out, written, lba * SECTOR_SIZE, lba * SECTOR_SIZE + toCopy);
      written += toCopy;
      if (written >= file.size) break;
    }
    this._emit('READ', touched);
    return out;
  }

  /** Allocate `count` free clusters using next-fit so deleted ghosts linger longer. */
  _allocateClusters(count) {
    if (count === 0) return [];
    const free = [];
    for (let i = 0; i < TOTAL_CLUSTERS && free.length < count; i++) {
      const c = MIN_CLUSTER + ((this.allocCursor - MIN_CLUSTER + i) % TOTAL_CLUSTERS);
      if (this.getFatEntry(c) === 0x000) {
        free.push(c);
      }
    }
    if (free.length < count) {
      const availBytes = free.length * SECTOR_SIZE;
      const needBytes = count * SECTOR_SIZE;
      throw new Error(
        `DISK FULL: Need ${needBytes.toLocaleString()} bytes (${count} sectors), only ${availBytes.toLocaleString()} bytes free. Delete something first!`
      );
    }
    for (let i = 0; i < free.length; i++) {
      const cur = free[i];
      const next = i + 1 < free.length ? free[i + 1] : 0xfff;
      this.setFatEntry(cur, next);
    }
    this.allocCursor = MIN_CLUSTER + ((free[free.length - 1] - MIN_CLUSTER + 1) % TOTAL_CLUSTERS);
    return free;
  }

  /** Find a root directory slot: prefer virgin 0x00 slots first to preserve 0xE5 ghosts. */
  _findFreeDirSlot() {
    const rootBase = ROOT_START_SECTOR * SECTOR_SIZE;
    let firstDeleted = -1;
    for (let slot = 1; slot < ROOT_ENTRIES; slot++) {
      const b = this.img[rootBase + slot * 32];
      if (b === 0x00) {
        return slot;
      }
      if (b === 0xe5 && firstDeleted === -1) {
        firstDeleted = slot;
      }
    }
    if (firstDeleted !== -1) return firstDeleted;
    throw new Error('ROOT DIRECTORY FULL: Maximum 223 files reached. Delete a file first!');
  }

  /**
   * Write or overwrite a file in Root Directory.
   * When overwriting an existing file, frees old chain first (without zeroing old data)
   * and writes fresh sectors.
   */
  writeFile(rawName, content, date = new Date()) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const { name8, ext3, fullName } = normalize83Name(rawName);
    const existing = this.findFile(fullName);

    const neededClusters = Math.ceil(data.length / SECTOR_SIZE);
    const existingClusters = existing ? existing.clusters : [];
    const currentStats = this.getStats();
    const effectiveFreeClusters = currentStats.freeClusters + existingClusters.length;

    if (neededClusters > effectiveFreeClusters) {
      throw new Error(
        `DISK FULL: ${fullName} needs ${neededClusters * SECTOR_SIZE} bytes, only ${effectiveFreeClusters * SECTOR_SIZE} bytes available.`
      );
    }

    // Free old clusters if overwriting (leaves old bytes as ghosts until overwritten)
    if (existing) {
      for (const c of existing.clusters) {
        this.setFatEntry(c, 0x000);
      }
    }

    const clusters = this._allocateClusters(neededClusters);
    const slot = existing ? existing.slot : this._findFreeDirSlot();
    const touched = [FAT1_START_SECTOR, FAT2_START_SECTOR];

    for (let i = 0; i < clusters.length; i++) {
      const lba = clusterToLba(clusters[i]);
      touched.push(lba);
      const sectorStart = lba * SECTOR_SIZE;
      const chunk = data.subarray(i * SECTOR_SIZE, (i + 1) * SECTOR_SIZE);
      this.img.fill(0x00, sectorStart, sectorStart + SECTOR_SIZE);
      chunk.copy(this.img, sectorStart);
    }

    const off = ROOT_START_SECTOR * SECTOR_SIZE + slot * 32;
    this.img.fill(0x00, off, off + 32);
    this.img.write(name8, off, 8, 'ascii');
    this.img.write(ext3, off + 8, 3, 'ascii');
    this.img[off + 11] = ATTR_ARCHIVE;
    const { dosTime, dosDate } = encodeDosDateTime(date);
    this.img.writeUInt16LE(dosTime, off + 22);
    this.img.writeUInt16LE(dosDate, off + 24);
    this.img.writeUInt16LE(clusters.length > 0 ? clusters[0] : 0, off + 26);
    this.img.writeUInt32LE(data.length, off + 28);

    const dirLba = ROOT_START_SECTOR + Math.floor((slot * 32) / SECTOR_SIZE);
    touched.push(dirLba);
    this._emit('WRITE', touched);

    return {
      slot,
      name: fullName,
      size: data.length,
      allocatedBytes: clusters.length * SECTOR_SIZE,
      firstCluster: clusters[0] || 0,
      clusters,
      lbas: clusters.map(clusterToLba),
      overwrote: Boolean(existing),
    };
  }

  /**
   * Authentic FAT12 soft-delete:
   * - Replaces directory entry byte 0 with 0xE5
   * - Marks FAT cluster chain as 0x000 (free)
   * - DOES NOT zero out data sectors (ghost bytes remain recoverable!)
   */
  deleteFile(rawName) {
    const file = this.findFile(rawName);
    if (!file) {
      throw new Error(`File not found: ${rawName}`);
    }
    const off = ROOT_START_SECTOR * SECTOR_SIZE + file.slot * 32;
    this.img[off] = 0xe5;
    for (const c of file.clusters) {
      this.setFatEntry(c, 0x000);
    }
    const dirLba = ROOT_START_SECTOR + Math.floor((file.slot * 32) / SECTOR_SIZE);
    this._emit('ERASE', [dirLba, FAT1_START_SECTOR, FAT2_START_SECTOR, ...file.lbas.slice(0, 6)]);
    return file;
  }

  /**
   * Scan Root Directory for authentic 0xE5 deleted file ghosts.
   * Reports whether contiguous clusters starting from firstCluster are still unallocated.
   */
  listDeletedGhosts() {
    const ghosts = [];
    const rootBase = ROOT_START_SECTOR * SECTOR_SIZE;
    for (let slot = 1; slot < ROOT_ENTRIES; slot++) {
      const off = rootBase + slot * 32;
      const firstByte = this.img[off];
      if (firstByte === 0x00) break;
      if (firstByte !== 0xe5) continue;

      const attr = this.img[off + 11];
      if (attr & ATTR_VOLUME_ID || attr & ATTR_DIRECTORY || attr === 0x0f) continue;

      const restBase = this.img.subarray(off + 1, off + 8).toString('latin1').trimEnd();
      const rawExt = this.img.subarray(off + 8, off + 11).toString('latin1').trimEnd();
      const ghostName = rawExt ? `?${restBase}.${rawExt}` : `?${restBase}`;
      const dosTime = this.img.readUInt16LE(off + 22);
      const dosDate = this.img.readUInt16LE(off + 24);
      const firstCluster = this.img.readUInt16LE(off + 26);
      const size = this.img.readUInt32LE(off + 28);
      const needed = Math.ceil(size / SECTOR_SIZE);

      let freeContiguous = 0;
      if (firstCluster >= MIN_CLUSTER && firstCluster <= MAX_CLUSTER && needed > 0) {
        for (let i = 0; i < needed; i++) {
          const c = firstCluster + i;
          if (c <= MAX_CLUSTER && this.getFatEntry(c) === 0x000) {
            freeContiguous++;
          } else {
            break;
          }
        }
      }

      let status = 'OVERWRITTEN';
      if (needed === 0) status = 'INTACT';
      else if (freeContiguous === needed) status = 'INTACT';
      else if (freeContiguous > 0) status = 'PARTIAL';

      // Extract small printable preview from first cluster if still free
      let preview = '';
      if (firstCluster >= MIN_CLUSTER && firstCluster <= MAX_CLUSTER) {
        const lba = clusterToLba(firstCluster);
        const slice = this.img.subarray(lba * SECTOR_SIZE, lba * SECTOR_SIZE + Math.min(96, size || 96));
        preview = slice.toString('latin1').replace(/[^\x20-\x7e]/g, '.');
      }

      ghosts.push({
        slot,
        ghostName,
        size,
        firstCluster,
        firstLba: firstCluster >= MIN_CLUSTER ? clusterToLba(firstCluster) : -1,
        neededClusters: needed,
        freeContiguous,
        status,
        modifiedAt: decodeDosDateTime(dosTime, dosDate),
        preview,
      });
    }
    return ghosts;
  }

  /**
   * Classic MS-DOS UNDELETE: restore a 0xE5 slot by supplying the missing first letter.
   * Re-links contiguous free clusters starting at firstCluster (recovering intact or surviving bytes).
   */
  undeleteFile(slot, firstChar) {
    const ch = String(firstChar || '')
      .trim()
      .toUpperCase()
      .replace(VALID_83_CHAR, '')[0];
    if (!ch) {
      throw new Error('Provide a valid A-Z or 0-9 first character to undelete');
    }
    if (slot < 1 || slot >= ROOT_ENTRIES) {
      throw new RangeError('Invalid root directory slot');
    }
    const off = ROOT_START_SECTOR * SECTOR_SIZE + slot * 32;
    if (this.img[off] !== 0xe5) {
      throw new Error('Selected slot is not a deleted (0xE5) ghost entry');
    }
    const restBase = this.img.subarray(off + 1, off + 8).toString('latin1').trimEnd();
    const rawExt = this.img.subarray(off + 8, off + 11).toString('latin1').trimEnd();
    const candidateName = rawExt ? `${ch}${restBase}.${rawExt}` : `${ch}${restBase}`;
    if (this.findFile(candidateName)) {
      throw new Error(`Active file ${candidateName} already exists — pick another first letter or delete it first`);
    }

    const firstCluster = this.img.readUInt16LE(off + 26);
    const size = this.img.readUInt32LE(off + 28);
    const needed = Math.ceil(size / SECTOR_SIZE);

    if (needed > 0) {
      if (firstCluster < MIN_CLUSTER || firstCluster > MAX_CLUSTER) {
        throw new Error('Ghost cluster pointer is invalid');
      }
      const recoverable = [];
      for (let i = 0; i < needed; i++) {
        const c = firstCluster + i;
        if (c > MAX_CLUSTER || this.getFatEntry(c) !== 0x000) break;
        recoverable.push(c);
      }
      if (recoverable.length === 0) {
        throw new Error('All sectors of this ghost have already been overwritten by newer files');
      }
      for (let i = 0; i < recoverable.length; i++) {
        this.setFatEntry(recoverable[i], i + 1 < recoverable.length ? recoverable[i + 1] : 0xfff);
      }
      if (recoverable.length < needed) {
        // Clamp file size to surviving contiguous bytes
        this.img.writeUInt32LE(recoverable.length * SECTOR_SIZE, off + 28);
      }
      this.img[off] = ch.charCodeAt(0);
      const dirLba = ROOT_START_SECTOR + Math.floor((slot * 32) / SECTOR_SIZE);
      this._emit('WRITE', [dirLba, FAT1_START_SECTOR, ...recoverable.map(clusterToLba)]);
      return {
        name: candidateName,
        recoveredBytes: Math.min(size, recoverable.length * SECTOR_SIZE),
        originalBytes: size,
        partial: recoverable.length < needed,
      };
    }

    this.img[off] = ch.charCodeAt(0);
    const dirLba = ROOT_START_SECTOR + Math.floor((slot * 32) / SECTOR_SIZE);
    this._emit('WRITE', [dirLba]);
    return { name: candidateName, recoveredBytes: 0, originalBytes: 0, partial: false };
  }

  /**
   * Apply authentic magnetic Bit-Rot to a specific file's physical data sectors.
   * For BMP files, avoids flipping bytes in the header/palette so pixels glitch visibly
   * without breaking the container; for HTML files, flips safe ASCII bytes in body/text
   * regions so folk-apps visibly decay without instantly throwing syntax errors;
   * for TXT/DAT/other files, flips real bits anywhere in the payload!
   */
  applyBitRotToFile(rawName, flips = 1, rng = Math.random) {
    const file = this.findFile(rawName);
    if (!file || file.size === 0 || file.lbas.length === 0) return { flipped: 0, lbas: [] };

    const ext = file.name.includes('.') ? file.name.split('.').pop() : '';
    const raw = this.readFile(file.name);
    let minOffset = 0;
    if (ext === 'BMP' && file.size > 1078) {
      // Preserve 54-byte header + 1024-byte palette for 8-bit BMPs (or 54B for 24-bit)
      const bpp = raw.readUInt16LE(28);
      minOffset = bpp <= 8 ? Math.min(raw.readUInt32LE(10) || 1078, file.size - 1) : 54;
    }

    const touchedLbas = new Set();
    const usedFlips = new Set();
    let flipped = 0;

    if (ext === 'HTML' || ext === 'HTM') {
      // Find safe visible text positions outside <script>/<style> tags so rot creates creepy visual decay
      const text = raw.toString('latin1');
      const safeOffsets = [];
      let inTag = false;
      let inScript = false;
      for (let i = 0; i < text.length; i++) {
        if (text.slice(i, i + 7).toLowerCase() === '<script') inScript = true;
        if (text.slice(i, i + 9).toLowerCase() === '</script>') inScript = false;
        if (text[i] === '<') inTag = true;
        else if (text[i] === '>') inTag = false;
        else if (!inTag && !inScript && raw[i] >= 0x41 && raw[i] <= 0x7a) {
          safeOffsets.push(i);
        }
      }
      for (let f = 0; f < flips && safeOffsets.length > 0; f++) {
        const pos = safeOffsets[Math.floor(rng() * safeOffsets.length)];
        const clusterIdx = Math.floor(pos / SECTOR_SIZE);
        const offsetInSector = pos % SECTOR_SIZE;
        const lba = file.lbas[clusterIdx];
        if (lba === undefined) continue;
        const abs = lba * SECTOR_SIZE + offsetInSector;
        const bit = Math.floor(rng() * 3);
        const key = `${abs}:${bit}`;
        if (usedFlips.has(key)) continue;
        usedFlips.add(key);
        this.img[abs] ^= 1 << bit;
        touchedLbas.add(lba);
        flipped++;
      }
    } else {
      const span = Math.max(1, file.size - minOffset);
      for (let f = 0; f < flips; f++) {
        const pos = minOffset + Math.floor(rng() * span);
        const clusterIdx = Math.floor(pos / SECTOR_SIZE);
        const offsetInSector = pos % SECTOR_SIZE;
        const lba = file.lbas[clusterIdx];
        if (lba === undefined) continue;
        const abs = lba * SECTOR_SIZE + offsetInSector;
        const bit = ext === 'TXT' || ext === 'DAT' ? Math.floor(rng() * 5) : Math.floor(rng() * 8);
        const key = `${abs}:${bit}`;
        if (usedFlips.has(key)) continue;
        usedFlips.add(key);
        this.img[abs] ^= 1 << bit;
        touchedLbas.add(lba);
        flipped++;
      }
    }

    const lbas = [...touchedLbas];
    if (lbas.length > 0) this._emit('ROT', lbas);
    return { flipped, lbas };
  }

  /** Read a raw 512-byte physical sector for HEXVIEW.EXE forensics. */
  readSector(lba) {
    if (lba < 0 || lba >= TOTAL_SECTORS) {
      throw new RangeError(`LBA out of range: ${lba}`);
    }
    const start = lba * SECTOR_SIZE;
    this._emit('READ', [lba]);
    return {
      ...lbaToChs(lba),
      data: Buffer.from(this.img.subarray(start, start + SECTOR_SIZE)),
    };
  }

  /**
   * Build compact 2,880-character sector state string for the live 80x18 spectator radar:
   *   'B' = Boot sector (0)
   *   'F' = FAT tables (1..18)
   *   'R' = Root directory (19..32)
   *   'U' = Used data cluster
   *   'G' = Ghost data (unallocated cluster containing non-zero, non-0xF6 residual bytes!)
   *   'X' = Bad sector (0xFF7)
   *   '.' = Clean free cluster
   */
  getSectorMapString() {
    const chars = new Array(TOTAL_SECTORS);
    chars[0] = 'B';
    for (let s = FAT1_START_SECTOR; s < ROOT_START_SECTOR; s++) chars[s] = 'F';
    for (let s = ROOT_START_SECTOR; s < DATA_START_SECTOR; s++) chars[s] = 'R';

    for (let c = MIN_CLUSTER; c <= MAX_CLUSTER; c++) {
      const lba = clusterToLba(c);
      const val = this.getFatEntry(c);
      if (val === 0xff7) {
        chars[lba] = 'X';
      } else if (val !== 0x000) {
        chars[lba] = 'U';
      } else {
        // Check if unallocated sector holds ghost bytes (neither all 0x00 nor all 0xF6)
        const base = lba * SECTOR_SIZE;
        let hasGhost = false;
        for (let i = 0; i < SECTOR_SIZE; i += 4) {
          const b = this.img[base + i];
          if (b !== 0x00 && b !== FORMAT_FILL_BYTE) {
            hasGhost = true;
            break;
          }
        }
        chars[lba] = hasGhost ? 'G' : '.';
      }
    }
    return chars.join('');
  }

  /** Compute disk capacity & sector statistics. */
  getStats() {
    let usedClusters = 0;
    let badClusters = 0;
    let freeClusters = 0;
    let ghostClusters = 0;

    for (let c = MIN_CLUSTER; c <= MAX_CLUSTER; c++) {
      const v = this.getFatEntry(c);
      if (v === 0x000) {
        freeClusters++;
        const base = clusterToLba(c) * SECTOR_SIZE;
        for (let i = 0; i < SECTOR_SIZE; i += 8) {
          const b = this.img[base + i];
          if (b !== 0x00 && b !== FORMAT_FILL_BYTE) {
            ghostClusters++;
            break;
          }
        }
      } else if (v === 0xff7) {
        badClusters++;
      } else {
        usedClusters++;
      }
    }

    return {
      diskSize: DISK_SIZE,
      usableBytes: USABLE_BYTES,
      usedBytes: usedClusters * SECTOR_SIZE,
      freeBytes: freeClusters * SECTOR_SIZE,
      ghostBytes: ghostClusters * SECTOR_SIZE,
      usedClusters,
      freeClusters,
      ghostClusters,
      badClusters,
      totalClusters: TOTAL_CLUSTERS,
      fileCount: this.listFiles().length,
      ghostEntryCount: this.listDeletedGhosts().length,
      volumeLabel: this.getVolumeLabel(),
    };
  }
}
