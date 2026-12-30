/**
 * Retro 3.5" Floppy Sticker / Thermal Receipt PNG Card Generator.
 * Produces a crisp shareable PNG artifact upon ejecting A:\.
 */

export function renderReceiptCard(canvas, receipt) {
  const W = 540;
  const H = 640;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const isArsonist = Boolean(receipt.formatted);

  // Outer floppy plastic casing
  ctx.fillStyle = isArsonist ? '#2b0909' : '#1b263b';
  ctx.fillRect(0, 0, W, H);

  // Metallic sliding shutter top
  ctx.fillStyle = '#b8c0c8';
  ctx.fillRect(110, 0, 320, 126);
  ctx.fillStyle = '#8b95a1';
  ctx.fillRect(110, 118, 320, 8);
  ctx.fillStyle = isArsonist ? '#2b0909' : '#1b263b';
  ctx.fillRect(320, 22, 64, 82);

  // Write-protect corner hole
  ctx.fillStyle = '#0a0f14';
  ctx.fillRect(28, 574, 24, 34);

  // Paper floppy label
  const lx = 48;
  const ly = 154;
  const lw = W - 96;
  const lh = 446;
  ctx.fillStyle = '#f8f5ec';
  ctx.fillRect(lx, ly, lw, lh);

  // Top label stripe
  ctx.fillStyle = isArsonist ? '#c1121f' : '#008080';
  ctx.fillRect(lx, ly, lw, 52);

  // Stripe title
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 22px "Courier New", monospace';
  ctx.fillText(isArsonist ? 'A:\\ ERA TERMINATOR' : 'A:\\ PASSAGE RECEIPT', lx + 18, ly + 33);

  ctx.font = 'bold 13px "Courier New", monospace';
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillText(`ERA #${receipt.era} · 1.44MB`, lx + lw - 148, ly + 32);

  // Notebook ruled lines
  ctx.strokeStyle = '#d7dfd8';
  ctx.lineWidth = 1;
  for (let y = ly + 86; y < ly + lh - 64; y += 30) {
    ctx.beginPath();
    ctx.moveTo(lx + 14, y);
    ctx.lineTo(lx + lw - 14, y);
    ctx.stroke();
  }

  // Main holder metadata
  ctx.fillStyle = '#111827';
  ctx.font = 'bold 26px "Courier New", monospace';
  ctx.fillText(`HAND #${String(receipt.handNumber).padStart(4, '0')}`, lx + 20, ly + 96);

  ctx.font = 'bold 15px "Courier New", monospace';
  ctx.fillStyle = '#374151';
  ctx.fillText(`${receipt.callsign}  ·  ${receipt.region}`, lx + 20, ly + 124);

  const mins = Math.floor(receipt.durationSec / 60);
  const secs = receipt.durationSec % 60;
  const durStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  const lines = [];
  if (isArsonist) {
    lines.push(`ACTION   : ${receipt.formatted.mode}`);
    lines.push(`ERASED   : ${receipt.formatted.wipedFiles} files (${receipt.formatted.wipedBytes.toLocaleString()} B)`);
    lines.push(`EPITAPH  : "${receipt.formatted.epitaph.slice(0, 34)}"`);
  } else {
    lines.push(`DURATION : ${durStr}   (${receipt.reason.toUpperCase()})`);
    lines.push(`WRITTEN  : +${receipt.bytesWritten.toLocaleString()} bytes (${receipt.filesWritten.length} files)`);
    lines.push(`DELETED  : -${receipt.bytesDeleted.toLocaleString()} bytes (${receipt.filesDeleted.length} files)`);
    if (receipt.filesRepaired?.length) {
      lines.push(`REPAIRED : ${receipt.filesRepaired.join(', ').slice(0, 34)}`);
    }
    if (receipt.filesUndeleted?.length) {
      lines.push(`UNDELETED: ${receipt.filesUndeleted.join(', ').slice(0, 34)}`);
    }
    lines.push(`MIMI PET : ${receipt.petFed ? 'FED & ALIVE (+6H)' : 'UNTOUCHED'}`);
  }

  const usedPct = ((receipt.diskStats.usedBytes / receipt.diskStats.usableBytes) * 100).toFixed(1);
  lines.push(`CAPACITY : ${receipt.diskStats.usedBytes.toLocaleString()} / 1,457,664 B (${usedPct}%)`);

  ctx.font = 'bold 14px "Courier New", monospace';
  lines.forEach((line, idx) => {
    ctx.fillStyle = isArsonist && idx === 0 ? '#b91c1c' : '#1f2937';
    ctx.fillText(line, lx + 20, ly + 170 + idx * 30);
  });

  // Vintage stamp seal
  ctx.save();
  ctx.translate(lx + lw - 86, ly + 114);
  ctx.rotate(-0.18);
  ctx.strokeStyle = isArsonist ? '#b91c1c' : '#0f766e';
  ctx.lineWidth = 3;
  ctx.strokeRect(-54, -22, 108, 44);
  ctx.fillStyle = isArsonist ? '#b91c1c' : '#0f766e';
  ctx.font = 'bold 13px "Courier New", monospace';
  ctx.textAlign = 'center';
  ctx.fillText(isArsonist ? 'FORMATTED' : 'VERIFIED', 0, -2);
  ctx.font = 'bold 10px "Courier New", monospace';
  ctx.fillText('FAT12 · 2880', 0, 14);
  ctx.restore();

  // Deterministic sector barcode footer
  const bx = lx + 20;
  const by = ly + lh - 56;
  ctx.fillStyle = '#111827';
  let seed = (receipt.handNumber * 2654435761 + receipt.bytesWritten + receipt.era * 97) >>> 0;
  for (let x = 0; x < lw - 40; x += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const barW = (seed & 3) === 0 ? 3 : 1.5;
    if ((seed >> 4) & 1) {
      ctx.fillRect(bx + x, by, barW, 24);
    }
  }
  ctx.font = '11px "Courier New", monospace';
  ctx.fillStyle = '#6b7280';
  ctx.fillText(
    `DRIVE-A // ${new Date(receipt.ejectedAt).toISOString().slice(0, 19).replace('T', ' ')}Z`,
    bx,
    by + 40
  );
}
