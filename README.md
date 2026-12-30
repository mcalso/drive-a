<div align="center">

# `A:\` — Drive-A

**The Internet's Only 1.44MB Floppy Disk**

*Real bit-exact FAT12 filesystem (`1,474,560` bytes) · Single-holder exclusive lease · Authentic `0xE5` ghost forensics & `UNDELETE` · Magnetic Bit-Rot · Offline sandboxed `.HTM` folk apps · `FORMAT A: /U` · Zero npm dependencies*

**English** | [简体中文](README_ZH.md)

</div>

---

There is no cloud, no feed, and no infinite scroll. Behind this entire website sits **one real 1,474,560-byte (1.44MB) FAT12 floppy disk image**.

**Only one human on Earth can insert it into their drive at a time** (5-minute exclusive lease). Everyone else sits in the `#drive-a-lobby` IRC waiting room, completely blind to the disk's contents—watching only the **80-cylinder × 18-sector magnetic head radar** glow and listening to the synthesized 3.5" stepper motor click as an anonymous stranger reads, writes, deletes, or arms `FORMAT A:`.

<p align="center">
  <img src="docs/preview_lobby.png" alt="Drive-A Spectator Waiting Room & 80-Track Magnetic Radar" width="900" />
</p>

---

## Core Mechanics

1. **Real 1.44MB Physical Scarcity (`1,457,664` usable bytes)**
   * Once the floppy fills up, inserting your own text, retro pixel `.BMP`, or micro `.HTM` app requires **choosing which stranger's memory to delete**.
   * Built-in `PAINT.EXE` includes a 16-color pixel editor plus client-side Floyd-Steinberg dithering to convert any photo into a tiny uncompressed 8-bit indexed `.BMP`.

2. **Real FAT12 `0xE5` Ghost Forensics & MS-DOS `UNDELETE`**
   * Just like real MS-DOS, deleting a file on `A:\` **never zeroes its data sectors**—it only stamps `0xE5` on byte 0 of the root directory entry and frees its FAT12 clusters.
   * Open **`HEXVIEW`** to inspect all 2,880 physical 512-byte sectors (Boot/BPB, FAT1/FAT2, Root Dir, Data, and purple unallocated Ghost Dust), or run **`UNDELETE`** to resurrect deleted files by guessing their missing first character before a newer file overwrites their clusters.
   * *Era #1 ships with a real pre-deleted `?EY.TXT` ghost hidden in unallocated sectors to unlock `LOCKED.TXT`.*

   <p align="center">
     <img src="docs/preview_hexview.png" alt="Drive-A HEXVIEW Boot Sector and MS-DOS UNDELETE 0xE5 Ghost Archaeology" width="900" />
   </p>

3. **Magnetic Bit-Rot & Human Transcription**
   * Files left untouched across many hands gradually suffer real bit-flips in their physical disk sectors—text glitches into mojibake and uncompressed `.BMP` pixels visibly decay.
   * The only way an artifact survives hundreds of hands is if future strangers care enough to **open and Transcribe/Repair** it.

4. **Offline Sandboxed `.HTM` Folk-App Ecosystem (`PET.HTM` & `CANVAS.HTM`)**
   * Users can drop tiny self-contained `.HTM` programs directly onto the floppy. They run inside a strict opaque-origin iframe (`sandbox="allow-scripts"`, `CSP: default-src 'none'`, **zero network access**) with a safe `postMessage` bridge to read/write tiny companion `.DAT` state files on `A:\`.
   * Era #1 starts with **`PET.HTM` (MIMI)**—a 6KB retro LCD Tamagotchi saved in `A:\PET.DAT` that **starves to death if 6 hours pass without a stranger feeding her**—and **`CANVAS.HTM`**, a 32×32 collaborative stranger pixel quilt.

   <p align="center">
     <img src="docs/preview_pet_sandbox.png" alt="MIMI Tamagotchi running inside Drive-A offline CSP sandbox" width="900" />
   </p>

5. **`FORMAT A:` Nuclear Option, Era Museum & Collectible Eject Receipts**
   * Every holder (once the physical write-protect notch and hold cooldown unlock) can end the entire Era via **`FORMAT A: /Y`** (quick—leaves magnetic ghost dust!) or **`FORMAT A: /U`** (a dramatic 80-cylinder `0xF6` red wipe streamed live to the entire waiting room!).
   * The dying 1.44MB `.img` is permanently frozen in the **Era Museum**, downloadable and **100% mountable in DOSBox, Linux, and macOS** (verified clean by `fsck_msdos`).
   * Ejecting prints a downloadable **3.5" Floppy Passage Receipt PNG** and lets you mint a 10-minute **Pass-to-Friend Relay Ticket** (`/?ticket=...`).

   <p align="center">
     <img src="docs/preview_receipt.png" alt="Drive-A Eject Passage Receipt PNG and Pass-to-Friend Relay Ticket" width="900" />
   </p>

---

## Real FAT12 Disk Specification

`src/fat12.mjs` implements the authentic IBM 3.5" 1.44MB FAT12 specification with zero dependencies:

| Region | LBA Sectors | Size | Notes |
| :--- | :--- | :--- | :--- |
| **Boot Sector / BPB** | `0` | 512 B | Real BPB (`0xF0`), x86 16-bit non-boot message stub, `0x55 0xAA` signature |
| **FAT #1** | `1 .. 9` | 4,608 B | 12-bit packed cluster table (`2,847` clusters: `2..2848`) |
| **FAT #2** | `10 .. 18` | 4,608 B | Bit-exact mirror of FAT #1 |
| **Root Directory** | `19 .. 32` | 7,168 B | 224 strict 8.3 entries (32 B each); soft-delete stamps `0xE5` |
| **Data Area** | `33 .. 2879` | 1,457,664 B | 80 cylinders × 2 heads × 18 sectors/track; `/U` fills `0xF6` |

Verify any archived `.img` on macOS/Linux or mount it in DOSBox:

```bash
# OS-level filesystem verification (passes with 0 errors!)
fsck_msdos -n data/era_current.img

# Or mount directly inside DOSBox
imgmount a data/era_current.img -t floppy
```

---

## Quick Start (Zero Dependencies)

Requires only **Node.js >= 20**—no `npm install`, no database, no build step:

```bash
git clone https://github.com/mcalso/drive-a.git
cd drive-a
node src/index.mjs
```

Open **`http://127.0.0.1:3500`** in your browser.

### Local Dev Mode (Instant `FORMAT A:` Testing)

```bash
WRITE_PROTECT_SECONDS=0 MIN_FORMAT_HOLD_SECONDS=0 FORMAT_STEP_MS=80 node src/index.mjs
```

### Run Test Suite

```bash
npm test
```

---

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `0.0.0.0` | Bind address |
| `PORT` | `3500` | HTTP + WebSocket (`/ws`) port |
| `DATA_DIR` | `./data` | Directory holding `era_current.img`, `state.json`, and `museum/` |
| `LEASE_SECONDS` | `300` | Exclusive floppy lease duration per hand (5 min) |
| `IDLE_SECONDS` | `90` | Auto-eject timeout if holder stops heartbeating |
| `WRITE_PROTECT_SECONDS` | `21600` | Write-protect lock duration at the start of each new Era (6h) |
| `MIN_FORMAT_HOLD_SECONDS` | `60` | Minimum hold time before `FORMAT A:` unlocks |
| `BIT_ROT_GRACE_HANDS` | `5` | Hands an untouched file survives before Bit-Rot begins |
| `FORMAT_STEP_MS` | `300` | Delay per cylinder during `FORMAT A: /U` (`80 × 300ms = 24s`) |

---

## Deployment (VPS / Docker / systemd)

### Option A: Docker Compose

```bash
docker compose up -d --build
```

### Option B: Lightweight `systemd` (Recommended for low-RAM VPS ~30MB RSS)

See [`deploy/drive-a.service`](deploy/drive-a.service), [`deploy/Caddyfile`](deploy/Caddyfile), and [`deploy/nginx.conf`](deploy/nginx.conf).

---

## License

[MIT](LICENSE)
