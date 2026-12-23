/* open-dso510 Web Studio — zero-dependency controller inspired by labeth/open-dso */
(function () {
  "use strict";
  const P = window.DSOProto;
  const D = window.DSODsp;
  const $ = (id) => document.getElementById(id);

  /* ---- Application state ---- */
  const state = {
    tdiv: 12,            // 500 us/div
    vdiv: 5,             // 500 mV/div
    offset: -100,        // put 0 V near bottom for 0..3 V generator waves
    trigLevel: 65,       // ~1.5 V
    trigPos: 150,        // 0..299 (center = 150)
    run: true,
    couplingDc: true,
    probeX10: false,
    trigMode: 0,         // 0=Auto, 1=Normal, 2=Single
    edge: 0,             // 0=Rising, 1=Falling
    uncal: false,
    zeroed: true,
    battPct: 100,
    persist: 0,          // 0=Off, 1=500ms, 2=1s, 3=Inf
    gen: { on: true, wave: 1, fine: false, dutyPct: 50, ampDv: 20, offsetDv: 15, dcDv: 15, freqHz: 1000 },
  };

  let mode = "demo";     // "demo" | "live"
  let remoteCtrl = true; // cleared if older firmware rejects STATE?
  let fwVersion = "?";
  let serialLink = null;
  let activeTab = "scope";
  let frozen = false;
  let showCursors = false;
  let curA = 0.25, curB = 0.75;   // fractional 0..1 across current viewport
  let viewStart = 0, viewFrac = 0.25; // default to 1x 10-div screen (1/4 of 4-screen capture)
  let userZoomed = false;
  let currentFrame = null;
  let heldFrame = null;
  let lastMeas = null;
  let frameCount = 0;
  let demoTimer = null;
  const persistCanvas = document.createElement("canvas");
  let persistKey = "";
  let persistLastMs = 0;
  let persistDirty = false;
  let fftWindow = "hann";
  let stats = new D.StatsTracker();
  let lastFft = null;

  // Logger state
  let logSwitchTimer = null;
  let lastLogDraw = 0;
  const logState = {
    active: false, rateHz: 100000, windowSec: 5,
    samples: new Float32Array(0), times: new Float64Array(0),
    count: 0, dropped: 0, recording: false, csvLines: [],
    meta: null, vmin: Infinity, vmax: -Infinity, vsum: 0, vmean: 0, nextIndex: 0, ring: []
  };

  // CSV Viewer state
  const viewer = {
    name: "", size: 0, kind: "", meta: {}, gaps: [],
    times: null, volts: null, vmin: 0, vmax: 0, vmean: 0,
    rateHz: 0, duration: 0, start: 0, frac: 1, lastMeas: null
  };

  /* ---- Helpers ---- */
  let toastTimer = null;
  function toast(msg, ms = 2200) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
  }

  let safetyTimer = null;
  let safetyHovered = false;
  function showSafetyBanner(ms = 2000) {
    const el = $("safetyBanner");
    if (!el) return;
    el.classList.remove("hidden");
    clearTimeout(safetyTimer);
    if (!safetyHovered) {
      safetyTimer = setTimeout(() => { if (!safetyHovered) el.classList.add("hidden"); }, ms);
    }
  }

  function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function vpcOf(s = state) { return (P.VDIV_MV[s.vdiv] / (P.CODES_PER_DIV * 1000)) * (s.probeX10 ? 10 : 1); }
  function codeToVolts(c, s = state) { return (c - (P.ADC_CENTER + s.offset)) * vpcOf(s); }
  function voltsToCode(v, s = state) {
    const c = Math.round(P.ADC_CENTER + s.offset + v / vpcOf(s));
    return Math.max(0, Math.min(255, c));
  }

  function canMutate() {
    if (mode === "live" && !remoteCtrl) {
      toast("View/log-only firmware — flash new .bin for remote control", 3000);
      syncUI();
      return false;
    }
    return true;
  }

  async function sendCmd(cmd, core = false) {
    if (mode !== "live" || !serialLink) return;
    if (!core && !remoteCtrl) return;
    try { await serialLink.send(cmd); } catch (e) { toast("Send failed: " + e.message); }
  }

  /* ---- Populate static dropdowns ---- */
  function initSelectors() {
    const selT = $("selTdiv");
    P.TDIV_NS.forEach((ns, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = P.fmtTdiv(ns) + "/div";
      selT.appendChild(o);
    });
    const selV = $("selVdiv");
    P.VDIV_MV.forEach((_, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      selV.appendChild(o);
    });
    refreshVdivOptions();
  }

  function refreshVdivOptions() {
    const selV = $("selVdiv");
    Array.from(selV.options).forEach((o, i) => {
      o.textContent = P.fmtVdiv(P.VDIV_MV[i], state.probeX10) + "/div";
    });
  }

  function updateStateChip() {
    const f = heldFrame || currentFrame;
    const chip = $("stateChip");
    if (frozen) { chip.className = "state-chip stopped"; $("stateLabel").textContent = "Frozen"; }
    else if (!state.run) { chip.className = "state-chip stopped"; $("stateLabel").textContent = "Stopped"; }
    else {
      chip.className = "state-chip";
      if (f && f.meta.triggered) $("stateLabel").textContent = "Running · triggered";
      else if (state.trigMode === 1) $("stateLabel").textContent = "Armed · normal";
      else if (state.trigMode === 2) $("stateLabel").textContent = "Armed · single";
      else $("stateLabel").textContent = "Running · auto";
    }
  }

  /* ---- Sync controls from `state` ---- */
  function syncUI() {
    refreshVdivOptions();
    $("selTdiv").value = String(state.tdiv);
    $("selVdiv").value = String(state.vdiv);
    $("selTrigMode").value = String(state.trigMode);
    $("btnRunStop").textContent = state.run ? "Stop" : "Run";
    $("btnRunStop").className = state.run ? "run-on" : "danger";
    $("btnCh1Badge").textContent = state.couplingDc ? "DC" : "AC";
    $("btnProbe").textContent = state.probeX10 ? "10×" : "1×";
    $("btnProbe").className = state.probeX10 ? "on" : "";
    $("btnEdgeRise").className = state.edge === 0 ? "on" : "";
    $("btnEdgeFall").className = state.edge === 1 ? "on" : "";
    const tv = codeToVolts(state.trigLevel);
    if (document.activeElement !== $("inpTrigLvl")) $("inpTrigLvl").value = tv.toFixed(2);
    $("btnGenQuick").textContent = state.gen.on ? "GEN ON" : "GEN OFF";
    $("btnGenQuick").className = state.gen.on ? "gen-on" : "";
    if ($("selPersist")) {
      $("selPersist").value = String(state.persist);
      $("selPersist").classList.toggle("on", state.persist > 0);
    }
    if ($("btnPersistClr")) $("btnPersistClr").classList.toggle("hidden", state.persist === 0);

    const trigStr = `CH1 ${state.edge ? "↘" : "↗"} ${P.fmtSI(tv, "V", 3)}`;
    $("tbTrigBadge").textContent = trigStr;
    $("tbTdiv").textContent = `${P.fmtTdiv(P.TDIV_NS[state.tdiv])}/div`;
    const rc = P.rateForTdivNs(P.TDIV_NS[state.tdiv]);
    $("tbRate").textContent = P.fmtSI(rc.rateHz, "S/s", 3, true);
    $("unitTR").textContent = `CH1 · ${state.couplingDc ? "DC" : "AC"} · ${state.probeX10 ? "10×" : "1×"}`;
    $("tkBatt").textContent = `BAT ${state.battPct}%`;
    $("tkBatt").className = state.battPct <= 20 ? "err-c" : (state.battPct <= 40 ? "c1" : "ok-c");

    updateStateChip();

    syncInspectorValues();
    updateMarkers();
  }

  /* ---- Inspector Panes per tab ---- */
  function makePane(id, title, sub, bodyHtml, collapsed = false) {
    const div = document.createElement("div");
    div.className = "pane" + (collapsed ? " collapsed" : "");
    div.dataset.pane = id;
    div.innerHTML = `<div class="ph"><span>${title}</span><span class="sub">${sub || ""}</span></div><div class="pb">${bodyHtml}</div>`;
    div.querySelector(".ph").addEventListener("click", () => div.classList.toggle("collapsed"));
    return div;
  }

  function renderInspector() {
    const insp = $("inspector");
    insp.innerHTML = "";
    const lp = $("lowerPanel");
    if (activeTab === "scope") {
      lp.classList.add("hidden");
      lp.classList.remove("tall");
      insp.appendChild(makePane("trig", "Trigger", `${P.TRIG_MODES[state.trigMode]} · ${state.edge ? "Falling" : "Rising"}`, `
        <div class="row"><label for="iTrigMode">Mode</label><select id="iTrigMode"><option value="0">Auto</option><option value="1">Normal</option><option value="2">Single</option></select></div>
        <div class="row"><label>Edge</label><div class="seg"><button id="iEdgeR">Rising ↗</button><button id="iEdgeF">Falling ↘</button></div></div>
        <div class="row"><label for="iTrigRange">Level</label><input id="iTrigRange" type="range" min="0" max="255" /><span id="iTrigVal" class="mono" style="width:54px;text-align:right"></span></div>
        <div class="row"><label for="iPosRange">Position</label><input id="iPosRange" type="range" min="0" max="299" /><span id="iPosVal" class="mono" style="width:54px;text-align:right"></span></div>
      `));
      insp.appendChild(makePane("vert", "Vertical (CH1)", P.fmtVdiv(P.VDIV_MV[state.vdiv], state.probeX10) + "/div", `
        <div class="row"><label>Coupling</label><div class="seg"><button id="iCplDc">DC</button><button id="iCplAc">AC</button></div></div>
        <div class="row"><label>Probe</label><div class="seg"><button id="iPrb1">1×</button><button id="iPrb10">10×</button></div></div>
        <div class="row"><label for="iOffRange">Offset</label><input id="iOffRange" type="range" min="-100" max="100" /><button id="iOffZero" class="small">0</button></div>
        <div class="row"><label>Zero Cal</label><button id="iAutozero" class="small">Run Auto-Zero</button></div>
      `));
      insp.appendChild(makePane("meas", "Measurements", "This capture", `<table class="data" id="iMeasTable"><tbody></tbody></table>`));
      insp.appendChild(makePane("genq", "Signal Generator", state.gen.on ? "ON" : "OFF", `
        <div class="row"><span class="lbl">Output</span><button id="iGenOn" class="small">ON</button></div>
        <div class="row"><label for="iGenWave">Wave</label><select id="iGenWave">${P.WAVE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join("")}</select></div>
        <div class="row"><label for="iGenFreq">Freq (Hz)</label><input id="iGenFreq" type="number" min="1" max="50000" step="1" style="width:94px" /></div>
        <div class="row"><label for="iGenAmp">Amp (Vpp)</label><input id="iGenAmp" type="number" min="0.1" max="3.0" step="0.1" /></div>
      `, false));
      insp.appendChild(makePane("keys", "Remote Hardware Keys", "DSO-510", `
        <div class="hw-keys">
          <button data-hwk="5">AUTO</button>
          <button data-hwk="4">MODE</button>
          <button data-hwk="2">▲</button>
          <button data-hwk="3">▼</button>
          <button data-hwk="8">◄</button>
          <button data-hwk="7">OK</button>
          <button data-hwk="6">►</button>
          <button data-hwk="1">RUN</button>
        </div>
        <div class="hw-note">Mirrors front-panel buttons directly on the scope (Power key blocked over USB for safety).</div>
      `, true));
      bindScopeInspector();
    } else if (activeTab === "fft") {
      lp.classList.remove("hidden");
      lp.classList.remove("tall");
      $("lowerTitle").textContent = "TIME TRACE";
      $("lowerBody").innerHTML = `<canvas id="timeSubCanvas"></canvas>`;
      insp.appendChild(makePane("fftcfg", "FFT Settings", "Radix-2", `
        <div class="row"><label for="iFftWin">Window</label><select id="iFftWin">
          <option value="hann">Hann</option><option value="hamming">Hamming</option>
          <option value="blackman">Blackman</option><option value="rect">Rectangular</option>
        </select></div>
        <div class="row"><label>Bins</label><span id="iFftBins" class="mono dim">—</span></div>
        <div class="row"><label>Resolution</label><span id="iFftDf" class="mono dim">—</span></div>
      `));
      insp.appendChild(makePane("peaks", "Detected Peaks", "Top 8", `<table class="data" id="iPeakTable"><thead><tr><th>Har</th><th>Freq</th><th>Level</th><th>Rel</th></tr></thead><tbody></tbody></table>`));
      $("iFftWin").value = fftWindow;
      $("iFftWin").addEventListener("change", (e) => { fftWindow = e.target.value; drawAll(); });
    } else if (activeTab === "measure") {
      lp.classList.remove("hidden");
      lp.classList.add("tall");
      $("lowerTitle").textContent = "STATISTICS (ALL 12 MEASUREMENTS)";
      $("lowerSub").textContent = "";
      $("lowerBody").innerHTML = `<table class="data" id="statTable"><thead><tr><th>Metric</th><th>Now</th><th>Mean</th><th>Min</th><th>Max</th><th style="text-transform:none">σ</th><th>N</th></tr></thead><tbody></tbody></table>`;
      insp.appendChild(makePane("cur", "Cursors", showCursors ? "ON" : "OFF", `
        <div class="row"><label>Enabled</label><button id="iCurTog" class="small">${showCursors ? "Hide" : "Show"}</button></div>
        <div class="row"><label>Cursor A</label><span id="iCurA" class="mono">—</span></div>
        <div class="row"><label>Cursor B</label><span id="iCurB" class="mono">—</span></div>
        <div class="row"><label>Δt</label><span id="iCurDt" class="mono trig-c">—</span></div>
        <div class="row"><label>1 / Δt</label><span id="iCurF" class="mono cyan-c">—</span></div>
        <div class="row"><label>ΔV (at A→B)</label><span id="iCurDv" class="mono c1">—</span></div>
      `));
      insp.appendChild(makePane("statctl", "Statistics", "Running", `
        <div class="row"><label>History</label><button id="iStatReset" class="small danger">Reset Statistics</button></div>
      `));
      $("iCurTog").addEventListener("click", () => { showCursors = !showCursors; $("btnCursors").classList.toggle("on", showCursors); renderInspector(); updateMarkers(); drawAll(); });
      $("iStatReset").addEventListener("click", () => { stats.reset(); renderStatsTable(); toast("Statistics reset"); });
    } else if (activeTab === "gen") {
      lp.classList.add("hidden");
      lp.classList.remove("tall");
      insp.appendChild(makePane("genfull", "Function Generator", "0–50 kHz · DAC1", `
        <canvas id="genPreview" class="gen-preview"></canvas>
        <div class="row"><span class="lbl">Output</span><button id="gOn" class="small">ON</button></div>
        <div class="row"><label for="gWave">Waveform</label><select id="gWave">${P.WAVE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join("")}</select></div>
        <div class="row"><label for="gFreq">Frequency</label><div class="val-group"><input id="gFreq" type="number" min="1" max="50000" step="1" style="width:94px" /><span class="dim mono">Hz</span></div></div>
        <div class="row"><label>Quick Freq</label><div class="seg">
          <button data-gf="100" class="small">100</button><button data-gf="1000" class="small">1k</button>
          <button data-gf="10000" class="small">10k</button><button data-gf="50000" class="small">50k</button>
        </div></div>
        <div class="row"><label for="gAmp">Amplitude</label><input id="gAmp" type="range" min="1" max="30" /><span id="gAmpV" class="mono" style="width:52px;text-align:right"></span></div>
        <div class="row"><label for="gOff">Offset / DC</label><input id="gOff" type="range" min="0" max="31" /><span id="gOffV" class="mono" style="width:52px;text-align:right"></span></div>
        <div class="row"><label for="gDuty">Duty (Sq)</label><input id="gDuty" type="range" min="1" max="99" /><span id="gDutyV" class="mono" style="width:44px;text-align:right"></span></div>
        <div class="hw-note">Output appears on the top-edge <strong>DDS</strong> MCX jack (0.0–3.1 V max). Runs concurrently with scope captures.</div>
      `));
      bindGenInspector();
      drawGenPreview();
    } else if (activeTab === "logger") {
      lp.classList.remove("hidden");
      lp.classList.remove("tall");
      $("lowerTitle").textContent = "CONTINUOUS STREAM LOGGER";
      $("lowerSub").textContent = "";
      $("lowerBody").innerHTML = `<div style="padding:10px;display:flex;gap:20px;flex-wrap:wrap;font-family:var(--mono);font-size:12px" id="logSummary"></div>`;
      insp.appendChild(makePane("logctl", "USB Logger", "Gap-free up to 500 kS/s", `
        <div class="row"><label for="lRate">Sample Rate</label><select id="lRate">${P.LOG_RATES.map(r => `<option value="${r}">${P.fmtSI(r, "S/s", 3, true)}</option>`).join("")}</select></div>
        <div class="row"><label for="lWin">Window</label><select id="lWin"><option value="1">1 s</option><option value="5">5 s</option><option value="10">10 s</option><option value="30">30 s</option><option value="60">60 s</option></select></div>
        <div class="row"><button id="lStart" style="flex:1" class="run-on">${logState.active ? "Stop Logger" : "Start Logger"}</button></div>
        <div class="row"><span class="lbl">Record CSV</span><div class="val-group"><button id="lRec" class="small ${logState.recording ? "danger" : ""}">${logState.recording ? "Stop & Save" : "Start Recording"}</button><button id="lOpenViewer" class="small" ${logState.csvLines.length > 3 ? "" : "disabled"}>Open Last</button></div></div>
        <div class="hw-note">Streams continuously from the DSO-510 over USB CDC (requires live USB connection; demo mode simulates data).</div>
      `));
      $("lRate").value = String(logState.rateHz);
      $("lWin").value = String(logState.windowSec);
      $("lRate").addEventListener("change", (e) => { logState.rateHz = +e.target.value; updateLogSummary(); });
      $("lWin").addEventListener("change", (e) => { logState.windowSec = +e.target.value; drawAll(); });
      $("lStart").addEventListener("click", toggleLogger);
      $("lRec").addEventListener("click", toggleLogRecord);
      $("lOpenViewer").addEventListener("click", () => { loadLastLoggerCsv(); switchTab("viewer"); });
      updateLogSummary();
    } else if (activeTab === "viewer") {
      lp.classList.remove("hidden");
      lp.classList.remove("tall");
      $("lowerTitle").textContent = "CSV RECORDING SUMMARY";
      $("lowerSub").textContent = viewer.name ? `${viewer.name} · ${viewer.kind}` : "no file loaded";
      $("lowerBody").innerHTML = `<div class="viewer-summary" id="viewerSummary"></div>`;
      insp.appendChild(makePane("vfile", "CSV File", viewer.name ? viewer.kind : "Offline", `
        <div class="row"><button id="vOpen" style="flex:1" class="on">Open CSV File</button><button id="vClear" class="small" ${viewer.volts ? "" : "disabled"}>Clear</button></div>
        <div class="row"><button id="vLoadLog" style="flex:1" ${logState.csvLines.length > 3 ? "" : "disabled"}>Load Last Logger CSV</button></div>
        <div id="vMeta" class="viewer-meta">Drop a DSO-510 <code>CAPxxxx.CSV</code>, captured CSV, or Logger CSV anywhere on the plot. Everything stays locally inside your browser.</div>
      `));
      insp.appendChild(makePane("vzoom", "Zoom & View", viewer.volts ? `${(1 / Math.max(0.0005, viewer.frac)).toFixed(1)}×` : "1.0×", `
        <div class="row"><div class="seg" style="flex:1"><button id="vZoomIn" style="flex:1">Zoom +</button><button id="vZoomOut" style="flex:1">Zoom −</button><button id="vFit" style="flex:1">Fit All</button></div></div>
        <div class="row"><button id="vPanL" class="small" style="flex:1">◀ Pan</button><button id="vPanR" class="small" style="flex:1">Pan ▶</button></div>
        <div class="hw-note">Drag the <strong>REC</strong> bar to pan, scroll wheel to zoom, and click <strong>Cursors</strong> above for A→B timing and voltage deltas.</div>
      `));
      insp.appendChild(makePane("vmeas", "Window Measurements", "Visible range", `<table class="data" id="vMeasTable"><tbody></tbody></table>`));
      $("vOpen").addEventListener("click", () => $("csvFileInput").click());
      $("vClear").addEventListener("click", () => {
        viewer.name = ""; viewer.size = 0; viewer.kind = ""; viewer.meta = {}; viewer.gaps = [];
        viewer.times = null; viewer.volts = null; viewer.start = 0; viewer.frac = 1; viewer.lastMeas = null;
        renderInspector(); drawAll();
      });
      $("vLoadLog").addEventListener("click", () => loadLastLoggerCsv());
      $("vZoomIn").addEventListener("click", () => zoomViewer(0.5));
      $("vZoomOut").addEventListener("click", () => zoomViewer(2.0));
      $("vFit").addEventListener("click", () => { viewer.start = 0; viewer.frac = 1; drawAll(); });
      $("vPanL").addEventListener("click", () => panViewer(-0.25));
      $("vPanR").addEventListener("click", () => panViewer(0.25));
      updateViewerMeta();
    }
    syncInspectorValues();
    renderMeasTables();
  }

  function bindScopeInspector() {
    $("iTrigMode").addEventListener("change", (e) => setTrigMode(+e.target.value));
    $("iEdgeR").addEventListener("click", () => setEdge(0));
    $("iEdgeF").addEventListener("click", () => setEdge(1));
    $("iTrigRange").addEventListener("input", (e) => setTrigLevel(+e.target.value));
    $("iPosRange").addEventListener("input", (e) => setTrigPos(+e.target.value));
    $("iCplDc").addEventListener("click", () => setCoupling(true));
    $("iCplAc").addEventListener("click", () => setCoupling(false));
    $("iPrb1").addEventListener("click", () => setProbe(false));
    $("iPrb10").addEventListener("click", () => setProbe(true));
    $("iOffRange").addEventListener("input", (e) => setOffset(+e.target.value));
    $("iOffZero").addEventListener("click", () => setOffset(0));
    $("iAutozero").addEventListener("click", () => {
      if (mode === "live") { if (!canMutate()) return; sendCmd("AUTOZERO"); toast("Auto-zero started on scope..."); }
      else { setOffset(0); toast("Demo: zeroed"); }
    });
    $("iGenOn").addEventListener("click", () => setGen({ on: !state.gen.on }));
    $("iGenWave").addEventListener("change", (e) => setGen({ wave: +e.target.value }));
    $("iGenFreq").addEventListener("change", (e) => setGen({ freqHz: Math.max(1, Math.min(50000, Math.round(+e.target.value || 1000))) }));
    $("iGenAmp").addEventListener("change", (e) => setGen({ ampDv: Math.max(1, Math.min(30, Math.round((+e.target.value || 1) * 10))) }));
    document.querySelectorAll("[data-hwk]").forEach(btn => {
      btn.addEventListener("click", () => {
        const k = +btn.dataset.hwk;
        if (mode === "live") { if (!canMutate()) return; sendCmd(`KEY ${k}`); }
        else toast(`Demo: hardware key #${k}`);
      });
    });
  }

  function bindGenInspector() {
    $("gOn").addEventListener("click", () => setGen({ on: !state.gen.on }));
    $("gWave").addEventListener("change", (e) => setGen({ wave: +e.target.value }));
    $("gFreq").addEventListener("change", (e) => setGen({ freqHz: Math.max(1, Math.min(50000, Math.round(+e.target.value || 1000))) }));
    $("gAmp").addEventListener("input", (e) => setGen({ ampDv: +e.target.value }));
    $("gOff").addEventListener("input", (e) => setGen(state.gen.wave === 4 ? { dcDv: +e.target.value } : { offsetDv: +e.target.value }));
    $("gDuty").addEventListener("input", (e) => setGen({ dutyPct: +e.target.value }));
    document.querySelectorAll("[data-gf]").forEach(b => b.addEventListener("click", () => setGen({ freqHz: +b.dataset.gf })));
  }

  function syncInspectorValues() {
    const setSub = (pane, text) => {
      const el = document.querySelector(`[data-pane="${pane}"] .ph .sub`);
      if (el) el.textContent = text;
    };
    setSub("trig", `${P.TRIG_MODES[state.trigMode]} · ${state.edge ? "Falling" : "Rising"}`);
    setSub("vert", P.fmtVdiv(P.VDIV_MV[state.vdiv], state.probeX10) + "/div");
    setSub("genq", state.gen.on ? "ON" : "OFF");
    setSub("cur", showCursors ? "ON" : "OFF");
    if ($("iTrigMode")) {
      $("iTrigMode").value = String(state.trigMode);
      $("iEdgeR").className = state.edge === 0 ? "on" : "";
      $("iEdgeF").className = state.edge === 1 ? "on" : "";
      $("iTrigRange").value = String(state.trigLevel);
      $("iTrigVal").textContent = P.fmtSI(codeToVolts(state.trigLevel), "V", 2);
      $("iPosRange").value = String(state.trigPos);
      $("iPosVal").textContent = `${Math.round(state.trigPos / 299 * 100)}%`;
      $("iCplDc").className = state.couplingDc ? "on" : "";
      $("iCplAc").className = !state.couplingDc ? "on" : "";
      $("iPrb1").className = !state.probeX10 ? "on" : "";
      $("iPrb10").className = state.probeX10 ? "on" : "";
      $("iOffRange").value = String(state.offset);
      $("iGenOn").textContent = state.gen.on ? "ON" : "OFF";
      $("iGenOn").className = state.gen.on ? "small gen-on" : "small";
      $("iGenWave").value = String(state.gen.wave);
      if (document.activeElement !== $("iGenFreq")) $("iGenFreq").value = String(state.gen.freqHz);
      if (document.activeElement !== $("iGenAmp")) $("iGenAmp").value = (state.gen.ampDv / 10).toFixed(1);
    }
    if ($("gOn")) {
      $("gOn").textContent = state.gen.on ? "ON" : "OFF";
      $("gOn").className = state.gen.on ? "small gen-on" : "small";
      $("gWave").value = String(state.gen.wave);
      if (document.activeElement !== $("gFreq")) $("gFreq").value = String(state.gen.freqHz);
      $("gAmp").value = String(state.gen.ampDv);
      $("gAmpV").textContent = (state.gen.ampDv / 10).toFixed(1) + " V";
      const ov = state.gen.wave === 4 ? state.gen.dcDv : state.gen.offsetDv;
      $("gOff").value = String(ov);
      $("gOffV").textContent = (ov / 10).toFixed(1) + " V";
      $("gDuty").value = String(state.gen.dutyPct);
      $("gDuty").disabled = state.gen.wave !== 1;
      $("gDutyV").textContent = state.gen.dutyPct + "%";
      drawGenPreview();
    }
  }

  function clearPersist() {
    const pctx = persistCanvas.getContext("2d");
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    pctx.clearRect(0, 0, persistCanvas.width, persistCanvas.height);
    persistLastMs = 0;
    persistDirty = false;
  }

  function setPersist(m) {
    m = Math.max(0, Math.min(3, Math.round(m)));
    if (m !== state.persist) clearPersist();
    state.persist = m;
    sendCmd(`PERSIST ${m}`);
    syncUI();
    drawAll();
  }

  /* ---- State Mutators (sync both UI and real hardware) ---- */
  function setRun(on) { if (!canMutate()) return; state.run = !!on; sendCmd(`RUN ${state.run ? 1 : 0}`); syncUI(); drawAll(); }
  function setTdiv(i) { if (!canMutate()) return; i = Math.max(0, Math.min(P.TDIV_NS.length - 1, i)); state.tdiv = i; clearPersist(); sendCmd(`TDIV ${i}`); syncUI(); }
  function setVdiv(i) {
    if (!canMutate()) return;
    i = Math.max(0, Math.min(P.VDIV_MV.length - 1, i));
    const zero = P.ADC_CENTER + state.offset;
    const rel = (state.trigLevel - zero) * P.VDIV_MV[state.vdiv];
    state.trigLevel = Math.max(0, Math.min(255, Math.round(zero + rel / P.VDIV_MV[i])));
    state.vdiv = i; clearPersist();
    sendCmd(`VDIV ${i}`); syncUI();
  }
  function setOffset(v) {
    if (!canMutate()) return;
    v = Math.max(-100, Math.min(100, Math.round(v)));
    const d = v - state.offset;
    state.offset = v;
    state.trigLevel = Math.max(0, Math.min(255, state.trigLevel + d));
    sendCmd(`OFF ${v}`); syncUI(); drawAll();
  }
  function setCoupling(dc) { if (!canMutate()) return; state.couplingDc = !!dc; sendCmd(`CPL ${dc ? 1 : 0}`); syncUI(); }
  function setProbe(x10) { if (!canMutate()) return; state.probeX10 = !!x10; sendCmd(`PROBE ${x10 ? 1 : 0}`); syncUI(); drawAll(); }
  function setTrigMode(m) { if (!canMutate()) return; state.trigMode = m; sendCmd(`TMODE ${m}`); syncUI(); }
  function setEdge(e) { if (!canMutate()) return; state.edge = e ? 1 : 0; sendCmd(`EDGE ${state.edge}`); syncUI(); }
  function setTrigLevel(c) { if (!canMutate()) return; c = Math.max(0, Math.min(255, Math.round(c))); state.trigLevel = c; sendCmd(`TLVL ${c}`); syncUI(); drawAll(); }
  function setTrigPos(p) { if (!canMutate()) return; p = Math.max(0, Math.min(299, Math.round(p))); state.trigPos = p; sendCmd(`TPOS ${p}`); syncUI(); drawAll(); }
  function setGen(patch) {
    if (!canMutate()) return;
    Object.assign(state.gen, patch);
    if (patch.on !== undefined) sendCmd(`GON ${state.gen.on ? 1 : 0}`);
    if (patch.wave !== undefined) sendCmd(`GWAVE ${state.gen.wave}`);
    if (patch.freqHz !== undefined) sendCmd(`GFREQ ${state.gen.freqHz}`);
    if (patch.ampDv !== undefined) sendCmd(`GAMP ${state.gen.ampDv}`);
    if (patch.offsetDv !== undefined) sendCmd(`GOFF ${state.gen.offsetDv}`);
    if (patch.dcDv !== undefined) sendCmd(`GDC ${state.gen.dcDv}`);
    if (patch.dutyPct !== undefined) sendCmd(`GDUTY ${state.gen.dutyPct}`);
    syncUI();
  }

  /* ---- Logger controls ---- */
  function toggleLogger() {
    clearTimeout(logSwitchTimer);
    logState.active = !logState.active;
    if (logState.active) {
      logState.samples = new Float32Array(0);
      logState.count = 0; logState.dropped = 0; logState.nextIndex = 0;
      logState.vmin = Infinity; logState.vmax = -Infinity; logState.vsum = 0; logState.vmean = 0;
      logState.ring = [];
      if (mode === "live") {
        sendCmd("STOP", true);
        logSwitchTimer = setTimeout(() => {
          if (logState.active && mode === "live") sendCmd(`LOG ${logState.rateHz}`, true);
        }, 60);
      }
      toast(`Logger started @ ${P.fmtSI(logState.rateHz, "S/s", 3, true)}`);
    } else {
      if (mode === "live") {
        sendCmd("STOP", true);
        logSwitchTimer = setTimeout(() => {
          if (!logState.active && mode === "live") sendCmd("FRAMES", true);
        }, 60);
      }
      toast("Logger stopped");
    }
    if ($("lStart")) {
      $("lStart").textContent = logState.active ? "Stop Logger" : "Start Logger";
      $("lStart").className = logState.active ? "danger" : "run-on";
    }
    updateLogSummary();
    drawAll();
  }

  function toggleLogRecord() {
    if (!logState.recording) {
      logState.recording = true;
      logState.csvLines = [
        "# DSO-510 OpenOSC Web Studio (PC log)",
        `# sample_rate_hz=${logState.rateHz}`,
        "time_s,volts,adc_code"
      ];
      $("expLogCsv").disabled = false;
      toast("Recording logger samples...");
    } else {
      logState.recording = false;
      D.downloadBlob(logState.csvLines.join("\n") + "\n", `dso510_log_${Date.now()}.csv`, "text/csv");
      if ($("lOpenViewer")) $("lOpenViewer").disabled = logState.csvLines.length <= 3;
      toast("Logger CSV saved — click Open Last to view it", 3200);
    }
    if ($("lRec")) {
      $("lRec").textContent = logState.recording ? "Stop & Save" : "Start Recording";
      $("lRec").className = logState.recording ? "small danger" : "small";
    }
  }

  function updateLogSummary() {
    const el = $("logSummary");
    if (!el) return;
    el.innerHTML = `
      <div><span class="muted">RATE</span><div class="cyan-c">${P.fmtSI(logState.rateHz, "S/s", 3, true)}</div></div>
      <div><span class="muted">SAMPLES</span><div>${logState.count.toLocaleString()}</div></div>
      <div><span class="muted">DROPPED</span><div class="${logState.dropped ? "err-c" : "ok-c"}">${logState.dropped}</div></div>
      <div><span class="muted">MIN</span><div>${Number.isFinite(logState.vmin) ? P.fmtSI(logState.vmin, "V", 3) : "—"}</div></div>
      <div><span class="muted">MAX</span><div>${Number.isFinite(logState.vmax) ? P.fmtSI(logState.vmax, "V", 3) : "—"}</div></div>
      <div><span class="muted">MEAN</span><div class="c1">${logState.count ? P.fmtSI(logState.vmean, "V", 3) : "—"}</div></div>
    `;
  }

  /* ---- Measurements & Stats tables ---- */
  const MEAS_KEYS = [
    ["Freq", "freq", "Hz"], ["Period", "period", "s"], ["Duty+", "dutyP", "%"], ["Duty-", "dutyN", "%"],
    ["Width+", "widP", "s"], ["Width-", "widN", "s"], ["Vmax", "vmax", "V"], ["Vmin", "vmin", "V"],
    ["Vpp", "vpp", "V"], ["Vampl", "vampl", "V"], ["Vrms", "vrms", "V"], ["Vavg", "vavg", "V"]
  ];

  function fmtMeasVal(v, unit) {
    if (!Number.isFinite(v)) return "---";
    if (unit === "%") return v.toFixed(1) + "%";
    return P.fmtSI(v, unit, 3);
  }

  function renderMeasTables() {
    if ($("iMeasTable")) {
      const tb = $("iMeasTable").querySelector("tbody");
      tb.innerHTML = MEAS_KEYS.map(([lbl, k, u]) =>
        `<tr><td>${lbl}</td><td class="${k === "vpp" || k === "freq" ? "c1" : ""}">${lastMeas ? fmtMeasVal(lastMeas[k], u) : "---"}</td></tr>`
      ).join("");
    }
    renderStatsTable();
  }

  function renderStatsTable() {
    if (!$("statTable")) return;
    const tb = $("statTable").querySelector("tbody");
    tb.innerHTML = MEAS_KEYS.map(([lbl, k, u]) => {
      const s = stats.get(k);
      const nowTxt = lastMeas ? fmtMeasVal(lastMeas[k], u) : "---";
      if (!s) return `<tr><td>${lbl}</td><td>${nowTxt}</td><td>—</td><td>—</td><td>—</td><td>—</td><td>0</td></tr>`;
      return `<tr><td>${lbl}</td><td class="c1">${nowTxt}</td><td>${fmtMeasVal(s.mean, u)}</td>` +
             `<td>${fmtMeasVal(s.min, u)}</td><td>${fmtMeasVal(s.max, u)}</td><td>${fmtMeasVal(s.sd, u)}</td><td>${s.n}</td></tr>`;
    }).join("");
  }

  /* ---- Draggable markers & rulers ---- */
  function syncDefaultViewport(f) {
    if (userZoomed || !f || !f.samples.length) return;
    const screenSamples = Math.min(f.samples.length, Math.max(120, Math.round(f.meta.rateHz * P.TDIV_NS[state.tdiv] * 10 / 1e9)));
    viewFrac = Math.min(1, screenSamples / f.samples.length);
    const trigFrac = f.meta.trigIndex / f.samples.length;
    const want = trigFrac - (state.trigPos / 299) * viewFrac;
    viewStart = Math.max(0, Math.min(1 - viewFrac, want));
  }

  function updateMarkers() {
    const pw = $("plotwrap");
    const w = pw.clientWidth - 104;
    const h = pw.clientHeight - 44;
    if (w <= 0 || h <= 0) return;

    const codeToPx = (c) => 20 + ((228 - c) / 200) * h;
    const gy = Math.max(20, Math.min(20 + h - 8, codeToPx(P.ADC_CENTER + state.offset)));
    $("markCh1").style.top = gy + "px";
    const ty = Math.max(20, Math.min(20 + h, codeToPx(state.trigLevel)));
    $("markTlvl").style.top = ty + "px";
    const f = heldFrame || currentFrame;
    let txFrac = state.trigPos / 299;
    if (f && f.samples.length) {
      const s0 = viewStart * f.samples.length;
      const span = viewFrac * f.samples.length;
      txFrac = (f.meta.trigIndex - s0) / Math.max(1, span);
    }
    const txVis = txFrac >= -0.02 && txFrac <= 1.02;
    const tx = 60 + Math.max(0, Math.min(1, txFrac)) * w;
    $("markTpos").style.left = tx + "px";

    const hideScopeMarks = activeTab === "fft" || activeTab === "logger" || activeTab === "viewer";
    const hideCursors = activeTab === "fft" || activeTab === "logger";
    $("nav").classList.toggle("hidden", activeTab === "logger");
    $("markCh1").classList.toggle("hidden", hideScopeMarks);
    $("markTlvl").classList.toggle("hidden", hideScopeMarks);
    $("markTpos").classList.toggle("hidden", hideScopeMarks || !txVis);

    $("markCurA").classList.toggle("hidden", !showCursors || hideCursors);
    $("markCurB").classList.toggle("hidden", !showCursors || hideCursors);
    $("curChip").classList.toggle("hidden", !showCursors || hideCursors);
    if (showCursors && !hideCursors) {
      $("markCurA").style.left = (60 + curA * w) + "px";
      $("markCurB").style.left = (60 + curB * w) + "px";
    }

    const dtEl = $("dtChip");
    if (!hideScopeMarks && !state.run && state.trigPos !== 150) {
      const dx = 150 - state.trigPos;
      const dtS = (dx / 30) * (P.TDIV_NS[state.tdiv] * 1e-9);
      dtEl.textContent = `Δt ${dtS >= 0 ? "+" : ""}${P.fmtSI(dtS, "s", 3, true)}`;
      dtEl.classList.remove("hidden");
    } else dtEl.classList.add("hidden");

    // Axis rulers
    const r = $("rulers");
    r.innerHTML = "";
    if (activeTab === "scope" || activeTab === "measure" || activeTab === "gen") {
      const vpc = vpcOf();
      for (let i = 0; i <= 8; i += 2) {
        const y = 20 + (i / 8) * h;
        const code = 228 - i * 25;
        const v = (code - (P.ADC_CENTER + state.offset)) * vpc;
        const cleanV = Math.abs(v) < vpc * 0.1 ? 0 : v;
        const lbl = document.createElement("span");
        lbl.className = "axis-label ruler-y";
        lbl.style.top = y + "px";
        lbl.textContent = P.fmtSI(cleanV, "", 2, true);
        r.appendChild(lbl);
      }
      const fullDur = f ? f.samples.length / f.meta.rateHz : P.TDIV_NS[state.tdiv] * 10 * 1e-9;
      const visDur = fullDur * viewFrac;
      const t0 = fullDur * viewStart - (f ? f.meta.trigIndex / f.meta.rateHz : visDur / 2);
      for (let i = 0; i <= 10; i += 2) {
        const x = 60 + (i / 10) * w;
        const t = t0 + (i / 10) * visDur;
        const cleanT = Math.abs(t) < visDur * 1e-4 ? 0 : t;
        const lbl = document.createElement("span");
        lbl.className = "axis-label ruler-x";
        lbl.style.left = x + "px";
        lbl.textContent = P.fmtSI(cleanT, "s", 2, true);
        r.appendChild(lbl);
      }
      $("tkView").textContent = `View ${P.fmtSI(visDur, "s", 3, true)}`;
      const baseScreen = f ? Math.min(1, (P.TDIV_NS[state.tdiv] * 10 * 1e-9) / fullDur) : 1;
      $("tkZoom").textContent = `Zoom ${(baseScreen / Math.max(0.01, viewFrac)).toFixed(1)}×`;
    } else if (activeTab === "fft" && f) {
      const dbMax = 20, dbMin = -80;
      for (let i = 0; i <= 5; i++) {
        const lbl = document.createElement("span");
        lbl.className = "axis-label ruler-y";
        lbl.style.top = (20 + (i / 5) * h) + "px";
        lbl.textContent = `${dbMax - i * 20}`;
        r.appendChild(lbl);
      }
      const nyq = f.meta.rateHz / 2;
      for (let i = 0; i <= 5; i++) {
        const lbl = document.createElement("span");
        lbl.className = "axis-label ruler-x";
        lbl.style.left = (60 + (i / 5) * w) + "px";
        lbl.textContent = P.fmtSI((i / 5) * nyq, "Hz", 2, true);
        r.appendChild(lbl);
      }
    } else if (activeTab === "logger") {
      const mn = logState.samples.length ? Math.min(-0.5, logState.vmin - 0.2) : -1;
      const mx = logState.samples.length ? Math.max(0.5, logState.vmax + 0.2) : 4;
      for (let i = 0; i <= 4; i++) {
        const lbl = document.createElement("span");
        lbl.className = "axis-label ruler-y";
        lbl.style.top = (20 + (i / 4) * h) + "px";
        lbl.textContent = P.fmtSI(mx - (i / 4) * (mx - mn), "V", 2, true);
        r.appendChild(lbl);
      }
    } else if (activeTab === "viewer" && viewer.volts) {
      const { mn, mx } = viewerBounds();
      for (let i = 0; i <= 4; i++) {
        const lbl = document.createElement("span");
        lbl.className = "axis-label ruler-y";
        lbl.style.top = (20 + (i / 4) * h) + "px";
        lbl.textContent = P.fmtSI(mx - (i / 4) * (mx - mn), "V", 2, true);
        r.appendChild(lbl);
      }
      const n = viewer.volts.length;
      const s0 = Math.floor(viewer.start * n);
      const s1 = Math.max(s0 + 1, Math.min(n - 1, Math.floor((viewer.start + viewer.frac) * n) - 1));
      const t0 = viewer.times[s0], t1 = viewer.times[s1];
      const visDur = t1 - t0;
      const stepS = Math.max(1e-9, Math.abs(visDur) / 5);
      const dec = Math.max(0, Math.min(6, Math.ceil(-Math.log10(stepS))));
      const useOffsetFmt = Math.abs(t0) < Math.abs(visDur) * 5 && Math.abs(t1) < Math.abs(visDur) * 5;
      for (let i = 0; i <= 5; i++) {
        const t = t0 + (i / 5) * visDur;
        const lbl = document.createElement("span");
        lbl.className = "axis-label ruler-x";
        lbl.style.left = (60 + (i / 5) * w) + "px";
        lbl.textContent = useOffsetFmt ? P.fmtSI(t, "s", 3, true) : `${t.toFixed(dec)} s`;
        r.appendChild(lbl);
      }
      $("tkView").textContent = `View ${P.fmtSI(visDur, "s", 3, true)}`;
      $("tkZoom").textContent = `Zoom ${(1 / Math.max(0.0005, viewer.frac)).toFixed(1)}×`;
    } else if (activeTab === "viewer") {
      $("tkView").textContent = "View —";
      $("tkZoom").textContent = "Zoom 1.0×";
    }
  }

  /* ---- Canvas Drawing ---- */
  function resizeCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const tw = Math.max(1, Math.round(rect.width * dpr));
    const th = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== tw || canvas.height !== th) { canvas.width = tw; canvas.height = th; }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: rect.width, h: rect.height };
  }

  function drawGrid(ctx, w, h, divsX = 10, divsY = 8) {
    ctx.fillStyle = cssVar("--plot");
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = cssVar("--grid");
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= divsX; i++) {
      const x = Math.round((i / divsX) * w) + 0.5;
      ctx.moveTo(x, 0); ctx.lineTo(x, h);
    }
    for (let j = 0; j <= divsY; j++) {
      const y = Math.round((j / divsY) * h) + 0.5;
      ctx.moveTo(0, y); ctx.lineTo(w, y);
    }
    ctx.stroke();

    // Center axes & subticks
    ctx.strokeStyle = cssVar("--centre");
    ctx.beginPath();
    const mx = Math.round(w / 2) + 0.5, my = Math.round(h / 2) + 0.5;
    ctx.moveTo(mx, 0); ctx.lineTo(mx, h);
    ctx.moveTo(0, my); ctx.lineTo(w, my);
    ctx.stroke();

    ctx.strokeStyle = cssVar("--grid-minor");
    ctx.beginPath();
    for (let i = 1; i < divsX * 5; i++) {
      if (i % 5 === 0) continue;
      const x = Math.round((i / (divsX * 5)) * w) + 0.5;
      ctx.moveTo(x, my - 3); ctx.lineTo(x, my + 3);
    }
    for (let j = 1; j < divsY * 5; j++) {
      if (j % 5 === 0) continue;
      const y = Math.round((j / (divsY * 5)) * h) + 0.5;
      ctx.moveTo(mx - 3, y); ctx.lineTo(mx + 3, y);
    }
    ctx.stroke();
  }

  function drawScopeCanvas() {
    const f = heldFrame || currentFrame;
    const { ctx, w, h } = resizeCanvas($("scopeCanvas"));
    drawGrid(ctx, w, h, 10, 8);
    if (!f || !f.samples.length) return;

    const codeToY = (c) => ((228 - c) / 200) * h;
    const s0 = Math.floor(viewStart * f.samples.length);
    const s1 = Math.max(s0 + 2, Math.floor((viewStart + viewFrac) * f.samples.length));
    const span = s1 - s0;

    // Trigger guides (horizontal level + exact vertical T=0 line)
    ctx.save();
    ctx.strokeStyle = cssVar("--trigger");
    ctx.setLineDash([4, 4]);
    ctx.globalAlpha = 0.65;
    const ty = codeToY(state.trigLevel);
    ctx.beginPath(); ctx.moveTo(0, ty); ctx.lineTo(w, ty); ctx.stroke();
    ctx.setLineDash([]);
    const tx = ((f.meta.trigIndex - s0) / Math.max(1, span)) * w;
    if (tx >= 0 && tx <= w) {
      ctx.globalAlpha = 0.5;
      ctx.beginPath(); ctx.moveTo(tx, 0); ctx.lineTo(tx, h); ctx.stroke();
    }
    ctx.restore();

    // Real timed / infinite persistence cloud (offscreen buffer: Off / 500ms / 1s / Inf)
    if (state.persist > 0) {
      const pw = Math.max(1, Math.round(w)), ph = Math.max(1, Math.round(h));
      const key = `${pw}x${ph}|${f.meta.rateHz}|${f.meta.vdivMv}|${f.meta.couplingDc}|${f.meta.probeX10}|${f.meta.zeroCode}|${state.trigPos}|${Math.round(viewFrac * 1000)}`;
      if (persistCanvas.width !== pw || persistCanvas.height !== ph || key !== persistKey) {
        persistCanvas.width = pw;
        persistCanvas.height = ph;
        persistKey = key;
        persistLastMs = 0;
        persistDirty = false;
      }
      const pctx = persistCanvas.getContext("2d");
      if (persistDirty) {
        const now = performance.now();
        if (state.persist === 1 || state.persist === 2) {
          const tau = state.persist === 1 ? 500 : 1000;
          const dt = persistLastMs ? Math.max(0, now - persistLastMs) : 0;
          const fade = Math.min(0.65, dt / (tau * 0.45));
          if (fade > 0.005) {
            pctx.save();
            pctx.globalCompositeOperation = "destination-out";
            pctx.fillStyle = `rgba(0,0,0,${fade.toFixed(3)})`;
            pctx.fillRect(0, 0, pw, ph);
            pctx.restore();
          }
        }
        persistLastMs = now;
        pctx.save();
        pctx.strokeStyle = cssVar("--c1");
        pctx.globalAlpha = state.persist === 3 ? 0.42 : 0.55;
        pctx.lineWidth = 1.4;
        pctx.lineJoin = "round";
        plotSamples(pctx, f.samples, s0, span, pw, ph);
        pctx.restore();
        persistDirty = false;
      }
      ctx.drawImage(persistCanvas, 0, 0, w, h);
    }

    // Main CH1 waveform with phosphor glow
    ctx.save();
    ctx.strokeStyle = cssVar("--c1-glow");
    ctx.lineWidth = 4;
    ctx.lineJoin = "round";
    plotSamples(ctx, f.samples, s0, span, w, h);
    ctx.strokeStyle = cssVar("--c1");
    ctx.lineWidth = 1.8;
    plotSamples(ctx, f.samples, s0, span, w, h);
    ctx.restore();

    // Cursors A / B
    if (showCursors) {
      const xa = curA * w, xb = curB * w;
      ctx.save();
      ctx.strokeStyle = cssVar("--cursor-badge");
      ctx.setLineDash([5, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(xa, 0); ctx.lineTo(xa, h); ctx.moveTo(xb, 0); ctx.lineTo(xb, h); ctx.stroke();
      ctx.restore();

      const fullDur = f.samples.length / f.meta.rateHz;
      const dt = Math.abs(curB - curA) * fullDur * viewFrac;
      const ia = Math.min(f.samples.length - 1, Math.max(0, Math.round(s0 + curA * span)));
      const ib = Math.min(f.samples.length - 1, Math.max(0, Math.round(s0 + curB * span)));
      const vpc = (f.meta.vdivMv / 25000) * (f.meta.probeX10 ? 10 : 1);
      const va = (f.samples[ia] - f.meta.zeroCode) * vpc;
      const vb = (f.samples[ib] - f.meta.zeroCode) * vpc;
      const dtTxt = P.fmtSI(dt, "s", 3);
      const fTxt = dt > 0 ? P.fmtSI(1 / dt, "Hz", 3) : "—";
      const dvTxt = P.fmtSI(vb - va, "V", 3);
      $("curChip").textContent = `A→B  Δt ${dtTxt}  (${fTxt})  ΔV ${dvTxt}`;
      if ($("iCurA")) {
        $("iCurA").textContent = `${P.fmtSI(va, "V", 3)}`;
        $("iCurB").textContent = `${P.fmtSI(vb, "V", 3)}`;
        $("iCurDt").textContent = dtTxt;
        $("iCurF").textContent = fTxt;
        $("iCurDv").textContent = dvTxt;
      }
    }

    drawNav(f);
  }

  function plotSamples(ctx, samples, s0, span, w, h) {
    ctx.beginPath();
    if (span > w * 2) {
      // Peak min/max per column for crisp high-density envelopes
      for (let x = 0; x < Math.floor(w); x++) {
        const a = s0 + Math.floor((x / w) * span);
        const b = Math.min(samples.length, s0 + Math.floor(((x + 1) / w) * span) + 1);
        let mn = 255, mx = 0;
        for (let i = a; i < b; i++) { const v = samples[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
        const y0 = ((227 - mx) / 199) * h;
        const y1 = ((227 - mn) / 199) * h;
        ctx.moveTo(x, y0);
        ctx.lineTo(x, y1 === y0 ? y0 + 0.5 : y1);
      }
    } else {
      for (let i = 0; i <= span && s0 + i < samples.length; i++) {
        const x = (i / Math.max(1, span - 1)) * w;
        const y = ((227 - samples[s0 + i]) / 199) * h;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  function drawNav(f) {
    const { ctx, w, h } = resizeCanvas($("navCanvas"));
    ctx.fillStyle = cssVar("--input");
    ctx.fillRect(0, 0, w, h);
    if (!f || !f.samples.length) return;
    ctx.strokeStyle = cssVar("--c1");
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 1;
    plotSamples(ctx, f.samples, 0, f.samples.length, w, h);
    ctx.globalAlpha = 1;

    const x0 = viewStart * w;
    const vw = Math.max(6, viewFrac * w);
    ctx.fillStyle = "rgba(0,0,0,0.48)";
    ctx.fillRect(0, 0, x0, h);
    ctx.fillRect(x0 + vw, 0, w - (x0 + vw), h);
    ctx.strokeStyle = cssVar("--accent");
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0 + 0.5, 1, vw - 1, h - 2);
    $("navRange").textContent = `${(f.samples.length / 1000).toFixed(1)}k`;
  }

  function drawFftCanvas() {
    const f = heldFrame || currentFrame;
    const { ctx, w, h } = resizeCanvas($("scopeCanvas"));
    drawGrid(ctx, w, h, 10, 8);
    if (!f) return;
    const vpc = (f.meta.vdivMv / 25000) * (f.meta.probeX10 ? 10 : 1);
    const sig = new Float32Array(f.samples.length);
    for (let i = 0; i < sig.length; i++) sig[i] = (f.samples[i] - f.meta.zeroCode) * vpc;
    const res = D.fftReal(sig, fftWindow);
    if (!res) return;
    lastFft = res;
    const dbMin = -80, dbMax = 20;
    const dbToY = (db) => ((dbMax - Math.max(dbMin, Math.min(dbMax, db))) / (dbMax - dbMin)) * h;

    ctx.strokeStyle = cssVar("--c1");
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let k = 0; k < res.bins; k++) {
      const x = (k / (res.bins - 1)) * w;
      const y = dbToY(res.dbv[k]);
      if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    const peaks = D.findPeaks(res.dbv, f.meta.rateHz, res.N, 8);
    ctx.font = `10px ${cssVar("--mono")}`;
    ctx.textAlign = "center";
    const placedLabels = [];
    for (const pk of peaks) {
      const x = Math.max(18, Math.min(w - 18, (pk.k / (res.bins - 1)) * w));
      const y = dbToY(pk.db);
      ctx.fillStyle = cssVar("--trigger");
      ctx.beginPath(); ctx.moveTo(x, y - 4); ctx.lineTo(x - 4, y - 10); ctx.lineTo(x + 4, y - 10); ctx.closePath(); ctx.fill();
      let ly = Math.max(11, y - 13);
      for (let tries = 0; tries < 6; tries++) {
        if (!placedLabels.some((b) => Math.abs(b.x - x) < 28 && Math.abs(b.y - ly) < 12)) break;
        ly = ly - 12 < 11 ? Math.min(h - 4, ly + 22) : ly - 12;
      }
      placedLabels.push({ x, y: ly });
      ctx.fillText(pk.label, x, ly);
    }

    if ($("iFftBins")) {
      $("iFftBins").textContent = `${res.N} pts`;
      $("iFftDf").textContent = P.fmtSI(f.meta.rateHz / res.N, "Hz", 3);
      $("iPeakTable").querySelector("tbody").innerHTML = peaks.map(p =>
        `<tr><td class="trig-c">${p.label}</td><td>${P.fmtSI(p.freqHz, "Hz", 3)}</td><td>${p.db.toFixed(1)} dBV</td><td class="muted">${p.relDb.toFixed(1)} dB</td></tr>`
      ).join("");
    }

    // Time sub-trace
    if ($("timeSubCanvas")) {
      const sc = resizeCanvas($("timeSubCanvas"));
      drawGrid(sc.ctx, sc.w, sc.h, 10, 4);
      sc.ctx.strokeStyle = cssVar("--c1");
      sc.ctx.lineWidth = 1.4;
      plotSamples(sc.ctx, f.samples, 0, f.samples.length, sc.w, sc.h);
      $("lowerSub").textContent = `${P.fmtSI(f.samples.length / f.meta.rateHz, "s", 3)} @ ${P.fmtSI(f.meta.rateHz, "S/s", 3, true)}`;
    }
    $("unitTL").textContent = "dBV";
    $("unitTR").textContent = `0 .. ${P.fmtSI(f.meta.rateHz / 2, "Hz", 3, true)}`;
    $("rulers").innerHTML = "";
  }

  function drawLoggerCanvas() {
    const { ctx, w, h } = resizeCanvas($("scopeCanvas"));
    drawGrid(ctx, w, h, 10, 8);
    if (!logState.samples.length) return;
    const mn = Math.min(-0.5, logState.vmin - 0.2);
    const mx = Math.max(0.5, logState.vmax + 0.2);
    ctx.strokeStyle = cssVar("--cyan");
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    const len = logState.samples.length;
    for (let i = 0; i < len; i++) {
      const x = (i / Math.max(1, len - 1)) * w;
      const y = ((mx - logState.samples[i]) / (mx - mn)) * h;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    $("unitTL").textContent = `${P.fmtSI(mx, "V", 2)} max`;
    $("unitTR").textContent = `${P.fmtSI(mn, "V", 2)} min`;
    $("rulers").innerHTML = "";
  }

  function drawGenPreview() {
    const cv = $("genPreview");
    if (!cv) return;
    const { ctx, w, h } = resizeCanvas(cv);
    drawGrid(ctx, w, h, 6, 4);
    ctx.strokeStyle = state.gen.on ? cssVar("--gen") : cssVar("--muted");
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let x = 0; x < w; x++) {
      const v = P.evalGenSample(state.gen, (x / w) * 2.5);
      const y = h - 4 - (v / 3.2) * (h - 8);
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  /* ---- CSV Viewer helpers ---- */
  function viewerBounds() {
    if (!viewer.volts) return { mn: -1, mx: 4 };
    const span = Math.max(0.1, viewer.vmax - viewer.vmin);
    return { mn: viewer.vmin - span * 0.1, mx: viewer.vmax + span * 0.1 };
  }

  function loadCsvText(text, name, size = text.length) {
    try {
      const p = D.parseCsvWaveform(text, name);
      Object.assign(viewer, p, { size, start: 0, frac: 1, lastMeas: null });
      toast(`Loaded ${p.volts.length.toLocaleString()} samples from ${name}`);
      if (activeTab !== "viewer") switchTab("viewer");
      else { renderInspector(); drawAll(); }
    } catch (err) {
      toast("CSV error: " + (err.message || err), 3500);
    }
  }

  function loadLastLoggerCsv() {
    if (logState.csvLines.length <= 3) { toast("No recorded Logger CSV yet"); return; }
    loadCsvText(logState.csvLines.join("\n"), "logger_recording.csv");
  }

  function handleCsvFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadCsvText(String(reader.result || ""), file.name, file.size);
    reader.onerror = () => toast("Failed to read CSV file", 3000);
    reader.readAsText(file);
  }

  function zoomViewer(factor) {
    if (!viewer.volts) return;
    const old = viewer.frac;
    viewer.frac = Math.max(0.0005, Math.min(1, viewer.frac * factor));
    viewer.start = Math.max(0, Math.min(1 - viewer.frac, viewer.start + (old - viewer.frac) / 2));
    drawAll();
  }

  function panViewer(deltaFrac) {
    if (!viewer.volts) return;
    viewer.start = Math.max(0, Math.min(1 - viewer.frac, viewer.start + viewer.frac * deltaFrac));
    drawAll();
  }

  function updateViewerMeta() {
    const mEl = $("vMeta"), sEl = $("viewerSummary");
    if (mEl) {
      if (!viewer.volts) {
        mEl.innerHTML = "Drop a DSO-510 <code>CAPxxxx.CSV</code>, downloaded capture CSV, or Logger CSV anywhere on the plot. Everything stays locally inside your browser.";
      } else {
        const kb = viewer.size >= 1048576 ? `${(viewer.size / 1048576).toFixed(2)} MB` : `${(viewer.size / 1024).toFixed(1)} KB`;
        const extra = [
          viewer.meta.coupling ? `Coupling: ${viewer.meta.coupling}` : "",
          viewer.meta.probe ? `Probe: ${viewer.meta.probe}×` : "",
          viewer.meta.trigger ? `Trigger: ${viewer.meta.trigger}` : ""
        ].filter(Boolean).join(" · ");
        mEl.innerHTML = `<strong>${viewer.name}</strong> (${kb})<br>${viewer.kind} · ${viewer.volts.length.toLocaleString()} pts${extra ? "<br>" + extra : ""}`;
      }
    }
    if (sEl) {
      if (!viewer.volts) {
        sEl.innerHTML = `<span class="muted">No CSV loaded yet — click <strong>Open CSV File</strong> or drag a <code>.csv</code> file onto the chart above.</span>`;
      } else {
        const n = viewer.volts.length;
        const s0 = Math.floor(viewer.start * n);
        const s1 = Math.max(s0 + 1, Math.min(n - 1, Math.floor((viewer.start + viewer.frac) * n) - 1));
        sEl.innerHTML = `
          <div><span class="muted">RATE</span><div class="cyan-c">${P.fmtSI(viewer.rateHz, "S/s", 3, true)}</div></div>
          <div><span class="muted">SAMPLES</span><div>${n.toLocaleString()}</div></div>
          <div><span class="muted">DURATION</span><div>${P.fmtSI(viewer.duration, "s", 3, true)}</div></div>
          <div><span class="muted">MIN</span><div>${P.fmtSI(viewer.vmin, "V", 3)}</div></div>
          <div><span class="muted">MAX</span><div>${P.fmtSI(viewer.vmax, "V", 3)}</div></div>
          <div><span class="muted">MEAN</span><div class="c1">${P.fmtSI(viewer.vmean, "V", 3)}</div></div>
          <div><span class="muted">GAPS</span><div class="${viewer.gaps.length ? "err-c" : "ok-c"}">${viewer.gaps.length}</div></div>
          <div><span class="muted">SHOWN</span><div>${(s1 - s0 + 1).toLocaleString()} pts</div></div>
        `;
      }
    }
    const zSub = document.querySelector(`[data-pane="vzoom"] .ph .sub`);
    if (zSub) zSub.textContent = viewer.volts ? `${(1 / Math.max(0.0005, viewer.frac)).toFixed(1)}×` : "1.0×";
  }

  function plotVoltsEnvelope(ctx, volts, s0, span, w, h, mn, mx) {
    const denom = mx - mn || 1;
    const toY = (v) => ((mx - v) / denom) * h;
    ctx.beginPath();
    if (span <= w * 2) {
      for (let i = 0; i < span; i++) {
        const x = (i / Math.max(1, span - 1)) * w;
        const y = toY(volts[s0 + i]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    } else {
      const cols = Math.max(1, Math.floor(w));
      for (let px = 0; px < cols; px++) {
        const a = s0 + Math.floor((px / cols) * span);
        const b = Math.min(volts.length, s0 + Math.max(a - s0 + 1, Math.floor(((px + 1) / cols) * span)));
        let lo = Infinity, hi = -Infinity;
        for (let i = a; i < b; i++) {
          const v = volts[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        const x = px + 0.5;
        ctx.moveTo(x, toY(hi));
        ctx.lineTo(x, toY(lo));
      }
    }
    ctx.stroke();
  }

  function drawViewerNav() {
    const { ctx, w, h } = resizeCanvas($("navCanvas"));
    ctx.fillStyle = cssVar("--input");
    ctx.fillRect(0, 0, w, h);
    if (!viewer.volts) { $("navRange").textContent = "CSV"; return; }
    const { mn, mx } = viewerBounds();
    ctx.strokeStyle = cssVar("--c1");
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1;
    plotVoltsEnvelope(ctx, viewer.volts, 0, viewer.volts.length, w, h, mn, mx);
    ctx.globalAlpha = 1;
    const x0 = viewer.start * w;
    const vw = Math.max(6, viewer.frac * w);
    ctx.fillStyle = "rgba(0,0,0,0.48)";
    ctx.fillRect(0, 0, x0, h);
    ctx.fillRect(x0 + vw, 0, w - (x0 + vw), h);
    ctx.strokeStyle = cssVar("--accent");
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0 + 0.5, 1, vw - 1, h - 2);
    $("navRange").textContent = viewer.volts.length >= 1000 ? `${(viewer.volts.length / 1000).toFixed(1)}k` : String(viewer.volts.length);
  }

  function drawViewerCanvas() {
    const { ctx, w, h } = resizeCanvas($("scopeCanvas"));
    drawGrid(ctx, w, h, 10, 8);
    if (!viewer.volts) {
      ctx.fillStyle = cssVar("--dim");
      ctx.font = `14px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText("Drop a DSO-510 .csv file here — or click Open CSV File", w / 2, h / 2 - 6);
      ctx.fillStyle = cssVar("--muted");
      ctx.font = `12px ${cssVar("--mono")}`;
      ctx.fillText("Supports CAPxxxx.CSV, downloaded captures, and Logger logs (100% offline)", w / 2, h / 2 + 16);
      $("unitTL").textContent = "V";
      $("unitTR").textContent = "CSV VIEWER";
      drawViewerNav();
      updateViewerMeta();
      return;
    }
    const n = viewer.volts.length;
    const s0 = Math.floor(viewer.start * n);
    const s1 = Math.max(s0 + 2, Math.min(n, Math.floor((viewer.start + viewer.frac) * n)));
    const span = s1 - s0;
    const { mn, mx } = viewerBounds();

    // 0 V reference line if inside bounds
    if (mn <= 0 && mx >= 0) {
      const y0 = ((mx - 0) / (mx - mn)) * h;
      ctx.save();
      ctx.strokeStyle = cssVar("--dim");
      ctx.setLineDash([3, 4]);
      ctx.globalAlpha = 0.5;
      ctx.beginPath(); ctx.moveTo(0, y0); ctx.lineTo(w, y0); ctx.stroke();
      ctx.restore();
    }

    // Gap markers for Logger CSVs
    if (viewer.gaps.length) {
      ctx.save();
      ctx.strokeStyle = cssVar("--stop");
      ctx.fillStyle = cssVar("--stop");
      ctx.setLineDash([4, 3]);
      ctx.font = `10px ${cssVar("--mono")}`;
      ctx.textAlign = "center";
      for (const g of viewer.gaps) {
        if (g.at < s0 || g.at >= s1) continue;
        const gx = ((g.at - s0) / Math.max(1, span)) * w;
        ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
        ctx.fillText(`GAP ${g.count}`, Math.max(24, Math.min(w - 24, gx)), 12);
      }
      ctx.restore();
    }

    // Main waveform (envelope when zoomed out, crisp polyline when zoomed in)
    ctx.save();
    ctx.strokeStyle = cssVar("--c1");
    ctx.lineWidth = span > w * 2 ? 1.2 : 1.7;
    ctx.lineJoin = "round";
    plotVoltsEnvelope(ctx, viewer.volts, s0, span, w, h, mn, mx);
    ctx.restore();

    // Cursors A / B
    if (showCursors) {
      const xa = curA * w, xb = curB * w;
      ctx.save();
      ctx.strokeStyle = cssVar("--cursor-badge");
      ctx.setLineDash([5, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(xa, 0); ctx.lineTo(xa, h); ctx.moveTo(xb, 0); ctx.lineTo(xb, h); ctx.stroke();
      ctx.restore();
      const ia = Math.min(n - 1, Math.max(0, Math.round(s0 + curA * (span - 1))));
      const ib = Math.min(n - 1, Math.max(0, Math.round(s0 + curB * (span - 1))));
      const dt = Math.abs(viewer.times[ib] - viewer.times[ia]);
      const dv = viewer.volts[ib] - viewer.volts[ia];
      $("curChip").textContent = `A→B Δt ${P.fmtSI(dt, "s", 3)} (${dt > 0 ? P.fmtSI(1 / dt, "Hz", 3) : "—"}) · ΔV ${P.fmtSI(dv, "V", 3)}`;
    }

    // Live measurements over the visible range
    viewer.lastMeas = D.computeVoltMeasurements(viewer.volts, viewer.rateHz, s0, s1);
    if ($("vMeasTable")) {
      const tb = $("vMeasTable").querySelector("tbody");
      const vkeys = MEAS_KEYS.filter(([, k]) => k !== "vampl");
      tb.innerHTML = vkeys.map(([lbl, k, u]) =>
        `<tr><td>${lbl}</td><td class="${k === "vpp" || k === "freq" ? "c1" : ""}">${viewer.lastMeas ? fmtMeasVal(viewer.lastMeas[k], u) : "---"}</td></tr>`
      ).join("");
    }
    $("unitTL").textContent = `${P.fmtSI(mx, "V", 2)}`;
    $("unitTR").textContent = `${viewer.name} · ${P.fmtSI(viewer.rateHz, "S/s", 3, true)}`;
    drawViewerNav();
    updateViewerMeta();
  }

  function drawAll() {
    if (activeTab === "fft") drawFftCanvas();
    else if (activeTab === "logger") {
      $("unitTL").textContent = "V";
      $("unitTR").textContent = logState.active ? "STREAMING" : "IDLE";
      drawLoggerCanvas();
    } else if (activeTab === "viewer") {
      drawViewerCanvas();
    } else {
      $("unitTL").textContent = "1 · V";
      $("unitTR").textContent = `CH1 · ${state.couplingDc ? "DC" : "AC"} · ${state.probeX10 ? "10×" : "1×"}`;
      drawScopeCanvas();
    }
    updateMarkers();
  }

  /* ---- Incoming Frame / Packet Handler ---- */
  function handleFrame(f) {
    currentFrame = f;
    frameCount++;
    $("tkRate").textContent = P.fmtSI(f.meta.rateHz, "S/s", 3, true);
    $("tkFrame").textContent = `Frame ${frameCount}`;
    if (serialLink) $("tkErr").textContent = `CRC err ${serialLink.decoder.badCrc}`;

    if (mode === "live" && !remoteCtrl && f.meta) {
      const vi = P.VDIV_MV.indexOf(f.meta.vdivMv);
      const tiMatches = [];
      P.TDIV_NS.forEach((ns, i) => { if (P.rateForTdivNs(ns).rateHz === f.meta.rateHz) tiMatches.push(i); });
      const ti = tiMatches.length === 1 ? tiMatches[0] : -1;
      const off = Math.max(-100, Math.min(100, f.meta.zeroCode - P.ADC_CENTER));
      const tl = Math.max(0, Math.min(255, f.meta.trigLevelCode));
      const changed =
        (vi >= 0 && state.vdiv !== vi) ||
        (ti >= 0 && state.tdiv !== ti) ||
        state.couplingDc !== !!f.meta.couplingDc ||
        state.probeX10 !== !!f.meta.probeX10 ||
        state.trigMode !== f.meta.trigMode ||
        state.edge !== f.meta.edge ||
        state.offset !== off ||
        state.trigLevel !== tl;
      if (vi >= 0) state.vdiv = vi;
      if (ti >= 0) state.tdiv = ti;
      state.couplingDc = !!f.meta.couplingDc;
      state.probeX10 = !!f.meta.probeX10;
      state.trigMode = f.meta.trigMode;
      state.edge = f.meta.edge;
      state.offset = off;
      state.trigLevel = tl;
      if (changed) syncUI();
    }

    if (!frozen) {
      updateStateChip();
      syncDefaultViewport(f);
      if (state.persist > 0) persistDirty = true;
      lastMeas = D.computeMeasurements(f.samples, f.meta);
      stats.push(lastMeas);
      renderMeasTables();
      drawAll();
    }
  }

  function handlePacket(pkt) {
    if (pkt.type === "info") {
      fwVersion = pkt.fields.fw || "?";
      $("tkStatus").textContent = remoteCtrl
        ? `FW ${fwVersion} · mode=${pkt.fields.mode || "?"}`
        : `FW ${fwVersion} · view/log-only (flash new .bin for remote control)`;
    } else if (pkt.type === "state") {
      remoteCtrl = true;
      $("tkStatus").textContent = `FW ${fwVersion} · remote OK`;
      const s = pkt.state;
      if (s.tdiv !== state.tdiv || s.vdiv !== state.vdiv || s.offset !== state.offset ||
          s.couplingDc !== state.couplingDc || s.probeX10 !== state.probeX10 ||
          s.edge !== state.edge || s.trigPos !== state.trigPos ||
          (s.persist !== undefined && s.persist !== state.persist)) {
        clearPersist();
      }
      Object.assign(state, {
        tdiv: s.tdiv, vdiv: s.vdiv, offset: s.offset, trigLevel: s.trigLevel, trigPos: s.trigPos,
        run: s.run, couplingDc: s.couplingDc, probeX10: s.probeX10, trigMode: s.trigMode,
        edge: s.edge, uncal: s.uncal, zeroed: s.zeroed, battPct: s.battPct,
        persist: s.persist !== undefined ? s.persist : state.persist,
        gen: s.gen
      });
      syncUI();
    } else if (pkt.type === "frame") {
      handleFrame(pkt);
    } else if (pkt.type === "logmeta") {
      logState.meta = pkt.meta;
    } else if (pkt.type === "log") {
      if (!logState.active) return;
      const m = logState.meta || { vdivMv: P.VDIV_MV[state.vdiv], probeX10: state.probeX10 ? 1 : 0, zeroCode: P.ADC_CENTER + state.offset, rateHz: logState.rateHz };
      const vpc = (m.vdivMv / 25000) * (m.probeX10 ? 10 : 1);
      const maxPts = Math.min(4000, logState.windowSec * 400);
      const step = Math.max(1, Math.floor(pkt.samples.length / 80));
      let sum = 0;
      for (let i = 0; i < pkt.samples.length; i++) {
        const v = (pkt.samples[i] - m.zeroCode) * vpc;
        if (v < logState.vmin) logState.vmin = v;
        if (v > logState.vmax) logState.vmax = v;
        sum += v;
        if (logState.recording) logState.csvLines.push(`${((pkt.firstIndex + i) / m.rateHz).toFixed(7)},${v.toFixed(4)},${pkt.samples[i]}`);
        if (i % step === 0) logState.ring.push(v);
      }
      if (logState.ring.length > maxPts) logState.ring.splice(0, logState.ring.length - maxPts);
      logState.count += pkt.samples.length;
      logState.vsum += sum;
      logState.vmean = logState.count ? logState.vsum / logState.count : 0;
      logState.samples = logState.ring;
      const nowMs = performance.now();
      if (nowMs - lastLogDraw >= 66) {
        lastLogDraw = nowMs;
        updateLogSummary();
        if (activeTab === "logger") drawLoggerCanvas();
      }
    } else if (pkt.type === "drop") {
      logState.dropped += pkt.count;
      if (logState.recording) logState.csvLines.push(`# gap=${pkt.count} samples at ${pkt.firstIndex}`);
      updateLogSummary();
    } else if (pkt.type === "err") {
      if (pkt.text === "unknown command" && remoteCtrl) {
        remoteCtrl = false;
        $("tkStatus").textContent = `FW ${fwVersion} · view/log-only (flash new .bin for remote control)`;
        toast("Older firmware detected: view/log-only mode (flash new .bin for remote control)", 4500);
      } else {
        toast(`Scope: ${pkt.text}`);
      }
    } else if (pkt.type === "ok" && (pkt.text === "SAVE" || pkt.text === "AUTOZERO" || pkt.text === "AUTOSET")) {
      toast(`${pkt.text} executed`);
    }
  }

  /* ---- Demo Loop ---- */
  function startDemo() {
    mode = "demo";
    $("connPill").className = "pill demo";
    $("connText").textContent = "DEMO";
    $("btnConnect").textContent = "Connect USB";
    $("tkStatus").textContent = "Demo simulator · plug DSO-510 via USB-C and click Connect USB";
    clearInterval(demoTimer);
    demoTimer = setInterval(() => {
      if (logState.active && activeTab === "logger") {
        const fake = new Uint8Array(200);
        for (let i = 0; i < 200; i++) {
          const v = state.gen.on ? P.evalGenSample(state.gen, (logState.count + i) * 0.015) : 0;
          fake[i] = Math.max(0, Math.min(255, Math.round(128 + v / 0.04)));
        }
        handlePacket({ type: "log", firstIndex: logState.count, samples: fake });
        return;
      }
      if (!state.run) return;
      handleFrame(P.simulateFrame(state, frameCount));
    }, 80);
  }

  function stopDemo() { clearInterval(demoTimer); demoTimer = null; }

  /* ---- Connect / Disconnect Web Serial ---- */
  async function toggleConnect() {
    if (mode === "live" && serialLink) {
      await serialLink.disconnect();
      serialLink = null;
      startDemo();
      return;
    }
    try {
      serialLink = new P.SerialLink(handlePacket, (st, msg) => {
        if (st === "connected") {
          stopDemo();
          mode = "live";
          remoteCtrl = true;
          stats.reset();
          frameCount = 0;
          currentFrame = null;
          heldFrame = null;
          lastMeas = null;
          clearPersist();
          renderMeasTables();
          $("connPill").className = "pill live";
          $("connText").textContent = "LIVE USB";
          $("btnConnect").textContent = "Disconnect";
          toast(msg);
          showSafetyBanner(2000);
        } else {
          $("connPill").className = "pill demo";
          $("connText").textContent = "DEMO";
          $("btnConnect").textContent = "Connect USB";
          if (st === "error") toast(msg, 3500);
          startDemo();
        }
      });
      await serialLink.connect();
      await serialLink.send("FRAMES");
    } catch (err) {
      serialLink = null;
      toast(err.message || "Connection cancelled", 3500);
    }
  }

  /* ---- Drag Interactions (markers + record navigator) ---- */
  function bindDrag(el, onMove) {
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const move = (ev) => onMove(ev);
      const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
    });
  }

  function initDrags() {
    const plotRect = () => {
      const r = $("scopeCanvas").getBoundingClientRect();
      return r;
    };
    bindDrag($("markCh1"), (e) => {
      const r = plotRect();
      const code = 227 - ((e.clientY - r.top) / r.height) * 199;
      setOffset(code - P.ADC_CENTER);
    });
    bindDrag($("markTlvl"), (e) => {
      const r = plotRect();
      const code = 227 - ((e.clientY - r.top) / r.height) * 199;
      setTrigLevel(code);
    });
    bindDrag($("markTpos"), (e) => {
      const r = plotRect();
      setTrigPos(((e.clientX - r.left) / r.width) * 299);
    });
    bindDrag($("markCurA"), (e) => {
      const r = plotRect();
      curA = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      drawAll();
    });
    bindDrag($("markCurB"), (e) => {
      const r = plotRect();
      curB = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      drawAll();
    });

    // Navigator pan & zoom
    const nav = $("nav");
    nav.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (activeTab === "viewer") { zoomViewer(e.deltaY > 0 ? 1.25 : 0.8); return; }
      userZoomed = true;
      const factor = e.deltaY > 0 ? 1.25 : 0.8;
      const old = viewFrac;
      viewFrac = Math.max(0.05, Math.min(1, viewFrac * factor));
      viewStart = Math.max(0, Math.min(1 - viewFrac, viewStart + (old - viewFrac) / 2));
      drawAll();
    }, { passive: false });
    bindDrag(nav, (e) => {
      const r = $("navCanvas").getBoundingClientRect();
      const fx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      if (activeTab === "viewer") {
        if (!viewer.volts) return;
        viewer.start = Math.max(0, Math.min(1 - viewer.frac, fx - viewer.frac / 2));
        drawAll(); return;
      }
      userZoomed = true;
      viewStart = Math.max(0, Math.min(1 - viewFrac, fx - viewFrac / 2));
      drawAll();
    });
    nav.addEventListener("dblclick", () => {
      if (activeTab === "viewer") { viewer.start = 0; viewer.frac = 1; drawAll(); return; }
      userZoomed = false; syncDefaultViewport(heldFrame || currentFrame); drawAll();
    });

    // Plot wheel-zoom & CSV drag-and-drop on VIEWER tab
    const pw = $("plotwrap");
    pw.addEventListener("wheel", (e) => {
      if (activeTab !== "viewer" || !viewer.volts) return;
      e.preventDefault();
      zoomViewer(e.deltaY > 0 ? 1.25 : 0.8);
    }, { passive: false });
    pw.addEventListener("dragover", (e) => {
      e.preventDefault();
      pw.classList.add("drop-active");
    });
    pw.addEventListener("dragleave", () => pw.classList.remove("drop-active"));
    pw.addEventListener("drop", (e) => {
      e.preventDefault();
      pw.classList.remove("drop-active");
      const file = e.dataTransfer?.files?.[0];
      if (file) handleCsvFile(file);
    });
    $("csvFileInput").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) handleCsvFile(file);
      e.target.value = "";
    });
  }

  /* ---- Global Controls & Keyboard Shortcuts ---- */
  function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
    renderInspector();
    drawAll();
  }

  function initEvents() {
    document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => switchTab(b.dataset.tab)));
    $("btnConnect").addEventListener("click", toggleConnect);
    $("selTheme").addEventListener("change", (e) => {
      document.documentElement.setAttribute("data-theme", e.target.value);
      drawAll();
      if (activeTab === "gen") drawGenPreview();
    });

    // Bottom strip
    $("btnRunStop").addEventListener("click", () => setRun(!state.run));
    $("btnSingle").addEventListener("click", () => { setTrigMode(2); setRun(true); });
    $("btnAutoset").addEventListener("click", () => {
      if (mode === "live") { if (!canMutate()) return; sendCmd("AUTOSET"); toast("Autoset running..."); }
      else {
        setTdiv(12); setVdiv(5); setOffset(-75); setTrigLevel(128); setTrigPos(150);
        toast("Demo: Autoset complete");
      }
    });
    $("btnSaveFlash").addEventListener("click", () => {
      if (mode === "live") { if (!canMutate()) return; sendCmd("SAVE"); toast("Saving CAPxxxx.CSV to scope flash (USB will briefly reconnect)...", 4000); }
      else if (currentFrame) { D.downloadBlob(D.buildFrameCsv(heldFrame || currentFrame), `dso510_demo_${Date.now()}.csv`, "text/csv"); toast("Demo CSV downloaded"); }
    });
    $("btnTdivM").addEventListener("click", () => setTdiv(state.tdiv - 1));
    $("btnTdivP").addEventListener("click", () => setTdiv(state.tdiv + 1));
    $("selTdiv").addEventListener("change", (e) => setTdiv(+e.target.value));
    $("btnCh1Badge").addEventListener("click", () => setCoupling(!state.couplingDc));
    $("btnVdivM").addEventListener("click", () => setVdiv(state.vdiv - 1));
    $("btnVdivP").addEventListener("click", () => setVdiv(state.vdiv + 1));
    $("selVdiv").addEventListener("change", (e) => setVdiv(+e.target.value));
    $("btnProbe").addEventListener("click", () => setProbe(!state.probeX10));
    $("btnEdgeRise").addEventListener("click", () => setEdge(0));
    $("btnEdgeFall").addEventListener("click", () => setEdge(1));
    $("inpTrigLvl").addEventListener("change", (e) => setTrigLevel(voltsToCode(+e.target.value || 0)));
    $("btnTrig50").addEventListener("click", () => {
      const f = heldFrame || currentFrame;
      if (!f) return;
      let mn = 255, mx = 0;
      for (const v of f.samples) { if (v < mn) mn = v; if (v > mx) mx = v; }
      setTrigLevel((mn + mx) / 2);
    });
    $("selTrigMode").addEventListener("change", (e) => setTrigMode(+e.target.value));
    $("btnGenQuick").addEventListener("click", () => setGen({ on: !state.gen.on }));
    $("btnAutozero").addEventListener("click", () => {
      if (mode === "live") { if (!canMutate()) return; sendCmd("AUTOZERO"); toast("Auto-zero started (short probe tip to GND)..."); }
      else { setOffset(0); toast("Demo: auto-zero complete"); }
    });

    // Plot toolbar
    $("btnCentre").addEventListener("click", () => setTrigPos(150));
    $("btnCursors").addEventListener("click", () => {
      showCursors = !showCursors;
      $("btnCursors").classList.toggle("on", showCursors);
      $("btnCursors").setAttribute("aria-pressed", String(showCursors));
      if (activeTab === "measure") renderInspector();
      drawAll();
    });
    $("selPersist").addEventListener("change", (e) => setPersist(+e.target.value));
    $("btnPersistClr").addEventListener("click", () => { clearPersist(); drawAll(); });
    $("btnFreeze").addEventListener("click", () => {
      frozen = !frozen;
      heldFrame = frozen ? currentFrame : null;
      $("btnFreeze").classList.toggle("on", frozen);
      $("btnFreeze").setAttribute("aria-pressed", String(frozen));
      syncUI(); drawAll();
    });
    $("btnResetZoom").addEventListener("click", () => {
      if (activeTab === "viewer") { viewer.start = 0; viewer.frac = 1; drawAll(); return; }
      userZoomed = false; syncDefaultViewport(heldFrame || currentFrame); drawAll();
    });
    $("btnFullscreen").addEventListener("click", () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
      else document.exitFullscreen?.();
    });

    // Export modal
    $("btnExport").addEventListener("click", () => {
      const f = heldFrame || currentFrame;
      $("expInfo").textContent = f ? `${f.samples.length} pts @ ${P.fmtSI(f.meta.rateHz, "S/s", 3, true)}` : "no capture";
      $("modalExport").classList.remove("hidden");
    });
    $("closeExport").addEventListener("click", () => $("modalExport").classList.add("hidden"));
    $("expPng").addEventListener("click", () => {
      const a = document.createElement("a");
      a.href = $("scopeCanvas").toDataURL("image/png");
      a.download = `dso510_plot_${Date.now()}.png`;
      a.click();
    });
    $("expCsv").addEventListener("click", () => {
      const f = heldFrame || currentFrame;
      if (f) D.downloadBlob(D.buildFrameCsv(f), `dso510_capture_${Date.now()}.csv`, "text/csv");
    });
    $("expFlash").addEventListener("click", () => {
      if (mode === "live") { if (!canMutate()) return; sendCmd("SAVE"); toast("Saving CAPxxxx.CSV to scope flash (USB will briefly reconnect)...", 4000); }
      else toast("Connect DSO-510 over USB to save to scope flash");
    });
    $("expLogCsv").addEventListener("click", () => {
      if (logState.csvLines.length > 3) D.downloadBlob(logState.csvLines.join("\n") + "\n", `dso510_log_${Date.now()}.csv`, "text/csv");
    });

    // Help modal & USB safety banner (stays open while hovered)
    $("btnHelp").addEventListener("click", () => $("modalHelp").classList.remove("hidden"));
    $("closeHelp").addEventListener("click", () => $("modalHelp").classList.add("hidden"));
    $("closeSafety").addEventListener("click", () => { clearTimeout(safetyTimer); $("safetyBanner").classList.add("hidden"); });
    $("safetyBanner").addEventListener("mouseenter", () => { safetyHovered = true; clearTimeout(safetyTimer); });
    $("safetyBanner").addEventListener("mouseleave", () => { safetyHovered = false; showSafetyBanner(1200); });
    document.querySelectorAll(".modal-bg").forEach(bg => bg.addEventListener("click", (e) => { if (e.target === bg) bg.classList.add("hidden"); }));

    // Keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
      if (e.altKey) {
        const map = { "1": "scope", "2": "fft", "3": "measure", "4": "gen", "5": "logger", "6": "viewer" };
        if (map[e.key]) { e.preventDefault(); switchTab(map[e.key]); }
        return;
      }
      if (e.code === "Space") { e.preventDefault(); setRun(!state.run); }
      else if (e.key === "s" || e.key === "S") { setTrigMode(2); setRun(true); }
      else if (e.key === "e" || e.key === "E") setEdge(state.edge ^ 1);
      else if (e.key === "a" || e.key === "A") setTrigMode((state.trigMode + 1) % 3);
      else if (e.key === "c" || e.key === "C") $("btnCursors").click();
      else if (e.key === "Home") {
        if (activeTab === "viewer") { viewer.start = 0; viewer.frac = 1; drawAll(); return; }
        userZoomed = false; syncDefaultViewport(heldFrame || currentFrame); drawAll();
      }
    });

    window.addEventListener("resize", () => drawAll());
  }

  /* ---- Boot ---- */
  initSelectors();
  renderInspector();
  initDrags();
  initEvents();
  syncUI();
  startDemo();
  showSafetyBanner(2000);
})();
