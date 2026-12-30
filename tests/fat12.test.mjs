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
  // Boot sector signature 0x55 0xAA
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

test('12-bit FAT packing round-trips even and odd clusters cleanly', () => {
  const disk = new Fat12Disk();
  for (let c = 2; c <= 100; c++) {
    disk.setFatEntry(c, (c * 13) & 0xfff);
  }
  for (let c = 2; c <= 100; c++) {
    assert.equal(disk.getFatEntry(c), (c * 13) & 0xfff);
  }
  // Verify FAT1 and FAT2 mirror identically
  const fat1 = disk.img.subarray(SECTOR_SIZE, 10 * SECTOR_SIZE);
  const fat2 = disk.img.subarray(10 * SECTOR_SIZE, 19 * SECTOR_SIZE);
  assert.equal(Buffer.compare(fat1, fat2), 0);
});

test('Write, read, multi-cluster chaining, overwrite, and disk-full enforcement', () => {
  const disk = new Fat12Disk();
  const payload = Buffer.alloc(4099, 0x41);
  payload.write('HELLO-FLOPPY-START', 0);
  payload.write('END-MARKER', 4089);

  const info = disk.writeFile('hello_world.txt', payload);
  assert.equal(info.name, 'HELLO_WO.TXT');
  assert.equal(info.clusters.length, 9); // ceil(4099 / 512) = 9

  const readBack = disk.readFile('HELLO_WO.TXT');
  assert.equal(Buffer.compare(readBack, payload), 0);

  // Attempting to exceed 1.44MB usable space throws DISK FULL
  assert.throws(() => {
    disk.writeFile('HUGE.BIN', Buffer.alloc(USABLE_BYTES));
  }, /DISK FULL/);
});

test('Authentic 0xE5 soft-delete preserves ghost sectors and MS-DOS UNDELETE resurrects file', () => {
  const disk = new Fat12Disk();
  const secret = 'DELETED BYTES NEVER DIE IMMEDIATELY ON FAT12!';
  disk.writeFile('SECRET.TXT', secret);
  const before = disk.findFile('SECRET.TXT');
  assert.ok(before);

  disk.deleteFile('SECRET.TXT');
  assert.equal(disk.findFile('SECRET.TXT'), null);

  // Directory entry byte 0 must be 0xE5
  const rawEntry = disk.img[ROOT_START_SECTOR * SECTOR_SIZE + before.slot * 32];
  assert.equal(rawEntry, 0xe5);

  // Physical sector still holds the raw ghost bytes!
  const rawSec = disk.readSector(before.lbas[0]);
  assert.ok(rawSec.data.toString('utf8').includes('DELETED BYTES NEVER DIE'));

  // Sector map flags the freed sector as 'G' (ghost)
  const map = disk.getSectorMapString();
  assert.equal(map[before.lbas[0]], 'G');

  // Ghost scanner discovers ?ECRET.TXT
  const ghosts = disk.listDeletedGhosts();
  assert.equal(ghosts.length, 1);
  assert.equal(ghosts[0].ghostName, '?ECRET.TXT');
  assert.equal(ghosts[0].status, 'INTACT');

  // Resurrect with UNDELETE
  const recovered = disk.undeleteFile(ghosts[0].slot, 'S');
  assert.equal(recovered.name, 'SECRET.TXT');
  assert.equal(recovered.partial, false);
  assert.equal(disk.readFile('SECRET.TXT').toString('utf8'), secret);
});

test('Real magnetic Bit-Rot flips real bits on disk without breaking BMP header', () => {
  const disk = new Fat12Disk();
  seedEraZero(disk);

  const beforeTxt = disk.readFile('README.TXT');
  let seed = 1337;
  const detRng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const rotRes = disk.applyBitRotToFile('README.TXT', 4, detRng);
  assert.equal(rotRes.flipped, 4);
  const afterTxt = disk.readFile('README.TXT');
  assert.notEqual(Buffer.compare(beforeTxt, afterTxt), 0);

  // BMP header stays intact ("BM") while pixel bytes mutate
  const beforeBmp = disk.readFile('WELCOME.BMP');
  disk.applyBitRotToFile('WELCOME.BMP', 3, detRng);
  const afterBmp = disk.readFile('WELCOME.BMP');
  assert.equal(afterBmp.subarray(0, 2).toString('ascii'), 'BM');
  assert.equal(Buffer.compare(beforeBmp.subarray(0, 1078), afterBmp.subarray(0, 1078)), 0);
  assert.notEqual(Buffer.compare(beforeBmp, afterBmp), 0);
});

test('Era #0 seed produces valid files AND a pre-buried 0xE5 KEY.TXT ghost', () => {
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

  // Verify embedded folk-app scripts parse with zero syntax errors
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

test('8.3 filename normalization handles paths and invalid chars safely', () => {
  assert.equal(normalize83Name('../secret/my photo!.bmp').fullName, 'MYPHOTO!.BMP');
  assert.equal(normalize83Name('longfilename.html').fullName, 'LONGFILE.HTM');
});
