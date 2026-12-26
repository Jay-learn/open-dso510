/* Client-side DSP: 12 DSO-510 measurements, running stats, Radix-2 FFT + peaks, CSV export */
(function (global) {
  "use strict";

  function median(vals) {
    if (!vals.length) return NaN;
    vals.sort((a, b) => a - b);
    const m = vals.length >> 1;
    return (vals.length & 1) ? vals[m] : (vals[m - 1] + vals[m]) * 0.5;
  }

  /* 10%-90% Rise / Fall times around mid-level crossings with linear interpolation. */
  function computeEdgeTimes(arr, start, end, lo, hi, rateHz, minAmp) {
    const amp = hi - lo;
    if (!rateHz || end - start < 5 || amp < minAmp) return { rise: NaN, fall: NaN };
    const v10 = lo + 0.1 * amp;
    const v50 = lo + 0.5 * amp;
    const v90 = lo + 0.9 * amp;
    const rises = [], falls = [];
    const maxLook = Math.max(8, Math.floor((end - start) / 2));
    for (let i = start + 2; i < end - 1; i++) {
      const a = arr[i - 1], b = arr[i];
      if (a < v50 && b >= v50) {
        let i10 = -1, i90 = -1;
        for (let k = i - 1; k >= Math.max(start, i - maxLook); k--) {
          if (arr[k] <= v10) {
            const d = arr[k + 1] - arr[k];
            i10 = d > 0 ? k + (v10 - arr[k]) / d : k;
            break;
          }
        }
        for (let k = i; k < Math.min(end, i + maxLook); k++) {
          if (arr[k] >= v90) {
            const d = arr[k] - arr[k - 1];
            i90 = d > 0 ? (k - 1) + (v90 - arr[k - 1]) / d : k;
            break;
          }
        }
        if (i10 >= 0 && i90 > i10) rises.push((i90 - i10) / rateHz);
      } else if (a > v50 && b <= v50) {
        let i90 = -1, i10 = -1;
        for (let k = i - 1; k >= Math.max(start, i - maxLook); k--) {
          if (arr[k] >= v90) {
            const d = arr[k] - arr[k + 1];
            i90 = d > 0 ? k + (arr[k] - v90) / d : k;
            break;
          }
        }
        for (let k = i; k < Math.min(end, i + maxLook); k++) {
          if (arr[k] <= v10) {
            const d = arr[k - 1] - arr[k];
            i10 = d > 0 ? (k - 1) + (arr[k - 1] - v10) / d : k;
            break;
          }
        }
        if (i90 >= 0 && i10 > i90) falls.push((i10 - i90) / rateHz);
      }
    }
    return { rise: median(rises), fall: median(falls) };
  }

  function computeMeasurements(samples, meta) {
    const n = samples.length;
    if (!n || !meta || !meta.rateHz) return null;
    const vpc = (meta.vdivMv / (25 * 1000)) * (meta.probeX10 ? 10 : 1);
    const zero = meta.zeroCode;
    let mn = 255, mx = 0, sum = 0, sq = 0;
    const hist = new Uint32Array(256);
    for (let i = 0; i < n; i++) {
      const c = samples[i];
      if (c < mn) mn = c;
      if (c > mx) mx = c;
      sum += c; sq += c * c;
      hist[c]++;
    }
    const mid = (mn + mx) / 2;
    const hyst = Math.max(2, (mx - mn) * 0.08);
    let topC = mx, topH = 0, baseC = mn, baseH = 0;
    for (let c = 0; c < 256; c++) {
      if (c >= mid && hist[c] > topH) { topH = hist[c]; topC = c; }
      if (c < mid && hist[c] > baseH) { baseH = hist[c]; baseC = c; }
    }

    // Crossings with hysteresis
    const rises = [], falls = [];
    let high = samples[0] > mid;
    for (let i = 1; i < n; i++) {
      const v = samples[i];
      if (!high && v > mid + hyst) { high = true; rises.push(i); }
      else if (high && v < mid - hyst) { high = false; falls.push(i); }
    }

    let freq = NaN, period = NaN, dutyP = NaN, dutyN = NaN, widP = NaN, widN = NaN;
    if (rises.length >= 2) {
      const span = rises[rises.length - 1] - rises[0];
      const cycles = rises.length - 1;
      period = (span / cycles) / meta.rateHz;
      freq = 1 / period;
      let hiSamples = 0;
      const s0 = rises[0], s1 = rises[rises.length - 1];
      for (let i = s0; i < s1; i++) if (samples[i] >= mid) hiSamples++;
      dutyP = (hiSamples / span) * 100;
      dutyN = 100 - dutyP;
      widP = period * (dutyP / 100);
      widN = period * (dutyN / 100);
    }

    // RMS/mean over whole cycles if available
    let wSum = sum, wSq = sq, wN = n;
    if (rises.length >= 2) {
      wSum = 0; wSq = 0;
      const s0 = rises[0], s1 = rises[rises.length - 1];
      wN = s1 - s0;
      for (let i = s0; i < s1; i++) { const c = samples[i]; wSum += c; wSq += c * c; }
    }
    const meanV = ((wSum / wN) - zero) * vpc;
    const rmsV = Math.sqrt(Math.max(0, wSq / wN - 2 * zero * (wSum / wN) + zero * zero)) * vpc;
    const vmax = (mx - zero) * vpc;
    const vmin = (mn - zero) * vpc;
    const vpp = (mx - mn) * vpc;
    const vampl = (topC - baseC) * vpc;
    const loLvl = (topC - baseC >= 8) ? baseC : mn;
    const hiLvl = (topC - baseC >= 8) ? topC : mx;
    const edges = computeEdgeTimes(samples, 0, n, loLvl, hiLvl, meta.rateHz, 8);

    return {
      freq, period, dutyP, dutyN, widP, widN,
      rise: edges.rise, fall: edges.fall,
      vmax, vmin, vpp, vampl, vrms: rmsV, vavg: meanV
    };
  }

  class StatsTracker {
    constructor() { this.reset(); }
    reset() { this.map = {}; }
    push(m) {
      if (!m) return;
      for (const [k, v] of Object.entries(m)) {
        if (!Number.isFinite(v)) continue;
        let e = this.map[k];
        if (!e) { e = this.map[k] = { n: 0, mean: 0, m2: 0, min: v, max: v, now: v }; }
        e.n++;
        e.now = v;
        if (v < e.min) e.min = v;
        if (v > e.max) e.max = v;
        const d = v - e.mean;
        e.mean += d / e.n;
        e.m2 += d * (v - e.mean);
      }
    }
    get(k) {
      const e = this.map[k];
      if (!e) return null;
      return { now: e.now, mean: e.mean, min: e.min, max: e.max, sd: e.n > 1 ? Math.sqrt(e.m2 / (e.n - 1)) : 0, n: e.n };
    }
  }

  /* Iterative Cooley-Tukey Radix-2 FFT */
  function fftReal(signal, windowName = "hann") {
    let N = 1;
    while (N * 2 <= signal.length && N < 4096) N <<= 1;
    if (N < 64) return null;
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    let winSum = 0;
    for (let i = 0; i < N; i++) {
      let w = 1;
      const a = (2 * Math.PI * i) / (N - 1);
      if (windowName === "hann") w = 0.5 * (1 - Math.cos(a));
      else if (windowName === "hamming") w = 0.54 - 0.46 * Math.cos(a);
      else if (windowName === "blackman") w = 0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a);
      re[i] = signal[i] * w;
      winSum += w;
    }

    // Bit-reversal permutation
    for (let i = 1, j = 0; i < N; i++) {
      let bit = N >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; }
    }

    for (let len = 2; len <= N; len <<= 1) {
      const ang = -2 * Math.PI / len;
      const wlenR = Math.cos(ang), wlenI = Math.sin(ang);
      for (let i = 0; i < N; i += len) {
        let wr = 1, wi = 0;
        const half = len >> 1;
        for (let j = 0; j < half; j++) {
          const uR = re[i + j], uI = im[i + j];
          const vR = re[i + j + half] * wr - im[i + j + half] * wi;
          const vI = re[i + j + half] * wi + im[i + j + half] * wr;
          re[i + j] = uR + vR; im[i + j] = uI + vI;
          re[i + j + half] = uR - vR; im[i + j + half] = uI - vI;
          const nwr = wr * wlenR - wi * wlenI;
          wi = wr * wlenI + wi * wlenR;
          wr = nwr;
        }
      }
    }

    const bins = N >> 1;
    const dbv = new Float32Array(bins);
    const scale = 2 / winSum;
    for (let k = 0; k < bins; k++) {
      const mag = Math.hypot(re[k], im[k]) * scale * (k === 0 ? 0.5 : 1);
      const vrms = mag / Math.SQRT2;
      dbv[k] = 20 * Math.log10(Math.max(vrms, 1e-6));
    }
    return { N, bins, dbv };
  }

  function findPeaks(dbv, rateHz, N, count = 8) {
    const df = rateHz / N;
    const raw = [];
    for (let k = 2; k < dbv.length - 2; k++) {
      if (dbv[k] > dbv[k - 1] && dbv[k] >= dbv[k + 1] && dbv[k] > dbv[k - 2] && dbv[k] > dbv[k + 2]) {
        raw.push({ k, freqHz: k * df, db: dbv[k] });
      }
    }
    raw.sort((a, b) => b.db - a.db);
    const picked = [];
    for (const p of raw) {
      if (picked.every(q => Math.abs(q.k - p.k) >= 3)) picked.push(p);
      if (picked.length >= count) break;
    }
    const f0 = picked.length ? picked[0].freqHz : 0;
    const d0 = picked.length ? picked[0].db : 0;
    return picked.map((p, idx) => {
      const ratio = f0 > 0 ? p.freqHz / f0 : 0;
      const round = Math.round(ratio);
      const label = idx === 0 ? "H1" : (round >= 2 && round <= 15 && Math.abs(ratio - round) < 0.08 ? `H${round}` : `#${idx + 1}`);
      return { ...p, relDb: p.db - d0, label };
    });
  }

  function buildFrameCsv(frame) {
    const m = frame.meta;
    const modes = ["Auto", "Normal", "Single"];
    const vpc = (m.vdivMv / 25000) * (m.probeX10 ? 10 : 1);
    const lines = [
      "# DSO-510 OpenOSC Web Studio",
      `# sample_rate_hz=${m.rateHz}`,
      `# volts_per_div=${(m.vdivMv * 1e-3 * (m.probeX10 ? 10 : 1)).toFixed(4)}`,
      `# coupling=${m.couplingDc ? "DC" : "AC"}`,
      `# probe=${m.probeX10 ? 10 : 1}`,
      `# trigger=${modes[m.trigMode] || "Auto"},${m.edge ? "falling" : "rising"},${((m.trigLevelCode - m.zeroCode) * vpc).toFixed(4)}`,
      `# trigger_index=${m.trigIndex}`,
      `# triggered=${m.triggered}`,
      `# cal=offset_pwm=${m.offsetPwm},volts_per_code=${vpc.toFixed(6)}`,
      "time_s,volts,adc_code"
    ];
    for (let i = 0; i < frame.samples.length; i++) {
      const t = (i - m.trigIndex) / m.rateHz;
      const c = frame.samples[i];
      lines.push(`${t.toFixed(9)},${((c - m.zeroCode) * vpc).toFixed(4)},${c}`);
    }
    return lines.join("\n") + "\n";
  }

  function parseCsvWaveform(text, name = "capture.csv") {
    const meta = {};
    const gaps = [];
    const timesArr = [];
    const voltsArr = [];
    let vmin = Infinity, vmax = -Infinity, vsum = 0;
    const lines = text.split(/\r?\n/);
    for (let li = 0; li < lines.length; li++) {
      const ln = lines[li].trim();
      if (!ln) continue;
      if (ln[0] === "#") {
        const g = ln.match(/^#\s*gap=(\d+)\s+samples\s+at\s+(\d+)/i);
        if (g) { gaps.push({ count: +g[1], at: +g[2] }); continue; }
        const eq = ln.indexOf("=");
        if (eq > 0) meta[ln.slice(1, eq).trim()] = ln.slice(eq + 1).trim();
        continue;
      }
      const c0 = ln.charCodeAt(0);
      // Skip header line like "time_s,volts,adc_code"
      if (!((c0 >= 48 && c0 <= 57) || c0 === 45 || c0 === 43 || c0 === 46)) continue;
      const parts = ln.split(",");
      if (parts.length < 2) continue;
      const t = Number(parts[0]);
      const v = Number(parts[1]);
      if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
      timesArr.push(t);
      voltsArr.push(v);
      if (v < vmin) vmin = v;
      if (v > vmax) vmax = v;
      vsum += v;
    }
    const n = voltsArr.length;
    if (!n) throw new Error("No waveform rows found in CSV file.");
    const times = Float64Array.from(timesArr);
    const volts = Float32Array.from(voltsArr);
    let rateHz = Number(meta.sample_rate_hz) || 0;
    if ((!Number.isFinite(rateHz) || rateHz <= 0) && n >= 2) {
      const dt = times[n - 1] - times[0];
      if (dt > 0) rateHz = (n - 1) / dt;
    }
    const duration = n >= 2 ? (times[n - 1] - times[0]) : 0;
    const kind = meta.volts_per_div ? "Scope Capture" : "Logger Log";
    return {
      name, kind, meta, gaps, times, volts,
      vmin, vmax, vmean: vsum / n, rateHz, duration
    };
  }

  function computeVoltMeasurements(volts, rateHz, s0 = 0, s1 = volts.length) {
    const start = Math.max(0, Math.floor(s0));
    const end = Math.min(volts.length, Math.max(start + 1, Math.floor(s1)));
    const n = end - start;
    if (!n || !rateHz) return null;
    let mn = Infinity, mx = -Infinity, sum = 0, sq = 0;
    for (let i = start; i < end; i++) {
      const v = volts[i];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
      sum += v;
      sq += v * v;
    }
    const mid = (mn + mx) / 2;
    const spanV = mx - mn;
    const hyst = Math.max(0.02, spanV * 0.08);
    const rises = [];
    let high = volts[start] > mid;
    for (let i = start + 1; i < end; i++) {
      const v = volts[i];
      if (!high && v > mid + hyst) { high = true; rises.push(i); }
      else if (high && v < mid - hyst) { high = false; }
    }
    let freq = NaN, period = NaN, dutyP = NaN, dutyN = NaN, widP = NaN, widN = NaN;
    let wSum = sum, wSq = sq, wN = n;
    if (rises.length >= 2) {
      const cStart = rises[0], cEnd = rises[rises.length - 1];
      const span = cEnd - cStart;
      const cycles = rises.length - 1;
      period = (span / cycles) / rateHz;
      freq = 1 / period;
      let hi = 0;
      wSum = 0; wSq = 0; wN = span;
      for (let i = cStart; i < cEnd; i++) {
        const v = volts[i];
        if (v >= mid) hi++;
        wSum += v; wSq += v * v;
      }
      dutyP = (hi / span) * 100;
      dutyN = 100 - dutyP;
      widP = period * (dutyP / 100);
      widN = period * (dutyN / 100);
    }
    const edges = computeEdgeTimes(volts, start, end, mn, mx, rateHz, 0.05);
    return {
      freq, period, dutyP, dutyN, widP, widN,
      rise: edges.rise, fall: edges.fall,
      vmax: mx, vmin: mn, vpp: spanV,
      vrms: Math.sqrt(Math.max(0, wSq / wN)),
      vavg: wSum / wN
    };
  }

  function downloadBlob(content, filename, mime = "text/plain") {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  global.DSODsp = { computeMeasurements, computeVoltMeasurements, StatsTracker, fftReal, findPeaks, buildFrameCsv, parseCsvWaveform, downloadBlob };
})(window);
