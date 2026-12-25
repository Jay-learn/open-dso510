/* DSO-510 Web Serial protocol library + realistic Demo Mode waveform engine.
 * Binary framing: A5 5A | type u8 | len u16 LE | payload | crc16 LE (CRC-16/CCITT-FALSE).
 * Matches fw/core/stream_proto.c byte-for-byte. */
(function (global) {
  "use strict";

  const TDIV_NS = [
    50, 100, 200, 500,
    1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000,
    1000000, 2000000, 5000000, 10000000, 20000000, 50000000
  ];
  const VDIV_MV = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
  const LOG_RATES = [1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000];
  const WAVE_NAMES = ["Sine", "Square", "Triangle", "Sawtooth", "DC", "Half-wave", "Full-wave", "Exp rise", "Exp fall"];
  const TRIG_MODES = ["Auto", "Normal", "Single"];
  const MEAS_NAMES = [
    "Freq", "Period", "Duty+", "Duty-", "Width+", "Width-",
    "Vmax", "Vmin", "Vpp", "Vampl", "Vrms", "Vavg"
  ];

  const PKT = { INFO: 1, FRAME: 2, LOGMETA: 3, LOG: 4, DROP: 5, OK: 6, ERR: 7, STATE: 8 };
  const MAX_LEN = { 1: 512, 2: 23 + 8192, 3: 12, 4: 4 + 1024, 5: 8, 6: 64, 7: 64, 8: 64 };
  const CODES_PER_DIV = 25;
  const ADC_CENTER = 128;

  function crc16(bytes, start = 0, len = bytes.length - start, crc = 0xFFFF) {
    for (let i = start; i < start + len; i++) {
      crc ^= (bytes[i] << 8);
      for (let b = 0; b < 8; b++) {
        crc = (crc & 0x8000) ? (((crc << 1) ^ 0x1021) & 0xFFFF) : ((crc << 1) & 0xFFFF);
      }
    }
    return crc;
  }

  function rateForTdivNs(tdivNs) {
    const div = Math.floor(tdivNs / 500);
    const minDiv = 240000000 / 12000000; // 20
    if (div < minDiv) {
      const streams = div >= minDiv / 2 ? 2 : 4;
      return { rateHz: 12000000 * streams, streams };
    }
    return { rateHz: Math.round(240000000 / div), streams: 1 };
  }

  function fmtSI(v, unit, digits = 3, trim = false) {
    if (!Number.isFinite(v)) return "---";
    const sign = v < 0 ? "-" : "";
    let a = Math.abs(v);
    if (a === 0) return `0 ${unit}`;
    const prefixes = [
      [1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""], [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"]
    ];
    let scale = 1, pfx = "";
    for (const [s, p] of prefixes) {
      if (a >= s * 0.9995) { scale = s; pfx = p; break; }
    }
    if (a < 1e-9) { scale = 1e-9; pfx = "n"; }
    const val = a / scale;
    const dec = val >= 100 ? Math.max(0, digits - 3) : val >= 10 ? Math.max(0, digits - 2) : Math.max(0, digits - 1);
    let s = val.toFixed(dec);
    if (trim && s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
    return `${sign}${s} ${pfx}${unit}`;
  }

  function fmtTdiv(ns) { return fmtSI(ns * 1e-9, "s", 3, true); }
  function fmtVdiv(mv, x10) { return fmtSI(mv * 1e-3 * (x10 ? 10 : 1), "V", 3, true); }

  class Decoder {
    constructor() {
      this.buf = new Uint8Array(0);
      this.badCrc = 0;
      this.badPayload = 0;
    }

    feed(chunk) {
      if (!chunk || !chunk.length) return [];
      const merged = new Uint8Array(this.buf.length + chunk.length);
      merged.set(this.buf, 0);
      merged.set(chunk, this.buf.length);
      this.buf = merged;
      const out = [];
      let pos = 0;

      while (pos < this.buf.length) {
        let sync = -1;
        for (let i = pos; i + 1 < this.buf.length; i++) {
          if (this.buf[i] === 0xA5 && this.buf[i + 1] === 0x5A) { sync = i; break; }
        }
        if (sync < 0) {
          pos = (this.buf[this.buf.length - 1] === 0xA5) ? this.buf.length - 1 : this.buf.length;
          break;
        }
        pos = sync;
        if (this.buf.length - pos < 5) break;
        const ptype = this.buf[pos + 2];
        const len = this.buf[pos + 3] | (this.buf[pos + 4] << 8);
        if (ptype < 1 || ptype > 8 || len > MAX_LEN[ptype]) { pos += 1; continue; }
        if (this.buf.length - pos < 7 + len) break;
        const gotCrc = this.buf[pos + 5 + len] | (this.buf[pos + 6 + len] << 8);
        const calcCrc = crc16(this.buf, pos + 2, 3 + len);
        if (gotCrc !== calcCrc) { this.badCrc++; pos += 1; continue; }
        const payload = this.buf.slice(pos + 5, pos + 5 + len);
        pos += 7 + len;
        try {
          const pkt = parsePacket(ptype, payload);
          if (pkt) out.push(pkt);
        } catch {
          this.badPayload++;
        }
      }
      this.buf = pos > 0 ? this.buf.slice(pos) : this.buf;
      return out;
    }
  }

  function parsePacket(ptype, p) {
    const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
    if (ptype === PKT.INFO) {
      const text = new TextDecoder("ascii").decode(p);
      const fields = {};
      for (const line of text.split(/\r?\n/)) {
        const eq = line.indexOf("=");
        if (eq > 0) fields[line.slice(0, eq)] = line.slice(eq + 1);
      }
      return { type: "info", fields };
    }
    if (ptype === PKT.FRAME) {
      const rateHz = dv.getUint32(0, true);
      const vdivMv = dv.getUint16(4, true);
      const couplingDc = p[6];
      const probeX10 = p[7];
      const trigMode = p[8];
      const edge = p[9];
      const triggered = p[10];
      const zeroCode = dv.getInt16(11, true);
      const trigLevelCode = dv.getInt16(13, true);
      const trigIndex = dv.getInt32(15, true);
      const offsetPwm = dv.getUint16(19, true);
      const n = dv.getUint16(21, true);
      if (p.byteLength !== 23 + n) throw new Error("bad frame len");
      const samples = p.slice(23, 23 + n);
      return {
        type: "frame",
        meta: { rateHz, vdivMv, couplingDc, probeX10, trigMode, edge, triggered, zeroCode, trigLevelCode, trigIndex, offsetPwm },
        samples
      };
    }
    if (ptype === PKT.LOGMETA) {
      return {
        type: "logmeta",
        meta: {
          rateHz: dv.getUint32(0, true),
          vdivMv: dv.getUint16(4, true),
          probeX10: p[6],
          couplingDc: p[7],
          zeroCode: dv.getInt16(8, true),
          offsetPwm: dv.getUint16(10, true)
        }
      };
    }
    if (ptype === PKT.LOG) {
      return { type: "log", firstIndex: dv.getUint32(0, true), samples: p.slice(4) };
    }
    if (ptype === PKT.DROP) {
      return { type: "drop", firstIndex: dv.getUint32(0, true), count: dv.getUint32(4, true) };
    }
    if (ptype === PKT.OK) return { type: "ok", text: new TextDecoder("ascii").decode(p) };
    if (ptype === PKT.ERR) return { type: "err", text: new TextDecoder("ascii").decode(p) };
    if (ptype === PKT.STATE && p.byteLength >= 24) {
      const fl = p[8];
      const gf = p[11];
      return {
        type: "state",
        state: {
          tdiv: p[0],
          vdiv: p[1],
          offset: dv.getInt16(2, true),
          trigLevel: dv.getInt16(4, true),
          trigPos: dv.getInt16(6, true),
          run: !!(fl & 1),
          couplingDc: !!(fl & 2),
          probeX10: !!(fl & 4),
          edge: (fl & 8) ? 1 : 0,
          uncal: !!(fl & 16),
          zeroed: !!(fl & 32),
          trigMode: (fl >> 6) & 3,
          ctl: p[9],
          battPct: p[10],
          gen: {
            on: !!(gf & 1),
            fine: !!(gf & 2),
            wave: (gf >> 2) & 0x0F,
            dutyPct: p[12],
            ampDv: p[13],
            offsetDv: p[14],
            dcDv: p[15],
            freqHz: dv.getUint32(16, true)
          },
          measSel: [p[20], p[21], p[22]],
          autoOff: p[23],
          persist: (gf >> 6) & 3
        }
      };
    }
    return null;
  }

  /* ---- Synthesize realistic DSO-510 generator waveform for Demo Mode ---- */
  function evalGenSample(g, phase) {
    const u = phase - Math.floor(phase);
    const ampV = g.ampDv / 10;
    const offV = g.offsetDv / 10;
    const lo = Math.max(0, offV - ampV / 2);
    const hi = Math.min(3.1, offV + ampV / 2);
    const span = hi - lo;
    let s = 0.5;
    switch (g.wave) {
      case 0: s = 0.5 + 0.5 * Math.sin(2 * Math.PI * u); break;
      case 1: {
        const d = g.dutyPct / 100;
        const edge = 0.004;
        if (u < d) s = u < edge ? u / edge : 1 + 0.04 * Math.exp(-u * 60) * Math.sin(u * 260);
        else { const v = u - d; s = v < edge ? 1 - v / edge : -0.04 * Math.exp(-v * 60) * Math.sin(v * 260); }
        break;
      }
      case 2: s = u < 0.5 ? u * 2 : 2 - u * 2; break;
      case 3: s = u; break;
      case 4: return g.dcDv / 10;
      case 5: { const sn = Math.sin(2 * Math.PI * u); s = sn > 0 ? sn : 0; break; }
      case 6: s = Math.abs(Math.sin(Math.PI * u)); break;
      case 7: s = 1 - Math.exp(-5 * u); break;
      case 8: s = Math.exp(-5 * u); break;
    }
    return lo + span * Math.max(0, Math.min(1, s));
  }

  function simulateFrame(state, frameSeq) {
    const tdivNs = TDIV_NS[state.tdiv];
    const rc = rateForTdivNs(tdivNs);
    const sps = Math.min(4800, Math.max(120, Math.round(rc.rateHz * tdivNs * 10 / 1e9)));
    const n = Math.min(4800, 4 * sps);
    const vpc = (VDIV_MV[state.vdiv] / (CODES_PER_DIV * 1000)) * (state.probeX10 ? 10 : 1);
    const zero = ADC_CENTER + state.offset;
    const samples = new Uint8Array(n);
    const pre = Math.round((state.trigPos / 300) * sps);
    const trigV = (state.trigLevel - zero) * vpc;
    const g = state.gen;
    const meanV = g.on ? (g.wave === 4 ? g.dcDv / 10 : g.offsetDv / 10) : 0;
    const phaseJitter = 0.0005 * Math.sin(frameSeq * 0.7);
    const fHz = g.freqHz || 1000;
    const effMean = state.couplingDc ? 0 : meanV;

    // Generate raw signal then align trigger crossing if present
    const raw = new Float32Array(n + sps);
    const tStart = frameSeq * 0.00017;
    for (let i = 0; i < raw.length; i++) {
      const t = tStart + i / rc.rateHz;
      const v = g.on ? evalGenSample(g, t * fHz + phaseJitter) : 0;
      const noise = ((Math.random() - 0.5) + (Math.random() - 0.5)) * 0.015 * Math.max(1, vdivFactor(state.vdiv));
      raw[i] = v - effMean + noise;
    }

    let trigIdx = -1;
    for (let i = pre + 2; i < pre + sps; i++) {
      const a = raw[i - 1], b = raw[i];
      if (!state.edge && a < trigV && b >= trigV) { trigIdx = i; break; }
      if (state.edge && a > trigV && b <= trigV) { trigIdx = i; break; }
    }
    const start = trigIdx >= 0 ? Math.max(0, trigIdx - pre) : 0;
    for (let i = 0; i < n; i++) {
      const code = Math.round(zero + raw[start + i] / vpc);
      samples[i] = code < 0 ? 0 : code > 255 ? 255 : code;
    }
    return {
      type: "frame",
      meta: {
        rateHz: rc.rateHz,
        vdivMv: VDIV_MV[state.vdiv],
        couplingDc: state.couplingDc ? 1 : 0,
        probeX10: state.probeX10 ? 1 : 0,
        trigMode: state.trigMode,
        edge: state.edge,
        triggered: trigIdx >= 0 ? 1 : 0,
        zeroCode: zero,
        trigLevelCode: state.trigLevel,
        trigIndex: trigIdx >= 0 ? pre : pre,
        offsetPwm: 2048 + state.offset * 5
      },
      samples
    };
  }

  function vdivFactor(idx) { return Math.sqrt(VDIV_MV[idx] / 500); }

  /* ---- Web Serial Transport ---- */
  class SerialLink {
    constructor(onPacket, onStatus) {
      this.onPacket = onPacket;
      this.onStatus = onStatus;
      this.port = null;
      this.reader = null;
      this.writer = null;
      this.decoder = new Decoder();
      this.running = false;
      this.enc = new TextEncoder();
    }

    static supported() { return typeof navigator !== "undefined" && "serial" in navigator; }

    static async findScopePort() {
      if (!SerialLink.supported()) return null;
      const ports = await navigator.serial.getPorts();
      return ports.find(p => {
        const info = p.getInfo ? p.getInfo() : {};
        return info.usbVendorId === 0x2E3C && info.usbProductId === 0x5720;
      }) || null;
    }

    async connect(existingPort = null) {
      if (!SerialLink.supported()) throw new Error("Web Serial requires Chrome or Edge (desktop).");
      this.port = existingPort || await navigator.serial.requestPort({
        filters: [{ usbVendorId: 0x2E3C, usbProductId: 0x5720 }]
      });
      await this.port.open({ baudRate: 115200, bufferSize: 65536 });
      this.writer = this.port.writable.getWriter();
      this.reader = this.port.readable.getReader();
      this.decoder = new Decoder();
      this.running = true;
      this.onStatus("connected", "Connected over Web Serial");
      this._readLoop();
      await this.send("INFO?");
      await this.send("STATE?");
    }

    async _readLoop() {
      try {
        while (this.running && this.reader) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value && value.length) {
            const pkts = this.decoder.feed(value);
            for (const p of pkts) this.onPacket(p);
          }
        }
      } catch (err) {
        if (this.running) this.onStatus("error", err.message || "Serial read error");
      } finally {
        if (this.running) await this.disconnect();
      }
    }

    async send(cmd) {
      if (!this.writer) return;
      await this.writer.write(this.enc.encode(cmd + "\n"));
    }

    async disconnect() {
      this.running = false;
      try { if (this.reader) { await this.reader.cancel(); this.reader.releaseLock(); } } catch {}
      try { if (this.writer) { this.writer.releaseLock(); } } catch {}
      try { if (this.port) await this.port.close(); } catch {}
      this.reader = null; this.writer = null; this.port = null;
      this.onStatus("disconnected", "Disconnected");
    }
  }

  global.DSOProto = {
    TDIV_NS, VDIV_MV, LOG_RATES, WAVE_NAMES, TRIG_MODES, MEAS_NAMES,
    CODES_PER_DIV, ADC_CENTER,
    crc16, rateForTdivNs, fmtSI, fmtTdiv, fmtVdiv,
    Decoder, evalGenSample, simulateFrame, SerialLink
  };
})(window);
