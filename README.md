<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo_dark.png" />
    <img src="docs/logo.png" alt="open-dso510 logo" width="220" />
  </picture>
</p>

<h1 align="center">Custom Screen, Web App &amp; Dual-Boot Kit for FNIRSI DSO-510</h1>

<p align="center">
  <a href="https://github.com/Jay-learn/open-dso510/releases"><img src="https://img.shields.io/github/downloads/Jay-learn/open-dso510/total?style=flat&amp;label=downloads&amp;color=2ea44f" alt="Total Downloads" /></a>
  <a href="https://github.com/Jay-learn/open-dso510/releases/latest"><img src="https://img.shields.io/github/v/release/Jay-learn/open-dso510?style=flat&amp;label=release&amp;color=00b8d9" alt="Latest Release" /></a>
  <a href="https://jay-learn.github.io/open-dso510/"><img src="https://img.shields.io/badge/web%20app-live-00b8d9?style=flat" alt="Live Web App" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat" alt="License: MIT" /></a>
</p>

> **Full credit upfront:** This project stands on the shoulders of awesome open-source work by other people. I didn't build everything from scratch — every project I used or took inspiration from is linked below and listed file-by-file in **[CREDITS.md](CREDITS.md)**. This project is not affiliated with FNIRSI.

This repo gives the **FNIRSI DSO-510** pocket oscilloscope three big upgrades:
1. A **cleaner, modern screen design** right on the DSO-510's small 2.8" display.
2. A **browser app** you can open in Chrome or Edge to view waveforms, check frequencies/FFT, save CSVs, and **control the scope straight from your PC** over USB.
3. A **simple helper script** to put this scope firmware *and* **`APRE-510`** (the serial/wire identifier) onto the same DSO-510, so you can pick which one to start when you turn it on.

**Try the web app right now (no scope needed):** https://jay-learn.github.io/open-dso510/  
**Download prebuilt scope firmware (MIT-only `.bin`):** https://github.com/Jay-learn/open-dso510/releases/latest  
**New to oscilloscopes?** Start with the illustrated **[Beginner's Guide](docs/BEGINNERS_GUIDE.md)** (safety, first 5-minute test, reading waveforms, `AC`/`DC`, measurements & troubleshooting).  
*(The web app opens with a built-in demo waveform. Plug your DSO-510 in with a USB-C data cable and click **Connect USB** to control the real device.)*

---

## Credits & Where Every Idea Came From

| Part of this project | Creator & Link | License | How we used it |
|---|---|---|---|
| **Base scope & generator firmware** | **Jacob Rossel** — [jRossel0310/FNIRSIDSO510-Firmware](https://github.com/jRossel0310/FNIRSIDSO510-Firmware) | **MIT** ([kept here](FNIRSIDSO510-Firmware/LICENSE)) | Used as the starting point for all hardware drivers, signal generator, CSV saving, USB streaming, and tests. I added the new screen UI, PC remote control, and a fix for a rare factory-calibration glitch. |
| **Serial/wire ID & companion (`aprecio`, formerly `apre-510`)** | **`zeromem0`** — [zeromem0/aprecio](https://github.com/zeromem0/aprecio) · [apre Web App](https://zeromem0.github.io/apre/) ([src](https://github.com/zeromem0/apre)) | **MIT** *(v1.06+)* | **Not included or redistributed here** — download directly from `zeromem0` so you always get their latest version & updates (now v1.06 MIT for DSO-510 & DST-210, with an updated `apre` web app featuring a scope view and live keys). Bundle locally with my script if you want dual-boot. |
| **Look of the on-device screen** | **`bve`** — [bve/OpenOSC](https://github.com/bve/OpenOSC) | Inspiration only | I borrowed visual ideas (dark background, dotted grid, rounded status pills, bottom button strip) and wrote fresh C code for the DSO-510's 320×240 screen. |
| **Look & layout of the web app** | **`labeth`** — [labeth/open-dso](https://github.com/labeth/open-dso) · [open-sds1000dl Demo](https://labeth.github.io/open-sds1000dl/) | MIT (inspiration only) | I borrowed the desktop layout ideas (tabs on top, waveform in the middle, controls on the right and bottom, theme colors, demo mode) and wrote fresh plain HTML/CSS/JS for the DSO-510. |

Want the exact file-by-file breakdown? Read **[CREDITS.md](CREDITS.md)**.

---

## Web App Screenshots

Click either screenshot to open the live browser app: **[jay-learn.github.io/open-dso510](https://jay-learn.github.io/open-dso510/)**.

| Live USB Capture (`5 kHz` Sine, `Helper` `?` Hints ON) | `Single`-Shot Capture (`Stopped` Sync, `DSO` CSV Option) |
|---|---|
| [![Live USB Scope View](docs/web_scope_live.png)](https://jay-learn.github.io/open-dso510/) | [![Single-Shot Scope View](docs/web_scope_single.png)](https://jay-learn.github.io/open-dso510/) |

---

## On-Device Screen (Rendered Directly from the Real Firmware Code)

| Sine Wave (`500 µs/div`) | Fast Capture (`48 MS/s`, `2 µs/div`) | USB Logger Screen |
|---|---|---|
| ![Sine](FNIRSIDSO510-Firmware/docs/screens/scope_sine.png) | ![48 MS/s](FNIRSIDSO510-Firmware/docs/screens/fast_48msps.png) | ![Logger](FNIRSIDSO510-Firmware/docs/screens/logger.png) |

| Settings Menu | Signal Generator Menu | Quick Generator Control |
|---|---|---|
| ![Settings](FNIRSIDSO510-Firmware/docs/screens/menu.png) | ![Generator](FNIRSIDSO510-Firmware/docs/screens/generator.png) | ![Quick Gen](FNIRSIDSO510-Firmware/docs/screens/quick_gen.png) |

---

## What I Added / Improved

- **Better on-device screen (`openosc_ui/` & `fw/app/ui.c`)**
  - Easy-to-read dark theme with a subtle dotted grid and optional soft yellow glow around the waveform (looks smoother on sharp edges).
  - Clear lowercase units (`us`, `ms`, `mV`, `kS/s`, `MS/s`) so you never mix up milliseconds and megasamples.
  - **`USB` badge** at the top: hidden when unplugged, **outlined blue** when plugged into a PC, and **solid blue** while streaming data.
  - Battery percentage + icon, full crisp trigger markers (`▼` never clipped, zero trail), and a time-shift (`Δt`) tag when you pause and pan left/right.
  - Real on-device **Persistence** (`Off` / `500 ms` / `1 s` / `Inf`) inside **`SETTINGS`** to catch moving or jittery signals.
  - Flicker-free **`SETTINGS`** and **`SIGNAL GENERATOR`** menus (only changed rows redraw), and **`Duty`** is locked/greyed out unless **`Square`** is selected.
  - Bottom bar clearly shows what the **Wheel (`◄►`)** and **`▲ / ▼`** buttons change right now — no guessing!
- **Control the scope from your browser (`web/` — [Open Live Web App ↗](https://jay-learn.github.io/open-dso510/))**
  - No install or build step needed — opens directly in **Chrome or Edge** (desktop).
  - **Also works on unmodified `jRossel0310/FNIRSIDSO510-Firmware`!** It detects when `STATE?` isn't available and switches automatically to **view & log-only mode** (live `SCOPE`, `FFT`, `MEASURE`, `LOGGER`, offline `VIEWER`, CSV/PNG download, themes, `Helper`, and 5 languages — tracking scale/coupling/probe/trigger from every frame). Flashing my `.bin` is only needed for 2-way remote control from the PC.
  - Change time scale, voltage scale, `AC/DC`, `1×/10×`, trigger, `Run/Stop`, `Single`, `Autoset`, `Auto-Zero`, `Save CSV`, and the built-in signal generator live over USB (including **`Offset / DC`** and **`Duty (Sq)`** right on the `SCOPE` tab, with `Duty` locked unless `Square` is selected).
  - Live **`Offset` voltage readout + `↺` reset button** inside `VERTICAL (CH1)`.
  - **2-way synced Persistence** (`Off` / `500 ms` / `1 s` / `Inf` + **`Clr`** button) matched between the DSO-510 and the browser.
  - Proper **`Single`-shot sync**: stops cleanly to red **`Stopped` / `Run`** in both the firmware and browser; repeat **`Single`** grabs one fresh shot, and clicking **`Run`** (or pressing `Space`) resumes `Auto` or `Normal`.
  - **Direct `Save CSV` download + `DSO` checkbox**: saves `.csv` straight to your PC Downloads folder with zero USB disconnect. Tick **`DSO`** to *also* save `CAPxxxx.CSV` to the scope's internal drive (the browser **auto-reconnects** in ~2–3 seconds!).
  - **`Remote Hardware Keys`** (collapsed by default): mirrors physical scope buttons — **double-click `MODE`** opens/closes Settings, and **double-click `RUN`** saves a CSV to DSO flash.
  - **Interactive `Helper` (`?`) button** in the top bar for plain-English popovers on tabs, panels, trigger controls, and all 12 measurements.
  - **5 languages**: `English`, `中文` (Mandarin Chinese), `日本語` (Japanese), `Español` (Spanish), and `Français` (French).
  - Includes **6 tabs**: `SCOPE`, `FFT` (frequency spectrum), `MEASURE` (12 live readings + averages + draggable cursors), `GEN` (9 waveforms with preview), `LOGGER` (continuous recording up to `500 kS/s`), and `VIEWER` (open and inspect saved `.csv` captures or Logger recordings offline with zoom, pan, cursors, and gap markers).
  - Comes with **3 color themes**: `Flint Night`, `Leaf Night`, and `High Contrast`, a **2-second USB ground-isolation safety banner** (hover to keep reading), and a quick **`aprecio ↗`** link to `zeromem0`'s updated **`apre`** web app.
  - Still works with the original Python viewer (`scope_live.py` / `dsoproto.py`).
  - *For safety, the PC cannot turn the scope's power off.*
- **Small reliability fixes**
  - If your scope shipped with 1 or 2 glitched numbers in its factory calibration memory (mine had one bad number, `0xA322`), the firmware now **keeps all the good factory numbers** and fills in a sensible value for just the broken spot in RAM — without ever changing the factory memory on the chip (`0x08006000`). Healthy units (all 30 pairs valid) skip this completely with zero effect on accuracy; 3+ bad or blank (`0xFFFF`) entries fall back safely like upstream.
  - Stops showing the `"No factory cal"` popup at startup once you've run **Auto-Zero** and saved it. **How to do it once:** unplug USB, set the probe switch to **`1×`**, clip/touch the probe tip to its black ground clip, **long-press `AUTO`** until it says **`ZERO done`**, then **long-press `Power`** to save all 30 calibrated ranges to **`DSO510.CFG`** (you only need to repeat this if `DSO510.CFG` is ever deleted).
- **Easy dual-boot packer (`bundle_dualboot.py`)**
  - `APRE-510`'s own script only works with the official FNIRSI firmware. Adding `--vector-hook` makes it work cleanly with this open-source scope firmware too, while keeping the safety check (`ok`) working inside `APRE-510`.

---

## How the Buttons Work at Power-On

| Hold While Turning On | What Starts |
|---|---|
| **`Power` alone** | The Scope & Signal Generator (works with the **open-dso510** web app) |
| **`RUN` + `Power`** | **`aprecio`** *(formerly `APRE-510`)* wire/serial tester *(if you bundled it)* — works with [zeromem0.github.io/apre](https://zeromem0.github.io/apre/) |
| **`OK` (press the wheel in) + `Power`** | Built-in **USB update mode** (`DSO-510` drive) — copy any `.bin` file here to install or restore stock firmware |

---

## How to Install & Build

### Option A: Use the Web App Only
Open **https://jay-learn.github.io/open-dso510/** in Chrome or Edge.
- Without a scope plugged in, it runs in **Demo Mode**.
- With a scope running this firmware, click **`Connect USB`** and pick the scope's serial port.

### Option B: Download Prebuilt Firmware or Build It Yourself
For the scope-only MIT binary, download `APP_DSO-510_app.bin` directly from **[Releases](https://github.com/Jay-learn/open-dso510/releases/latest)**.

To build it yourself, you'll need `arm-none-eabi-gcc`, a regular C compiler (`gcc`), GNU `make`, and Python 3 (plus `pillow` if you want to render simulator pictures).

```sh
make -C FNIRSIDSO510-Firmware/tests   # run unit tests
make -C FNIRSIDSO510-Firmware/sim     # generate screen preview images
make -C FNIRSIDSO510-Firmware/fw      # builds fw/build/APP_DSO-510_app.bin
```

### Option C: Combine Scope + `aprecio` / `APRE-510` (Dual-Boot Locally)
*(I do not redistribute dual-boot `.bin` files — please download `zeromem0`'s firmware straight from their repo so you always get their latest release and updates.)*
1. Download the DSO-510 binary directly from **[zeromem0/aprecio](https://github.com/zeromem0/aprecio)** *(formerly `apre-510`; `bundle_dualboot.py` was tested with `APRE-510_v0.49.bin` using the `T232BOOT` / `IMG1` stub format)*.
2. Run:
   ```powershell
   python bundle_dualboot.py `
     FNIRSIDSO510-Firmware\fw\build\APP_DSO-510_app.bin `
     path\to\APRE-510_v0.49.bin `
     --vector-hook --out APP_DSO-510_dualboot_openosc.bin
   ```
   *(The scope app must stay under 508 KB to fit before `0x08086000` — right now it's only ~62 KB, with ~446 KB to spare.)*
3. On Windows, if you have `apre-510/` cloned in the same folder, you can use the one-click script:
   ```powershell
   .\build_dualboot.ps1 -Sim -Tests   # test, render previews, build, and bundle
   .\build_dualboot.ps1 -Flash        # build, wait for OK+Power drive, and copy .bin
   ```

### Installing on the DSO-510 (and How to Recover)
1. Turn the scope **completely off** and plug it into your PC with a **USB-C data cable** (not a charge-only cable).
2. **Hold `OK`** (push the top wheel straight down) and press **`Power`**. A drive named **`DSO-510`** pops up with `Ready.TXT` inside.
3. Drag and drop your `.bin` file onto that drive. Wait a few seconds — it installs automatically and restarts.
4. **If it ever freezes during an update:** Push a paperclip into the **Reset hole** on the left side, hold **`OK` + `Power`** again, and copy your backup `.bin` (or stock FNIRSI `V2.0.5`) to go right back. Neither firmware touches the update bootloader or your factory calibration memory.

> **Tip for clearing `"No factory cal"`:** Unplug USB, switch your probe to `1×`, touch the probe tip to its ground clip, **long-press `AUTO`** until it says `ZERO done`, then **long-press `Power`** to save it.

> **Note about folders on the DSO-510 USB drive:** This custom firmware only writes **`CSV\CAPxxxx.CSV`** (waveform captures) and **`DSO510.CFG`** (settings + Auto-Zero calibration). If you see empty **`Screenshot file\`** and **`LOGO\`** folders, those are harmless leftovers from the original factory FNIRSI firmware (which saved `.bmp` screenshots instead of `.csv` data). To save a picture on PC, use **Export → Download PNG Plot** in the web app.

---

## Important Safety & Probe Rules

> **Warning — No isolation on USB!** The metal ground clip on the probe is connected straight to the USB-C port's ground. **Never** clip the probe onto wall-powered mains circuits or grounded gear while the scope is plugged into a PC — you can short out the scope or damage your computer. Unplug USB and run on battery, or use a USB isolator.

| What You're Probing | Physical Probe Switch | Software Setting | Coupling | Simple Safety Tip |
|---|---|---|---|---|
| **TTL Serial (`3.3 V` / `5 V`)** | `1×` | `1×` | `DC` | Safe. Keep on `DC` so `AprecID` can see the idle voltage. |
| **RS232 (`±12 V`, up to `±25 V`)** | `1×` *(check unknown ports in `10×` first)* | `1×` | `DC` | Safe under `±40 V`. Clip ground to `SGND` (DB9 pin 5). |
| **CAN (`CAN_H` / `CAN_L`)** | `1×` | `1×` | `DC` | Probe **one wire vs. `CAN_GND`**. Never clip ground to `CAN_L`! |
| **RS485 (`A` / `B`)** | `1×` *(check voltage vs. ground first)* | `1×` | `DC` | Probe **one wire vs. `SGND`**. Never clip ground to `A` or `B`! |
| **`24 V` DC industrial / LIN** | **Start at `10×`** → switch to `1×` only if peaks stay `< 35 V` | Match the probe switch | `DC` | Motors/relays can cause spikes over `40 V` that damage the input. Always stay on **`10×`** for `24 V AC`! |

- **Max input voltage:** **`1×` = ±40 V peak (80 Vpp)** · **`10×` = ±400 V peak (800 Vpp)**.
- **`AprecID` always expects `1×`** (it has no `10×` setting in software), so always check unknown or high-voltage lines in Scope mode with `10×` first.

---

## License

**MIT License** — see **[LICENSE](LICENSE)**. Jacob Rossel's original MIT license is preserved in [FNIRSIDSO510-Firmware/LICENSE](FNIRSIDSO510-Firmware/LICENSE), and every external credit/link is listed in **[CREDITS.md](CREDITS.md)**.
