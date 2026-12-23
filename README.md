# open-dso510 · FNIRSI DSO-510 OpenOSC UI, Web Serial Studio & Dual-Boot Toolkit

> **Transparency first:** This project builds directly on the generous work of the open-source oscilloscope community — it is **not** written from scratch alone. Every upstream firmware, visual inspiration, and exact modification is fully credited below and documented line-by-line in **[CREDITS.md](CREDITS.md)**. Not affiliated with FNIRSI.

A customization toolkit and zero-dependency browser interface for the **FNIRSI DSO-510** handheld oscilloscope & signal generator (Artery AT32F403A, 1 MiB flash, 320×240 ST7789 LCD).

**Live Web Serial Studio (GitHub Pages):** https://jay-learn.github.io/open-dso510/ *(works in Demo Mode immediately; connect via Web Serial in Chrome/Edge desktop)*

---

## Credits & Where Every Idea Came From

| Feature / Layer | Credit & Upstream Link | License | What We Used / Inspired |
|---|---|---|---|
| **Core Scope & Generator Firmware** | **Jacob Rossel** — [jRossel0310/FNIRSIDSO510-Firmware](https://github.com/jRossel0310/FNIRSIDSO510-Firmware) | **MIT** ([included](FNIRSIDSO510-Firmware/LICENSE)) | Base firmware (drivers, `24/48 MS/s` interleaved DMA, FatFs CSV storage, USB streaming, unit tests, simulator). Extended here with OpenOSC UI, USB remote control, and isolated factory-cal repair. |
| **Dual-Boot Companion (`AprecID` / RS232)** | **`zeromem0`** — [zeromem0/apre-510](https://github.com/zeromem0/apre-510) · [Web App](https://zeromem0.github.io/apre/) | *No root license* | **Not redistributed in this repo.** Our `bundle_dualboot.py` packs your own downloaded `APRE-510_v0.49.bin` beside the scope firmware via `RUN + Power`. |
| **On-Device 320×240 UI Style** | **`bve`** — [bve/OpenOSC](https://github.com/bve/OpenOSC) | Inspiration only | Adapted the dark slate palette, dotted graticule, rounded status pills, measurement cards, and bottom softkey strip into fresh C code (`openosc_ui/`). |
| **Browser Web Studio Layout & UX** | **`labeth`** — [labeth/open-dso](https://github.com/labeth/open-dso) · [open-sds1000dl Demo](https://labeth.github.io/open-sds1000dl/) | MIT (inspiration only) | Adapted the desktop workstation shell, `Flint Night` / `Leaf Night` / `High Contrast` tokens, record overview navigator, collapsible inspector, bottom acquisition strip, and offline demo UX into fresh HTML/CSS/JS (`web/`). |

See **[CREDITS.md](CREDITS.md)** for the full file-by-file list of modifications and third-party notices (FatFs, `clR8x8`, `DejaVuSansMono`).

---

## Screenshots (Real Compiled Simulator Output)

| Sine (`500 µs/div`) | `48 MS/s` Interleaved (`2 µs/div`) | USB Stream Logger (`12×16` Cards) |
|---|---|---|
| ![Sine](FNIRSIDSO510-Firmware/docs/screens/scope_sine.png) | ![48 MS/s](FNIRSIDSO510-Firmware/docs/screens/fast_48msps.png) | ![Logger](FNIRSIDSO510-Firmware/docs/screens/logger.png) |

| Settings Modal | Generator Modal | Quick Gen Mode |
|---|---|---|
| ![Settings](FNIRSIDSO510-Firmware/docs/screens/menu.png) | ![Generator](FNIRSIDSO510-Firmware/docs/screens/generator.png) | ![Quick Gen](FNIRSIDSO510-Firmware/docs/screens/quick_gen.png) |

---

## What's New on Top of Upstream

1. **OpenOSC-Inspired 320×240 Single-Channel UI (`openosc_ui/` & `fw/app/ui.c`)**
   - Zero-malloc, zero-framebuffer streaming straight to the ST7789 over XMC 8080.
   - `10×8` dotted graticule (`300×176` plot, preserving `units.c`'s exact 10-div math), optional phosphor/min-max envelope shading (`UI_PHOSPHOR_ENVELOPE`), lowercase SI font (`5×7` for `us`/`ms`/`mV`/`kS/s`/`MS/s`) + `12×16` scaled typography for the logger.
   - 3-state **`USB` pill** (hidden / outlined cyan when connected / solid cyan when streaming `FRAMES`), battery % + bar icon, `1▸` ground arrow, trigger level/pos carets, and stopped-pan `Δt` badge.
   - Contextual bottom softkey row showing exactly what the physical **Wheel (`◄►`)** and **`▲ / ▼`** buttons control.
2. **Bidirectional USB Remote-Control Protocol (`SP_STATE = 8`)**
   - 100% backwards-compatible with `tools/dsoproto.py` and `tools/scope_live.py` (`2205` C unit checks + `21` Python checks passing).
   - Adds `STATE?`, `RUN`, `TDIV`, `VDIV`, `OFF`, `CPL`, `PROBE`, `TMODE`, `EDGE`, `TLVL`, `TPOS`, `GON`/`GWAVE`/`GFREQ`/`GAMP`/`GOFF`/`GDC`/`GDUTY`, `AUTOSET`, `AUTOZERO`, `SAVE`, and `KEY` (`KEY_POWER` blocked remotely for safety).
3. **Browser-Based Web Serial Studio (`web/`)**
   - Zero build step, zero npm, deploys straight to **GitHub Pages**.
   - Works offline in **Demo Mode** immediately with no hardware attached, or connects live over **Web Serial** in **Chrome / Edge** (`VID:PID 2E3C:5720`).
   - **5 workspaces:** `SCOPE` (`Alt+1`), `FFT` (`Alt+2`, Radix-2 + harmonic peaks + time trace), `MEASURE` (`Alt+3`, 12 live stats + draggable `A`/`B` cursors), `GEN` (`Alt+4`, 9 waveforms `1 Hz..50 kHz` + live preview), and `LOGGER` (`Alt+5`, up to `500 kS/s` + CSV download).
   - **3 themes:** `Flint Night` (default), `Leaf Night`, and `High Contrast`.
4. **Factory Calibration & Boot-Toast Fixes**
   - `fw/core/cal.c`: keeps valid factory calibration entries at `0x08006000` (never written) and repairs up to 2 isolated non-erased glitches (e.g., `0xA322` seen on a real unit) from same-set neighbors, while still rejecting erased `0xFFFF` pages, bad markers, or 3+ bad entries.
   - `fw/app/main.c`: only shows `"No factory cal"` when `!cal.valid && !zeroed` (stops nagging after auto-zero).
5. **GCC Dual-Boot Packer (`bundle_dualboot.py --vector-hook`)**
   - Upstream `apre-510/tools/make_update.py` expects ARMCC's `LDR r0,[pc,#n]; BX r0` `__main` literal, which GCC-compiled `FNIRSIDSO510-Firmware` does not emit.
   - `--vector-hook` safely redirects vector entry `[1]` (`0x08007004`) to `APRE-510`'s stack-free `t232_boot` stub, stores the original `Reset_Handler` in `t232_fnirsi_main`, pads with `0xFF` to `0x08086000`, and fills in `IMG1` length + CRC-32 so `APRE-510` passes its Bank 2 integrity check (`ok` in its menu).

---

## Boot Modes

| Power-On Keys | Launches | USB Interface |
|---|---|---|
| **`Power` alone** | OpenOSC Scope & Generator | Composite `2E3C:5720`: 5 MiB Capture Drive + Web Serial (`open-dso510`) |
| **`RUN` + `Power`** | `APRE-510` *(when dual-boot bundled)* | `0483:5740` Web Serial ([`zeromem0.github.io/apre`](https://zeromem0.github.io/apre/)) |
| **`OK` (wheel press) + `Power`** | Untouched FNIRSI IAP Bootloader (`DSO-510`) | Drag-and-drop any `.bin` to flash or recover |

---

## Building & Bundling Dual-Boot Firmware

### Prerequisites
- `arm-none-eabi-gcc` (ARM GNU Toolchain)
- Host `gcc` (WinLibs/MinGW-w64 on Windows, system GCC on Linux/macOS)
- GNU `make`
- Python 3 + `pillow` (for simulator PNG export)
- *(Optional)* `platformio` if you want to rebuild `APRE-510` from source at a custom flash offset

### 1. Build the Scope Firmware Alone (MIT)
```sh
make -C FNIRSIDSO510-Firmware/tests
make -C FNIRSIDSO510-Firmware/sim
make -C FNIRSIDSO510-Firmware/fw
# Output: FNIRSIDSO510-Firmware/fw/build/APP_DSO-510_app.bin
```

### 2. Optional: Bundle Dual-Boot with `zeromem0/apre-510`
Download `APRE-510_v0.49.bin` directly from **[zeromem0/apre-510](https://github.com/zeromem0/apre-510)** (it is not redistributed in this repo), then run:

```powershell
python bundle_dualboot.py `
  FNIRSIDSO510-Firmware\fw\build\APP_DSO-510_app.bin `
  path\to\APRE-510_v0.49.bin `
  --vector-hook --out APP_DSO-510_dualboot_openosc.bin
```

- **508 KiB boundary:** `APP_DSO-510_app.bin` must end before `0x08086000` (currently `61,292 B / 59.9 KiB`, leaving `458,900 B` free).
- **If it ever grows past `0x08086000`:** Round `app_end` up to the next 4 KiB page, update `board_build.flash_offset` and `board_upload.offset_address` in `apre-510/platformio.ini`, rebuild `APRE-510` with `pio run`, and re-run `bundle_dualboot.py`.

### 3. Windows One-Click Helper
Once `apre-510/` is cloned locally alongside this repo:
```powershell
.\build_dualboot.ps1 -Sim -Tests      # test + sim PNGs + build + bundle
.\build_dualboot.ps1 -Flash           # build + bundle + wait for OK+Power drive & copy .bin
```

### 4. Flashing & Recovery
1. Switch the DSO-510 off and plug in a **USB-C data cable**.
2. Hold **`OK`** (wheel press) + press **`Power`** → drive **`DSO-510`** (`Ready.TXT`) appears.
3. Copy your `.bin` onto `DSO-510`. It flashes automatically and reboots.
4. **Recovery:** If it hangs on *Firmware upgrade*, press the **Reset pinhole** on the left edge, re-enter `OK + Power`, and flash your backup `.bin` (or stock FNIRSI `V2.0.5`). Neither firmware writes to the bootloader (`0x08000000..0x08005FFF`) or factory cal page (`0x08006000`).

---

## Safe Wiring & Probe Limits (`AprecID` & Serial Probing)

> **Ground-Loop Warning:** The DSO-510 has **no galvanic isolation**. Its USB-C ground shares electrical continuity with the MCX/BNC probe ground clip. **Never** connect to mains-referenced or externally earthed equipment while plugged into a grounded PC without a USB Full-Speed isolator (ADuM3160/4160).

| Signal | Probe Switch | Software Setting | Coupling | Limit / Wiring Notes |
|---|---|---|---|---|
| **TTL UART (3.3 V / 5 V)** | `1×` | `1×` | `DC` | Safe inside `±40 V`. `DC` required so idle high level is preserved. |
| **RS232 (±12 V / up to ±25 V)** | `1×` *(pre-check unknown ports in `10×`)* | `1×` | `DC` | Safe inside `±40 V`. Clip ground to `SGND` (DB9 pin 5). |
| **CAN (`CAN_H` / `CAN_L`)** | `1×` | `1×` | `DC` | Single-ended vs. `CAN_GND` only. **NEVER clip ground to `CAN_L`.** |
| **RS485 (`A` / `B`)** | `1×` *(verify CM `< ±40 V` first)* | `1×` | `DC` | Single-ended vs. `SGND` only. **NEVER clip ground to `A` or `B`.** |
| **24 V Industrial DC / LIN** | **`10×` first** → `1×` only if verified clean `< 35 Vpk` | Match physical | `DC` | Inductive spikes can exceed `40 V` and damage the front end. Keep **`10×`** on `24 VAC` (`±33.9 Vpk` nom). |

- **DSO-510 front-end max ratings:** `1×` = **±40 V pk (80 Vpp)** · `10×` = **±400 V pk (800 Vpp)**.
- **`AprecID` has no software `10×` setting** — always pre-check unknown/industrial lines in Scope mode at `10×` first.

---

## License

MIT License — see **[LICENSE](LICENSE)**. Preserves Jacob Rossel's MIT license in [FNIRSIDSO510-Firmware/LICENSE](FNIRSIDSO510-Firmware/LICENSE). All external attributions are listed in **[CREDITS.md](CREDITS.md)**.
