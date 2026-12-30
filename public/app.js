import { DICT } from './i18n.js';
import { FloppyAudio } from './audio.js';
import { MagneticRadar } from './radar.js';
import { renderReceiptCard } from './receipt.js';
import {
  EGA16,
  encodeIndexedBmpBytes,
  imageElementToRetroBmp,
  imageElementToTrueColorBmp,
} from './bmp_client.js';

const $ = (id) => document.getElementById(id);

const state = {
  lang: localStorage.getItem('drivea_lang') || (navigator.language?.startsWith('zh') ? 'zh' : 'en'),
  crt: localStorage.getItem('drivea_crt') === '1',
  ws: null,
  clientId: null,
  callsign: localStorage.getItem('drivea_callsign') || '',
  region: localStorage.getItem('drivea_region') || '',
  publicState: null,
  isHolder: false,
  lease: null,
  diskState: null,
  queuePos: 0,
  currentFile: null, // { name, ext, dataBase64, rotCount, ageHands, isNew }
  lastReceipt: null,
  pendingTicket: new URLSearchParams(window.location.search).get('ticket') || null,
  pendingReqs: new Map(),
};

const audio = new FloppyAudio();
const mainRadar = new MagneticRadar($('radarCanvas'));
const miniRadar = new MagneticRadar($('miniRadarCanvas'), {
  onSelectLba: (lba) => {
    if (!state.isHolder) return;
    switchTab('forensics');
    $('hexLbaInput').value = lba;
    readHexSector(lba);
  },
});
miniRadar.setMode('grid');

function t(key, ...args) {
  const val = DICT[state.lang]?.[key] ?? DICT.en[key] ?? key;
  return typeof val === 'function' ? val(...args) : val;
}

function applyI18n() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const k = el.getAttribute('data-i18n');
    const v = DICT[state.lang]?.[k] ?? DICT.en[k];
    if (typeof v === 'string') el.textContent = v;
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const k = el.getAttribute('data-i18n-placeholder');
    const v = DICT[state.lang]?.[k] ?? DICT.en[k];
    if (typeof v === 'string') el.placeholder = v;
  });
  $('btnToggleAudio').textContent = audio.enabled ? t('soundOn') : t('soundOff');
  $('btnToggleCrt').textContent = state.crt ? t('crtOn') : t('crtOff');
  renderPublicUI();
  if (state.isHolder) renderHolderUI();
}

let toastTimer = null;
function showToast(msg, isErr = false) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('err', isErr);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3600);
}

function b64ToBytes(b64) {
  const bin = atob(b64 || '');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function utf8ToB64(str) {
  return bytesToB64(new TextEncoder().encode(str));
}

function b64ToUtf8(b64) {
  return new TextDecoder('utf-8', { fatal: false }).decode(b64ToBytes(b64));
}

const VALID_83_CLIENT = /[^A-Z0-9_\-~!#$%^&(){}]/g;

/** Mirror server FAT12 8.3 normalization so collisions are caught before writing. */
function normalizeClient83(rawName) {
  const cleaned = String(rawName || '')
    .trim()
    .replace(/^.*[\\/]/, '')
    .toUpperCase();
  const dotIdx = cleaned.lastIndexOf('.');
  let base = (dotIdx >= 0 ? cleaned.slice(0, dotIdx) : cleaned).replace(VALID_83_CLIENT, '').slice(0, 8);
  const ext = (dotIdx >= 0 ? cleaned.slice(dotIdx + 1) : '').replace(VALID_83_CLIENT, '').slice(0, 3);
  if (!base) base = 'FILE';
  return ext ? `${base}.${ext}` : base;
}

function getExistingFileMap() {
  const m = new Map();
  for (const f of state.diskState?.files || []) {
    m.set(f.name.toUpperCase(), f);
  }
  return m;
}

/** Suggest a unique non-conflicting DOS 8.3 name (e.g. ART.BMP -> ART_2.BMP). */
function suggestUnique83Name(rawName) {
  const normalized = normalizeClient83(rawName);
  const existing = getExistingFileMap();
  if (!existing.has(normalized)) return normalized;
  const dotIdx = normalized.lastIndexOf('.');
  const base = dotIdx >= 0 ? normalized.slice(0, dotIdx) : normalized;
  const ext = dotIdx >= 0 ? normalized.slice(dotIdx + 1) : '';
  for (let n = 2; n <= 999; n++) {
    const suffix = `_${n}`;
    const trimmedBase = base.slice(0, Math.max(1, 8 - suffix.length));
    const candidate = ext ? `${trimmedBase}${suffix}.${ext}` : `${trimmedBase}${suffix}`;
    if (!existing.has(candidate)) return candidate;
  }
  return normalized;
}

/** Open authentic Win95 3-button conflict dialog: Auto-Rename / Overwrite / Cancel. */
function askFileConflict(fullName, existingFile, suggestedName) {
  return new Promise((resolve) => {
    const zh = state.lang === 'zh';
    $('conflictTitle').textContent = zh ? '文件名冲突警告' : 'FILE NAME CONFLICT';
    $('conflictMessage').innerHTML = zh
      ? `盘中已存在 <b>A:\\${escapeHtml(fullName)}</b>（${existingFile.size.toLocaleString()} B，创建者：${escapeHtml(existingFile.creator || 'UNKNOWN')}）。<br><br>为防止误删他人文件，请选择处理方式：`
      : `<b>A:\\${escapeHtml(fullName)}</b> already exists on this floppy (${existingFile.size.toLocaleString()} B, by ${escapeHtml(existingFile.creator || 'UNKNOWN')}).<br><br>Choose how to proceed:`;
    $('btnConflictRename').textContent = zh
      ? `自动改名为 A:\\${suggestedName}（保留原文件）`
      : `AUTO-RENAME TO A:\\${suggestedName} (KEEP BOTH)`;
    $('btnConflictOverwrite').textContent = zh
      ? `覆盖原文件 A:\\${fullName}`
      : `OVERWRITE EXISTING A:\\${fullName}`;
    $('btnConflictCancel').textContent = zh ? '取消' : 'CANCEL';

    const finish = (choice) => {
      $('conflictModal').classList.add('hidden');
      $('btnConflictRename').onclick = null;
      $('btnConflictOverwrite').onclick = null;
      $('btnConflictCancel').onclick = null;
      $('closeConflictBtn').onclick = null;
      resolve(choice);
    };

    $('btnConflictRename').onclick = () => finish({ action: 'rename', name: suggestedName });
    $('btnConflictOverwrite').onclick = () => finish({ action: 'overwrite', name: fullName });
    $('btnConflictCancel').onclick = () => finish({ action: 'cancel' });
    $('closeConflictBtn').onclick = () => finish({ action: 'cancel' });
    $('conflictModal').classList.remove('hidden');
  });
}

/**
 * Safe file writer: prevents accidental silent overwrites across Explorer, Paint, and Uploads.
 */
async function safeWriteFile({ name, dataBase64, isRepair = false, petFed = false, editingExistingName = null }) {
  let targetName = normalizeClient83(name);
  let allowOverwrite = false;

  const existing = getExistingFileMap().get(targetName);
  const isEditingSameFile = Boolean(editingExistingName && normalizeClient83(editingExistingName) === targetName);

  if (existing && (isRepair || isEditingSameFile)) {
    allowOverwrite = true;
  } else if (existing) {
    const suggested = suggestUnique83Name(targetName);
    const choice = await askFileConflict(targetName, existing, suggested);
    if (choice.action === 'cancel') return null;
    if (choice.action === 'rename') {
      targetName = choice.name;
      allowOverwrite = false;
    } else if (choice.action === 'overwrite') {
      allowOverwrite = true;
    }
  }

  return wsRequest({
    type: 'holder:write_file',
    name: targetName,
    dataBase64,
    isRepair,
    petFed,
    allowOverwrite,
  });
}

function wsRequest(payload) {
  return new Promise((resolve, reject) => {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      return reject(new Error('WebSocket not connected'));
    }
    const reqId = 'req_' + Math.random().toString(36).slice(2, 10);
    const timer = setTimeout(() => {
      state.pendingReqs.delete(reqId);
      reject(new Error('Request timed out'));
    }, 8000);
    state.pendingReqs.set(reqId, { resolve, reject, timer });
    state.ws.send(JSON.stringify({ ...payload, reqId }));
  });
}

function wsSend(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
  }
}

// --- WebSocket Connection ---
function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  state.ws = ws;

  ws.onopen = () => {
    $('connPill').textContent = 'ONLINE · WS';
    if (state.callsign || state.region) {
      wsSend({ type: 'hello', callsign: state.callsign, region: state.region });
    }
  };

  ws.onclose = () => {
    $('connPill').textContent = 'RECONNECTING...';
    state.isHolder = false;
    state.queuePos = 0;
    setTimeout(connectWs, 1800);
  };

  ws.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }

    // Resolve pending request promises
    if (msg.reqId && state.pendingReqs.has(msg.reqId)) {
      const p = state.pendingReqs.get(msg.reqId);
      clearTimeout(p.timer);
      state.pendingReqs.delete(msg.reqId);
      if (msg.type === 'error') p.reject(new Error(msg.message));
      else p.resolve(msg);
    } else if (msg.type === 'error') {
      showToast(msg.message, true);
    }

    switch (msg.type) {
      case 'welcome': {
        state.clientId = msg.data.clientId;
        if (!state.callsign) {
          state.callsign = msg.data.callsign;
          $('inpCallsign').value = state.callsign;
        }
        if (!state.region) {
          state.region = msg.data.region;
          $('inpRegion').value = state.region;
        }
        state.publicState = msg.data.publicState;
        renderPublicUI();
        renderChat(state.publicState.chat || []);
        if (state.pendingTicket) {
          $('ticketBannerText').textContent = t('ticketBanner', state.pendingTicket);
          $('ticketBanner').classList.remove('hidden');
        }
        break;
      }
      case 'public:update': {
        state.publicState = msg.data;
        renderPublicUI();
        break;
      }
      case 'head:pulse': {
        const { op, lbas, chs } = msg.data;
        mainRadar.pulse(op, lbas);
        miniRadar.pulse(op, lbas);
        audio.playHeadSeek(chs.cylinder, op);
        flashDriveLed(op);
        $('chsReadout').textContent = `HEAD: ${op} · CYL ${String(chs.cylinder).padStart(2, '0')} · HD ${chs.head} · SEC ${String(chs.sector).padStart(2, '0')} (LBA ${String(chs.lba).padStart(4, '0')})`;
        $('headLastOp').textContent = `OP: ${op} (${lbas.length} sec)`;
        $('miniChs').textContent = `CYL ${String(chs.cylinder).padStart(2, '0')} · ${op}`;
        break;
      }
      case 'queue:status': {
        state.queuePos = msg.data.position;
        renderPublicUI();
        break;
      }
      case 'holder:granted': {
        state.isHolder = true;
        state.queuePos = 0;
        state.lease = msg.data.lease;
        state.diskState = msg.data.diskState;
        state.pendingTicket = null;
        $('ticketBanner').classList.add('hidden');
        audio.playInsert();
        showToast(t('youHoldDisk'));
        switchMode(true);
        renderHolderUI();
        break;
      }
      case 'holder:disk_update': {
        state.diskState = msg.data.diskState;
        renderHolderUI();
        break;
      }
      case 'holder:ejected': {
        state.isHolder = false;
        state.lease = null;
        state.diskState = null;
        state.currentFile = null;
        audio.playEject();
        switchMode(false);
        openReceiptModal(msg.data.receipt, msg.data.passTicket);
        break;
      }
      case 'format:progress': {
        const { cylinder, total, lbas, byCallsign } = msg.data;
        mainRadar.setWipeCylinder(cylinder);
        miniRadar.setWipeCylinder(cylinder);
        mainRadar.pulse('ERASE', lbas);
        miniRadar.pulse('ERASE', lbas);
        audio.playHeadSeek(cylinder, 'ERASE');
        if (cylinder % 8 === 0) audio.playBeep(520 + cylinder * 4, 0.06);
        $('alarmBanner').classList.remove('hidden');
        $('alarmText').textContent = t('sweepingAlarm', cylinder, total, byCallsign);
        $('alarmCyl').textContent = `CYL ${String(cylinder + 1).padStart(2, '0')}/${total}`;
        break;
      }
      case 'era:ended': {
        mainRadar.setWipeCylinder(-1);
        miniRadar.setWipeCylinder(-1);
        $('alarmBanner').classList.add('hidden');
        audio.playBeep(440, 0.25);
        showToast(`ERA #${msg.data.archivedEra.era} ARCHIVED → ERA #${msg.data.newEra} BEGINS!`, true);
        break;
      }
      case 'chat:msg': {
        appendChatLine(msg.data);
        break;
      }
      default:
        break;
    }
  };
}

let ledTimer = null;
function flashDriveLed(op) {
  const el = $('ledBusy');
  el.classList.remove('green-on', 'red-on', 'amber-on');
  el.classList.add(op === 'ERASE' ? 'red-on' : op === 'WRITE' ? 'amber-on' : 'green-on');
  clearTimeout(ledTimer);
  ledTimer = setTimeout(() => el.classList.remove('green-on', 'red-on', 'amber-on'), 260);
}

function switchMode(isHolder) {
  document.querySelector('.drive-bay')?.classList.toggle('holder-active', isHolder);
  $('spectatorView').classList.toggle('hidden', isHolder);
  $('holderView').classList.toggle('hidden', !isHolder);
  $('btnInsertOrQueue').classList.toggle('hidden', isHolder || state.queuePos > 0);
  $('btnLeaveQueue').classList.toggle('hidden', isHolder || state.queuePos === 0);
  $('btnEject').classList.toggle('hidden', !isHolder);
  $('btnPassFriend').classList.toggle('hidden', !isHolder);
  $('leaseClock').classList.toggle('hidden', !isHolder);
  $('driveSlot').classList.toggle('inserted', Boolean(isHolder || state.publicState?.holder));
}

function renderPublicUI() {
  const ps = state.publicState;
  if (!ps) return;

  $('statEra').textContent = ps.era;
  $('statHand').textContent = ps.handCount;
  $('statOnline').textContent = ps.onlineCount;
  $('statQueue').textContent = ps.queueLength;
  $('ircOnlineTag').textContent = `${ps.onlineCount} online`;
  $('statFilesPill').textContent = `${ps.stats.fileCount} FILES · ${ps.stats.ghostEntryCount} 0xE5 GHOSTS`;

  const usedPct = (ps.stats.usedBytes / ps.stats.usableBytes) * 100;
  const ghostPct = (ps.stats.ghostBytes / ps.stats.usableBytes) * 100;
  $('capUsed').style.width = `${Math.min(100, usedPct).toFixed(2)}%`;
  $('capGhost').style.width = `${Math.min(100 - usedPct, ghostPct).toFixed(2)}%`;
  $('capText').textContent = `${ps.stats.usedBytes.toLocaleString()} / ${ps.stats.usableBytes.toLocaleString()} B (${ps.stats.freeBytes.toLocaleString()} B ${t('freeSpace')})`;

  $('ledWp').classList.toggle('red-on', ps.writeProtectRemainingSec > 0);
  $('driveSlot').classList.toggle('inserted', Boolean(ps.holder));

  mainRadar.setSectorMap(ps.sectorMap);
  miniRadar.setSectorMap(ps.sectorMap);

  if (ps.formatting) {
    $('alarmBanner').classList.remove('hidden');
    $('alarmText').textContent = t('sweepingAlarm', ps.formatting.cylinder, ps.formatting.total, ps.formatting.byCallsign);
  } else {
    $('alarmBanner').classList.add('hidden');
  }

  if (!state.isHolder) {
    $('btnInsertOrQueue').classList.toggle('hidden', state.queuePos > 0);
    $('btnLeaveQueue').classList.toggle('hidden', state.queuePos === 0);
    $('btnInsertOrQueue').textContent = ps.holder ? t('joinQueueBtn') : t('insertBtn');

    if (ps.holder) {
      const remSec = Math.max(0, Math.ceil((ps.holder.expiresAt - Date.now()) / 1000));
      const m = String(Math.floor(remSec / 60)).padStart(2, '0');
      const s = String(remSec % 60).padStart(2, '0');
      $('holderStatusLine').textContent = `${t('driveBusy')}: Hand #${ps.holder.handNumber} (${ps.holder.callsign} · ${ps.holder.region}) — ${m}:${s} left`;
    } else {
      $('holderStatusLine').textContent = t('driveEmpty');
    }

    $('queuePosBadge').textContent =
      state.queuePos > 0 ? t('inQueueStatus', state.queuePos, Math.max(state.queuePos, ps.queueLength)) : '';
  }
}

// --- Holder Workspace Rendering ---
function switchTab(tabName) {
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.classList.toggle('active-tab', btn.getAttribute('data-tab') === tabName);
  });
  for (const name of ['explorer', 'viewer', 'forensics', 'format']) {
    $(`tab-${name}`).classList.toggle('hidden', name !== tabName);
  }
  if (tabName === 'forensics' && $('hexDump').textContent.startsWith('Click READ')) {
    readHexSector(0);
  }
}

function fileIcon(name) {
  const ext = (name.split('.')[1] || '').toUpperCase();
  if (ext === 'HTM' || ext === 'HTML') return '🕹️';
  if (ext === 'BMP' || ext === 'JPG' || ext === 'PNG' || ext === 'GIF') return '🖼️';
  if (ext === 'DAT') return '💾';
  if (ext === 'TXT' || ext === 'MD') return '📄';
  return '📦';
}

function renderHolderUI() {
  const ds = state.diskState;
  const lease = state.lease;
  if (!ds || !lease) return;

  $('holderTitleBar').textContent = `A:\\ — Hand #${lease.handNumber} (${lease.callsign} · ${lease.region})`;
  $('holderVolLabel').textContent = `VOL: ${ds.stats.volumeLabel || 'DRIVE-A'}`;
  $('explorerFreeHint').textContent = `${t('freeSpace')}: ${ds.stats.freeBytes.toLocaleString()} B (${ds.stats.freeClusters} sectors)`;

  // Render active files table
  const tbody = $('fileTableBody');
  tbody.innerHTML = '';
  for (const f of ds.files) {
    const tr = document.createElement('tr');
    const healthHtml =
      f.rotCount > 0
        ? `<span class="badge-rot">⚠ ${t('rotTag', f.rotCount)}</span>`
        : `<span class="badge-ok">● ${t('intact')}</span>`;

    tr.innerHTML = `
      <td><a href="#" class="file-link" style="font-weight:bold;color:inherit;text-decoration:none">${fileIcon(f.name)} ${f.name}</a></td>
      <td>${f.size.toLocaleString()} B</td>
      <td>${t('ageHands', f.ageHands)}</td>
      <td>${healthHtml}</td>
      <td style="white-space:nowrap">
        <button class="w95-btn act-open" style="padding:2px 6px;font-size:11px">${t('openBtn')}</button>
        ${f.rotCount > 0 ? `<button class="w95-btn success act-repair" style="padding:2px 6px;font-size:11px">${t('repairBtn')}</button>` : ''}
        <button class="w95-btn danger act-del" style="padding:2px 6px;font-size:11px">${t('delBtn')}</button>
      </td>
    `;
    tr.querySelector('.file-link').onclick = (e) => {
      e.preventDefault();
      openFile(f.name);
    };
    tr.querySelector('.act-open').onclick = () => openFile(f.name);
    const repBtn = tr.querySelector('.act-repair');
    if (repBtn) repBtn.onclick = () => openFile(f.name);
    tr.querySelector('.act-del').onclick = () => deleteFile(f.name);
    tbody.appendChild(tr);
  }

  // Render 0xE5 deleted ghosts list
  const gl = $('ghostList');
  gl.innerHTML = '';
  if (!ds.deletedGhosts || ds.deletedGhosts.length === 0) {
    gl.innerHTML = `<div style="padding:10px;opacity:.7;font-family:var(--font-mono);font-size:11px">${t('noGhosts')}</div>`;
  } else {
    for (const g of ds.deletedGhosts) {
      const row = document.createElement('div');
      row.className = 'ghost-row';
      row.innerHTML = `
        <div>
          <b style="color:#a855f7">${g.ghostName}</b>
          <span> (${g.size} B · LBA ${g.firstLba} · <b>${g.status}</b>)</span>
          <div style="font-size:10px;opacity:.75;max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(g.preview)}</div>
        </div>
        <div style="display:flex;gap:4px;align-items:center;">
          <button class="w95-btn btn-hex-g" style="padding:2px 6px;font-size:11px">HEX</button>
          <input class="w95-input inp-first" maxlength="1" placeholder="?" style="width:28px;text-align:center;text-transform:uppercase" ${g.status === 'OVERWRITTEN' ? 'disabled' : ''} />
          <button class="w95-btn success btn-undel" style="padding:2px 6px;font-size:11px" ${g.status === 'OVERWRITTEN' ? 'disabled' : ''}>${t('undeleteBtn')}</button>
        </div>
      `;
      row.querySelector('.btn-hex-g').onclick = () => {
        if (g.firstLba >= 0) {
          $('hexLbaInput').value = g.firstLba;
          readHexSector(g.firstLba);
        }
      };
      row.querySelector('.btn-undel').onclick = async () => {
        const ch = row.querySelector('.inp-first').value.trim();
        if (!ch) return showToast('Enter the missing first character (e.g. K for ?EY.TXT)', true);
        try {
          const res = await wsRequest({ type: 'holder:undelete_file', slot: g.slot, firstChar: ch });
          showToast(`UNDELETED A:\\${res.data.name} (${res.data.recoveredBytes} B recovered!)`);
        } catch (err) {
          showToast(err.message, true);
        }
      };
      gl.appendChild(row);
    }
  }

  updateFormatGuardStatus();
}

function updateFormatGuardStatus() {
  if (!state.diskState || !state.lease) return;
  const wpLeft = Math.max(
    0,
    (state.publicState?.writeProtectRemainingSec ?? state.diskState.writeProtectRemainingSec) || 0
  );
  const holdElapsed = Math.floor((Date.now() - state.lease.startedAt) / 1000);
  const holdNeed = Math.max(0, (state.diskState.formatHoldRemainingSec || 0) - holdElapsed);
  const box = $('nukeStatus');
  if (wpLeft > 0) {
    box.className = 'nuke-status';
    box.textContent = t('wpLocked', wpLeft);
  } else if (holdNeed > 0) {
    box.className = 'nuke-status';
    box.textContent = t('holdLocked', holdNeed);
  } else {
    box.className = 'nuke-status armed';
    box.textContent = t('formatReady');
  }
}

// --- File Viewer / Editor / Sandboxed Folk-App Runner ---
async function openFile(name) {
  try {
    const res = await wsRequest({ type: 'holder:read_file', name });
    const f = res.data;
    const ext = (f.name.split('.')[1] || '').toUpperCase();
    state.currentFile = { ...f, ext, isNew: false };

    switchTab('viewer');
    $('viewerEmpty').classList.add('hidden');
    $('notepadArea').classList.add('hidden');
    $('bmpStage').classList.add('hidden');
    $('sandboxWrap').classList.add('hidden');
    $('btnSaveText').classList.add('hidden');
    $('btnRepairText').classList.add('hidden');

    $('viewerFilename').value = f.name;
    $('viewerFilename').readOnly = false;
    $('viewerMeta').textContent = `${f.size.toLocaleString()} B · Age ${f.ageHands}h · Rot ${f.rotCount}b · by ${f.creator}`;

    if (ext === 'BMP' || ext === 'JPG' || ext === 'PNG' || ext === 'GIF') {
      $('bmpStage').classList.remove('hidden');
      const mime =
        ext === 'PNG' ? 'image/png' : ext === 'JPG' ? 'image/jpeg' : ext === 'GIF' ? 'image/gif' : 'image/bmp';
      const imgEl = $('bmpImg');
      imgEl.onload = () => {
        const isSmallPixelArt = Math.max(imgEl.naturalWidth, imgEl.naturalHeight) <= 96;
        imgEl.classList.toggle('pixel-art', isSmallPixelArt);
        $('bmpInfo').textContent = `A:\\${f.name} — ${imgEl.naturalWidth}×${imgEl.naturalHeight} ${ext} (${f.size.toLocaleString()} bytes) · Bit-Rot flips: ${f.rotCount}`;
      };
      imgEl.src = `data:${mime};base64,${f.dataBase64}`;
      $('bmpInfo').textContent = `A:\\${f.name} — ${ext} (${f.size.toLocaleString()} bytes) · Bit-Rot flips: ${f.rotCount}`;
      if (f.rotCount > 0) $('btnRepairText').classList.remove('hidden');
    } else if (ext === 'HTM' || ext === 'HTML') {
      $('sandboxWrap').classList.remove('hidden');
      runInOfflineSandbox(f.sandboxUrl, b64ToUtf8(f.dataBase64));
      if (f.rotCount > 0) $('btnRepairText').classList.remove('hidden');
    } else {
      $('notepadArea').classList.remove('hidden');
      $('notepadArea').value = b64ToUtf8(f.dataBase64);
      $('btnSaveText').classList.remove('hidden');
      if (f.rotCount > 0) $('btnRepairText').classList.remove('hidden');
    }
  } catch (err) {
    showToast(err.message, true);
  }
}

/**
 * Mount user .HTM folk-app via the server's HTTP-header CSP enforced endpoint
 * (/sandbox-app/<nonce>) inside an opaque-origin sandbox="allow-scripts" iframe
 * (zero allow-same-origin, zero network, unbypassable HTTP CSP header).
 */
function runInOfflineSandbox(sandboxUrl, rawHtml) {
  const frame = $('sandboxFrame');
  if (sandboxUrl) {
    frame.removeAttribute('srcdoc');
    frame.src = sandboxUrl;
    return;
  }
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;">`;
  const hardened = /<head[^>]*>/i.test(rawHtml)
    ? rawHtml.replace(/<head([^>]*)>/i, `<head$1>${cspMeta}`)
    : `<!doctype html><html><head>${cspMeta}</head><body>${rawHtml}</body></html>`;
  frame.removeAttribute('src');
  frame.srcdoc = hardened;
}

// Listen to safe postMessage bridge from sandboxed .HTM folk-apps (PET.HTM, CANVAS.HTM, etc.)
window.addEventListener('message', async (ev) => {
  const frame = $('sandboxFrame');
  if (!frame || ev.source !== frame.contentWindow) return;
  const d = ev.data || {};
  if (!d.reqId || !state.isHolder) return;

  const reply = (payload) => frame.contentWindow?.postMessage({ reqId: d.reqId, ...payload }, '*');
  const targetName = String(d.name || '').toUpperCase().trim();

  if (d.type === 'drive-a:read') {
    try {
      const res = await wsRequest({ type: 'holder:read_file', name: targetName });
      reply({ text: b64ToUtf8(res.data.dataBase64), size: res.data.size });
    } catch (err) {
      reply({ error: err.message });
    }
  } else if (d.type === 'drive-a:write') {
    // Restrict sandboxed writes to small data/text files (<= 64KB)
    if (!/\.(DAT|TXT|JSON)$/i.test(targetName)) {
      return reply({ error: 'Sandboxed apps may only write .DAT/.TXT/.JSON state files' });
    }
    const text = String(d.text ?? '');
    if (text.length > 65536) return reply({ error: 'State file exceeds 64KB bridge cap' });
    try {
      await wsRequest({
        type: 'holder:write_file',
        name: targetName,
        dataBase64: utf8ToB64(text),
        petFed: Boolean(d.petFed),
      });
      reply({ ok: true, callsign: state.lease?.callsign || state.callsign });
      showToast(`App saved A:\\${targetName}`);
    } catch (err) {
      reply({ error: err.message });
    }
  }
});

async function deleteFile(name) {
  if (!confirm(`DELETE A:\\${name}?\n(FAT12 will mark 0xE5 & free its sectors for new files.)`)) return;
  try {
    await wsRequest({ type: 'holder:delete_file', name });
    showToast(`Deleted A:\\${name} (0xE5 ghost left in sector dust)`);
    if (state.currentFile?.name === name) {
      state.currentFile = null;
      $('viewerEmpty').classList.remove('hidden');
      $('notepadArea').classList.add('hidden');
      $('bmpStage').classList.add('hidden');
      $('sandboxWrap').classList.add('hidden');
    }
  } catch (err) {
    showToast(err.message, true);
  }
}

// --- HEXVIEW Sector Inspector ---
async function readHexSector(lba) {
  const safe = Math.max(0, Math.min(2879, Number(lba) || 0));
  $('hexLbaInput').value = safe;
  try {
    const res = await wsRequest({ type: 'holder:read_sector', lba: safe });
    const { cylinder, head, sector, dataBase64 } = res.data;
    const bytes = b64ToBytes(dataBase64);
    const region =
      safe === 0
        ? 'BOOT SECTOR / BPB'
        : safe <= 9
          ? 'FAT #1'
          : safe <= 18
            ? 'FAT #2'
            : safe <= 32
              ? 'ROOT DIRECTORY'
              : `DATA CLUSTER #${safe - 31}`;
    $('hexChsInfo').textContent = `LBA ${safe} · CYL ${cylinder} · HEAD ${head} · SEC ${sector} · [${region}]`;

    const lines = [];
    for (let off = 0; off < bytes.length; off += 16) {
      const hexParts = [];
      let asc = '';
      for (let i = 0; i < 16; i++) {
        const b = bytes[off + i];
        hexParts.push(b.toString(16).padStart(2, '0'));
        asc += b >= 32 && b <= 126 ? String.fromCharCode(b) : '.';
      }
      lines.push(
        `${off.toString(16).padStart(4, '0').toUpperCase()}  ${hexParts.slice(0, 8).join(' ')}  ${hexParts.slice(8).join(' ')}  |${asc}|`
      );
    }
    $('hexDump').textContent = lines.join('\n');
  } catch (err) {
    showToast(err.message, true);
  }
}

// --- Interactive MS-DOS Prompt ---
function dosPrint(text) {
  const el = $('dosTerm');
  el.textContent += text + '\n';
  el.scrollTop = el.scrollHeight;
}

async function runDosCommand(raw) {
  const cmdLine = raw.trim();
  if (!cmdLine) return;
  dosPrint(`A:\\>${cmdLine}`);
  const parts = cmdLine.split(/\s+/);
  const cmd = parts[0].toUpperCase();

  if (cmd === 'HELP') {
    dosPrint('Commands: DIR, TYPE <file>, DEL <file>, CHKDSK, UNDELETE, CLS, FORMAT A: /Y, FORMAT A: /U');
  } else if (cmd === 'CLS') {
    $('dosTerm').textContent = '';
  } else if (cmd === 'DIR') {
    const ds = state.diskState;
    dosPrint(` Volume in drive A is ${ds.stats.volumeLabel || 'DRIVE-A'}`);
    dosPrint(' Directory of A:\\\n');
    for (const f of ds.files) {
      dosPrint(`  ${f.name.padEnd(14, ' ')} ${String(f.size).padStart(9, ' ')}  ROT:${f.rotCount}  AGE:${f.ageHands}h`);
    }
    dosPrint(`\n     ${ds.files.length} File(s)    ${ds.stats.usedBytes.toLocaleString()} bytes used`);
    dosPrint(`                  ${ds.stats.freeBytes.toLocaleString()} bytes free (${ds.deletedGhosts.length} 0xE5 ghosts)`);
  } else if (cmd === 'CHKDSK') {
    const s = state.diskState.stats;
    dosPrint(`  ${s.usableBytes.toLocaleString()} bytes total usable disk space.`);
    dosPrint(`  ${s.usedBytes.toLocaleString()} bytes in ${s.fileCount} user files.`);
    dosPrint(`  ${s.ghostBytes.toLocaleString()} bytes of unallocated magnetic ghost dust.`);
    dosPrint(`  ${s.freeBytes.toLocaleString()} bytes available on disk.`);
    dosPrint(`  512 bytes in each allocation unit (2,847 total clusters).`);
  } else if (cmd === 'TYPE' && parts[1]) {
    try {
      const res = await wsRequest({ type: 'holder:read_file', name: parts[1] });
      dosPrint(b64ToUtf8(res.data.dataBase64).slice(0, 1600));
    } catch (err) {
      dosPrint(`File not found - ${parts[1]}`);
    }
  } else if (cmd === 'DEL' && parts[1]) {
    try {
      const res = await wsRequest({ type: 'holder:delete_file', name: parts[1] });
      dosPrint(`Deleted ${res.data.name} (0xE5 stamped on root entry).`);
    } catch (err) {
      dosPrint(err.message);
    }
  } else if (cmd === 'UNDELETE') {
    const ghosts = state.diskState.deletedGhosts || [];
    if (ghosts.length === 0) dosPrint('No 0xE5 deleted directory entries found.');
    else {
      ghosts.forEach((g) => dosPrint(`  [slot ${g.slot}] ${g.ghostName.padEnd(13)} ${g.size} B  (${g.status})`));
      dosPrint('Use the HEXVIEW & UNDELETE tab to resurrect any INTACT/PARTIAL ghost.');
    }
  } else if (cmd === 'FORMAT') {
    const upper = cmdLine.toUpperCase();
    if (upper === 'FORMAT A: /Y' || upper === 'FORMAT A: /U') {
      const mode = upper.endsWith('/U') ? 'unconditional' : 'quick';
      const epitaph = $('fmtEpitaph').value.trim() || 'Formatted from A:\\> prompt.';
      try {
        await wsRequest({
          type: 'holder:format',
          mode,
          confirm: upper,
          label: $('fmtLabel').value.trim() || 'DRIVE-A',
          epitaph,
        });
        dosPrint(mode === 'unconditional' ? 'Sweeping 80 cylinders with 0xF6...' : 'Quick format complete.');
      } catch (err) {
        dosPrint(`ERROR: ${err.message}`);
      }
    } else {
      dosPrint('Specify FORMAT A: /Y (quick) or FORMAT A: /U (30s 0xF6 wipe), or use the panel on the right.');
    }
  } else {
    dosPrint(`Bad command or file name: ${cmd}`);
  }
}

// --- IRC Chat ---
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function buildChatHtml(m) {
  const ts = new Date(m.ts).toTimeString().slice(0, 5);
  if (m.system) {
    return `<div class="irc-line irc-sys"><span class="irc-ts">[${ts}]</span>*** ${escapeHtml(m.text)}</div>`;
  }
  const badge = m.isHolder ? ' [A:\\]' : '';
  return `<div class="irc-line"><span class="irc-ts">[${ts}]</span><span class="irc-nick ${m.isHolder ? 'is-holder' : ''}">&lt;${escapeHtml(m.callsign)}${badge}&gt;</span> ${escapeHtml(m.text)}</div>`;
}

function renderChat(list) {
  const html = list.map(buildChatHtml).join('');
  for (const id of ['ircLog', 'holderIrcLog']) {
    const el = $(id);
    el.innerHTML = html;
    el.scrollTop = el.scrollHeight;
  }
}

function appendChatLine(m) {
  const html = buildChatHtml(m);
  for (const id of ['ircLog', 'holderIrcLog']) {
    const el = $(id);
    el.insertAdjacentHTML('beforeend', html);
    el.scrollTop = el.scrollHeight;
  }
}

// --- Pixel Painter (48x48 16-Color BMP) & Photo Dither ---
const PAINT_DIM = 48;
const paintGrid = new Uint8Array(PAINT_DIM * PAINT_DIM).fill(15);
let paintColor = 4;
let painting = false;
let lastPaintPt = null;
let importedBmpBytes = null;
let importedPhotoEl = null;
let importedPhotoBase = 'PHOTO';

function initPixelPainter() {
  const c = $('paintCanvas');
  const ctx = c.getContext('2d');
  const scale = c.width / PAINT_DIM;

  function redrawPaint() {
    for (let y = 0; y < PAINT_DIM; y++) {
      for (let x = 0; x < PAINT_DIM; x++) {
        ctx.fillStyle = EGA16[paintGrid[y * PAINT_DIM + x] & 15];
        ctx.fillRect(x * scale, y * scale, scale, scale);
      }
    }
  }

  function plotPixel(x, y) {
    if (x < 0 || x >= PAINT_DIM || y < 0 || y >= PAINT_DIM) return;
    paintGrid[y * PAINT_DIM + x] = paintColor;
    ctx.fillStyle = EGA16[paintColor];
    ctx.fillRect(x * scale, y * scale, scale, scale);
  }

  /** Bresenham line interpolation so rapid mouse/touch drags never leave gaps. */
  function plotLine(x0, y0, x1, y1) {
    let dx = Math.abs(x1 - x0);
    let dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    while (true) {
      plotPixel(x0, y0);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y0 += sy;
      }
    }
  }

  function eventToGrid(ev) {
    const r = c.getBoundingClientRect();
    const x = Math.max(0, Math.min(PAINT_DIM - 1, Math.floor(((ev.clientX - r.left) / r.width) * PAINT_DIM)));
    const y = Math.max(0, Math.min(PAINT_DIM - 1, Math.floor(((ev.clientY - r.top) / r.height) * PAINT_DIM)));
    return { x, y };
  }

  function paintStrokeEvent(ev) {
    if (importedBmpBytes || importedPhotoEl) {
      importedBmpBytes = null;
      importedPhotoEl = null;
      redrawPaint();
    }
    $('paintSizeEst').textContent = `${54 + 1024 + PAINT_DIM * PAINT_DIM} B (48×48 BMP)`;
    const pt = eventToGrid(ev);
    if (lastPaintPt) {
      plotLine(lastPaintPt.x, lastPaintPt.y, pt.x, pt.y);
    } else {
      plotPixel(pt.x, pt.y);
    }
    lastPaintPt = pt;
  }

  c.onpointerdown = (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    painting = true;
    lastPaintPt = null;
    try { c.setPointerCapture(e.pointerId); } catch {}
    paintStrokeEvent(e);
  };
  const endStroke = () => {
    painting = false;
    lastPaintPt = null;
  };
  window.addEventListener('pointerup', endStroke);
  window.addEventListener('pointercancel', endStroke);
  c.onpointermove = (e) => {
    if (!painting) return;
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    if (events.length > 0) {
      for (const ce of events) paintStrokeEvent(ce);
    } else {
      paintStrokeEvent(e);
    }
  };

  const pal = $('egaPalette');
  EGA16.forEach((hex, idx) => {
    const sw = document.createElement('div');
    sw.className = 'ega-sw' + (idx === paintColor ? ' selected' : '');
    sw.style.background = hex;
    sw.onclick = () => {
      paintColor = idx;
      pal.querySelectorAll('.ega-sw').forEach((n, i) => n.classList.toggle('selected', i === idx));
    };
    pal.appendChild(sw);
  });

  $('btnClearPaint').onclick = () => {
    importedBmpBytes = null;
    importedPhotoEl = null;
    paintGrid.fill(15);
    redrawPaint();
    $('paintSizeEst').textContent = `${54 + 1024 + PAINT_DIM * PAINT_DIM} B (48×48 BMP)`;
  };

  function reconvertImportedPhoto() {
    if (!importedPhotoEl) return;
    const img = importedPhotoEl;
    const mode = $('photoModeSelect')?.value || 'true240';
    const srcW = img.naturalWidth || img.width || 64;
    const srcH = img.naturalHeight || img.height || 64;
    const res =
      mode === 'retro64'
        ? imageElementToRetroBmp(img, 64)
        : mode === 'true128'
          ? imageElementToTrueColorBmp(img, 128)
          : imageElementToTrueColorBmp(img, 240);
    importedBmpBytes = res.bytes;

    const blob = new Blob([res.bytes], { type: 'image/bmp' });
    const prev = new Image();
    prev.onload = () => {
      // Disable smoothing in preview so resolution difference (240px vs 128px vs 64px) is immediately visible
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, c.width, c.height);
      const fit = Math.min(c.width / res.width, c.height / res.height);
      const dw = Math.round(res.width * fit);
      const dh = Math.round(res.height * fit);
      ctx.drawImage(prev, Math.round((c.width - dw) / 2), Math.round((c.height - dh) / 2), dw, dh);
      URL.revokeObjectURL(prev.src);
    };
    prev.src = URL.createObjectURL(blob);

    const tag = mode === 'retro64' ? '8-bit Dither' : '24-bit TrueColor';
    const smallNote = Math.max(srcW, srcH) < (mode === 'retro64' ? 64 : mode === 'true128' ? 128 : 240)
      ? ` · src ${srcW}×${srcH}`
      : '';
    $('paintSizeEst').textContent = `${res.bytes.length.toLocaleString()} B (${res.width}×${res.height} ${tag}${smallNote})`;
  }

  $('photoModeSelect').onchange = () => {
    reconvertImportedPhoto();
  };

  $('photoDitherInput').onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      importedPhotoEl = img;
      importedPhotoBase =
        file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase() || 'PHOTO';
      $('paintFilename').value = suggestUnique83Name(`${importedPhotoBase}.BMP`);
      reconvertImportedPhoto();
    };
    img.src = URL.createObjectURL(file);
    e.target.value = '';
  };

  $('btnBurnPaint').onclick = async () => {
    const rawName = ($('paintFilename').value.trim() || 'ART.BMP').replace(/\.[^.]+$/, '') + '.BMP';
    const bytes = importedBmpBytes || encodeIndexedBmpBytes(PAINT_DIM, PAINT_DIM, paintGrid);
    try {
      const res = await safeWriteFile({
        name: rawName,
        dataBase64: bytesToB64(bytes),
      });
      if (!res) return; // cancelled in conflict modal
      $('paintModal').classList.add('hidden');
      showToast(`Burned A:\\${res.data.name} (${res.data.size.toLocaleString()} B)!`);
    } catch (err) {
      showToast(err.message, true);
    }
  };

  redrawPaint();
}

// --- Eject Receipt Modal ---
function openReceiptModal(receipt, passTicket) {
  state.lastReceipt = receipt;
  renderReceiptCard($('receiptCanvas'), receipt);

  const tb = $('ticketShareBox');
  if (passTicket) {
    const url = `${location.origin}/?ticket=${passTicket.code}`;
    $('ticketUrlInput').value = url;
    tb.classList.remove('hidden');
  } else {
    tb.classList.add('hidden');
  }
  $('receiptModal').classList.remove('hidden');
}

// --- Era Museum Modal ---
async function openMuseumModal() {
  $('museumModal').classList.remove('hidden');
  $('museumInspector').classList.add('hidden');
  const listEl = $('museumList');
  listEl.innerHTML = 'Loading archived eras...';

  try {
    const res = await fetch('/api/museum');
    const { museum } = await res.json();
    if (!museum || museum.length === 0) {
      listEl.innerHTML = `<div class="w95-inset" style="padding:16px;font-family:var(--font-mono);font-size:12px">${t('museumEmpty')}</div>`;
      return;
    }
    listEl.innerHTML = '';
    for (const era of museum) {
      const card = document.createElement('div');
      card.className = 'w95-inset';
      card.style.cssText = 'padding:10px;margin-bottom:8px;font-family:var(--font-mono);font-size:12px;';
      const oldest = era.oldestFile ? `${era.oldestFile.name} (${era.oldestFile.survivedHands} hands)` : '—';
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
          <b>ERA #${era.era} — ${era.totalHands} Hands · ${era.finalFileCount} Files (${era.finalUsedBytes.toLocaleString()} B)</b>
          <span style="color:#b91c1c">${era.formatMode} by ${escapeHtml(era.endedByCallsign)}</span>
        </div>
        <div style="margin:6px 0;font-style:italic">"${escapeHtml(era.epitaph)}"</div>
        <div style="font-size:11px;opacity:.8;margin-bottom:8px">Oldest survivor: ${escapeHtml(oldest)}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <a class="w95-btn primary" href="/api/museum/${era.era}/download" style="text-decoration:none">${t('downloadImg')}</a>
          <button class="w95-btn btn-inspect">${t('inspectEra')}</button>
        </div>
      `;
      card.querySelector('.btn-inspect').onclick = () => inspectArchivedEra(era.era);
      listEl.appendChild(card);
    }
  } catch (err) {
    listEl.textContent = err.message;
  }
}

async function inspectArchivedEra(eraNum) {
  const box = $('museumInspector');
  box.classList.remove('hidden');
  box.textContent = `Mounting era_${String(eraNum).padStart(4, '0')}.img...`;
  try {
    const res = await fetch(`/api/museum/${eraNum}/inspect`);
    const info = await res.json();
    box.innerHTML = `
      <div style="font-weight:bold;margin-bottom:6px">ERA #${eraNum} ARCHIVED DIRECTORY (${info.files.length} files · ${info.deletedGhosts.length} 0xE5 ghosts)</div>
      <div id="museumFileBtns" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px"></div>
      <pre id="museumFilePreview" style="background:#090e0c;color:#86efac;padding:8px;max-height:200px;overflow:auto;margin:0">Click a file above to read its archived bytes...</pre>
    `;
    const btnWrap = box.querySelector('#museumFileBtns');
    for (const f of info.files) {
      const b = document.createElement('button');
      b.className = 'w95-btn';
      b.textContent = `${f.name} (${f.size}B)`;
      b.onclick = async () => {
        const fr = await fetch(`/api/museum/${eraNum}/file/${encodeURIComponent(f.name)}`);
        const fd = await fr.json();
        const prev = box.querySelector('#museumFilePreview');
        if (f.name.endsWith('.BMP')) {
          prev.innerHTML = `<img src="data:image/bmp;base64,${fd.dataBase64}" style="image-rendering:pixelated;width:160px;border:1px solid #555" />`;
        } else {
          prev.textContent = b64ToUtf8(fd.dataBase64).slice(0, 4000);
        }
      };
      btnWrap.appendChild(b);
    }
  } catch (err) {
    box.textContent = err.message;
  }
}

// --- Bind All UI Events ---
function bindEvents() {
  $('inpCallsign').value = state.callsign;
  $('inpRegion').value = state.region;

  $('btnSaveId').onclick = () => {
    state.callsign = $('inpCallsign').value.trim();
    state.region = $('inpRegion').value.trim();
    localStorage.setItem('drivea_callsign', state.callsign);
    localStorage.setItem('drivea_region', state.region);
    wsSend({ type: 'hello', callsign: state.callsign, region: state.region });
    showToast(`Callsign set: ${state.callsign || 'AUTO'}`);
  };

  $('btnInsertOrQueue').onclick = () => {
    audio.unlock();
    state.callsign = $('inpCallsign').value.trim() || state.callsign;
    state.region = $('inpRegion').value.trim() || state.region;
    wsSend({
      type: 'queue:join',
      callsign: state.callsign,
      region: state.region,
      ticket: state.pendingTicket,
    });
  };

  $('redeemTicketBtn').onclick = () => {
    audio.unlock();
    wsSend({
      type: 'queue:join',
      callsign: $('inpCallsign').value.trim() || state.callsign,
      region: $('inpRegion').value.trim() || state.region,
      ticket: state.pendingTicket,
    });
  };

  $('btnLeaveQueue').onclick = () => {
    wsSend({ type: 'queue:leave' });
    state.queuePos = 0;
    renderPublicUI();
  };

  $('btnEject').onclick = () => wsSend({ type: 'holder:eject', createPassTicket: false });
  $('btnPassFriend').onclick = () => wsSend({ type: 'holder:eject', createPassTicket: true });

  $('btnRadarPlatter').onclick = () => {
    mainRadar.setMode('platter');
    $('btnRadarPlatter').classList.add('active-tab');
    $('btnRadarGrid').classList.remove('active-tab');
  };
  $('btnRadarGrid').onclick = () => {
    mainRadar.setMode('grid');
    $('btnRadarGrid').classList.add('active-tab');
    $('btnRadarPlatter').classList.remove('active-tab');
  };

  for (const [formId, inputId] of [
    ['ircForm', 'ircInput'],
    ['holderIrcForm', 'holderIrcInput'],
  ]) {
    $(formId).onsubmit = (e) => {
      e.preventDefault();
      const val = $(inputId).value.trim();
      if (!val) return;
      wsSend({ type: 'chat:send', text: val });
      $(inputId).value = '';
    };
  }

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.onclick = () => switchTab(btn.getAttribute('data-tab'));
  });

  // New Text File
  $('btnNewTxt').onclick = () => {
    const freshName = suggestUnique83Name('NOTE.TXT');
    state.currentFile = { name: freshName, ext: 'TXT', isNew: true, rotCount: 0, ageHands: 0 };
    switchTab('viewer');
    $('viewerEmpty').classList.add('hidden');
    $('bmpStage').classList.add('hidden');
    $('sandboxWrap').classList.add('hidden');
    $('notepadArea').classList.remove('hidden');
    $('btnSaveText').classList.remove('hidden');
    $('btnRepairText').classList.add('hidden');
    $('viewerFilename').value = freshName;
    $('viewerMeta').textContent = 'NEW FILE';
    $('notepadArea').value = '';
    $('notepadArea').focus();
  };

  $('btnSaveText').onclick = async () => {
    const name = $('viewerFilename').value.trim() || 'NOTE.TXT';
    const editingExistingName = state.currentFile && !state.currentFile.isNew ? state.currentFile.name : null;
    try {
      const res = await safeWriteFile({
        name,
        dataBase64: utf8ToB64($('notepadArea').value),
        editingExistingName,
      });
      if (!res) return;
      state.currentFile = {
        ...(state.currentFile || {}),
        name: res.data.name,
        isNew: false,
      };
      showToast(`Saved A:\\${res.data.name} (${res.data.size.toLocaleString()} B)`);
      $('viewerFilename').value = res.data.name;
    } catch (err) {
      showToast(err.message, true);
    }
  };

  $('btnRepairText').onclick = async () => {
    if (!state.currentFile) return;
    const isText = !$('notepadArea').classList.contains('hidden');
    const b64 = isText ? utf8ToB64($('notepadArea').value) : state.currentFile.dataBase64;
    try {
      const res = await safeWriteFile({
        name: state.currentFile.name,
        dataBase64: b64,
        isRepair: true,
        editingExistingName: state.currentFile.name,
      });
      if (!res) return;
      showToast(`Transcribed & repaired A:\\${res.data.name} — Bit-Rot reset to 0!`);
      $('btnRepairText').classList.add('hidden');
    } catch (err) {
      showToast(err.message, true);
    }
  };

  // Upload arbitrary small file (photos converted cleanly to crisp 24-bit uncompressed BMP up to 240px!)
  $('btnUploadFile').onclick = () => $('hiddenFileInput').click();
  $('hiddenFileInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.type.startsWith('image/') && !file.name.toLowerCase().endsWith('.bmp')) {
      const img = new Image();
      img.onload = async () => {
        const converted = imageElementToTrueColorBmp(img, 240);
        const base = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase() || 'IMG';
        try {
          const res = await safeWriteFile({
            name: `${base}.BMP`,
            dataBase64: bytesToB64(converted.bytes),
          });
          if (!res) return;
          showToast(
            `Burned A:\\${res.data.name} (${converted.width}×${converted.height} 24-bit BMP, ${res.data.size.toLocaleString()} B)!`
          );
        } catch (err) {
          showToast(err.message, true);
        }
      };
      img.src = URL.createObjectURL(file);
      return;
    }

    const buf = new Uint8Array(await file.arrayBuffer());
    if (buf.length > 1400000) return showToast('File exceeds 1.44MB floppy capacity!', true);
    try {
      const res = await safeWriteFile({
        name: file.name,
        dataBase64: bytesToB64(buf),
      });
      if (!res) return;
      showToast(`Burned A:\\${res.data.name} (${res.data.size.toLocaleString()} B)`);
    } catch (err) {
      showToast(err.message, true);
    }
  };

  // Pixel Paint modal (auto-pick fresh non-conflicting ART_N.BMP name!)
  $('btnOpenPaint').onclick = () => {
    if (!importedPhotoEl) {
      $('paintFilename').value = suggestUnique83Name('ART.BMP');
    }
    $('paintModal').classList.remove('hidden');
  };
  $('closePaintBtn').onclick = () => $('paintModal').classList.add('hidden');

  // HEXVIEW controls
  $('btnHexRead').onclick = () => readHexSector($('hexLbaInput').value);
  $('btnHexPrev').onclick = () => readHexSector(Number($('hexLbaInput').value) - 1);
  $('btnHexNext').onclick = () => readHexSector(Number($('hexLbaInput').value) + 1);
  $('btnJumpBoot').onclick = () => readHexSector(0);
  $('btnJumpFat').onclick = () => readHexSector(1);
  $('btnJumpRoot').onclick = () => readHexSector(19);
  $('btnJumpGhost').onclick = () => {
    const map = state.publicState?.sectorMap || '';
    const cur = Number($('hexLbaInput').value) || 0;
    let idx = map.indexOf('G', cur + 1);
    if (idx < 0) idx = map.indexOf('G', 0);
    if (idx < 0) return showToast('No unallocated ghost sectors right now.');
    readHexSector(idx);
  };

  // DOS Prompt & FORMAT A:
  $('dosForm').onsubmit = (e) => {
    e.preventDefault();
    const v = $('dosInput').value;
    $('dosInput').value = '';
    runDosCommand(v);
  };

  const triggerFormat = async (mode) => {
    try {
      const res = await wsRequest({
        type: 'holder:format',
        mode,
        confirm: $('fmtConfirm').value.trim(),
        label: $('fmtLabel').value.trim() || 'DRIVE-A',
        epitaph: $('fmtEpitaph').value.trim(),
      });
      $('fmtConfirm').value = '';
      showToast(res.data.streaming ? 'FORMAT A: /U STARTED — 80 CYLINDER WIPE!' : 'Quick format complete!');
    } catch (err) {
      showToast(err.message, true);
    }
  };
  $('btnFormatQuick').onclick = () => triggerFormat('quick');
  $('btnFormatFull').onclick = () => triggerFormat('unconditional');

  // Receipt modal buttons
  const closeReceipt = () => $('receiptModal').classList.add('hidden');
  $('closeReceiptBtn').onclick = closeReceipt;
  $('btnCloseReceipt2').onclick = closeReceipt;
  $('btnDownloadReceipt').onclick = () => {
    const a = document.createElement('a');
    a.download = `drive-a-hand-${state.lastReceipt?.handNumber || 0}.png`;
    a.href = $('receiptCanvas').toDataURL('image/png');
    a.click();
  };
  $('btnCopyReceiptText').onclick = async () => {
    const r = state.lastReceipt;
    if (!r) return;
    const summary = r.formatted
      ? `A:\\ ERA #${r.era} TERMINATOR (Hand #${r.handNumber} · ${r.callsign}) — wiped ${r.formatted.wipedFiles} files via ${r.formatted.mode}: "${r.formatted.epitaph}"`
      : `A:\\ Hand #${r.handNumber} (${r.callsign} · ${r.region}) — +${r.bytesWritten}B / -${r.bytesDeleted}B · MIMI ${r.petFed ? 'FED' : 'UNTOUCHED'} · ${location.origin}`;
    await navigator.clipboard?.writeText(summary).catch(() => {});
    showToast('Receipt summary copied!');
  };
  $('btnCopyTicketUrl').onclick = async () => {
    await navigator.clipboard?.writeText($('ticketUrlInput').value).catch(() => {});
    showToast('10-min Pass-to-Friend link copied!');
  };

  // Museum modal
  $('btnMuseum').onclick = openMuseumModal;
  $('closeMuseumBtn').onclick = () => $('museumModal').classList.add('hidden');

  // Taskbar toggles
  $('btnToggleAudio').onclick = () => {
    audio.setEnabled(!audio.enabled);
    $('btnToggleAudio').textContent = audio.enabled ? t('soundOn') : t('soundOff');
    if (audio.enabled) audio.playBeep(660, 0.05);
  };
  $('btnToggleCrt').onclick = () => {
    state.crt = !state.crt;
    localStorage.setItem('drivea_crt', state.crt ? '1' : '0');
    document.body.classList.toggle('crt-theme', state.crt);
    $('btnToggleCrt').textContent = state.crt ? t('crtOn') : t('crtOff');
  };
  $('btnToggleLang').onclick = () => {
    state.lang = state.lang === 'en' ? 'zh' : 'en';
    localStorage.setItem('drivea_lang', state.lang);
    applyI18n();
  };
  $('btnStartInfo').onclick = () =>
    showToast('A:\\ — Real 1,474,560-byte FAT12 image · Zero dependencies · Single-holder floppy');
}

// --- Live 1-Second Clock & Heartbeat Loop ---
setInterval(() => {
  $('trayClock').textContent = new Date().toTimeString().slice(0, 8);

  if (state.isHolder && state.lease) {
    const rem = Math.max(0, Math.ceil((state.lease.expiresAt - Date.now()) / 1000));
    const m = String(Math.floor(rem / 60)).padStart(2, '0');
    const s = String(rem % 60).padStart(2, '0');
    $('leaseClock').textContent = `${m}:${s}`;
    $('leaseClock').classList.toggle('warn', rem <= 30);
    if (rem === 30) audio.playBeep(880, 0.12);
    updateFormatGuardStatus();
  } else if (state.publicState?.holder) {
    renderPublicUI();
  }
}, 1000);

// Keep holder lease alive while tab is active
setInterval(() => {
  if (state.isHolder) wsSend({ type: 'holder:heartbeat' });
}, 15000);

// Boot
document.body.classList.toggle('crt-theme', state.crt);
initPixelPainter();
bindEvents();
applyI18n();
connectWs();
