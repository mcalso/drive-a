/**
 * Real-Time 80-Cylinder x 36-Sector Magnetic Floppy Radar (Platter & Grid Modes).
 * Renders all 2,880 physical sectors of the 1.44MB FAT12 image plus glowing head trails.
 */

const TOTAL_SECTORS = 2880;
const CYLINDERS = 80;
const SECTORS_PER_CYL = 36; // 2 heads x 18 sectors/track

const SECTOR_COLORS = {
  B: '#facc15', // Boot sector (gold)
  F: '#f59e0b', // FAT1/FAT2 (amber)
  R: '#38bdf8', // Root dir (sky)
  U: '#22c55e', // Used data (phosphor green)
  G: '#a855f7', // Ghost unallocated data (spooky violet!)
  X: '#ef4444', // Bad sector
  '.': '#16211c', // Clean empty
};

const PULSE_COLORS = {
  READ: '#67e8f9',
  WRITE: '#4ade80',
  ERASE: '#f87171',
  ROT: '#c084fc',
};

export class MagneticRadar {
  constructor(canvas, { onSelectLba = null } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.mode = 'platter'; // 'platter' | 'grid'
    this.sectorMap = '.'.repeat(TOTAL_SECTORS);
    this.pulses = new Map(); // lba -> { op, until }
    this.headCyl = 0;
    this.targetCyl = 0;
    this.headOp = 'IDLE';
    this.spinAngle = 0;
    this.wipeCyl = -1;
    this.onSelectLba = onSelectLba;

    canvas.addEventListener('click', (e) => this._handleClick(e));
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  setMode(mode) {
    this.mode = mode === 'grid' ? 'grid' : 'platter';
  }

  setSectorMap(str) {
    if (typeof str === 'string' && str.length === TOTAL_SECTORS) {
      this.sectorMap = str;
    }
  }

  setWipeCylinder(cyl) {
    this.wipeCyl = cyl;
  }

  pulse(op, lbas) {
    const until = performance.now() + 950;
    let lastCyl = this.targetCyl;
    for (const lba of lbas || []) {
      if (lba >= 0 && lba < TOTAL_SECTORS) {
        this.pulses.set(lba, { op, until });
        lastCyl = Math.floor(lba / SECTORS_PER_CYL);
      }
    }
    this.targetCyl = lastCyl;
    this.headOp = op || 'READ';
  }

  _handleClick(e) {
    if (!this.onSelectLba) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * this.canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * this.canvas.height;

    if (this.mode === 'grid') {
      const padX = 16;
      const padY = 18;
      const w = this.canvas.width - padX * 2;
      const h = this.canvas.height - padY * 2;
      const cyl = Math.floor(((x - padX) / w) * CYLINDERS);
      const sec = Math.floor(((y - padY) / h) * SECTORS_PER_CYL);
      if (cyl >= 0 && cyl < CYLINDERS && sec >= 0 && sec < SECTORS_PER_CYL) {
        this.onSelectLba(cyl * SECTORS_PER_CYL + sec);
      }
    } else {
      const cx = this.canvas.width / 2;
      const cy = this.canvas.height / 2;
      const maxR = Math.min(cx, cy) - 14;
      const minR = maxR * 0.24;
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.hypot(dx, dy);
      if (r >= minR && r <= maxR) {
        // Track 0 is outermost on real floppy platters, Track 79 innermost
        const t = 1 - (r - minR) / (maxR - minR);
        const cyl = Math.max(0, Math.min(CYLINDERS - 1, Math.floor(t * CYLINDERS)));
        let ang = Math.atan2(dy, dx) - this.spinAngle;
        ang = ((ang % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        const sec = Math.floor((ang / (Math.PI * 2)) * SECTORS_PER_CYL);
        this.onSelectLba(cyl * SECTORS_PER_CYL + sec);
      }
    }
  }

  _loop(now) {
    // Smooth magnetic head seek motion
    this.headCyl += (this.targetCyl - this.headCyl) * 0.25;
    if (this.pulses.size > 0 || this.wipeCyl >= 0) {
      this.spinAngle = (this.spinAngle + 0.008) % (Math.PI * 2);
    } else {
      this.spinAngle = (this.spinAngle + 0.0012) % (Math.PI * 2);
    }

    // Expire old pulses
    for (const [lba, p] of this.pulses.entries()) {
      if (p.until <= now) this.pulses.delete(lba);
    }

    if (this.mode === 'grid') this._drawGrid(now);
    else this._drawPlatter(now);

    requestAnimationFrame(this._loop);
  }

  _drawPlatter(now) {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const cx = W / 2;
    const cy = H / 2;
    const maxR = Math.min(cx, cy) - 14;
    const minR = maxR * 0.24;
    const trackStep = (maxR - minR) / CYLINDERS;

    ctx.fillStyle = '#090e0c';
    ctx.fillRect(0, 0, W, H);

    // Outer magnetic cookie shell
    ctx.beginPath();
    ctx.arc(cx, cy, maxR + 5, 0, Math.PI * 2);
    ctx.fillStyle = '#0f1613';
    ctx.fill();
    ctx.strokeStyle = '#243a2e';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const segArc = (Math.PI * 2) / SECTORS_PER_CYL;

    // Render all 80 tracks x 36 sectors (outer track 0 -> inner track 79)
    for (let cyl = 0; cyl < CYLINDERS; cyl++) {
      const r = maxR - (cyl + 0.5) * trackStep;
      ctx.lineWidth = Math.max(1.2, trackStep * 0.82);

      for (let s = 0; s < SECTORS_PER_CYL; s++) {
        const lba = cyl * SECTORS_PER_CYL + s;
        const ch = this.sectorMap[lba] || '.';
        const pulse = this.pulses.get(lba);

        if (ch === '.' && !pulse && cyl !== this.wipeCyl) continue;

        const a0 = this.spinAngle + s * segArc;
        const a1 = a0 + segArc * 0.84;
        ctx.beginPath();
        ctx.arc(cx, cy, r, a0, a1);

        if (cyl === this.wipeCyl) {
          ctx.strokeStyle = '#ef4444';
        } else if (pulse) {
          ctx.strokeStyle = PULSE_COLORS[pulse.op] || '#ffffff';
        } else {
          ctx.strokeStyle = SECTOR_COLORS[ch] || '#16211c';
        }
        ctx.stroke();
      }
    }

    // Subtle concentric guide rings
    ctx.strokeStyle = 'rgba(74, 222, 128, 0.08)';
    ctx.lineWidth = 1;
    for (const mark of [0, 20, 40, 60, 79]) {
      const r = maxR - mark * trackStep;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Center metallic hub spindle
    ctx.beginPath();
    ctx.arc(cx, cy, minR - 4, 0, Math.PI * 2);
    ctx.fillStyle = '#1b2420';
    ctx.fill();
    ctx.strokeStyle = '#475e52';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Spindle drive hole
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(this.spinAngle);
    ctx.fillStyle = '#090e0c';
    ctx.fillRect(-7, -7, 14, 14);
    ctx.fillRect(10, -4, 7, 8);
    ctx.restore();

    // Physical magnetic read/write head actuator arm
    const headR = maxR - (this.headCyl + 0.5) * trackStep;
    const armX = cx + headR;
    const armY = cy;
    ctx.strokeStyle = this.wipeCyl >= 0 ? '#ef4444' : '#d1d5db';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(W - 8, cy - 26);
    ctx.lineTo(armX + 4, armY);
    ctx.stroke();

    // Glowing read/write head slider
    ctx.fillStyle = this.wipeCyl >= 0 ? '#ef4444' : this.pulses.size > 0 ? '#22d3ee' : '#9ca3af';
    ctx.fillRect(armX - 4, armY - 4, 8, 8);
    if (this.pulses.size > 0 || this.wipeCyl >= 0) {
      ctx.beginPath();
      ctx.arc(armX, armY, 10 + Math.sin(now / 60) * 2, 0, Math.PI * 2);
      ctx.strokeStyle = this.wipeCyl >= 0 ? 'rgba(239,68,68,0.7)' : 'rgba(103,232,249,0.55)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  _drawGrid(now) {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const padX = 16;
    const padY = 18;
    const gw = W - padX * 2;
    const gh = H - padY * 2;
    const cw = gw / CYLINDERS;
    const ch = gh / SECTORS_PER_CYL;

    ctx.fillStyle = '#090e0c';
    ctx.fillRect(0, 0, W, H);

    for (let cyl = 0; cyl < CYLINDERS; cyl++) {
      for (let s = 0; s < SECTORS_PER_CYL; s++) {
        const lba = cyl * SECTORS_PER_CYL + s;
        const code = this.sectorMap[lba] || '.';
        const pulse = this.pulses.get(lba);

        if (cyl === this.wipeCyl) ctx.fillStyle = '#ef4444';
        else if (pulse) ctx.fillStyle = PULSE_COLORS[pulse.op] || '#ffffff';
        else ctx.fillStyle = SECTOR_COLORS[code] || '#16211c';

        ctx.fillRect(padX + cyl * cw, padY + s * ch, Math.max(1, cw - 0.8), Math.max(1, ch - 0.8));
      }
    }

    // Active cylinder reticle line
    const hx = padX + this.headCyl * cw;
    ctx.strokeStyle = this.wipeCyl >= 0 ? 'rgba(239,68,68,0.9)' : 'rgba(103,232,249,0.75)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(hx, padY - 4);
    ctx.lineTo(hx, H - padY + 4);
    ctx.stroke();

    // Axis captions
    ctx.fillStyle = '#6b8f7a';
    ctx.font = '10px monospace';
    ctx.fillText('CYL 00 (BOOT/FAT/ROOT)', padX, 12);
    ctx.fillText('CYL 79', W - padX - 42, 12);
    const footer =
      W < 400
        ? `HEAD 0/1 · 80x36 SECTORS · ${Math.round(now / 1000) % 2 ? '●' : '○'} LIVE`
        : `HEAD 0 (SEC 1..18)  |  HEAD 1 (SEC 19..36)  |  ${Math.round(now / 1000) % 2 ? '●' : '○'} LIVE`;
    ctx.fillText(footer, padX, H - 4);
  }
}
