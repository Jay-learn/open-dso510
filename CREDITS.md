# Credits, Attribution & Transparency

This project **does not claim ownership** of the upstream firmwares, tools, or design systems that made it possible. Below is an exact breakdown of **what came from each project**, **what was adapted or inspired**, and **what was written specifically for this repository**.

---

## Upstream Projects & Exact Feature Provenance

| Project & Author | Link | License | How It Is Used Here |
|---|---|---|---|
| **FNIRSIDSO510-Firmware**<br>by **Jacob Rossel** (`jRossel0310`) | https://github.com/jRossel0310/FNIRSIDSO510-Firmware | **MIT** ([preserved](FNIRSIDSO510-Firmware/LICENSE)) | **Core foundation (included with MIT notice).** Provides the AT32F403A drivers (`adc`, `board`, `frontend`, `gendac`, `lcd`, `spiflash`, `usbd`), FatFs SPI-flash storage, CSV export, `24/48 MS/s` interleaved DMA capture, trigger/measurement/generator math, host unit tests, PC tools (`dsoproto.py`, `scope_live.py`), and screen emulator (`sim/`). |
| **`aprecio`** *(formerly `APRE-510`)*<br>by **`zeromem0`** | https://github.com/zeromem0/aprecio<br>Web UI: https://zeromem0.github.io/apre/ ([src](https://github.com/zeromem0/apre)) | **MIT** *(v1.06+)* | **Compatible companion (NOT redistributed here).** Development moved from `apre-510` to `aprecio` (now v1.06 MIT for DSO-510 & DST-210), and `apre` now includes a scope view and live screen with working keys. Dual-boot builds are intentionally not distributed in this repo — please download directly from `zeromem0` and bundle locally with `bundle_dualboot.py --vector-hook` *(tested with `APRE-510_v0.49.bin`'s `T232BOOT` / `IMG1` stub format)*. |
| **OpenOSC**<br>by **`bve`** | https://github.com/bve/OpenOSC | Source repo referenced for visual design only | **Visual inspiration only (zero code copied).** Inspired our single-channel 320×240 ST7789 UI's dark slate palette, subtle dotted graticule, rounded `RUN`/`STOP`/`GEN`/`USB` pill badges, measurement cards, and contextual bottom softkey strip (`openosc_ui/`). |
| **open-dso / open-sds1000dl**<br>by **`labeth`** | https://github.com/labeth/open-dso<br>Demo: https://labeth.github.io/open-sds1000dl/ | **MIT** | **Layout & UX inspiration only (zero code copied).** Inspired our zero-dependency HTML/CSS/JS Web Serial Studio (`web/`): `46 px` header, `38 px` plot toolbar, `46 px` record overview navigator, `29 px` ticker, `326 px` collapsible inspector, `57 px` persistent bottom acquisition strip, `Flint Night` / `Leaf Night` / `High Contrast` themes, and out-of-the-box offline demo mode. |

### Third-Party Components Inside `FNIRSIDSO510-Firmware/`
- **FatFs R0.15a** by ChaN (`FNIRSIDSO510-Firmware/fw/third_party/fatfs/`) — original permissive license preserved.
- **8×8 font (`clR8x8`)** by Dale Schumacher (`fw/common/font8x8.h`) — original notice preserved.
- **8×16 font** generated from `DejaVuSansMono-Bold.ttf` (`fw/common/font8x16.h`).
- **Artery / FNIRSI DSO-510 hardware knowledge** documented in `FNIRSIDSO510-Firmware/NOTES.md` and `zeromem0/aprecio` (formerly `apre-510`; both independent hobbyist reverse-engineering efforts — this project is not affiliated with FNIRSI).

---

## Exact List of Changes & New Code Added in This Repo

### Modified Files Inside `FNIRSIDSO510-Firmware/`
1. **`fw/app/ui.h` & `fw/app/ui.c`** (copied from `openosc_ui/`) — replaced the original text-grid UI with the OpenOSC-inspired 320×240 single-channel UI (`UI_PHOSPHOR_ENVELOPE`, lowercase `5×7` + scaled `12×16` bitmap font, `10×8` dotted graticule, `1▸`/trigger/`Δt` markers, connected/streaming `USB` pill, battery bar icon, contextual bottom softkey dock, flicker-free menus, on-device Persistence `Off/500ms/1s/Inf`, and `Duty` lock for non-`Square` waves).
2. **`fw/core/stream_proto.h` & `fw/core/stream_proto.c`** — added backwards-compatible `SP_STATE = 8` snapshot packet and remote-control ASCII commands (`STATE?`, `RUN`, `TDIV`, `VDIV`, `OFF`, `CPL`, `PROBE`, `TMODE`, `EDGE`, `TLVL`, `TPOS`, `GON`/`GWAVE`/`GFREQ`/`GAMP`/`GOFF`/`GDC`/`GDUTY`, `PERSIST`, `AUTOSET`, `AUTOZERO`, `SAVE`, `KEY` with bit-7 long-press). Existing packets `1..7` and `INFO?`/`FRAMES`/`LOG`/`STOP` remain unchanged.
3. **`fw/app/stream.h`, `fw/app/stream.c`, & `fw/app/main.c`** — wired `hook_get_state` / `hook_ctrl` safely through the main loop (`KEY_POWER` blocked remotely), synced `Single`-shot auto-stop via `stream_state()`, added `ui_toast()` fix in `do_autozero()`, fixed `if (UNCAL()) toast("No factory cal", 3000);` (was `if (!cal.valid)`), and drove the 3-state `USB` pill (`0=off`, `1=streaming`, `2=connected`).
4. **`fw/core/cal.c` & `tests/test_cal.c`** — allowed `cal_parse()` to retain all valid factory calibration entries at `0x08006000` when 1–2 isolated non-erased entries are out of range (while still rejecting erased `0xFFFF` pages, bad markers, or 3+ bad entries). Added unit tests in `test_cal.c`.
5. **`tests/test_stream_proto.c`** — added unit tests for all new remote-control commands and `SP_STATE` packing.
6. **`fw/third_party/fatfs/ff.h` & `tests/Makefile`** — two minimal MinGW-w64 host-build fixes (`#if defined(_MSC_VER)` guard for `isnan`/`isinf`, and `-D_USE_MATH_DEFINES` for `M_PI`).

### New Original Files Created for This Repo
- **`web/`** (`index.html`, `tokens.css`, `style.css`, `i18n.js`, `proto.js`, `dsp.js`, `app.js`) — zero-dependency Web Serial Studio with live remote control (and automatic view/log-only fallback on unmodified `jRossel0310` firmware), FFT, 12-metric stats, function generator UI, USB logger, offline CSV viewer, 2-way Persistence, `Helper` (`?`) mode, 5 languages (`en`/`zh`/`ja`/`es`/`fr`), direct CSV download + `DSO` auto-reconnect, and offline demo mode.
- **`openosc_ui/`** (`ui.h`, `ui.c`) — standalone drop-in copy of the 320×240 OpenOSC-inspired UI.
- **`bundle_dualboot.py`** — dual-boot packer supporting stock ARMCC `__main` hooks and GCC `--vector-hook` builds (verified against `APRE-510`'s `T232BOOT` / `IMG1` CRC-32 format).
- **`build_dualboot.ps1`** — Windows PowerShell helper for testing, simulating, building, bundling, and flashing.
- **`.github/workflows/pages.yml`** — GitHub Pages workflow deploying `web/`.
