# The Complete Beginner's Guide to the FNIRSI DSO-510

> **No electronics background? You're in the right place.** Think of an oscilloscope like a **heart-rate monitor for electricity**. A multimeter only tells you *"the voltage right now is about 5 volts."* An oscilloscope **draws a live movie of how that voltage changes** — thousands or millions of times every second — so you can literally *see* pulses, glitches, noise, timers, audio, and broken signals.

> [!NOTE]
> **Written for the `open-dso510` firmware & web app** (with notes wherever the factory FNIRSI manual differs).
> Hardware specs from the official FNIRSI DSO-510 manual: `2.8"` `320×240` screen · `48 MS/s` max sample rate · `10 MHz` bandwidth · `10 mV/div – 10 V/div` · `1000 mAh` battery · `5 V / 1 A` USB-C charging · `104 g` pocket body.

---

## 1. Know Your Scope & Probe (Before Touching Anything)

![FNIRSI DSO-510 Hardware Anatomy & Test Probe](guide/anatomy_dso510.jpg)

*(Note: on the real DSO-510, the two top jacks are compact push-in **MCX** sockets rather than large BNC twists, and the wheel sits along the top-right edge.)*

| Part | Plain-English Job |
| :--- | :--- |
| **`DSO` Input Jack** | Your "eyes" — plug the measurement probe here. |
| **`DDS` Output Jack** | Built-in tiny test-signal generator (`0–50 kHz`, `0.1–3.0 V` max). Great for practicing! |
| **`1 kHz Cal Tab`** | Small metal loop on top putting out a steady **`1 kHz`, `3.3 V`, `50%` square wave** — perfect for verifying your probe works. |
| **`Wheel` (`◄ OK ►`)** | Tilt left/right to scroll values; push straight down for **`OK`** (fine-step mode or close menus). |
| **`AUTO`** | **Short press:** "panic button" — auto-fits any signal onto the screen. **Long press:** **Auto-Zero** calibration (short probe tip to its black clip first!). |
| **`MODE`** | **Short press:** switches what the wheel & `▲ / ▼` control (`SCALE` → `POSITION` → `TRIGGER` → `GEN OUT`). **Long press:** opens **`SETTINGS`**. |
| **`▲ / ▼`** | Adjusts the active up/down setting (or moves up/down inside menus). |
| **`RUN`** | **Short press:** freezes/unfreezes the live capture (`RUN` / `STOP`). **Long press:** saves a `.csv` snapshot to `F:\CSV\`. |
| **`USB-C` Port** | Charges battery (`5 V / 1 A`; red LED = charging, green = full) **and** connects to your PC for live Web Studio control. |
| **`Reset` Hole** | Tiny paperclip pinhole on the left side if the scope ever freezes. |
| **Probe `1× / 10×` Switch** | **Always match this physical switch to the `1× / 10×` setting on screen!** `1×` = sensitive (up to **±40 V**); `10×` = safer for bigger voltages (up to **±400 V**). |
| **Black Alligator Clip** | Reference **"0 V" wire** (Ground). Every measurement is *"Tip voltage minus Black Clip voltage."* |

### Power-On Shortcuts (Dual-Boot)

```mermaid
flowchart LR
    OFF["Scope OFF"] -->|"Power alone"| SCOPE["Scope & Generator (+ open-dso510 Web App)"]
    OFF -->|"Hold RUN + Power"| APRECIO["aprecio / APRE-510 (Wire & Serial ID)"]
    OFF -->|"Hold OK (wheel in) + Power"| BOOT["USB Update Drive (DSO-510)"]
```

---

## 2. The #1 Safety Rule (Read Once, Never Break)

![USB Ground Safety Poster — Safe vs Short Circuit Danger](guide/usb_ground_safety.jpg)

> [!CAUTION]
> **The probe's black ground clip is wired straight to the USB-C port's ground (no isolation!).**
> - **SAFE on USB:** Probing the DSO-510's own `DDS` / `Cal Tab`, or small **battery-powered** boards not connected to wall power.
> - **SAFE on mains / grounded gear:** **Unplug the USB-C cable** and run the DSO-510 on its internal battery — **OR** place a **USB isolator** between the scope and PC.
> - **DANGER:** Clipping the black ground clip to wall-powered / earthed equipment while plugged into a PC can create an instant **short circuit** that kills the scope, the board, or your laptop USB port.

### Maximum Safe Voltage Limits

| Probe Switch | Screen Setting | Max Peak Voltage | Max Total Height (`Vpp`) | Rule of Thumb |
| :--- | :--- | :--- | :--- | :--- |
| **`1×`** | **`1×`** | **±40 V** | **80 Vpp** | Batteries, Arduino/ESP32 (`3.3 V`/`5 V`), audio, `RS232`, `CAN`, `Cal Tab`, `DDS` |
| **`10×`** | **`10×`** | **±400 V** | **800 Vpp** | `24 V` industrial relays/motors (spikes!), unknown signals, anything over `35 V` |

> [!TIP]
> **Not sure how high a voltage is?** Start on **`10×`** (both physical switch AND screen setting). If the wave looks tiny (`< 35 V` peaks), drop to **`1×`** for sharper detail.

---

## 3. Your First 5 Minutes (Zero-Risk Practice Test)

No extra circuit needed — use the scope's own **`1 kHz Cal Tab`** on top!

1. **Unplug USB** (or plug in safely — the `Cal Tab` belongs to the scope itself).
2. Plug the probe into the **`DSO`** jack (top left).
3. Slide the physical probe switch to **`1×`**.
4. Hook the **probe tip** onto the metal **`1 kHz Cal Tab`** on the top edge *(you don't even need the black clip for this test, since it shares ground inside the scope)*.
5. Turn the scope **ON** (`Power` alone) and press **`AUTO`** once.
6. **What you should see:** A crisp, flat-topped yellow **square wave** with:
   - **`Freq` ≈ `1.00 kHz`** (1,000 repeats every second)
   - **`Duty+` ≈ `50%`** (equal time ON and OFF)
   - **`Vpp` ≈ `3.3 V`** (jumps from `0 V` up to `3.3 V`)

Now try plugging the **`DDS`** cable into the **`DDS`** jack and connecting red clip → probe tip, black clip → probe black clip! You can generate **9 different waveforms** live while watching them on the same screen.

---

## 4. How to Read Any Waveform on Your Screen

![How to Read Any Waveform on Your Screen](guide/reading_waveform.jpg)

Every oscilloscope screen is just simple **graph paper**:

- **Vertical (Up ↕ Down) = Voltage** (electrical "pressure"). Each box height equals your **`V/div`** setting.
  - *Example:* At **`1 V/div`**, a wave that spans **3 boxes tall** is **`3 V` peak-to-peak (`Vpp`)**.
- **Horizontal (Left ↔ Right) = Time**. Each box width equals your **`T/div`** setting.
  - *Example:* At **`500 µs/div`**, one full repeat spanning **2 boxes wide** takes **`1000 µs` = `1 ms`**, which equals **`1 kHz`**!
- **Yellow `1` badge (left edge):** Shows where **`0 V` (flat/no voltage)** sits right now. Move it down to give tall positive waves more room!
- **Coral/Red `T` markers (top + right):** That's your **Trigger** — think of it like a **camera shutter timer**. It tells the scope: *"Only snap a photo when the wave crosses THIS height (`right T`) going UP (`↗`) or DOWN (`↘`), and pin that moment right under the `top T`."* Without a trigger, fast waves blur and roll endlessly sideways!

---

## 5. `DC` vs `AC` Coupling (And Why the Wave Jumps!)

![DC Coupling vs AC Coupling — Same Wire, Two Views](guide/ac_vs_dc_coupling.jpg)

Suppose your DDS generator sends a **`2.2 Vpp` sine wave with a `+1.5 V` DC offset** (swinging between `+0.4 V` and `+2.6 V`):

- **On `DC` coupling** (*straight wire*): Shows **everything** — the wave sits **high above `0 V`**, centered at **`+1.5 V`**. Use **`DC`** for batteries, Arduino/TTL pins, `CAN`/`RS232`, and checking true `0 V`.
- **On `AC` coupling** (*adds a blocking capacitor*): **Strips away the steady `+1.5 V` DC**, dropping the wave down so it centers evenly on **`0 V`** (`-1.1 V` to `+1.1 V`). Use **`AC`** when you want to zoom tightly into small ripples, hum, or audio signals sitting on top of a larger DC voltage!

> [!TIP]
> **Why does the wave move (and stop locking) when you flip `AC` ↔ `DC`?**
> Because the **`+1.5 V` offset** disappeared (or came back), while your old **trigger level** stayed put! No need to hit `Autoset` every time — just click **`50%`** next to the trigger box in the web app (or nudge **`TRIGGER`** up/down on the scope) and it locks right back on.

---

## 6. Real On-Device Screens (`open-dso510` Firmware)

| Main Sine Scope (`500 µs/div`) | Fast Capture (`48 MS/s`, `2 µs/div`) | USB Logger Screen |
| :---: | :---: | :---: |
| ![Main Sine Scope Screen](../FNIRSIDSO510-Firmware/docs/screens/scope_sine.png) | ![Fast 48 MS/s Capture](../FNIRSIDSO510-Firmware/docs/screens/fast_48msps.png) | ![USB Logger Screen](../FNIRSIDSO510-Firmware/docs/screens/logger.png) |

| `SETTINGS` Menu | `SIGNAL GENERATOR` Menu |
| :---: | :---: |
| ![SETTINGS Menu](../FNIRSIDSO510-Firmware/docs/screens/menu.png) | ![SIGNAL GENERATOR Menu](../FNIRSIDSO510-Firmware/docs/screens/generator.png) |

### What the 4 Bottom Control Modes Do (Cycle with Short `MODE`)

| Highlighted Card | Wheel (`◄ ►`) | Buttons (`▲ / ▼`) | When You Use It |
| :--- | :--- | :--- | :--- |
| **`SCALE`** | **`T/div`** (zoom time wider/narrower) | **`V/div`** (zoom height taller/shorter) | Sizing any wave nicely onto the screen. |
| **`POSITION`** | Moves **`top T`** left/right *(shows `Δt` when stopped!)* | Moves **`1` (0 V line)** up/down | Sliding the wave to inspect an edge or give room. |
| **`TRIGGER`** | Moves **`top T`** left/right | Moves **`right T`** trigger level up/down | Making a jumping/rolling wave freeze still. |
| **`GEN OUT`** | Generator **frequency** *(press wheel = fine step!)* | Generator **amplitude** *(or DC level)* | Tweaking your test signal without opening menus. |

> [!IMPORTANT]
> **About Trigger Modes (`Auto` / `Normal` / `Single`):**
> - **`Auto`** *(everyday default)*: keeps drawing even with no signal — great for seeing flat DC or finding where a wave is.
> - **`Normal`**: waits quietly until a real trigger happens — great for rare pulses so blank frames don't wipe out your capture.
> - **`Single`**: waits for **one** trigger, snaps **one crisp photo**, and hits **`STOP`** — ideal for button presses, startup spikes, or a single serial packet!

---

## 7. What Every Measurement Means (Plain English)

Your DSO-510 calculates **12** measurements automatically; the **`open-dso510` Web App** adds **`Rise`** and **`Fall`** (`14` total):

| Reading | What It Actually Means | Real-World Example |
| :--- | :--- | :--- |
| **`Freq`** | How many full cycles happen per **second** (`Hz`). | `1 kHz` = `1,000` repeats every second. |
| **`Period`** | How long **one** full cycle takes (`1 ÷ Freq`). | `1 kHz` = `1 ms` per cycle. |
| **`Duty+`** | % of each cycle spent **HIGH** (ON). | `50%` = equal ON/OFF; `20%` = dim LED. |
| **`Duty-`** | % of each cycle spent **LOW** (OFF) = `100% − Duty+`. | `80%` when `Duty+` is `20%`. |
| **`Width+` / `Width-`** | Exact **time** the pulse stays HIGH / LOW. | `500 µs` HIGH at `1 kHz`, `50%` duty. |
| **`Rise` / `Fall`** *(Web)* | How fast an edge climbs `10% → 90%` (or drops `90% → 10%`). | Slower rise = heavy load / capacitor rounding edges. *(DSO-510's `~10 MHz` / `48 MS/s` limits accuracy below `~100 ns`.)* |
| **`Vmax` / `Vmin`** | Highest peak / lowest trough touched in the capture. | Includes tiny spikes/overshoot! |
| **`Vpp`** | Total height from lowest to highest point (`Vmax − Vmin`). | `0 V` to `3.3 V` square = `3.3 Vpp`. |
| **`Vampl`** | Clean steady height between flat LOW and HIGH (ignores spikes). | Better than `Vpp` on noisy digital squares! |
| **`Vrms`** | Effective "power / heating" voltage (how bright a bulb would be). | `2.2 Vpp` sine ≈ `0.76 Vrms` (`Vpp / 2√2`). |
| **`Vavg`** | Simple average across full cycles — works in **both `DC` & `AC`**. | Shows DC center on `DC`; reads **`~0 V`** on symmetric `AC`-coupled waves (proving DC was blocked!). |

---

## 8. Reading the 6 Everyday Waveforms

![6 Everyday Waveforms — Sine, Square, Triangle, Sawtooth, DC, and Noise](guide/six_everyday_waveforms.jpg)

| Shape You See | What It Looks Like | What It Usually Means |
| :--- | :---: | :--- |
| **`DC` (Flat Line)** | `───────────` | Steady voltage (battery, `5 V` USB, idle pin). Use `DC` coupling to see its height above `0 V`. |
| **`Sine` (Smooth Wave)** | `∿∿∿∿∿∿` | Pure smooth tone — audio, AC power, spinning sensors, smooth filters. |
| **`Square / PWM`** | `┌─┐ ┌─┐ ┌─┐` | Digital **ON / OFF** — Arduino pins, clocks, LED dimmers, serial bytes. Check **`Freq`** and **`Duty+`**. |
| **`Triangle / Sawtooth`** | `/\/\/\` or `/|/|/|` | Ramps & timers — audio synths, capacitor charge/discharge, sweep circuits. |
| **`Ripple / Fuzzy Noise`** | `~v~^~v~^~` | Dirty power supply or stray hum! Switch to **`AC` coupling**, lower **`V/div`**, and try **`Avg: 16×`**. |
| **`Clipped` (Flat Tops)** | `┌───┐` *(squeezed against ceiling/floor)* | **Signal is too tall for the current scale!** Turn **`V/div` up** (or switch probe + software to **`10×`**). |

---

## 9. Using the `open-dso510` Web Studio (Real Live Captures!)

Plug your DSO-510 in with a **USB-C data cable** (not charge-only), open **https://jay-learn.github.io/open-dso510/** in **Chrome or Edge**, and click **`Connect USB`**.

| Live `REF` Comparison (`1 kHz` Sine vs Cyan Square) | Fast `48 MS/s` Edge (`Rise 981 ns` / `Fall 987 ns`) | `Single`-Shot Sync & Direct `Save CSV` |
| :---: | :---: | :---: |
| ![REF Trace Comparison](guide/ref_trace_compare.png) | ![Fast 50 kHz Square Edge](guide/fast_square_rise.png) | ![Single-Shot Capture](web_scope_single.png) |

### Handy Beginner Tools in the Web App
- **`Helper` button (top bar):** Starts **OFF** for a clean screen — turn it **ON** anytime to put clickable **`?`** popovers beside tabs, panels, trigger controls, and all 14 measurements (available in **5 languages**: `EN`, `ZH`, `JA`, `ES`, `FR`).
- **`REF` button:** Snapshots your current wave as a **cyan ghost** behind the live yellow trace — perfect for comparing *"before vs. after"* a tweak!
- **`Avg` (`4× / 16× / 64×`):** Averages frames together to melt away fuzzy random noise (great at `10 mV/div`!).
- **`Persist` (`500 ms / 1 s / Inf`):** Keeps faded trails of past waves so you can catch rare glitches or jitter (synced 2-way with the DSO-510!).
- **`Save CSV` + `[ ] DSO`:** Unchecked = instant `.csv` download straight to your PC Downloads folder (no disconnect!). Checked = *also* writes `CAPxxxx.CSV` to the scope's `F:\CSV\` drive (auto-reconnects in 2–3 s!).
- **6 Tabs:** `SCOPE` (live view + generator) · `FFT` (frequency spikes/noise finder) · `MEASURE` (long-run min/max/avg/σ stats) · `GEN` (9-wave preview) · `LOGGER` (continuous `500 kS/s` recording) · `VIEWER` (open any saved `.csv` offline with zoom & cursors!).

---

## 10. Quick Troubleshooting ("Why Does My Screen Look Weird?")

| What You See | Most Likely Cause | 5-Second Fix |
| :--- | :--- | :--- |
| **Flat line stuck at `0 V`** | Probe isn't touching signal, tip is on `GND`, or `GEN` is `OFF`. | Touch the `1 kHz Cal Tab` and press **`AUTO`**. |
| **Wave is 10× too small or 10× too big** | Probe slide switch doesn't match the screen's `1× / 10×`. | Make **both** match (`1×` with `1×`, or `10×` with `10×`). |
| **Wave races/rolls sideways non-stop** | Trigger level **`T`** isn't crossing the wave! | Click **`50%`** (web) or adjust **`TRIGGER`** level (`▲/▼`) into the middle of the wave. |
| **Fuzzy, thick noisy line** | Unconnected probe picking up room mains hum (`50/60 Hz`), or huge `V/div` noise. | Clip the **black ground clip** near your probe tip, or try **`Avg: 16×`**. |
| **Wave jumped off-screen after flipping `AC ↔ DC`** | Expected! `AC` stripped the DC offset, leaving the old trigger behind. | Click **`50%`** and nudge the `Offset` slider / yellow `1` marker. |
| **Rounded corners on a fast square wave** | Normal probe capacitance or DDS filter (see `981 ns` photo above). | Expected near `50 kHz+`; check `10×` mode for sharper fast edges (`10×` loads circuits less!). |
| **`"No factory cal"` popup on startup** | Rare isolated glitch in factory cal memory (or blank `DSO510.CFG`). | Unplug USB, switch probe to **`1×`**, short tip to black clip, **long-press `AUTO`** until **`ZERO done`**, then **long-press `Power`** to save. |
| **Screen says `STOP` and won't update** | Scope is paused or completed a `Single` shot. | Press **`RUN`** (returns to `Auto`/`Normal` on web, or takes a shot on handheld). |
| **Empty `Screenshot file\` & `LOGO\` folders on `F:\`** | Leftovers from original factory FNIRSI firmware (which saved `.bmp` images). | Normal! This firmware saves `.csv` to **`F:\CSV\`**. Use **Export → Download PNG Plot** for images. |

---

### Golden Habit Every Pro Follows

```mermaid
flowchart TD
    S1["1. Check USB Ground Safety (Unplug USB for wall-powered gear!)"] --> S2["2. Start Probe + Software on 10X (if voltage unknown)"]
    S2 --> S3["3. Clip Black Ground First, Then Touch Probe Tip"]
    S3 --> S4["4. Press AUTO (or click 50% trigger) to Lock the Wave"]
    S4 --> S5["5. Fine-Tune V/div, T/div, AC/DC, and Read Numbers"]
```

Happy probing! Once you've done the **`1 kHz Cal Tab`** test once, everything clicks immediately.
