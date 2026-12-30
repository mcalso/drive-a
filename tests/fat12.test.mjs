import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CYLINDERS,
  DATA_START_SECTOR,
  DISK_SIZE,
  FORMAT_FILL_BYTE,
  Fat12Disk,
  ROOT_START_SECTOR,
  SECTOR_SIZE,
  TOTAL_CLUSTERS,
  TOTAL_SECTORS,
  USABLE_BYTES,
  lbaToChs,
  normalize83Name,
} from '../src/fat12.mjs';
import { seedEraZero } from '../src/seed.mjs';

test('FAT12 disk geometry, BPB boot signature, and LBA->CHS mapping', () => {
  const disk = new Fat12Disk();
  const buf = disk.toBuffer();
  assert.equal(buf.length, DISK_SIZE);
  assert.equal(buf.length, 1474560);
  assert.equal(buf[510], 0x55);
  assert.equal(buf[511], 0xaa);
  assert.equal(buf.subarray(54, 62).toString('ascii'), 'FAT12   ');
  assert.equal(disk.getFatEntry(0), 0xff0);
  assert.equal(disk.getFatEntry(1), 0xfff);

  assert.deepEqual(lbaToChs(0), { lba: 0, cylinder: 0, head: 0, sector: 1 });
  assert.deepEqual(lbaToChs(18), { lba: 18, cylinder: 0, head: 1, sector: 1 });
  assert.deepEqual(lbaToChs(36), { lba: 36, cylinder: 1, head: 0, sector: 1 });
  assert.deepEqual(lbaToChs(TOTAL_SECTORS - 1), { lba: 2879, cylinder: 79, head: 1, sector: 18 });
});

test('12-bit FAT packing round-trips all 2,847 clusters cleanly and mirrors FAT1==FAT2', () => {
  const disk = new Fat12Disk();
  for (let c = 2; c <= 2848; c++) {
    disk.setFatEntry(c, (c * 13 + 7) & 0xfff);
  }
  for (let c = 2; c <= 2848; c++) {
    assert.equal(disk.getFatEntry(c), (c * 13 + 7) & 0xfff);
  }
  const fat1 = disk.img.subarray(SECTOR_SIZE, 10 * SECTOR_SIZE);
  const fat2 = disk.img.subarray(10 * SECTOR_SIZE, 19 * SECTOR_SIZE);
  assert.equal(Buffer.compare(fat1, fat2), 0);
});

test('Write, read, multi-cluster fragmentation, overwrite, zero-byte file, and 100% disk-full boundary', () => {
  const disk = new Fat12Disk();
  const payload = Buffer.alloc(4099, 0x41);
  payload.write('HELLO-FLOPPY-START', 0);
  payload.write('END-MARKER', 4089);

  const info = disk.writeFile('hello_world.txt', payload);
  assert.equal(info.name, 'HELLO_WO.TXT');
  assert.equal(info.clusters.length, 9);
  assert.equal(Buffer.compare(disk.readFile('HELLO_WO.TXT'), payload), 0);

  // Zero-byte file edge case
  disk.writeFile('EMPTY.TXT', Buffer.alloc(0));
  assert.equal(disk.readFile('EMPTY.TXT').length, 0);
  disk.deleteFile('EMPTY.TXT');
  const emptyGhost = disk.listDeletedGhosts().find((g) => g.ghostName === '?MPTY.TXT');
  assert.ok(emptyGhost);
  assert.equal(disk.undeleteFile(emptyGhost.slot, 'E').name, 'EMPTY.TXT');

  // Fragmentation test: create A, B, C -> delete B -> write D spanning freed B + tail
  const disk2 = new Fat12Disk();
  disk2.writeFile('A.BIN', Buffer.alloc(1024, 0x11));
  disk2.writeFile('B.BIN', Buffer.alloc(2048, 0x22));
  disk2.writeFile('C.BIN', Buffer.alloc(1024, 0x33));
  disk2.deleteFile('B.BIN');
  const fragPayload = Buffer.alloc(4096);
  for (let i = 0; i < fragPayload.length; i++) fragPayload[i] = i & 0xff;
  disk2.writeFile('D.BIN', fragPayload);
  assert.equal(Buffer.compare(disk2.readFile('D.BIN'), fragPayload), 0);
  assert.equal(Buffer.compare(disk2.readFile('A.BIN'), Buffer.alloc(1024, 0x11)), 0);
  assert.equal(Buffer.compare(disk2.readFile('C.BIN'), Buffer.alloc(1024, 0x33)), 0);

  // Exact 100% capacity boundary test (fill every single one of 2,847 clusters!)
  const fullDisk = new Fat12Disk();
  const maxBuf = Buffer.alloc(USABLE_BYTES, 0x5a);
  fullDisk.writeFile('MAX.BIN', maxBuf);
  assert.equal(fullDisk.getStats().freeClusters, 0);
  assert.equal(fullDisk.getStats().usedClusters, TOTAL_CLUSTERS);
  assert.throws(() => fullDisk.writeFile('ONEBYTE.TXT', 'X'), /DISK FULL/);
  // Deleting MAX.BIN reclaims all 2,847 clusters cleanly
  fullDisk.deleteFile('MAX.BIN');
  assert.equal(fullDisk.getStats().freeClusters, TOTAL_CLUSTERS);
  fullDisk.writeFile('AFTER.TXT', 'RECLAIMED!');
  assert.equal(fullDisk.readFile('AFTER.TXT').toString('utf8'), 'RECLAIMED!');
});

test('Root directory 223-file ceiling and 0xE5 slot recycling', () => {
  const disk = new Fat12Disk();
  for (let i = 1; i <= 223; i++) {
    disk.writeFile(`F${i}.TXT`, `file ${i}`);
  }
  assert.equal(disk.listFiles().length, 223);
  assert.throws(() => disk.writeFile('OVERFLOW.TXT', 'nope'), /ROOT DIRECTORY FULL/);

  // Delete one file -> new file recycles its 0xE5 slot cleanly
  disk.deleteFile('F100.TXT');
  disk.writeFile('RECYCLED.TXT', 'fits now!');
  assert.equal(disk.listFiles().length, 223);
  assert.equal(disk.readFile('RECYCLED.TXT').toString('utf8'), 'fits now!');
});

test('Authentic 0xE5 soft-delete preserves ghost sectors and MS-DOS UNDELETE handles INTACT/PARTIAL/OVERWRITTEN', () => {
  const disk = new Fat12Disk();
  const secret = 'DELETED BYTES NEVER DIE IMMEDIATELY ON FAT12!';
  disk.writeFile('SECRET.TXT', secret);
  const before = disk.findFile('SECRET.TXT');
  assert.ok(before);

  disk.deleteFile('SECRET.TXT');
  assert.equal(disk.findFile('SECRET.TXT'), null);

  const rawEntry = disk.img[ROOT_START_SECTOR * SECTOR_SIZE + before.slot * 32];
  assert.equal(rawEntry, 0xe5);

  const rawSec = disk.readSector(before.lbas[0]);
  assert.ok(rawSec.data.toString('utf8').includes('DELETED BYTES NEVER DIE'));
  assert.equal(disk.getSectorMapString()[before.lbas[0]], 'G');

  const ghosts = disk.listDeletedGhosts();
  assert.equal(ghosts.length, 1);
  assert.equal(ghosts[0].ghostName, '?ECRET.TXT');
  assert.equal(ghosts[0].status, 'INTACT');

  const recovered = disk.undeleteFile(ghosts[0].slot, 'S');
  assert.equal(recovered.name, 'SECRET.TXT');
  assert.equal(recovered.partial, false);
  assert.equal(disk.readFile('SECRET.TXT').toString('utf8'), secret);

  // Overwritten ghost test: fill entire disk after delete -> ghost becomes OVERWRITTEN and undelete fails cleanly
  disk.deleteFile('SECRET.TXT');
  disk.writeFile('FILLER.BIN', Buffer.alloc(USABLE_BYTES, 0xaa));
  const overwrittenGhost = disk.listDeletedGhosts().find((g) => g.ghostName === '?ECRET.TXT');
  assert.equal(overwrittenGhost.status, 'OVERWRITTEN');
  assert.throws(() => disk.undeleteFile(overwrittenGhost.slot, 'S'), /already been overwritten/i);
});

test('Real magnetic Bit-Rot flips real bits on TXT, 8-bit BMP, 24-bit BMP, and HTM without breaking containers/scripts', () => {
  const disk = new Fat12Disk();
  seedEraZero(disk);

  let seed = 1337;
  const detRng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  // TXT bit-rot
  const beforeTxt = disk.readFile('README.TXT');
  const rotRes = disk.applyBitRotToFile('README.TXT', 4, detRng);
  assert.equal(rotRes.flipped, 4);
  assert.notEqual(Buffer.compare(beforeTxt, disk.readFile('README.TXT')), 0);

  // 8-bit BMP header + palette preserved while pixels rot
  const beforeBmp = disk.readFile('WELCOME.BMP');
  disk.applyBitRotToFile('WELCOME.BMP', 3, detRng);
  const afterBmp = disk.readFile('WELCOME.BMP');
  assert.equal(afterBmp.subarray(0, 2).toString('ascii'), 'BM');
  assert.equal(Buffer.compare(beforeBmp.subarray(0, 1078), afterBmp.subarray(0, 1078)), 0);
  assert.notEqual(Buffer.compare(beforeBmp, afterBmp), 0);

  // 24-bit BMP header (54B) preserved while RGB payload rots
  const bmp24 = Buffer.alloc(54 + 300, 0x77);
  bmp24.write('BM', 0, 'ascii');
  bmp24.writeUInt32LE(54 + 300, 2);
  bmp24.writeUInt32LE(54, 10);
  bmp24.writeUInt32LE(40, 14);
  bmp24.writeUInt16LE(24, 28);
  disk.writeFile('TRUE24.BMP', bmp24);
  disk.applyBitRotToFile('TRUE24.BMP', 4, detRng);
  const after24 = disk.readFile('TRUE24.BMP');
  assert.equal(Buffer.compare(bmp24.subarray(0, 54), after24.subarray(0, 54)), 0);
  assert.notEqual(Buffer.compare(bmp24, after24), 0);

  // HTM bit-rot: text mutates, <script> stays 100% valid JS!
  disk.applyBitRotToFile('PET.HTM', 5, detRng);
  const rottedPet = disk.readFile('PET.HTM').toString('utf8');
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(rottedPet);
  assert.ok(scriptMatch);
  assert.doesNotThrow(() => new Function(scriptMatch[1]));
});

test('Era #0 seed produces valid files, parsable folk-app scripts, AND pre-buried 0xE5 KEY.TXT ghost', () => {
  const disk = new Fat12Disk();
  seedEraZero(disk);
  const names = disk.listFiles().map((f) => f.name);
  assert.ok(names.includes('README.TXT'));
  assert.ok(names.includes('PET.HTM'));
  assert.ok(names.includes('PET.DAT'));
  assert.ok(names.includes('CANVAS.HTM'));
  assert.ok(names.includes('CANVAS.DAT'));
  assert.ok(names.includes('LOCKED.TXT'));
  assert.ok(names.includes('LOG.TXT'));
  assert.ok(names.includes('WELCOME.BMP'));
  assert.ok(!names.includes('KEY.TXT'));

  const ghosts = disk.listDeletedGhosts();
  assert.equal(ghosts.length, 1);
  assert.equal(ghosts[0].ghostName, '?EY.TXT');
  assert.equal(ghosts[0].status, 'INTACT');

  for (const appName of ['PET.HTM', 'CANVAS.HTM']) {
    const html = disk.readFile(appName).toString('utf8');
    const m = /<script>([\s\S]*?)<\/script>/.exec(html);
    assert.ok(m, `${appName} must contain a <script> block`);
    assert.doesNotThrow(() => new Function(m[1]), `${appName} script must parse cleanly`);
  }
});

test('Quick format leaves ghost bytes; Unconditional wipe fills 0xF6 across all 80 cylinders', () => {
  const disk = new Fat12Disk();
  disk.writeFile('GHOST.TXT', 'REMEMBER ME AFTER QUICK FORMAT');
  const lba = disk.findFile('GHOST.TXT').lbas[0];

  disk.formatQuick('ERA2');
  assert.equal(disk.listFiles().length, 0);
  assert.ok(disk.readSector(lba).data.toString('utf8').includes('REMEMBER ME'));

  for (let cyl = 0; cyl < CYLINDERS; cyl++) {
    disk.wipeCylinder(cyl);
  }
  disk.finalizeHeadersAfterWipe('ERA3');
  const wiped = disk.readSector(DATA_START_SECTOR).data;
  assert.equal(wiped[0], FORMAT_FILL_BYTE);
  assert.equal(wiped[511], FORMAT_FILL_BYTE);
});

test('8.3 filename normalization handles paths, unicode, and invalid chars safely', () => {
  assert.equal(normalize83Name('../secret/my photo!.bmp').fullName, 'MYPHOTO!.BMP');
  assert.equal(normalize83Name('longfilename.html').fullName, 'LONGFILE.HTM');
  assert.equal(normalize83Name('中文测试.txt').fullName, 'FILE.TXT');
  assert.throws(() => normalize83Name('   '), /cannot be empty/i);
});
