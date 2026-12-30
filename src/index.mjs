/**
 * Drive-A (A:\) CLI entry point.
 * Configure via env vars:
 *   PORT=3500
 *   HOST=0.0.0.0
 *   DATA_DIR=./data
 *   LEASE_SECONDS=300
 *   WRITE_PROTECT_SECONDS=21600   (set 0 for dev/testing)
 *   MIN_FORMAT_HOLD_SECONDS=60    (set 0 for dev/testing)
 *   FORMAT_STEP_MS=300            (80 cylinders * 300ms = 24s /U sweep)
 */

import { createDriveAServer } from './server.mjs';

const port = Number(process.env.PORT || 3500);
const host = process.env.HOST || '0.0.0.0';

const app = createDriveAServer({
  dataDir: process.env.DATA_DIR || './data',
  leaseSeconds: process.env.LEASE_SECONDS !== undefined ? Number(process.env.LEASE_SECONDS) : 300,
  idleSeconds: process.env.IDLE_SECONDS !== undefined ? Number(process.env.IDLE_SECONDS) : 90,
  writeProtectSeconds:
    process.env.WRITE_PROTECT_SECONDS !== undefined ? Number(process.env.WRITE_PROTECT_SECONDS) : 21600,
  minFormatHoldSeconds:
    process.env.MIN_FORMAT_HOLD_SECONDS !== undefined ? Number(process.env.MIN_FORMAT_HOLD_SECONDS) : 60,
  bitRotGraceHands:
    process.env.BIT_ROT_GRACE_HANDS !== undefined ? Number(process.env.BIT_ROT_GRACE_HANDS) : 5,
  formatStepMs: process.env.FORMAT_STEP_MS !== undefined ? Number(process.env.FORMAT_STEP_MS) : 300,
  maxMuseumEras: process.env.MAX_MUSEUM_ERAS !== undefined ? Number(process.env.MAX_MUSEUM_ERAS) : 100,
  ejectCooldownSeconds:
    process.env.EJECT_COOLDOWN_SECONDS !== undefined ? Number(process.env.EJECT_COOLDOWN_SECONDS) : 30,
  maxTotalWs: process.env.MAX_TOTAL_WS !== undefined ? Number(process.env.MAX_TOTAL_WS) : 300,
  maxWsPerIp: process.env.MAX_WS_PER_IP !== undefined ? Number(process.env.MAX_WS_PER_IP) : 5,
  trustProxy: process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true',
  adminToken: process.env.ADMIN_TOKEN || '',
});

app.server.listen(port, host, () => {
  const stats = app.engine.disk.getStats();
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════╗');
  console.log('  ║  A:\\  DRIVE-A — The Internet\'s Only 1.44MB Floppy   ║');
  console.log('  ╚══════════════════════════════════════════════════════╝');
  console.log(`  Listening : http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`);
  console.log(`  Data Dir  : ${app.engine.dataDir}`);
  console.log(`  Era / Hand: Era #${app.engine.meta.era} · Hand #${app.engine.meta.handCount}`);
  console.log(`  Capacity  : ${stats.usedBytes.toLocaleString()} / ${stats.usableBytes.toLocaleString()} bytes (${stats.fileCount} files, ${stats.ghostEntryCount} 0xE5 ghosts)`);
  console.log('');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    console.log(`\nReceived ${sig}, flushing A:\\ magnetic image...`);
    await app.shutdown();
    process.exit(0);
  });
}
