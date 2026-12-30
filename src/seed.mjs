/**
 * Era #0 pre-seeded artifacts so Visitor #1 opens a warm, mysterious living floppy:
 *   - README.TXT  : Bilingual rules & subtle forensics hint
 *   - PET.HTML    : Self-contained 6KB retro LCD Tamagotchi ("MIMI") with postMessage save bridge
 *   - PET.DAT     : Live state file (dies if unfed for 6 hours!)
 *   - CANVAS.HTML : Collaborative 32x32 16-color pixel quilt (max 16 pixels per hand)
 *   - CANVAS.DAT  : Shared canvas byte grid
 *   - LOCKED.TXT  : Cipher puzzle whose key is buried in a pre-deleted 0xE5 ghost (KEY.TXT)
 *   - LOG.TXT     : Traveler's guestbook
 *   - WELCOME.BMP : Real 64x64 uncompressed 8-bit indexed pixel mascot
 */

import { generateWelcomeFloppyBmp } from './bmp.mjs';

export function buildReadmeTxt() {
  return [
    '============================================================',
    '  A:\\  --  THE INTERNET\'S ONLY 1.44MB FLOPPY DISK',
    '  A:\\  --  全互联网只有这一张 1.44MB 的软盘',
    '============================================================',
    '',
    'Welcome, Stranger. You are the ONLY human holding this disk',
    'right now. Everyone else in the lobby can only hear the',
    'stepper motor click and watch the 80 magnetic tracks glow.',
    '',
    'RULES OF THE MAGNETIC REALM:',
    '  1. CAPACITY IS REAL (1,457,664 usable bytes).',
    '     When it fills up, you must DELETE someone else\'s memory',
    '     to leave your own.',
    '  2. MAGNETIC BIT-ROT IS REAL.',
    '     Files left untouched for many hands slowly flip bits.',
    '     Open & REPAIR (transcribe) what you want to survive.',
    '  3. FEED MIMI (open PET.HTM).',
    '     If 6 hours pass without a stranger feeding her, she dies.',
    '  4. DELETION IS ONLY AN ILLUSION (0xE5).',
    '     Real FAT12 never zeroes deleted sectors immediately.',
    '     Check HEXVIEW or UNDELETE before they get overwritten.',
    '  5. FORMAT A: ENDS THE ERA.',
    '     The final .IMG goes to the Museum (DOSBox mountable).',
    '',
    '------------------------------------------------------------',
    '规则速览：',
    '  * 1.44MB 物理死容量：装满后想写新文件，必须先删掉前人的文件。',
    '  * 真实退磁（Bit-Rot）：传太久没人修的文件会随机翻转比特乱码，',
    '    只有后人主动「转抄修复」才能穿越上百手活下来。',
    '  * 别忘了打开 PET.HTM 喂电子鸡 MIMI（6 小时不喂会饿死）。',
    '  * 盘里藏着一个被前人删掉的秘密文件（0xE5 幽灵扇区），试试',
    '    打开 UNDELETE 或 HEXVIEW 考古打捞。',
    '============================================================',
    '',
  ].join('\r\n');
}

export function buildPetHtml() {
  return String.raw`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>MIMI.PET — A:\ Floppy Tamagotchi</title>
<style>
  *{box-sizing:border-box;font-family:"Courier New",monospace}
  body{margin:0;background:#8ea378;color:#1b2614;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;padding:12px}
  .shell{border:3px solid #1b2614;background:#9db585;padding:12px;width:300px;box-shadow:4px 4px 0 #1b2614}
  .hdr{display:flex;justify-content:space-between;font-size:12px;font-weight:bold;border-bottom:2px solid #1b2614;padding-bottom:4px;margin-bottom:8px}
  .lcd{background:#adc496;border:2px inset #4d5f3c;padding:10px;text-align:center;min-height:130px;display:flex;flex-direction:column;justify-content:center;align-items:center}
  pre{margin:0;font-size:15px;line-height:1.15;font-weight:bold;white-space:pre}
  .bar{width:100%;height:12px;border:1px solid #1b2614;margin:8px 0 4px;background:#adc496}
  .fill{height:100%;background:#1b2614;transition:width .25s}
  .meta{font-size:11px;line-height:1.45;margin:6px 0}
  .btns{display:flex;gap:6px;margin-top:8px}
  button{flex:1;background:#1b2614;color:#adc496;border:none;padding:7px 4px;font-weight:bold;font-size:12px;cursor:pointer}
  button:hover{opacity:.88}
  button:disabled{opacity:.4;cursor:not-allowed}
  .msg{font-size:11px;min-height:16px;margin-top:6px;text-align:center;font-weight:bold}
</style>
</head>
<body>
<div class="shell">
  <div class="hdr"><span>MIMI v1.0 (A:\PET.DAT)</span><span id="stateTag">LOADING</span></div>
  <div class="lcd">
    <pre id="art"></pre>
    <div id="mood" style="font-size:11px;margin-top:6px"></div>
  </div>
  <div class="bar"><div id="hungerBar" class="fill" style="width:100%"></div></div>
  <div class="meta" id="meta">Reading A:\PET.DAT...</div>
  <div class="btns">
    <button id="feedBtn">FEED (+6H)</button>
    <button id="petBtn">PET MIMI</button>
    <button id="reviveBtn" style="display:none">HATCH NEW EGG</button>
  </div>
  <div class="msg" id="msg"></div>
</div>
<script>
const MAX_STARVE_MS = 6 * 3600 * 1000;
const FRAMES = {
  happy: [
    "  /\\___/\\  \n (  ^ w ^ ) \n  >  v  <  \n  /|   |\\  ",
    "  /\\___/\\  \n (  o w o ) \n  >  ^  <  \n  /|   |\\  "
  ],
  hungry: [
    "  /\\___/\\  \n (  ; _ ; ) \n  >  ~  <  \n   |   |   ",
    "  /\\___/\\  \n (  T _ T ) \n  >  .  <  \n   |   |   "
  ],
  dead: [
    "   _____   \n  / R.I.P \\ \n |  MIMI   |\n |_________|"
  ]
};
let state = null, tick = 0, alive = true;
const reqs = new Map();
function bridge(type, payload) {
  return new Promise((resolve, reject) => {
    const id = 'r' + Math.random().toString(36).slice(2);
    reqs.set(id, { resolve, reject });
    window.parent.postMessage({ type, reqId: id, ...payload }, '*');
    setTimeout(() => { if (reqs.has(id)) { reqs.delete(id); reject(new Error('timeout')); } }, 5000);
  });
}
window.addEventListener('message', (e) => {
  const d = e.data || {};
  if (!d.reqId || !reqs.has(d.reqId)) return;
  const p = reqs.get(d.reqId); reqs.delete(d.reqId);
  if (d.error) p.reject(new Error(d.error)); else p.resolve(d);
});
function fmtTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h + 'h ' + m + 'm';
}
function render() {
  if (!state) return;
  const now = Date.now();
  const elapsed = Math.max(0, now - state.lastFedAt);
  const rem = MAX_STARVE_MS - elapsed;
  alive = rem > 0;
  const pct = alive ? Math.max(0, Math.min(100, (rem / MAX_STARVE_MS) * 100)) : 0;
  document.getElementById('hungerBar').style.width = pct.toFixed(1) + '%';
  document.getElementById('stateTag').textContent = alive ? (pct < 30 ? 'STARVING!' : 'ALIVE') : 'DECEASED';
  const set = !alive ? FRAMES.dead : (pct < 35 ? FRAMES.hungry : FRAMES.happy);
  document.getElementById('art').textContent = set[tick % set.length];
  document.getElementById('mood').textContent = !alive
    ? 'Starved while waiting for the next stranger...'
    : (pct < 35 ? 'Please feed me before you eject!' : 'Purring inside Track 1 Sector 4~');
  const age = fmtTime(now - state.bornAt);
  document.getElementById('meta').innerHTML =
    'Gen #' + (state.gen || 1) + ' | Age: <b>' + age + '</b> | Meals: <b>' + (state.meals || 0) + '</b><br>' +
    'Time left: <b>' + (alive ? fmtTime(rem) : '0h 0m') + '</b><br>' +
    'Last feeder: <b>' + String(state.lastFeeder || 'GENESIS').slice(0, 20) + '</b>';
  document.getElementById('feedBtn').style.display = alive ? '' : 'none';
  document.getElementById('petBtn').style.display = alive ? '' : 'none';
  document.getElementById('reviveBtn').style.display = alive ? 'none' : '';
}
async function load() {
  try {
    const res = await bridge('drive-a:read', { name: 'PET.DAT' });
    state = JSON.parse(res.text);
    render();
  } catch (err) {
    state = { gen: 1, bornAt: Date.now(), lastFedAt: Date.now(), meals: 0, lastFeeder: 'GENESIS' };
    document.getElementById('msg').textContent = 'PET.DAT missing! Click FEED to recreate.';
    render();
  }
}
document.getElementById('feedBtn').onclick = async () => {
  if (!state) return;
  document.getElementById('feedBtn').disabled = true;
  state.lastFedAt = Date.now();
  state.meals = (state.meals || 0) + 1;
  try {
    const res = await bridge('drive-a:write', { name: 'PET.DAT', text: JSON.stringify(state, null, 2), petFed: true });
    if (res.callsign) { state.lastFeeder = res.callsign; await bridge('drive-a:write', { name: 'PET.DAT', text: JSON.stringify(state, null, 2), petFed: true }); }
    document.getElementById('msg').textContent = 'SAVED TO A:\\PET.DAT! MIMI IS FULL!';
  } catch (e) { document.getElementById('msg').textContent = 'Write error: ' + e.message; }
  document.getElementById('feedBtn').disabled = false;
  render();
};
document.getElementById('petBtn').onclick = () => {
  tick++;
  document.getElementById('msg').textContent = 'MIMI says: "Please do not press FORMAT A:!"';
  render();
};
document.getElementById('reviveBtn').onclick = async () => {
  state = { gen: (state.gen || 1) + 1, bornAt: Date.now(), lastFedAt: Date.now(), meals: 1, lastFeeder: 'REVIVER' };
  try {
    const res = await bridge('drive-a:write', { name: 'PET.DAT', text: JSON.stringify(state, null, 2), petFed: true });
    if (res.callsign) state.lastFeeder = res.callsign;
    document.getElementById('msg').textContent = 'A new egg hatched on A:\\!';
  } catch (e) { document.getElementById('msg').textContent = e.message; }
  render();
};
setInterval(() => { tick++; render(); }, 900);
load();
</script>
</body>
</html>`;
}

export function buildInitialPetDat(now = Date.now()) {
  return JSON.stringify(
    {
      name: 'MIMI',
      gen: 1,
      bornAt: now,
      lastFedAt: now,
      meals: 1,
      lastFeeder: 'HAND#000-GENESIS',
      note: 'Feed me every 6 hours or I perish on this floppy!',
    },
    null,
    2
  );
}

export function buildCanvasHtml() {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>CANVAS.HTM — 32x32 Shared Quilt</title>
<style>
  *{box-sizing:border-box;font-family:"Courier New",monospace}
  body{margin:0;background:#1d1d24;color:#e8e8e8;display:flex;flex-direction:column;align-items:center;padding:10px}
  h3{margin:2px 0 6px;font-size:13px;letter-spacing:1px}
  canvas{border:2px solid #888;image-rendering:pixelated;cursor:crosshair;background:#000}
  .pal{display:flex;flex-wrap:wrap;gap:3px;max-width:264px;margin:8px 0}
  .sw{width:14px;height:14px;border:1px solid #555;cursor:pointer}
  .sw.on{outline:2px solid #fff;z-index:1}
  .bar{display:flex;gap:8px;align-items:center;font-size:11px;margin-top:4px}
  button{background:#c0c0c0;color:#000;border:2px outset #fff;padding:4px 10px;font-weight:bold;font-size:11px;cursor:pointer}
  button:active{border-style:inset}
  #status{font-size:11px;color:#8ef58e;margin-top:6px;min-height:14px}
</style>
</head>
<body>
<h3>A:\\CANVAS.DAT — 32x32 STRANGER QUILT (MAX 24 PIXELS / TURN)</h3>
<canvas id="c" width="256" height="256"></canvas>
<div class="pal" id="pal"></div>
<div class="bar">
  <span id="left">Strokes left: 24</span>
  <button id="saveBtn">SAVE TO A:\\CANVAS.DAT</button>
</div>
<div id="status">Loading A:\\CANVAS.DAT...</div>
<script>
const COLORS = ['#000000','#800000','#008000','#808000','#000080','#800080','#008080','#c0c0c0','#808080','#ff0000','#00ff00','#ffff00','#0000ff','#ff00ff','#00ffff','#ffffff'];
let grid = new Array(1024).fill(0), color = 11, budget = 24, painters = 1, dirty = false;
const canvas = document.getElementById('c'), ctx = canvas.getContext('2d');
const reqs = new Map();
function bridge(type, payload) {
  return new Promise((resolve, reject) => {
    const id = 'c' + Math.random().toString(36).slice(2);
    reqs.set(id, { resolve, reject });
    window.parent.postMessage({ type, reqId: id, ...payload }, '*');
    setTimeout(() => { if (reqs.has(id)) { reqs.delete(id); reject(new Error('timeout')); } }, 5000);
  });
}
window.addEventListener('message', (e) => {
  const d = e.data || {};
  if (!d.reqId || !reqs.has(d.reqId)) return;
  const p = reqs.get(d.reqId); reqs.delete(d.reqId);
  if (d.error) p.reject(new Error(d.error)); else p.resolve(d);
});
function draw() {
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      ctx.fillStyle = COLORS[grid[y * 32 + x] & 15];
      ctx.fillRect(x * 8, y * 8, 8, 8);
    }
  }
  document.getElementById('left').textContent = 'Strokes left: ' + budget + ' | Painters: ' + painters;
}
const palEl = document.getElementById('pal');
COLORS.forEach((hex, idx) => {
  const d = document.createElement('div');
  d.className = 'sw' + (idx === color ? ' on' : '');
  d.style.background = hex;
  d.onclick = () => { color = idx; palEl.querySelectorAll('.sw').forEach((n, i) => n.classList.toggle('on', i === idx)); };
  palEl.appendChild(d);
});
canvas.onclick = (e) => {
  if (budget <= 0) { document.getElementById('status').textContent = 'Turn budget used! Click SAVE to burn onto floppy.'; return; }
  const r = canvas.getBoundingClientRect();
  const x = Math.floor(((e.clientX - r.left) / r.width) * 32);
  const y = Math.floor(((e.clientY - r.top) / r.height) * 32);
  if (x < 0 || x >= 32 || y < 0 || y >= 32) return;
  if (grid[y * 32 + x] === color) return;
  grid[y * 32 + x] = color;
  budget--; dirty = true;
  draw();
};
document.getElementById('saveBtn').onclick = async () => {
  const hex = grid.map((n) => (n & 15).toString(16)).join('');
  const payload = 'PAINTERS=' + (painters + (dirty ? 1 : 0)) + '\\n' + hex;
  try {
    await bridge('drive-a:write', { name: 'CANVAS.DAT', text: payload });
    if (dirty) painters++;
    dirty = false;
    document.getElementById('status').textContent = 'BURNED TO A:\\CANVAS.DAT!';
    draw();
  } catch (err) { document.getElementById('status').textContent = 'Error: ' + err.message; }
};
(async () => {
  try {
    const res = await bridge('drive-a:read', { name: 'CANVAS.DAT' });
    const lines = res.text.trim().split(/\\r?\\n/);
    const m = /^PAINTERS=(\\d+)/.exec(lines[0] || '');
    painters = m ? parseInt(m[1], 10) : 1;
    const hex = (m ? lines.slice(1).join('') : lines.join('')).trim();
    for (let i = 0; i < 1024 && i < hex.length; i++) {
      const v = parseInt(hex[i], 16);
      grid[i] = Number.isNaN(v) ? 0 : v;
    }
    document.getElementById('status').textContent = 'Ready. Leave a tiny mark for the next stranger!';
  } catch {
    document.getElementById('status').textContent = 'Fresh canvas ready.';
  }
  draw();
})();
</script>
</body>
</html>`;
}

export function buildInitialCanvasDat() {
  // 32x32 grid with a small yellow star & "A:" in the center
  const g = new Array(1024).fill(4); // navy background
  const set = (x, y, c) => {
    if (x >= 0 && x < 32 && y >= 0 && y < 32) g[y * 32 + x] = c;
  };
  // Draw a tiny retro border
  for (let i = 0; i < 32; i++) {
    set(i, 0, 6);
    set(i, 31, 6);
    set(0, i, 6);
    set(31, i, 6);
  }
  // Draw "A:" in bright yellow (11)
  const pts = [
    [10, 12], [11, 11], [12, 11], [13, 12],
    [10, 13], [13, 13], [10, 14], [11, 14], [12, 14], [13, 14],
    [10, 15], [13, 15], [10, 16], [13, 16],
    [16, 12], [16, 15],
    [19, 11], [20, 12], [20, 13], [21, 14], [21, 15], [22, 16],
  ];
  for (const [x, y] of pts) set(x, y, 11);
  return 'PAINTERS=1\n' + g.map((v) => v.toString(16)).join('');
}

export function buildLockedTxt() {
  return [
    '--- ENCRYPTED CAPSULE #000 (ERA 1) ---',
    '',
    'CIPHERTEXT (ROT13):',
    '  "GUR RNEGU VF FZNYY, OHG 1.44ZO VF RABHTU SBE N PVIVYVMNGVBA."',
    '  "QRYRGRQ OLGRF ARIRE GEYL QVR HAGVY FBZRGUVAT ARJ GNXRF GURVE CYNPR."',
    '',
    'HINT:',
    '  Someone deleted KEY.TXT right before this floppy left the factory.',
    '  Real FAT12 never zeroes deleted sectors -- it only stamps 0xE5.',
    '  Open UNDELETE or HEXVIEW to dig it out of the magnetic dust',
    '  before a stranger overwrites its clusters!',
    '',
    '提示：有人在软盘出厂前删掉了 KEY.TXT。打开 UNDELETE 或 HEXVIEW，',
    '趁着那块未分配扇区还没被新文件覆盖，把它从磁粉里打捞出来。',
    '',
  ].join('\r\n');
}

export function buildGhostKeyTxt() {
  return [
    '=================================================',
    '  YOU FOUND THE 0xE5 GHOST IN UNALLOCATED DUST!',
    '=================================================',
    '',
    'Congratulations, Disk Archaeologist!',
    'You proved that deleting a file on FAT12 only replaces',
    'the first letter with 0xE5 and frees the FAT chain.',
    '',
    'DECODED MESSAGE FROM LOCKED.TXT:',
    '  "THE EARTH IS SMALL, BUT 1.44MB IS ENOUGH FOR A CIVILIZATION."',
    '  "DELETED BYTES NEVER TRULY DIE UNTIL SOMETHING NEW TAKES THEIR PLACE."',
    '',
    'Sign your name in LOG.TXT with [ARCHAEOLOGIST]!',
    '',
  ].join('\r\n');
}

export function buildInitialLogTxt(now = new Date()) {
  const stamp = now.toISOString().slice(0, 16).replace('T', ' ') + 'Z';
  return [
    '=== A:\\ TRAVELER LOGBOOK (APPEND YOUR LINE!) ===',
    `#000 | ${stamp} | GENESIS     | Initialized Era #1. Keep MIMI alive.`,
    '',
  ].join('\r\n');
}

/**
 * Populate a newly formatted FAT12 disk with Era #0 starter artifacts,
 * including a genuine 0xE5 deleted ghost (`?EY.TXT`) sitting in unallocated sectors!
 */
export function seedEraZero(disk, now = new Date()) {
  disk.writeFile('README.TXT', buildReadmeTxt(), now);
  disk.writeFile('PET.HTM', buildPetHtml(), now);
  disk.writeFile('PET.DAT', buildInitialPetDat(now.getTime()), now);
  disk.writeFile('CANVAS.HTM', buildCanvasHtml(), now);
  disk.writeFile('CANVAS.DAT', buildInitialCanvasDat(), now);
  disk.writeFile('LOCKED.TXT', buildLockedTxt(), now);
  // Write KEY.TXT and immediately soft-delete it so it lives as a real 0xE5 ghost!
  disk.writeFile('KEY.TXT', buildGhostKeyTxt(), now);
  disk.deleteFile('KEY.TXT');
  disk.writeFile('LOG.TXT', buildInitialLogTxt(now), now);
  disk.writeFile('WELCOME.BMP', generateWelcomeFloppyBmp(), now);
}
