<div align="center">

# `A:\` — Drive-A

**全互联网只有这一张 1.44MB 的软盘**

*真·位精确 FAT12 文件系统（`1,474,560` 字节） · 全球单人独占租约 · 真实 `0xE5` 幽灵扇区与 `UNDELETE` 打捞 · 磁道退磁（Bit-Rot） · 断网沙盒 `.HTM` 民间小生态 · `FORMAT A: /U` · 零 npm 依赖*

[English](README.md) | **简体中文**

</div>

---

这里没有云盘、没有信息流、也没有无限滚动。整个网站后台只有**唯一一张真实的 1,474,560 字节（1.44MB）FAT12 软盘镜像**。

**同一时刻，全世界只有一个人能把它“插进电脑”独占读写 5 分钟。** 其他所有人在 `#drive-a-lobby` 古早 IRC 候车室里**完全看不到盘内文件**——只能盯着实时跳动的 **80 磁道 × 18 扇区物理磁头雷达**、听着 WebAudio 合成的 3.5 寸软驱步进电机声，盲猜那个匿名陌生人正在往里写什么、删了谁的记忆，或者是不是正把鼠标移向 `FORMAT A:`。

<p align="center">
  <img src="docs/preview_lobby.png" alt="Drive-A 候车室与 80 磁道实时物理雷达" width="900" />
</p>

---

## 核心玩法与硬核设计

1. **1.44MB 物理死容量（数字达尔文主义）**
   * 可用数据区严格卡死在 `1,457,664` 字节（`2,847` 个 512 字节簇）。盘一满，想放进你的文章、像素画或小游戏，**必须亲手删掉前面某个陌生人留下的文件**。
   * 内置 `PAINT.EXE`：支持 16 色像素手绘，也支持上传任意照片自动通过 Floyd-Steinberg 抖动转码为极小的无压缩 8-bit 复古 `.BMP`。

2. **真实 FAT12 `0xE5` 幽灵扇区考古 & `UNDELETE`**
   * 还原真实 MS-DOS 文件系统行为：删除文件**绝不会把扇区清零**，只会把根目录项首字节改为 `0xE5` 并释放 FAT 簇链。
   * 打开 **`HEXVIEW`** 可直接透视全部 2,880 个物理 512 字节扇区（引导扇区、FAT1/2、根目录、数据区与紫色的未分配幽灵磁粉）；打开 **`UNDELETE`** 补上丢失的首字母，就能在新文件覆盖前把前人删掉的文件从坟墓里打捞复活。
   * *第 1 纪元出厂前已故意预埋了一个被删掉的 `?EY.TXT` 幽灵文件，用于解开 `LOCKED.TXT` 里的密文。*

   <p align="center">
     <img src="docs/preview_hexview.png" alt="HEXVIEW 真实引导扇区与 MS-DOS UNDELETE 0xE5 幽灵打捞" width="900" />
   </p>

3. **真实磁道退磁（Bit-Rot）× 人工转抄续命**
   * 文件每流转若干手无人维护，所在物理扇区就会随机翻转真实比特——文本出现乱码、无压缩 `.BMP` 出现复古花屏坏点。
   * 唯一阻止它腐烂的办法，是后任陌生人觉得它珍贵，愿意花自己的 5 分钟打开它并点击 **「转抄修复」**。

4. **断网沙盒 `.HTM` 民间小应用生态（`PET.HTM` & `CANVAS.HTM`）**
   * 盘内允许存放几 KB 的单文件复古 `.HTM` 小程序，强制运行在 `sandbox="allow-scripts"` 且 `CSP: default-src 'none'` 的**严格断网沙盒**内，仅通过安全的 `postMessage` 桥读写盘内微型 `.DAT` 存档文件。
   * 第 1 纪元预置了 **电子鸡 `PET.HTM`（MIMI）**（存档在 `A:\PET.DAT`，**超过 6 小时没人喂就会饿死**）与 **32×32 陌生人像素接龙板 `CANVAS.HTM`**。

   <p align="center">
     <img src="docs/preview_pet_sandbox.png" alt="运行在断网沙盒中的 A:\PET.HTM 电子鸡 MIMI" width="900" />
   </p>

5. **`FORMAT A:` 核按钮、纪元考古博物馆与弹盘凭证卡**
   * 物理写保护滑块解锁后，任何持盘者都可以通过 **`FORMAT A: /Y`**（快速格式化，残留磁粉可供考古）或 **`FORMAT A: /U`**（全网警报拉响，用 MS-DOS 经典的 `0xF6` 从 0 磁道一路红线扫平到 79 磁道！）亲手终结当前纪元。
   * 灭绝纪元的完整 1.44MB `.img` 会永久封存入 **纪元博物馆**，支持在线浏览或下载直接挂载进 **DOSBox / macOS / Linux**（已实测通过原生 `fsck_msdos -n` 零报错校验）。
   * 每次弹盘自动生成可保存分享的 **3.5 寸软盘机主凭证 PNG 卡**，并支持生成 10 分钟有效的 **定向传盘券**（`/?ticket=...`）丢进群聊接力。

   <p align="center">
     <img src="docs/preview_receipt.png" alt="Drive-A 弹盘机主凭证卡与定向传盘券" width="900" />
   </p>

---

## 一键启动（零 `npm` 依赖、零数据库）

仅需 **Node.js >= 20**，克隆后一条命令直接开跑：

```bash
git clone https://github.com/mcalso/drive-a.git
cd drive-a
node src/index.mjs
```

浏览器打开 **`http://127.0.0.1:3500`** 即可体验（支持右下角中/英切换、Win95 / CRT 主题切换、软驱音效开关）。

### 本地体验完整功能（关闭 6 小时写保护锁）

```bash
WRITE_PROTECT_SECONDS=0 MIN_FORMAT_HOLD_SECONDS=0 FORMAT_STEP_MS=80 node src/index.mjs
```

### 运行测试与 `fsck_msdos` 真机校验

```bash
npm test
fsck_msdos -n data/era_current.img
```

---

## 部署到 Linux VPS（如 `sg_vpn`）

整个服务纯 Node.js 标准库实现，内存占用仅约 **25–35 MB**：

* **方式 A（Docker Compose）**：`docker compose up -d --build`
* **方式 B（原生 `systemd` + Caddy/Nginx 反代）**：配置模板已放在 [`deploy/drive-a.service`](deploy/drive-a.service)、[`deploy/Caddyfile`](deploy/Caddyfile) 与 [`deploy/nginx.conf`](deploy/nginx.conf)。

---

## License

[MIT](LICENSE)
