# open-dso510 · Custom Screen, Web App & Dual-Boot Kit for FNIRSI DSO-510

> **Full credit upfront:** This project stands on the shoulders of awesome open-source work by other people. I didn't build everything from scratch — every project I used or took inspiration from is linked below and listed file-by-file in **[CREDITS.md](CREDITS.md)**. This project is not affiliated with FNIRSI.

This repo gives the **FNIRSI DSO-510** pocket oscilloscope three big upgrades:
1. A **cleaner, modern screen design** right on the DSO-510's small 2.8" display.
2. A **browser app** you can open in Chrome or Edge to view waveforms, check frequencies/FFT, save CSVs, and **control the scope straight from your PC** over USB.
3. A **simple helper script** to put this scope firmware *and* **`APRE-510`** (the serial/wire identifier) onto the same DSO-510, so you can pick which one to start when you turn it on.

**Try the web app right now (no scope needed):** https://jay-learn.github.io/open-dso510/  
*(It opens with a built-in demo waveform. Plug your DSO-510 in with a USB-C data cable and click **Connect USB** to control the real device.)*

---

## Credits & Where Every Idea Came From

| Part of this project | Creator & Link | License | How we used it |
|---|---|---|---|
| **Base scope & generator firmware** | **Jacob Rossel** — [jRossel0310/FNIRSIDSO510-Firmware](https://github.com/jRossel0310/FNIRSIDSO510-Firmware) | **MIT** ([kept here](FNIRSIDSO510-Firmware/LICENSE)) | Used as the starting point for all hardware drivers, signal generator, CSV saving, USB streaming, and tests. I added the new screen UI, PC remote control, and a fix for a rare factory-calibration glitch. |
| **Serial & wire identifier (`APRE-510`)** | **`zeromem0`** — [zeromem0/apre-510](https://github.com/zeromem0/apre-510) · [Web App](https://zeromem0.github.io/apre/) | *No license file* | **Not included in this repo** out of respect for the author. Download `APRE-510_v0.49.bin` straight from `zeromem0`'s page, then use my script here to combine it with the scope firmware on your own PC. |
| **Look of the on-device screen** | **`bve`** — [bve/OpenOSC](https://github.com/bve/OpenOSC) | Inspiration only | I borrowed visual ideas (dark background, dotted grid, rounded status pills, bottom button strip) and wrote fresh C code for the DSO-510's 320×240 screen. |
| **Look & layout of the web app** | **`labeth`** — [labeth/open-dso](https://github.com/labeth/open-dso) · [open-sds1000dl Demo](https://labeth.github.io/open-sds1000dl/) | MIT (inspiration only) | I borrowed the desktop layout ideas (tabs on top, waveform in the middle, controls on the right and bottom, theme colors, demo mode) and wrote fresh plain HTML/CSS/JS for the DSO-510. |

Want the exact file-by-file breakdown? Read **[CREDITS.md](CREDITS.md)**.

---

## What It Looks Like (Rendered Directly from the Real Firmware Code)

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
- **Control the scope from your browser (`web/`)**
  - No install or build step needed — opens directly in **Chrome or Edge** (desktop).
  - Change time scale, voltage scale, `AC/DC`, `1×/10×`, trigger, `Run/Stop`, `Single`, `Autoset`, `Auto-Zero`, `Save CSV`, and the built-in signal generator live over USB.
  - Includes **6 tabs**: `SCOPE`, `FFT` (frequency spectrum), `MEASURE` (12 live readings + averages + draggable cursors), `GEN` (9 waveforms with preview), `LOGGER` (continuous recording up to `500 kS/s`), and `VIEWER` (open and inspect saved `.csv` captures or Logger recordings offline with zoom, pan, cursors, and gap markers).
  - Comes with **3 color themes**: `Flint Night`, `Leaf Night`, and `High Contrast`.
  - Still works with the original Python viewer (`scope_live.py` / `dsoproto.py`).
  - *For safety, the PC cannot turn the scope's power off.*
- **Small reliability fixes**
  - If your scope shipped with 1 or 2 glitched numbers in its factory calibration memory (mine had one bad number, `0xA322`), the firmware now **keeps all the good factory numbers** and fills in a sensible value for just the broken spot — without ever changing the factory memory on the chip.
  - Stops showing the `"No factory cal"` popup at startup once you've run **Auto-Zero** and saved it.
- **Easy dual-boot packer (`bundle_dualboot.py`)**
  - `APRE-510`'s own script only works with the official FNIRSI firmware. Adding `--vector-hook` makes it work cleanly with this open-source scope firmware too, while keeping the safety check (`ok`) working inside `APRE-510`.

---

## How the Buttons Work at Power-On

| Hold While Turning On | What Starts |
|---|---|
| **`Power` alone** | The Scope & Signal Generator (works with the **open-dso510** web app) |
| **`RUN` + `Power`** | **`APRE-510`** wire/serial tester *(if you bundled it)* — works with [zeromem0.github.io/apre](https://zeromem0.github.io/apre/) |
| **`OK` (press the wheel in) + `Power`** | Built-in **USB update mode** (`DSO-510` drive) — copy any `.bin` file here to install or restore stock firmware |

---

## How to Install & Build

### Option A: Use the Web App Only
Open **https://jay-learn.github.io/open-dso510/** in Chrome or Edge.
- Without a scope plugged in, it runs in **Demo Mode**.
- With a scope running this firmware, click **`Connect USB`** and pick the scope's serial port.

### Option B: Build the Scope Firmware Yourself
You'll need `arm-none-eabi-gcc`, a regular C compiler (`gcc`), GNU `make`, and Python 3 (plus `pillow` if you want to render simulator pictures).

```sh
make -C FNIRSIDSO510-Firmware/tests   # run unit tests
make -C FNIRSIDSO510-Firmware/sim     # generate screen preview images
make -C FNIRSIDSO510-Firmware/fw      # builds fw/build/APP_DSO-510_app.bin
```

### Option C: Combine Scope + `APRE-510` (Dual-Boot)
1. Download `APRE-510_v0.49.bin` from **[zeromem0/apre-510](https://github.com/zeromem0/apre-510)**.
2. Run:
   ```powershell
   python bundle_dualboot.py `
     FNIRSIDSO510-Firmware\fw\build\APP_DSO-510_app.bin `
     path\to\APRE-510_v0.49.bin `
     --vector-hook --out APP_DSO-510_dualboot_openosc.bin
   ```
   *(The scope app must stay under 508 KB to fit before `0x08086000` — right now it's only ~60 KB, with ~448 KB to spare.)*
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
