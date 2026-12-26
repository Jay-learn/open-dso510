/* open-dso510 Web Studio — zero-dependency controller inspired by labeth/open-dso */
(function () {
  "use strict";
  const P = window.DSOProto;
  const D = window.DSODsp;
  const I = window.DSOI18n;
  const t = (k) => I.t(k);
  const h = (k) => I.h(k);
  const $ = (id) => document.getElementById(id);
  const waveName = (i) => t(`wave_${i}`);
  const trigName = (m) => t(`tmode_${m}`);
  const hq = (key, titleKey = key) => {
    const lbl = t(titleKey) || key;
    return `<button type="button" class="hq" data-help="${key}" data-help-title="${lbl.replace(/"/g, "&quot;")}" aria-label="${t("btn_helper")}: ${lbl.replace(/"/g, "&quot;")}">?</button>`;
  };
  let helperOn = false;
  let helperPinned = false;
  let modeClickTimer = null;
  let runClickTimer = null;
  let autoReconnectUntil = 0;
  let saveArmedAt = 0;
  let reconnectTimer = null;
  let reconnectingNow = false;
  let userDisconnected = false;
  let lastContTrigMode = 0; // last non-Single trigger mode (0=Auto, 1=Normal)
  let saveToDsoToo = false;
  let avgMode = 0;          // 0=Off, 4, 16, 64
  let avgBuf = null;        // Float64Array accumulator aligned to trigger
  let avgCount = 0;
  let avgKey = "";
  let avgTrigIdx = 0;
  let refTrace = null;      // { volts, rateHz, trigIndex, s0, span } saved cyan reference trace
  try { saveToDsoToo = localStorage.getItem("dso510_save_dso") === "1"; } catch {}
  try { localStorage.removeItem("dso510_helper"); } catch {}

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
  let viewFrac = 0.25;                // visible window width as fraction of record length N
  let viewRelFrac = -0.125;           // signed offset of left edge from trigIndex (fraction of N) — stays trigger-locked everywhere!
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
    if (frozen) { chip.className = "state-chip stopped"; $("stateLabel").textContent = t("st_frozen"); }
    else if (!state.run) { chip.className = "state-chip stopped"; $("stateLabel").textContent = t("st_stopped"); }
    else {
      chip.className = "state-chip";
      if (f && f.meta.triggered) $("stateLabel").textContent = t("st_trig");
      else if (state.trigMode === 1) $("stateLabel").textContent = t("st_norm");
      else if (state.trigMode === 2) $("stateLabel").textContent = t("st_single");
      else $("stateLabel").textContent = t("st_auto");
    }
  }

  function refreshStaticI18n() {
    document.querySelectorAll("[data-i18n]").forEach(el => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll("[data-i18n-title]").forEach(el => {
      el.title = t(el.dataset.i18nTitle);
    });
    document.querySelectorAll("[data-i18n-aria]").forEach(el => {
      el.setAttribute("aria-label", t(el.dataset.i18nAria));
    });
    const sp = $("selPersist");
    if (sp) Array.from(sp.options).forEach((o, i) => { o.textContent = t(`pers_${i}`); });
    const sa = $("selAvg");
    if (sa) {
      [0, 4, 16, 64].forEach((m, i) => { if (sa.options[i]) sa.options[i].textContent = t(`avg_${m}`); });
      sa.title = avgMode > 0 ? t("tip_avg_cnt").replace("{c}", avgCount).replace("{m}", avgMode) : t("tip_avg");
    }
    if ($("btnRef")) $("btnRef").textContent = refTrace ? t("btn_ref_clr") : t("btn_ref");
    if ($("hqPersist")) {
      $("hqPersist").setAttribute("aria-label", `${t("btn_helper")}: ${t("lbl_persist")}`);
      $("hqPersist").dataset.helpTitle = t("lbl_persist");
    }
    if ($("btnFullscreen")) {
      const fsOn = !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement);
      $("btnFullscreen").title = fsOn ? t("tip_fs_exit") : t("tip_fs_enter");
    }
    const tm = $("selTrigMode");
    if (tm) Array.from(tm.options).forEach((o, i) => { o.textContent = trigName(i); });
    $("connText").textContent = mode === "live" ? t("conn_live") : (mode === "reconnecting" ? t("conn_reconn") : t("conn_demo"));
    $("btnConnect").textContent = (mode === "live" || mode === "reconnecting") ? t("btn_disconnect") : t("btn_connect");
    $("btnConnect").title = (mode === "live" || mode === "reconnecting") ? t("tip_disconnect") : t("tip_connect");
    syncLangBadge();
    if (mode === "demo") $("tkStatus").textContent = t("tk_demo");
  }

  function showHelperPop(anchor, helpKey, titleText = "") {
    const pop = $("helperPop");
    const body = h(helpKey);
    if (!pop || !body) return;
    const head = titleText || (anchor.dataset.helpTitle || "");
    pop.innerHTML = (head ? `<div class="hp-head">${head}</div>` : "") + `<div>${body}</div>`;
    pop.classList.remove("hidden");
    const r = anchor.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    let left = r.left + r.width / 2 - pr.width / 2;
    let top = r.bottom + 8;
    if (left + pr.width > window.innerWidth - 10) left = window.innerWidth - pr.width - 10;
    if (left < 10) left = 10;
    if (top + pr.height > window.innerHeight - 10) top = Math.max(10, r.top - pr.height - 8);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function hideHelperPop(force = false) {
    if (helperPinned && !force) return;
    helperPinned = false;
    const pop = $("helperPop");
    if (pop) {
      pop.classList.add("hidden");
      if (force) pop.dataset.key = "";
    }
  }

  function setHelper(on) {
    helperOn = !!on;
    document.body.classList.toggle("helper-on", helperOn);
    if ($("btnHelper")) {
      $("btnHelper").classList.toggle("on", helperOn);
      $("btnHelper").setAttribute("aria-pressed", String(helperOn));
    }
    if (!helperOn) hideHelperPop(true);
  }

  function syncLangBadge() {
    const code = I.getLang();
    if ($("selLang")) {
      $("selLang").value = code;
      const opt = $("selLang").selectedOptions?.[0];
      $("selLang").title = opt ? `${t("lbl_lang_pfx")}: ${opt.textContent}` : t("lbl_lang_pfx");
    }
    if ($("langCode")) $("langCode").textContent = code.toUpperCase();
  }

  function applyLanguage(code) {
    I.setLang(code);
    syncLangBadge();
    hideHelperPop(true);
    refreshStaticI18n();
    renderInspector();
    syncUI();
    drawAll();
  }

  /* ---- Sync controls from `state` ---- */
  function syncUI() {
    refreshVdivOptions();
    $("selTdiv").value = String(state.tdiv);
    $("selVdiv").value = String(state.vdiv);
    $("selTrigMode").value = String(state.trigMode);
    $("btnRunStop").textContent = state.run ? t("btn_stop") : t("btn_run");
    $("btnRunStop").className = state.run ? "run-on" : "danger";
    $("btnCh1Badge").textContent = state.couplingDc ? "DC" : "AC";
    $("btnProbe").textContent = state.probeX10 ? "10×" : "1×";
    $("btnProbe").className = state.probeX10 ? "on" : "";
    $("btnEdgeRise").className = state.edge === 0 ? "on" : "";
    $("btnEdgeFall").className = state.edge === 1 ? "on" : "";
    const tv = codeToVolts(state.trigLevel);
    if (document.activeElement !== $("inpTrigLvl")) $("inpTrigLvl").value = tv.toFixed(2);
    $("btnGenQuick").textContent = state.gen.on ? t("btn_gen_on") : t("btn_gen_off");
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
    div.innerHTML = `<div class="ph"><span class="ph-title"><span>${title}</span>${hq("pane_" + id)}</span><span class="sub">${sub || ""}</span></div><div class="pb">${bodyHtml}</div>`;
    div.querySelector(".ph").addEventListener("click", (e) => {
      if (e.target.closest(".hq")) return;
      div.classList.toggle("collapsed");
    });
    return div;
  }

  function renderInspector() {
    const insp = $("inspector");
    insp.innerHTML = "";
    const lp = $("lowerPanel");
    if (activeTab === "scope") {
      lp.classList.add("hidden");
      lp.classList.remove("tall");
      insp.appendChild(makePane("trig", t("pane_trig"), `${trigName(state.trigMode)} · ${state.edge ? t("edge_fall") : t("edge_rise")}`, `
        <div class="row"><span class="lbl">${t("lbl_mode")}${hq("ctl_tmode", "lbl_mode")}</span><select id="iTrigMode" aria-label="${t("lbl_mode")}"><option value="0">${trigName(0)}</option><option value="1">${trigName(1)}</option><option value="2">${trigName(2)}</option></select></div>
        <div class="row"><span class="lbl">${t("lbl_edge")}${hq("ctl_edge", "lbl_edge")}</span><div class="seg"><button id="iEdgeR">${t("edge_rise")}</button><button id="iEdgeF">${t("edge_fall")}</button></div></div>
        <div class="row"><span class="lbl">${t("lbl_level")}${hq("ctl_tlevel", "lbl_level")}</span><input id="iTrigRange" type="range" min="0" max="255" aria-label="${t("lbl_level")}" /><span id="iTrigVal" class="mono" style="width:54px;text-align:right"></span></div>
        <div class="row"><span class="lbl">${t("lbl_pos")}${hq("ctl_tpos", "lbl_pos")}</span><input id="iPosRange" type="range" min="0" max="299" aria-label="${t("lbl_pos")}" /><span id="iPosVal" class="mono" style="width:54px;text-align:right"></span></div>
      `));
      insp.appendChild(makePane("vert", t("pane_vert"), P.fmtVdiv(P.VDIV_MV[state.vdiv], state.probeX10) + "/div", `
        <div class="row"><span class="lbl">${t("lbl_coupling")}${hq("ctl_cpl", "lbl_coupling")}</span><div class="seg"><button id="iCplDc">DC</button><button id="iCplAc">AC</button></div></div>
        <div class="row"><span class="lbl">${t("lbl_probe")}${hq("ctl_probe", "lbl_probe")}</span><div class="seg"><button id="iPrb1">1×</button><button id="iPrb10">10×</button></div></div>
        <div class="row"><label for="iOffRange">${t("lbl_offset")}</label><input id="iOffRange" type="range" min="-100" max="100" /><div class="val-group"><span id="iOffVal" class="mono" style="min-width:48px;text-align:right"></span><button id="iOffZero" class="small" title="${t("tip_reset_off")}" aria-label="${t("tip_reset_off")}">↺</button></div></div>
        <div class="row"><span class="lbl">${t("lbl_zerocal")}${hq("ctl_autozero", "btn_autozero")}</span><button id="iAutozero" class="small">${t("btn_run_az")}</button></div>
      `));
      insp.appendChild(makePane("meas", t("pane_meas"), t("sub_capture"), `<div class="meas-grid" id="iMeasGrid"></div>`));
      insp.appendChild(makePane("genq", t("pane_genq"), state.gen.on ? t("btn_on") : t("btn_off"), `
        <div class="row"><span class="lbl">${t("lbl_output")}</span><button id="iGenOn" class="small">${state.gen.on ? t("btn_on") : t("btn_off")}</button></div>
        <div class="row"><label for="iGenWave">${t("lbl_wave")}</label><select id="iGenWave">${P.WAVE_NAMES.map((_, i) => `<option value="${i}">${waveName(i)}</option>`).join("")}</select></div>
        <div class="row"><label for="iGenFreq">${t("lbl_freq_hz")}</label><input id="iGenFreq" type="number" min="1" max="50000" step="1" style="width:94px" /></div>
        <div class="row"><label for="iGenAmp">${t("lbl_amp_vpp")}</label><input id="iGenAmp" type="number" min="0.1" max="3.0" step="0.1" /></div>
        <div class="row"><label for="iGenOff">${t("lbl_off_dc")}</label><input id="iGenOff" type="range" min="0" max="31" /><span id="iGenOffV" class="mono" style="min-width:44px;text-align:right;white-space:nowrap"></span></div>
        <div class="row"><label for="iGenDuty" id="iGenDutyLbl">${t("lbl_duty_sq")}</label><input id="iGenDuty" type="range" min="1" max="99" /><span id="iGenDutyV" class="mono" style="min-width:60px;text-align:right;white-space:nowrap"></span></div>
      `, false));
      insp.appendChild(makePane("keys", t("pane_keys"), "DSO-510", `
        <div class="hw-keys">
          <button data-hwk="5">${t("hk_auto")}</button>
          <button data-hwk="4" title="${t("tip_hw_mode")}">${t("hk_mode")}</button>
          <button data-hwk="2">▲</button>
          <button data-hwk="3">▼</button>
          <button data-hwk="8">◄</button>
          <button data-hwk="7">OK</button>
          <button data-hwk="6">►</button>
          <button data-hwk="1" title="${t("tip_hw_run")}">RUN</button>
        </div>
        <div class="hw-note">${t("hw_note")}</div>
      `, true));
      bindScopeInspector();
    } else if (activeTab === "fft") {
      lp.classList.remove("hidden");
      lp.classList.remove("tall");
      $("lowerTitle").textContent = t("lp_time");
      $("lowerBody").innerHTML = `<canvas id="timeSubCanvas"></canvas>`;
      insp.appendChild(makePane("fftcfg", t("pane_fftcfg"), t("sub_radix2"), `
        <div class="row"><label for="iFftWin">${t("lbl_window")}</label><select id="iFftWin">
          <option value="hann">${t("win_hann")}</option><option value="hamming">${t("win_hamming")}</option>
          <option value="blackman">${t("win_blackman")}</option><option value="rect">${t("win_rect")}</option>
        </select></div>
        <div class="row"><label>${t("lbl_bins")}</label><span id="iFftBins" class="mono dim">—</span></div>
        <div class="row"><label>${t("lbl_res")}</label><span id="iFftDf" class="mono dim">—</span></div>
      `));
      insp.appendChild(makePane("peaks", t("pane_peaks"), t("sub_top8"), `<table class="data" id="iPeakTable"><thead><tr><th>${t("th_har")}</th><th>${t("th_freq")}</th><th>${t("th_level")}</th><th>${t("th_rel")}</th></tr></thead><tbody></tbody></table>`));
      $("iFftWin").value = fftWindow;
      $("iFftWin").addEventListener("change", (e) => { fftWindow = e.target.value; drawAll(); });
    } else if (activeTab === "measure") {
      lp.classList.remove("hidden");
      lp.classList.add("tall");
      $("lowerTitle").textContent = t("lp_stats");
      $("lowerSub").textContent = "";
      $("lowerBody").innerHTML = `<table class="data" id="statTable"><thead><tr><th>${t("th_metric")}</th><th>${t("th_now")}</th><th>${t("th_mean")}</th><th>${t("th_min")}</th><th>${t("th_max")}</th><th style="text-transform:none">σ</th><th>N</th></tr></thead><tbody></tbody></table>`;
      insp.appendChild(makePane("cur", t("pane_cur"), showCursors ? t("btn_on") : t("btn_off"), `
        <div class="row"><label>${t("lbl_enabled")}</label><button id="iCurTog" class="small">${showCursors ? t("btn_hide") : t("btn_show")}</button></div>
        <div class="row"><label>${t("lbl_cur_a")}</label><span id="iCurA" class="mono">—</span></div>
        <div class="row"><label>${t("lbl_cur_b")}</label><span id="iCurB" class="mono">—</span></div>
        <div class="row"><label>Δt</label><span id="iCurDt" class="mono trig-c">—</span></div>
        <div class="row"><label>1 / Δt</label><span id="iCurF" class="mono cyan-c">—</span></div>
        <div class="row"><label>ΔV (A→B)</label><span id="iCurDv" class="mono c1">—</span></div>
      `));
      insp.appendChild(makePane("statctl", t("pane_statctl"), t("sub_running"), `
        <div class="row"><label>${t("lbl_history")}</label><button id="iStatReset" class="small danger">${t("btn_reset_stats")}</button></div>
      `));
      $("iCurTog").addEventListener("click", () => { showCursors = !showCursors; $("btnCursors").classList.toggle("on", showCursors); renderInspector(); updateMarkers(); drawAll(); });
      $("iStatReset").addEventListener("click", () => { stats.reset(); renderStatsTable(); toast("Statistics reset"); });
    } else if (activeTab === "gen") {
      lp.classList.add("hidden");
      lp.classList.remove("tall");
      insp.appendChild(makePane("genfull", t("pane_genfull"), "0–50 kHz · DAC1", `
        <canvas id="genPreview" class="gen-preview"></canvas>
        <div class="row"><span class="lbl">${t("lbl_output")}</span><button id="gOn" class="small">${state.gen.on ? t("btn_on") : t("btn_off")}</button></div>
        <div class="row"><label for="gWave">${t("lbl_waveform")}</label><select id="gWave">${P.WAVE_NAMES.map((_, i) => `<option value="${i}">${waveName(i)}</option>`).join("")}</select></div>
        <div class="row"><label for="gFreq">${t("lbl_frequency")}</label><div class="val-group"><input id="gFreq" type="number" min="1" max="50000" step="1" style="width:94px" /><span class="dim mono">Hz</span></div></div>
        <div class="row"><label>${t("lbl_quick_freq")}</label><div class="seg">
          <button data-gf="100" class="small">100</button><button data-gf="1000" class="small">1k</button>
          <button data-gf="10000" class="small">10k</button><button data-gf="50000" class="small">50k</button>
        </div></div>
        <div class="row"><label for="gAmp">${t("lbl_amp")}</label><input id="gAmp" type="range" min="1" max="30" /><span id="gAmpV" class="mono" style="width:52px;text-align:right"></span></div>
        <div class="row"><label for="gOff">${t("lbl_off_dc")}</label><input id="gOff" type="range" min="0" max="31" /><span id="gOffV" class="mono" style="width:52px;text-align:right"></span></div>
        <div class="row"><label for="gDuty" id="gDutyLbl">${t("lbl_duty_sq")}</label><input id="gDuty" type="range" min="1" max="99" /><span id="gDutyV" class="mono" style="min-width:60px;text-align:right;white-space:nowrap"></span></div>
        <div class="hw-note">${t("gen_note")}</div>
      `));
      bindGenInspector();
      drawGenPreview();
    } else if (activeTab === "logger") {
      lp.classList.remove("hidden");
      lp.classList.remove("tall");
      $("lowerTitle").textContent = t("lp_logger");
      $("lowerSub").textContent = "";
      $("lowerBody").innerHTML = `<div style="padding:10px;display:flex;gap:20px;flex-wrap:wrap;font-family:var(--mono);font-size:12px" id="logSummary"></div>`;
      insp.appendChild(makePane("logctl", t("pane_logctl"), t("sub_log_cap"), `
        <div class="row"><label for="lRate">${t("lbl_rate")}</label><select id="lRate">${P.LOG_RATES.map(r => `<option value="${r}">${P.fmtSI(r, "S/s", 3, true)}</option>`).join("")}</select></div>
        <div class="row"><label for="lWin">${t("lbl_win")}</label><select id="lWin"><option value="1">1 s</option><option value="5">5 s</option><option value="10">10 s</option><option value="30">30 s</option><option value="60">60 s</option></select></div>
        <div class="row"><button id="lStart" style="flex:1" class="run-on">${logState.active ? t("btn_log_stop") : t("btn_log_start")}</button></div>
        <div class="row"><span class="lbl">${t("lbl_rec_csv")}</span><div class="val-group"><button id="lRec" class="small ${logState.recording ? "danger" : ""}">${logState.recording ? t("btn_rec_stop") : t("btn_rec_start")}</button><button id="lOpenViewer" class="small" ${logState.csvLines.length > 3 ? "" : "disabled"}>${t("btn_open_last")}</button></div></div>
        <div class="hw-note">${t("log_note")}</div>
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
      $("lowerTitle").textContent = t("lp_viewer");
      $("lowerSub").textContent = viewer.name ? `${viewer.name} · ${viewer.kind}` : t("v_no_file");
      $("lowerBody").innerHTML = `<div class="viewer-summary" id="viewerSummary"></div>`;
      insp.appendChild(makePane("vfile", t("pane_vfile"), viewer.name ? viewer.kind : t("sub_offline"), `
        <div class="row"><button id="vOpen" style="flex:1" class="on">${t("btn_open_csv")}</button><button id="vClear" class="small" ${viewer.volts ? "" : "disabled"}>${t("btn_clear")}</button></div>
        <div class="row"><button id="vLoadLog" style="flex:1" ${logState.csvLines.length > 3 ? "" : "disabled"}>${t("btn_load_last_log")}</button></div>
        <div id="vMeta" class="viewer-meta">${t("v_meta_empty")}</div>
      `));
      insp.appendChild(makePane("vzoom", t("pane_vzoom"), viewer.volts ? `${(1 / Math.max(0.0005, viewer.frac)).toFixed(1)}×` : "1.0×", `
        <div class="row"><div class="seg" style="flex:1"><button id="vZoomIn" style="flex:1">${t("btn_zoom_in")}</button><button id="vZoomOut" style="flex:1">${t("btn_zoom_out")}</button><button id="vFit" style="flex:1">${t("btn_fit_all")}</button></div></div>
        <div class="row"><button id="vPanL" class="small" style="flex:1">${t("btn_pan_l")}</button><button id="vPanR" class="small" style="flex:1">${t("btn_pan_r")}</button></div>
        <div class="hw-note">${t("v_zoom_note")}</div>
      `));
      insp.appendChild(makePane("vmeas", t("pane_vmeas"), t("sub_visible"), `<table class="data" id="vMeasTable"><tbody></tbody></table>`));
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
    $("iGenOff").addEventListener("input", (e) => setGen(state.gen.wave === 4 ? { dcDv: +e.target.value } : { offsetDv: +e.target.value }));
    $("iGenDuty").addEventListener("input", (e) => { if (state.gen.wave === 1) setGen({ dutyPct: +e.target.value }); });
    document.querySelectorAll("[data-hwk]").forEach(btn => {
      const k = +btn.dataset.hwk;
      if (k === 1) {
        /* RUN: single-click Run/Stop (KEY 1); double-click saves CSV to flash (KEY 1 | 0x80 = 129). */
        btn.addEventListener("click", () => {
          clearTimeout(runClickTimer);
          runClickTimer = setTimeout(() => {
            if (mode === "live") { if (!canMutate()) return; sendCmd("KEY 1"); }
            else setRun(!state.run);
          }, 260);
        });
        btn.addEventListener("dblclick", (e) => {
          e.preventDefault();
          clearTimeout(runClickTimer);
          triggerScopeSave("KEY 129");
        });
        return;
      }
      if (k === 4) {
        /* MODE: single-click cycles controls (KEY 4); double-click opens/closes Settings (KEY 4 | 0x80 = 132). */
        btn.addEventListener("click", () => {
          clearTimeout(modeClickTimer);
          modeClickTimer = setTimeout(() => {
            if (mode === "live") { if (!canMutate()) return; sendCmd("KEY 4"); }
            else toast("Demo: MODE (short)");
          }, 260);
        });
        btn.addEventListener("dblclick", (e) => {
          e.preventDefault();
          clearTimeout(modeClickTimer);
          if (mode === "live") { if (!canMutate()) return; sendCmd("KEY 132"); }
          else toast("Demo: MODE double-click (Settings)");
        });
        return;
      }
      btn.addEventListener("click", () => {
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
    $("gDuty").addEventListener("input", (e) => { if (state.gen.wave === 1) setGen({ dutyPct: +e.target.value }); });
    document.querySelectorAll("[data-gf]").forEach(b => b.addEventListener("click", () => setGen({ freqHz: +b.dataset.gf })));
  }

  function syncInspectorValues() {
    const setSub = (pane, text) => {
      const el = document.querySelector(`[data-pane="${pane}"] .ph .sub`);
      if (el) el.textContent = text;
    };
    setSub("trig", `${trigName(state.trigMode)} · ${state.edge ? t("edge_fall") : t("edge_rise")}`);
    setSub("vert", P.fmtVdiv(P.VDIV_MV[state.vdiv], state.probeX10) + "/div");
    setSub("genq", state.gen.on ? t("btn_on") : t("btn_off"));
    setSub("cur", showCursors ? t("btn_on") : t("btn_off"));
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
      if ($("iOffVal")) {
        const offV = state.offset * vpcOf();
        $("iOffVal").textContent = P.fmtSI(Math.abs(offV) < vpcOf() * 0.05 ? 0 : offV, "V", 2, true);
        $("iOffVal").title = `${state.offset} codes (${(state.offset / P.CODES_PER_DIV).toFixed(2)} div)`;
      }
      $("iGenOn").textContent = state.gen.on ? t("btn_on") : t("btn_off");
      $("iGenOn").className = state.gen.on ? "small gen-on" : "small";
      $("iGenWave").value = String(state.gen.wave);
      if (document.activeElement !== $("iGenFreq")) $("iGenFreq").value = String(state.gen.freqHz);
      if (document.activeElement !== $("iGenAmp")) $("iGenAmp").value = (state.gen.ampDv / 10).toFixed(1);
      if ($("iGenOff")) {
        const iov = state.gen.wave === 4 ? state.gen.dcDv : state.gen.offsetDv;
        $("iGenOff").value = String(iov);
        $("iGenOffV").textContent = (iov / 10).toFixed(1) + " V";
        const isSq = state.gen.wave === 1;
        $("iGenDuty").value = String(state.gen.dutyPct);
        $("iGenDuty").disabled = !isSq;
        $("iGenDutyLbl").style.opacity = isSq ? "1" : "0.45";
        $("iGenDutyV").style.opacity = isSq ? "1" : "0.5";
        $("iGenDutyV").textContent = isSq ? `${state.gen.dutyPct}%` : `${state.gen.dutyPct}% ${t("sq_only")}`;
      }
    }
    if ($("gOn")) {
      $("gOn").textContent = state.gen.on ? t("btn_on") : t("btn_off");
      $("gOn").className = state.gen.on ? "small gen-on" : "small";
      $("gWave").value = String(state.gen.wave);
      if (document.activeElement !== $("gFreq")) $("gFreq").value = String(state.gen.freqHz);
      $("gAmp").value = String(state.gen.ampDv);
      $("gAmpV").textContent = (state.gen.ampDv / 10).toFixed(1) + " V";
      const ov = state.gen.wave === 4 ? state.gen.dcDv : state.gen.offsetDv;
      $("gOff").value = String(ov);
      $("gOffV").textContent = (ov / 10).toFixed(1) + " V";
      const isSq = state.gen.wave === 1;
      $("gDuty").value = String(state.gen.dutyPct);
      $("gDuty").disabled = !isSq;
      if ($("gDutyLbl")) $("gDutyLbl").style.opacity = isSq ? "1" : "0.45";
      $("gDutyV").style.opacity = isSq ? "1" : "0.5";
      $("gDutyV").textContent = isSq ? `${state.gen.dutyPct}%` : `${state.gen.dutyPct}% ${t("sq_only")}`;
      drawGenPreview();
    }
  }

  function resetAvg() {
    avgBuf = null;
    avgCount = 0;
    avgKey = "";
    avgTrigIdx = 0;
    if ($("selAvg")) $("selAvg").title = avgMode > 0 ? t("tip_avg_cnt").replace("{c}", avgCount).replace("{m}", avgMode) : t("tip_avg");
  }

  function applyAveraging(f) {
    if (!avgMode || !f || !f.samples.length) return f;
    const key = `${f.samples.length}|${f.meta.rateHz}|${f.meta.vdivMv}|${f.meta.couplingDc}|${f.meta.probeX10}|${f.meta.zeroCode}|${f.meta.trigMode}|${f.meta.edge}|${f.meta.trigLevelCode}|${state.trigPos}`;
    if (!avgBuf || avgBuf.length !== f.samples.length || key !== avgKey) {
      avgBuf = new Float64Array(f.samples.length);
      for (let i = 0; i < f.samples.length; i++) avgBuf[i] = f.samples[i];
      avgCount = 1;
      avgKey = key;
      avgTrigIdx = f.meta.trigIndex;
    } else {
      avgCount = Math.min(avgMode, avgCount + 1);
      const k = 1 / avgCount;
      const shift = f.meta.trigIndex - avgTrigIdx;
      const n = f.samples.length;
      for (let i = 0; i < n; i++) {
        const si = i + shift;
        const src = (si >= 0 && si < n) ? f.samples[si] : f.samples[Math.max(0, Math.min(n - 1, si))];
        avgBuf[i] += (src - avgBuf[i]) * k;
      }
    }
    const rounded = new Uint8Array(avgBuf.length);
    const smooth = new Float32Array(avgBuf.length);
    for (let i = 0; i < avgBuf.length; i++) {
      const v = avgBuf[i];
      smooth[i] = v;
      rounded[i] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
    }
    if ($("selAvg")) $("selAvg").title = t("tip_avg_cnt").replace("{c}", avgCount).replace("{m}", avgMode);
    return {
      ...f,
      meta: { ...f.meta, trigIndex: avgTrigIdx },
      samples: rounded,
      avgSamples: smooth
    };
  }

  function toggleRefTrace() {
    if (refTrace) {
      refTrace = null;
      if ($("btnRef")) {
        $("btnRef").classList.remove("ref-on");
        $("btnRef").setAttribute("aria-pressed", "false");
        $("btnRef").textContent = t("btn_ref");
      }
      toast("Reference trace cleared");
      drawAll();
      return;
    }
    const f = heldFrame || currentFrame;
    if (!f || !f.samples.length) { toast("No waveform captured yet"); return; }
    const src = f.avgSamples || f.samples;
    const vpc = (f.meta.vdivMv / (P.CODES_PER_DIV * 1000)) * (f.meta.probeX10 ? 10 : 1);
    const volts = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) volts[i] = (src[i] - f.meta.zeroCode) * vpc;
    refTrace = {
      volts,
      rateHz: f.meta.rateHz,
      trigIndex: f.meta.trigIndex
    };
    if ($("btnRef")) {
      $("btnRef").classList.add("ref-on");
      $("btnRef").setAttribute("aria-pressed", "true");
      $("btnRef").textContent = t("btn_ref_clr");
    }
    toast("Reference trace saved (cyan)");
    drawAll();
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
  function setTdiv(i) { if (!canMutate()) return; i = Math.max(0, Math.min(P.TDIV_NS.length - 1, i)); state.tdiv = i; userZoomed = false; viewRelFrac = -(state.trigPos / 300) * viewFrac; clearPersist(); sendCmd(`TDIV ${i}`); syncUI(); }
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
  function setTrigMode(m) {
    if (!canMutate()) return;
    if (m === 0 || m === 1) lastContTrigMode = m;
    state.trigMode = m;
    sendCmd(`TMODE ${m}`);
    syncUI();
  }
  function setEdge(e) { if (!canMutate()) return; state.edge = e ? 1 : 0; sendCmd(`EDGE ${state.edge}`); syncUI(); }
  function setTrigLevel(c) { if (!canMutate()) return; c = Math.max(0, Math.min(255, Math.round(c))); state.trigLevel = c; sendCmd(`TLVL ${c}`); syncUI(); drawAll(); }
  function setTrigPos(p) {
    if (!canMutate()) return;
    p = Math.max(0, Math.min(299, Math.round(p)));
    state.trigPos = p;
    const f = heldFrame || currentFrame;
    if (f && f.samples.length) {
      viewRelFrac = clampViewRelFrac(f, -(p / 300) * viewFrac, viewFrac);
    }
    sendCmd(`TPOS ${p}`);
    syncUI();
    drawAll();
  }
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
      $("lStart").textContent = logState.active ? t("btn_log_stop") : t("btn_log_start");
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
      $("lRec").textContent = logState.recording ? t("btn_rec_stop") : t("btn_rec_start");
      $("lRec").className = logState.recording ? "small danger" : "small";
    }
  }

  function updateLogSummary() {
    const el = $("logSummary");
    if (!el) return;
    el.innerHTML = `
      <div><span class="muted">${t("sum_rate")}</span><div class="cyan-c">${P.fmtSI(logState.rateHz, "S/s", 3, true)}</div></div>
      <div><span class="muted">${t("sum_samples")}</span><div>${logState.count.toLocaleString()}</div></div>
      <div><span class="muted">${t("sum_dropped")}</span><div class="${logState.dropped ? "err-c" : "ok-c"}">${logState.dropped}</div></div>
      <div><span class="muted">${t("sum_min")}</span><div>${Number.isFinite(logState.vmin) ? P.fmtSI(logState.vmin, "V", 3) : "—"}</div></div>
      <div><span class="muted">${t("sum_max")}</span><div>${Number.isFinite(logState.vmax) ? P.fmtSI(logState.vmax, "V", 3) : "—"}</div></div>
      <div><span class="muted">${t("sum_mean")}</span><div class="c1">${logState.count ? P.fmtSI(logState.vmean, "V", 3) : "—"}</div></div>
    `;
  }

  /* ---- Measurements & Stats tables ---- */
  const MEAS_KEYS = [
    ["Freq", "freq", "Hz"], ["Period", "period", "s"],
    ["Duty+", "dutyP", "%"], ["Duty-", "dutyN", "%"],
    ["Width+", "widP", "s"], ["Width-", "widN", "s"],
    ["Rise", "rise", "s"], ["Fall", "fall", "s"],
    ["Vmax", "vmax", "V"], ["Vmin", "vmin", "V"],
    ["Vpp", "vpp", "V"], ["Vampl", "vampl", "V"],
    ["Vrms", "vrms", "V"], ["Vavg", "vavg", "V"]
  ];

  function fmtMeasVal(v, unit) {
    if (!Number.isFinite(v)) return "---";
    if (unit === "%") return v.toFixed(1) + "%";
    return P.fmtSI(v, unit, 3);
  }

  function renderMeasTables() {
    const lang = I.getLang();
    if ($("iMeasGrid")) {
      const grid = $("iMeasGrid");
      if (grid.children.length !== MEAS_KEYS.length || grid.dataset.lang !== lang) {
        grid.dataset.lang = lang;
        grid.innerHTML = MEAS_KEYS.map(([, k]) =>
          `<div class="meas-cell"><span class="meas-lbl">${t("m_" + k)}${hq("m_" + k)}</span><span class="meas-val${k === "vpp" || k === "freq" ? " c1" : ""}">---</span></div>`
        ).join("");
      }
      MEAS_KEYS.forEach(([, k, u], i) => {
        const cell = grid.children[i].children[1];
        const val = lastMeas ? fmtMeasVal(lastMeas[k], u) : "---";
        if (cell.textContent !== val) cell.textContent = val;
      });
    }
    renderStatsTable();
  }

  function renderStatsTable() {
    if (!$("statTable")) return;
    const tb = $("statTable").querySelector("tbody");
    const lang = I.getLang();
    if (tb.children.length !== MEAS_KEYS.length || tb.dataset.lang !== lang) {
      tb.dataset.lang = lang;
      tb.innerHTML = MEAS_KEYS.map(([, k]) =>
        `<tr><td>${t("m_" + k)}${hq("m_" + k)}</td><td class="c1">---</td><td>—</td><td>—</td><td>—</td><td>—</td><td>0</td></tr>`
      ).join("");
    }
    MEAS_KEYS.forEach(([, k, u], i) => {
      const row = tb.children[i].children;
      const s = stats.get(k);
      const nowTxt = lastMeas ? fmtMeasVal(lastMeas[k], u) : "---";
      row[1].textContent = nowTxt;
      row[1].className = s ? "c1" : "";
      row[2].textContent = s ? fmtMeasVal(s.mean, u) : "—";
      row[3].textContent = s ? fmtMeasVal(s.min, u) : "—";
      row[4].textContent = s ? fmtMeasVal(s.max, u) : "—";
      row[5].textContent = s ? fmtMeasVal(s.sd, u) : "—";
      row[6].textContent = s ? String(s.n) : "0";
    });
  }

  /* ---- Draggable markers & rulers (pure trigger-relative coordinates) ---- */
  function baseScreenFrac(f) {
    if (!f || !f.samples.length) return 0.25;
    const screenSamples = Math.min(f.samples.length, Math.max(120, Math.round(f.meta.rateHz * P.TDIV_NS[state.tdiv] * 10 / 1e9)));
    return Math.min(1, screenSamples / f.samples.length);
  }

  function navRelBounds(f) {
    const bs = baseScreenFrac(f);
    const preFrac = (state.trigPos / 300) * bs;
    const navStart = bs >= 0.999 ? -preFrac : -Math.max(preFrac, 0.25);
    return { navStart, navSpan: 1 };
  }

  function clampViewRelFrac(f, rel, frac = viewFrac) {
    const { navStart, navSpan } = navRelBounds(f);
    return Math.max(navStart, Math.min(navStart + navSpan - frac, rel));
  }

  function scopeWindow(f) {
    const n = f.samples.length;
    const span = Math.max(2, Math.round(viewFrac * n));
    const s0 = f.meta.trigIndex + Math.round(viewRelFrac * n);
    return { s0, s1: s0 + span, span, n };
  }

  function syncDefaultViewport(f) {
    if (!f || !f.samples.length) return;
    if (!userZoomed) {
      viewFrac = baseScreenFrac(f);
      viewRelFrac = -(state.trigPos / 300) * viewFrac;
    }
    viewRelFrac = clampViewRelFrac(f, viewRelFrac, viewFrac);
  }

  function resetViewport(f = heldFrame || currentFrame) {
    userZoomed = false;
    if (f && f.samples.length) {
      viewFrac = baseScreenFrac(f);
      viewRelFrac = -(state.trigPos / 300) * viewFrac;
    }
    syncDefaultViewport(f);
    drawAll();
  }

  function zoomScopeAt(factor, anchorFx = 0.5) {
    const f = heldFrame || currentFrame;
    const old = viewFrac;
    let next = Math.max(0.05, Math.min(1, old * factor));
    if (f && f.samples.length) {
      const bs = baseScreenFrac(f);
      // Snap back to exact 1.0× (10 hardware divs) when wheel steps land close to it
      if (Math.abs(old - bs) / bs > 0.005 && Math.abs(next - bs) / bs < 0.09) next = bs;
      const anchorRel = viewRelFrac + anchorFx * old;
      const wantedRel = anchorRel - anchorFx * next;
      const defaultRel = -(state.trigPos / 300) * bs;
      viewFrac = next;
      if (Math.abs(next - bs) < 1e-6 && (old > bs || Math.abs(wantedRel - defaultRel) < bs * 0.12)) {
        viewRelFrac = defaultRel;
        userZoomed = false;
      } else {
        viewRelFrac = clampViewRelFrac(f, wantedRel, next);
        userZoomed = true;
      }
    } else {
      viewFrac = next;
      userZoomed = true;
    }
    drawAll();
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
      const { s0, span } = scopeWindow(f);
      txFrac = (f.meta.trigIndex - s0) / Math.max(1, span - 1);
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
      const hwTdivStr = `${P.fmtTdiv(P.TDIV_NS[state.tdiv])}/div`;
      const baseScreen = f ? baseScreenFrac(f) : 1;
      const visDur = f ? scopeWindow(f).span / f.meta.rateHz : P.TDIV_NS[state.tdiv] * 10 * 1e-9;
      const t0 = f ? (scopeWindow(f).s0 - f.meta.trigIndex) / f.meta.rateHz : -visDur * (state.trigPos / 299);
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
      const zoomRatio = baseScreen / Math.max(0.01, viewFrac);
      const isZoomed = f && Math.abs(viewFrac - baseScreen) / baseScreen > 0.01;
      $("tkView").textContent = `View ${P.fmtSI(visDur, "s", 3, true)}`;
      $("tkZoom").textContent = `Zoom ${zoomRatio.toFixed(1)}×`;
      $("tbTdiv").textContent = isZoomed ? `${P.fmtSI(visDur / 10, "s", 3, true)}/div (${zoomRatio.toFixed(1)}×)` : hwTdivStr;
      $("tbTdiv").classList.toggle("zoomed", !!isZoomed);
      $("tbTdiv").title = isZoomed ? `Zoomed display scale (${hwTdivStr} HW capture · ${zoomRatio.toFixed(1)}×)` : hwTdivStr;
    } else if (activeTab === "fft" && f) {
      $("tbTdiv").textContent = `${P.fmtTdiv(P.TDIV_NS[state.tdiv])}/div`;
      $("tbTdiv").classList.remove("zoomed");
      $("tbTdiv").title = `${P.fmtTdiv(P.TDIV_NS[state.tdiv])}/div`;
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
      $("tbTdiv").textContent = `${P.fmtTdiv(P.TDIV_NS[state.tdiv])}/div`;
      $("tbTdiv").classList.remove("zoomed");
      $("tbTdiv").title = `${P.fmtTdiv(P.TDIV_NS[state.tdiv])}/div`;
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
      $("tbTdiv").textContent = `${P.fmtTdiv(P.TDIV_NS[state.tdiv])}/div`;
      $("tbTdiv").classList.remove("zoomed");
      $("tbTdiv").title = `${P.fmtTdiv(P.TDIV_NS[state.tdiv])}/div`;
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
      $("tbTdiv").textContent = `${P.fmtTdiv(P.TDIV_NS[state.tdiv])}/div`;
      $("tbTdiv").classList.remove("zoomed");
      $("tbTdiv").title = `${P.fmtTdiv(P.TDIV_NS[state.tdiv])}/div`;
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
    const { s0, span, n } = scopeWindow(f);
    const denom = Math.max(1, span - 1);

    // Subtle tint if trigger-locked viewport extends past capture start/end
    if (s0 < 0 || s0 + span - 1 > n - 1) {
      ctx.save();
      ctx.fillStyle = "rgba(0,0,0,0.28)";
      if (s0 < 0) ctx.fillRect(0, 0, Math.min(w, (-s0 / denom) * w), h);
      if (s0 + span - 1 > n - 1) {
        const xs = Math.max(0, ((n - 1 - s0) / denom) * w);
        ctx.fillRect(xs, 0, w - xs, h);
      }
      ctx.restore();
    }

    // Trigger guides (horizontal level + exact vertical T=0 line)
    ctx.save();
    ctx.strokeStyle = cssVar("--trigger");
    ctx.setLineDash([4, 4]);
    ctx.globalAlpha = 0.65;
    const ty = codeToY(state.trigLevel);
    ctx.beginPath(); ctx.moveTo(0, ty); ctx.lineTo(w, ty); ctx.stroke();
    ctx.setLineDash([]);
    const tx = ((f.meta.trigIndex - s0) / denom) * w;
    if (tx >= 0 && tx <= w) {
      ctx.globalAlpha = 0.5;
      ctx.beginPath(); ctx.moveTo(tx, 0); ctx.lineTo(tx, h); ctx.stroke();
    }
    ctx.restore();

    // Real timed / infinite persistence cloud (offscreen buffer: Off / 500ms / 1s / Inf)
    if (state.persist > 0) {
      const pw = Math.max(1, Math.round(w)), ph = Math.max(1, Math.round(h));
      const key = `${pw}x${ph}|${f.meta.rateHz}|${f.meta.vdivMv}|${f.meta.couplingDc}|${f.meta.probeX10}|${f.meta.zeroCode}|${state.trigPos}|${Math.round(viewFrac * 1000)}|${Math.round(viewRelFrac * 1000)}`;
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
      ctx.save();
      ctx.globalAlpha = state.persist === 3 ? 0.55 : 0.78;
      ctx.drawImage(persistCanvas, 0, 0, w, h);
      ctx.restore();
    }

    // Saved cyan Reference (REF) trace behind live waveform
    if (refTrace && refTrace.volts.length) {
      const vpcNow = (f.meta.vdivMv / (P.CODES_PER_DIV * 1000)) * (f.meta.probeX10 ? 10 : 1);
      const tStart = (s0 - f.meta.trigIndex) / f.meta.rateHz;
      const tSpan = denom / f.meta.rateHz;
      ctx.save();
      ctx.strokeStyle = cssVar("--cyan");
      ctx.globalAlpha = 0.52;
      ctx.lineWidth = 1.4;
      ctx.lineJoin = "round";
      ctx.beginPath();
      const rn = refTrace.volts.length;
      const rs0 = Math.max(0, Math.floor(refTrace.trigIndex + tStart * refTrace.rateHz));
      const rs1 = Math.min(rn - 1, Math.ceil(refTrace.trigIndex + (tStart + tSpan) * refTrace.rateHz));
      let started = false;
      const step = Math.max(1, Math.floor((rs1 - rs0) / Math.max(1, w * 2)));
      for (let i = rs0; i <= rs1; i += step) {
        const ti = (i - refTrace.trigIndex) / refTrace.rateHz;
        const x = ((ti - tStart) / tSpan) * w;
        const c = f.meta.zeroCode + refTrace.volts[i] / vpcNow;
        const y = ((227 - c) / 199) * h;
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Main CH1 waveform with phosphor glow (uses smooth averaged samples when Avg is active)
    const drawSamples = f.avgSamples || f.samples;
    ctx.save();
    ctx.strokeStyle = cssVar("--c1-glow");
    ctx.lineWidth = 4;
    ctx.lineJoin = "round";
    plotSamples(ctx, drawSamples, s0, span, w, h);
    ctx.strokeStyle = cssVar("--c1");
    ctx.lineWidth = 1.8;
    plotSamples(ctx, drawSamples, s0, span, w, h);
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

      const dt = Math.abs(curB - curA) * (span / f.meta.rateHz);
      const ia = Math.round(s0 + curA * denom);
      const ib = Math.round(s0 + curB * denom);
      const vpc = (f.meta.vdivMv / 25000) * (f.meta.probeX10 ? 10 : 1);
      const va = (ia >= 0 && ia < n) ? (f.samples[ia] - f.meta.zeroCode) * vpc : NaN;
      const vb = (ib >= 0 && ib < n) ? (f.samples[ib] - f.meta.zeroCode) * vpc : NaN;
      const dtTxt = P.fmtSI(dt, "s", 3);
      const fTxt = dt > 0 ? P.fmtSI(1 / dt, "Hz", 3) : "—";
      const dvTxt = (Number.isFinite(va) && Number.isFinite(vb)) ? P.fmtSI(vb - va, "V", 3) : "---";
      $("curChip").textContent = `A→B  Δt ${dtTxt}  (${fTxt})  ΔV ${dvTxt}`;
      if ($("iCurA")) {
        $("iCurA").textContent = Number.isFinite(va) ? P.fmtSI(va, "V", 3) : "---";
        $("iCurB").textContent = Number.isFinite(vb) ? P.fmtSI(vb, "V", 3) : "---";
        $("iCurDt").textContent = dtTxt;
        $("iCurF").textContent = fTxt;
        $("iCurDv").textContent = dvTxt;
      }
    }

    drawNav(f);
  }

  function plotSamples(ctx, samples, s0, span, w, h) {
    const n = samples.length;
    ctx.beginPath();
    if (span > w * 2) {
      // Peak min/max per column for crisp high-density envelopes (skips out-of-buffer edges cleanly)
      const cols = Math.floor(w);
      for (let x = 0; x < cols; x++) {
        const a = Math.max(0, s0 + Math.floor((x / w) * span));
        const b = Math.min(n, s0 + Math.floor(((x + 1) / w) * span) + 1);
        if (a >= b) continue;
        let mn = 255, mx = 0;
        for (let i = a; i < b; i++) { const v = samples[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
        const y0 = ((227 - mx) / 199) * h;
        const y1 = ((227 - mn) / 199) * h;
        ctx.moveTo(x, y0);
        ctx.lineTo(x, y1 === y0 ? y0 + 0.5 : y1);
      }
    } else {
      const i0 = Math.max(0, -s0);
      const i1 = Math.min(span - 1, n - 1 - s0);
      const denom = Math.max(1, span - 1);
      for (let i = i0; i <= i1; i++) {
        const x = (i / denom) * w;
        const y = ((227 - samples[s0 + i]) / 199) * h;
        if (i === i0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  function drawNav(f) {
    const { ctx, w, h } = resizeCanvas($("navCanvas"));
    ctx.fillStyle = cssVar("--input");
    ctx.fillRect(0, 0, w, h);
    if (!f || !f.samples.length) return;
    const { navStart, navSpan } = navRelBounds(f);
    const n = f.samples.length;
    const navS0 = f.meta.trigIndex + Math.round(navStart * n);
    const navLen = Math.max(2, Math.round(navSpan * n));
    const nd = Math.max(1, navLen - 1);

    // Subtle tint outside this capture's valid samples relative to T=0
    ctx.fillStyle = "rgba(0,0,0,0.32)";
    if (navS0 < 0) ctx.fillRect(0, 0, Math.min(w, (-navS0 / nd) * w), h);
    if (navS0 + navLen - 1 > n - 1) {
      const xs = Math.max(0, ((n - 1 - navS0) / nd) * w);
      ctx.fillRect(xs, 0, w - xs, h);
    }

    ctx.strokeStyle = cssVar("--c1");
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1;
    plotSamples(ctx, f.samples, navS0, navLen, w, h);
    ctx.globalAlpha = 1;

    // Fixed T=0 marker inside REC bar
    const ntx = (-navStart / navSpan) * w;
    if (ntx >= 0 && ntx <= w) {
      ctx.strokeStyle = cssVar("--trigger");
      ctx.globalAlpha = 0.75;
      ctx.beginPath(); ctx.moveTo(ntx + 0.5, 0); ctx.lineTo(ntx + 0.5, h); ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const x0 = ((viewRelFrac - navStart) / navSpan) * w;
    const vw = Math.max(6, (viewFrac / navSpan) * w);
    ctx.fillStyle = "rgba(0,0,0,0.42)";
    ctx.fillRect(0, 0, Math.max(0, x0), h);
    ctx.fillRect(x0 + vw, 0, Math.max(0, w - (x0 + vw)), h);
    ctx.strokeStyle = cssVar("--accent");
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0 + 0.5, 1, vw - 1, h - 2);
    $("navRange").textContent = `${(n / 1000).toFixed(1)}k`;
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
        mEl.textContent = t("v_meta_empty");
      } else {
        const kb = viewer.size >= 1048576 ? `${(viewer.size / 1048576).toFixed(2)} MB` : `${(viewer.size / 1024).toFixed(1)} KB`;
        const extra = [
          viewer.meta.coupling ? `${t("lbl_coupling")}: ${viewer.meta.coupling}` : "",
          viewer.meta.probe ? `${t("lbl_probe")}: ${viewer.meta.probe}×` : "",
          viewer.meta.trigger ? `${t("pane_trig")}: ${viewer.meta.trigger}` : ""
        ].filter(Boolean).join(" · ");
        mEl.innerHTML = `<strong>${viewer.name}</strong> (${kb})<br>${viewer.kind} · ${viewer.volts.length.toLocaleString()} pts${extra ? "<br>" + extra : ""}`;
      }
    }
    if (sEl) {
      if (!viewer.volts) {
        sEl.innerHTML = `<span class="muted">${t("v_summary_empty")}</span>`;
      } else {
        const n = viewer.volts.length;
        const s0 = Math.floor(viewer.start * n);
        const s1 = Math.max(s0 + 1, Math.min(n - 1, Math.floor((viewer.start + viewer.frac) * n) - 1));
        sEl.innerHTML = `
          <div><span class="muted">${t("sum_rate")}</span><div class="cyan-c">${P.fmtSI(viewer.rateHz, "S/s", 3, true)}</div></div>
          <div><span class="muted">${t("sum_samples")}</span><div>${n.toLocaleString()}</div></div>
          <div><span class="muted">${t("sum_dur")}</span><div>${P.fmtSI(viewer.duration, "s", 3, true)}</div></div>
          <div><span class="muted">${t("sum_min")}</span><div>${P.fmtSI(viewer.vmin, "V", 3)}</div></div>
          <div><span class="muted">${t("sum_max")}</span><div>${P.fmtSI(viewer.vmax, "V", 3)}</div></div>
          <div><span class="muted">${t("sum_mean")}</span><div class="c1">${P.fmtSI(viewer.vmean, "V", 3)}</div></div>
          <div><span class="muted">${t("sum_gaps")}</span><div class="${viewer.gaps.length ? "err-c" : "ok-c"}">${viewer.gaps.length}</div></div>
          <div><span class="muted">${t("sum_shown")}</span><div>${(s1 - s0 + 1).toLocaleString()} pts</div></div>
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
      ctx.fillText(t("v_empty_main"), w / 2, h / 2 - 6);
      ctx.fillStyle = cssVar("--muted");
      ctx.font = `12px ${cssVar("--mono")}`;
      ctx.fillText(t("v_empty_sub"), w / 2, h / 2 + 16);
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
      tb.innerHTML = vkeys.map(([, k, u]) =>
        `<tr><td>${t("m_" + k)}${hq("m_" + k)}</td><td class="${k === "vpp" || k === "freq" ? "c1" : ""}">${viewer.lastMeas ? fmtMeasVal(viewer.lastMeas[k], u) : "---"}</td></tr>`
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
    if (!frozen && avgMode > 0) f = applyAveraging(f);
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
      if (ti >= 0) {
        if (state.tdiv !== ti) { userZoomed = false; viewRelFrac = -(state.trigPos / 300) * viewFrac; }
        state.tdiv = ti;
      }
      state.couplingDc = !!f.meta.couplingDc;
      state.probeX10 = !!f.meta.probeX10;
      state.trigMode = f.meta.trigMode;
      state.edge = f.meta.edge;
      state.offset = off;
      state.trigLevel = tl;
      if (changed) syncUI();
    }

    if (!frozen) {
      if (f.meta.trigMode === 2 && f.meta.triggered && state.run) {
        state.run = false;
        syncUI();
      } else {
        updateStateChip();
      }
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
      const tdivChanged = s.tdiv !== state.tdiv;
      const tposChanged = s.trigPos !== state.trigPos;
      if (tdivChanged || s.vdiv !== state.vdiv || s.offset !== state.offset ||
          s.couplingDc !== state.couplingDc || s.probeX10 !== state.probeX10 ||
          s.edge !== state.edge || tposChanged ||
          (s.persist !== undefined && s.persist !== state.persist)) {
        clearPersist();
        resetAvg();
      }
      if (tdivChanged) {
        userZoomed = false;
        viewRelFrac = -(s.trigPos / 300) * viewFrac;
      } else if (tposChanged) {
        const cur = heldFrame || currentFrame;
        viewRelFrac = cur && cur.samples.length
          ? clampViewRelFrac(cur, -(s.trigPos / 300) * viewFrac, viewFrac)
          : -(s.trigPos / 300) * viewFrac;
      }
      Object.assign(state, {
        tdiv: s.tdiv, vdiv: s.vdiv, offset: s.offset, trigLevel: s.trigLevel, trigPos: s.trigPos,
        run: s.run, couplingDc: s.couplingDc, probeX10: s.probeX10, trigMode: s.trigMode,
        edge: s.edge, uncal: s.uncal, zeroed: s.zeroed, battPct: s.battPct,
        persist: s.persist !== undefined ? s.persist : state.persist,
        gen: s.gen
      });
      if (s.trigMode === 0 || s.trigMode === 1) lastContTrigMode = s.trigMode;
      syncUI();
    } else if (pkt.type === "frame") {
      handleFrame(pkt);
      if (autoReconnectUntil && mode === "live" && Date.now() - saveArmedAt > 3000) {
        autoReconnectUntil = 0;
        saveArmedAt = 0;
      }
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
    $("connText").textContent = t("conn_demo");
    $("btnConnect").textContent = t("btn_connect");
    $("tkStatus").textContent = t("tk_demo");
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

  /* ---- Save CSV on scope flash + seamless Web Serial auto-reconnect ---- */
  function cancelAutoReconnect() {
    autoReconnectUntil = 0;
    saveArmedAt = 0;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    reconnectingNow = false;
  }

  function triggerScopeSave(cmd = "SAVE") {
    if (mode === "live") {
      if (!canMutate()) return;
      userDisconnected = false;
      saveArmedAt = Date.now();
      autoReconnectUntil = Date.now() + 12000;
      sendCmd(cmd);
      toast("Saving CAPxxxx.CSV to scope flash — USB will auto-reconnect...", 4500);
      return;
    }
    if (mode === "reconnecting") {
      toast("Still reconnecting after CSV save...", 2000);
      return;
    }
    if (cmd === "SAVE" && currentFrame) {
      D.downloadBlob(D.buildFrameCsv(heldFrame || currentFrame), `dso510_demo_${Date.now()}.csv`, "text/csv");
      toast("Demo CSV downloaded");
    } else {
      toast("Connect DSO-510 over USB to save to scope flash");
    }
  }

  function scheduleAutoReconnect(delayMs = 500) {
    clearTimeout(reconnectTimer);
    if (userDisconnected || Date.now() >= autoReconnectUntil) {
      cancelAutoReconnect();
      toast("USB did not reconnect in time — click Connect USB", 4000);
      startDemo();
      return;
    }
    reconnectTimer = setTimeout(tryAutoReconnect, delayMs);
  }

  async function tryAutoReconnect() {
    if (reconnectingNow || userDisconnected || mode !== "reconnecting") return;
    if (Date.now() >= autoReconnectUntil) { scheduleAutoReconnect(0); return; }
    reconnectingNow = true;
    try {
      const port = await P.SerialLink.findScopePort();
      if (!port) { reconnectingNow = false; scheduleAutoReconnect(500); return; }
      await openSerialPort(port, true);
    } catch {
      serialLink = null;
      reconnectingNow = false;
      if (mode === "reconnecting") scheduleAutoReconnect(600);
    }
  }

  /* ---- Connect / Disconnect Web Serial ---- */
  async function openSerialPort(existingPort = null, isAutoReconnect = false) {
    let link = null;
    link = new P.SerialLink(handlePacket, (st, msg) => {
      if (link !== serialLink) return;
      if (st === "connected") {
        reconnectingNow = false;
        const wasReconn = isAutoReconnect || mode === "reconnecting";
        cancelAutoReconnect();
        stopDemo();
        mode = "live";
        remoteCtrl = true;
        if (!wasReconn) {
          stats.reset();
          frameCount = 0;
          currentFrame = null;
          heldFrame = null;
          lastMeas = null;
          userZoomed = false;
          viewRelFrac = -0.125;
          clearPersist();
          resetAvg();
          renderMeasTables();
        }
        $("connPill").className = "pill live";
        $("connText").textContent = t("conn_live");
        $("btnConnect").textContent = t("btn_disconnect");
        toast(wasReconn ? "CSV saved — USB reconnected automatically" : msg, wasReconn ? 3000 : 2200);
        if (!wasReconn) showSafetyBanner(2000);
      } else {
        serialLink = null;
        if (!userDisconnected && Date.now() < autoReconnectUntil) {
          mode = "reconnecting";
          $("connPill").className = "pill warn";
          $("connText").textContent = t("conn_reconn");
          $("btnConnect").textContent = t("btn_disconnect");
          $("tkStatus").textContent = "Saving CAPxxxx.CSV — waiting for DSO-510 to reconnect...";
          reconnectingNow = false;
          scheduleAutoReconnect(700);
          return;
        }
        cancelAutoReconnect();
        $("connPill").className = "pill demo";
        $("connText").textContent = t("conn_demo");
        $("btnConnect").textContent = t("btn_connect");
        if (st === "error") toast(msg, 3500);
        startDemo();
      }
    });
    serialLink = link;
    await link.connect(existingPort);
    if (serialLink === link) await link.send("FRAMES");
  }

  async function toggleConnect() {
    if (mode === "reconnecting") {
      userDisconnected = true;
      cancelAutoReconnect();
      startDemo();
      return;
    }
    if (mode === "live" && serialLink) {
      userDisconnected = true;
      cancelAutoReconnect();
      await serialLink.disconnect();
      serialLink = null;
      startDemo();
      return;
    }
    userDisconnected = false;
    cancelAutoReconnect();
    try {
      await openSerialPort(null, false);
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

    // Navigator pan & zoom (keeps view trigger-locked on live captures!)
    const nav = $("nav");
    nav.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (activeTab === "viewer") { zoomViewer(e.deltaY > 0 ? 1.25 : 0.8); return; }
      zoomScopeAt(e.deltaY > 0 ? 1.25 : 0.8, 0.5);
    }, { passive: false });
    bindDrag(nav, (e) => {
      const r = $("navCanvas").getBoundingClientRect();
      const fx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      if (activeTab === "viewer") {
        if (!viewer.volts) return;
        viewer.start = Math.max(0, Math.min(1 - viewer.frac, fx - viewer.frac / 2));
        drawAll(); return;
      }
      const f = heldFrame || currentFrame;
      if (!f || !f.samples.length) return;
      const { navStart, navSpan } = navRelBounds(f);
      userZoomed = true;
      viewRelFrac = clampViewRelFrac(f, navStart + fx * navSpan - viewFrac / 2, viewFrac);
      drawAll();
    });
    nav.addEventListener("dblclick", () => {
      if (activeTab === "viewer") { viewer.start = 0; viewer.frac = 1; drawAll(); return; }
      resetViewport();
    });

    // Plot wheel-zoom (works on SCOPE, MEASURE, GEN, and VIEWER!) & CSV drag-and-drop
    const pw = $("plotwrap");
    pw.addEventListener("wheel", (e) => {
      if (activeTab === "viewer") {
        if (!viewer.volts) return;
        e.preventDefault();
        zoomViewer(e.deltaY > 0 ? 1.25 : 0.8);
        return;
      }
      if (activeTab === "scope" || activeTab === "measure" || activeTab === "gen") {
        const f = heldFrame || currentFrame;
        if (!f || !f.samples.length) return;
        e.preventDefault();
        const r = $("scopeCanvas").getBoundingClientRect();
        const fx = r.width > 0 ? Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) : 0.5;
        zoomScopeAt(e.deltaY > 0 ? 1.25 : 0.8, fx);
      }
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
    $("btnRunStop").addEventListener("click", () => {
      if (!state.run && state.trigMode === 2) { setTrigMode(lastContTrigMode); setRun(true); return; }
      setRun(!state.run);
    });
    $("btnSingle").addEventListener("click", () => {
      if (state.trigMode !== 2) lastContTrigMode = state.trigMode;
      setTrigMode(2); setRun(true);
    });
    $("btnAutoset").addEventListener("click", () => {
      resetViewport();
      if (mode === "live") { if (!canMutate()) return; sendCmd("AUTOSET"); toast("Autoset running..."); }
      else {
        setTdiv(12); setVdiv(5); setOffset(-75); setTrigLevel(128); setTrigPos(150);
        toast("Demo: Autoset complete");
      }
    });
    if ($("chkSaveDso")) {
      $("chkSaveDso").checked = saveToDsoToo;
      $("chkSaveDso").addEventListener("change", (e) => {
        saveToDsoToo = !!e.target.checked;
        try { localStorage.setItem("dso510_save_dso", saveToDsoToo ? "1" : "0"); } catch {}
      });
    }
    $("btnSaveFlash").addEventListener("click", () => {
      const f = heldFrame || currentFrame;
      if (f) D.downloadBlob(D.buildFrameCsv(f), `dso510_capture_${Date.now()}.csv`, "text/csv");
      if (saveToDsoToo && mode === "live") {
        triggerScopeSave("SAVE");
      } else if (f) {
        toast(saveToDsoToo ? "CSV downloaded (connect USB to also save on DSO)" : "CSV downloaded to PC");
      } else {
        toast("No waveform captured yet");
      }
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
    $("btnCentre").addEventListener("click", () => { setTrigPos(150); });
    $("btnCursors").addEventListener("click", () => {
      showCursors = !showCursors;
      $("btnCursors").classList.toggle("on", showCursors);
      $("btnCursors").setAttribute("aria-pressed", String(showCursors));
      if (activeTab === "measure") renderInspector();
      drawAll();
    });
    $("selAvg").addEventListener("change", (e) => {
      avgMode = +e.target.value || 0;
      $("selAvg").classList.toggle("on", avgMode > 0);
      resetAvg();
      toast(avgMode > 0 ? `Trace averaging: ${avgMode}×` : "Trace averaging off");
      drawAll();
    });
    $("btnRef").addEventListener("click", toggleRefTrace);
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
      resetViewport();
    });
    const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || null;
    const syncFsUI = () => {
      const active = !!fsEl();
      const btn = $("btnFullscreen");
      if (!btn) return;
      btn.classList.toggle("on", active);
      btn.setAttribute("aria-pressed", String(active));
      btn.textContent = active ? "⤡" : "⤢";
      btn.title = active ? t("tip_fs_exit") : t("tip_fs_enter");
      drawAll();
      setTimeout(drawAll, 120);
      setTimeout(drawAll, 280);
    };
    document.addEventListener("fullscreenchange", syncFsUI);
    document.addEventListener("webkitfullscreenchange", syncFsUI);
    document.addEventListener("mozfullscreenchange", syncFsUI);
    $("btnFullscreen").addEventListener("click", async () => {
      const root = document.documentElement;
      if (fsEl()) {
        try {
          if (document.exitFullscreen) await document.exitFullscreen();
          else if (document.webkitExitFullscreen) await document.webkitExitFullscreen();
          else if (document.mozCancelFullScreen) await document.mozCancelFullScreen();
        } catch (err) {
          toast("Could not exit fullscreen — press Esc or F11", 3000);
        }
        return;
      }
      if (Math.abs(window.innerHeight - screen.height) <= 2 && Math.abs(window.innerWidth - screen.width) <= 2) {
        toast("Already in browser F11 fullscreen — press F11 to exit", 3200);
        return;
      }
      try {
        if (root.requestFullscreen) await root.requestFullscreen();
        else if (root.webkitRequestFullscreen) await root.webkitRequestFullscreen();
        else if (root.mozRequestFullScreen) await root.mozRequestFullScreen();
        else throw new Error("Fullscreen API unavailable");
      } catch (err) {
        toast(`Fullscreen blocked (${err && err.name ? err.name : "error"}) — press F11`, 3500);
      }
    });

    // Export modal
    $("btnExport").addEventListener("click", () => {
      const f = heldFrame || currentFrame;
      $("expInfo").textContent = f ? `${f.samples.length} pts @ ${P.fmtSI(f.meta.rateHz, "S/s", 3, true)}` : "no capture";
      $("modalExport").classList.remove("hidden");
    });
    $("closeExport").addEventListener("click", () => $("modalExport").classList.add("hidden"));
    $("expPng").addEventListener("click", () => {
      const src = $("scopeCanvas");
      const padL = 72, padR = 28, padT = 56, padB = 64;
      const outW = Math.max(960, src.width + padL + padR);
      const outH = src.height + padT + padB;
      const plotW = outW - padL - padR, plotH = src.height;
      const oc = document.createElement("canvas");
      oc.width = outW; oc.height = outH;
      const ctx = oc.getContext("2d");
      const bg = cssVar("--bg"), panel = cssVar("--panel"), edge = cssVar("--edge");
      const fg = cssVar("--fg"), dim = cssVar("--dim"), c1 = cssVar("--c1"), cyan = cssVar("--cyan");
      ctx.fillStyle = bg; ctx.fillRect(0, 0, outW, outH);
      ctx.fillStyle = panel; ctx.fillRect(10, 10, outW - 20, outH - 20);
      ctx.strokeStyle = edge; ctx.lineWidth = 2; ctx.strokeRect(10, 10, outW - 20, outH - 20);

      // Header
      const f = heldFrame || currentFrame;
      const rc = P.rateForTdivNs(P.TDIV_NS[state.tdiv]);
      const ts = new Date().toISOString().replace("T", " ").slice(0, 19);
      const isScopeLike = activeTab === "scope" || activeTab === "measure" || activeTab === "gen";
      const bs = f ? baseScreenFrac(f) : 1;
      const isZoomed = isScopeLike && f && Math.abs(viewFrac - bs) / bs > 0.01;
      const tdivLbl = isZoomed ? `${P.fmtSI((scopeWindow(f).span / f.meta.rateHz) / 10, "s", 3, true)}/div (${(bs / Math.max(0.01, viewFrac)).toFixed(1)}×)` : `${P.fmtTdiv(P.TDIV_NS[state.tdiv])}/div`;
      ctx.fillStyle = c1; ctx.font = "bold 20px system-ui, sans-serif";
      ctx.fillText("open-dso510 · FNIRSI DSO-510", 26, 39);
      ctx.fillStyle = fg; ctx.font = `15px ${cssVar("--mono")}`;
      const info = `CH1 ${state.couplingDc ? "DC" : "AC"} ${state.probeX10 ? "10×" : "1×"}  ·  ${P.fmtVdiv(P.VDIV_MV[state.vdiv], state.probeX10)}/div  ·  ${tdivLbl}  ·  ${P.fmtSI(rc.rateHz, "S/s", 3, true)}${avgMode ? `  ·  AVG ${avgMode}×` : ""}`;
      ctx.textAlign = "right";
      ctx.fillText(info, outW - 26, 39);
      ctx.textAlign = "left";

      // Plot image & border
      ctx.drawImage(src, padL, padT, plotW, plotH);
      ctx.strokeStyle = edge; ctx.strokeRect(padL, padT, plotW, plotH);

      // Axis labels matching live plot (scope/measure/gen only)
      ctx.fillStyle = dim; ctx.font = `12px ${cssVar("--mono")}`;
      if (isScopeLike) {
        ctx.textAlign = "right";
        const vpc = vpcOf();
        for (let i = 0; i <= 8; i += 2) {
          const y = padT + (i / 8) * plotH;
          const v = ((228 - i * 25) - (P.ADC_CENTER + state.offset)) * vpc;
          ctx.fillText(P.fmtSI(Math.abs(v) < vpc * 0.1 ? 0 : v, "V", 2, true), padL - 8, y + 4);
        }
      }
      ctx.textAlign = "center";
      if (f && isScopeLike) {
        const { s0, span } = scopeWindow(f);
        const visDur = span / f.meta.rateHz;
        const t0 = (s0 - f.meta.trigIndex) / f.meta.rateHz;
        for (let i = 0; i <= 10; i += 2) {
          const tt = t0 + (i / 10) * visDur;
          ctx.fillText(P.fmtSI(Math.abs(tt) < visDur * 1e-4 ? 0 : tt, "s", 2, true), padL + (i / 10) * plotW, padT + plotH + 18);
        }
      }

      // Measurement footer
      ctx.textAlign = "left";
      ctx.font = `14px ${cssVar("--mono")}`;
      ctx.fillStyle = fg;
      const summary = lastMeas
        ? `Freq ${fmtMeasVal(lastMeas.freq, "Hz")}   Per ${fmtMeasVal(lastMeas.period, "s")}   Duty+ ${fmtMeasVal(lastMeas.dutyP, "%")}   Vpp ${fmtMeasVal(lastMeas.vpp, "V")}   Vrms ${fmtMeasVal(lastMeas.vrms, "V")}   Vavg ${fmtMeasVal(lastMeas.vavg, "V")}   Rise ${fmtMeasVal(lastMeas.rise, "s")}   Fall ${fmtMeasVal(lastMeas.fall, "s")}`
        : "No measurements";
      ctx.fillText(summary, 26, outH - 22);
      ctx.textAlign = "right"; ctx.fillStyle = cyan; ctx.font = `12px ${cssVar("--mono")}`;
      ctx.fillText(ts, outW - 26, outH - 22);

      const a = document.createElement("a");
      a.href = oc.toDataURL("image/png");
      a.download = `dso510_plot_${Date.now()}.png`;
      a.click();
      toast("Annotated PNG downloaded");
    });
    $("expCsv").addEventListener("click", () => {
      const f = heldFrame || currentFrame;
      if (f) D.downloadBlob(D.buildFrameCsv(f), `dso510_capture_${Date.now()}.csv`, "text/csv");
    });
    $("expFlash").addEventListener("click", () => triggerScopeSave("SAVE"));
    $("expLogCsv").addEventListener("click", () => {
      if (logState.csvLines.length > 3) D.downloadBlob(logState.csvLines.join("\n") + "\n", `dso510_log_${Date.now()}.csv`, "text/csv");
    });

    // Helper toggle, Language selector, and floating '?' popover
    $("btnHelper").addEventListener("click", () => setHelper(!helperOn));
    $("selLang").addEventListener("change", (e) => applyLanguage(e.target.value));
    document.addEventListener("pointerover", (e) => {
      if (!helperOn || helperPinned) return;
      const target = e.target.closest(".hq[data-help], .tab[data-help]");
      if (!target) { hideHelperPop(false); return; }
      if (e.relatedTarget && target.contains(e.relatedTarget)) return;
      const key = target.dataset.help;
      const title = target.classList.contains("tab") ? (target.querySelector("[data-i18n]")?.textContent || "") : (target.dataset.helpTitle || "");
      showHelperPop(target, key, title);
    });
    document.addEventListener("pointerout", (e) => {
      if (!helperOn || helperPinned) return;
      const from = e.target.closest(".hq[data-help], .tab[data-help]");
      if (!from) return;
      if (e.relatedTarget && from.contains(e.relatedTarget)) return;
      hideHelperPop(false);
    });
    document.addEventListener("click", (e) => {
      const hBtn = e.target.closest(".hq[data-help]");
      if (hBtn) {
        e.stopPropagation();
        const key = hBtn.dataset.help;
        const pop = $("helperPop");
        if (helperPinned && !pop.classList.contains("hidden") && pop.dataset.key === key) hideHelperPop(true);
        else { helperPinned = true; pop.dataset.key = key; showHelperPop(hBtn, key, hBtn.dataset.helpTitle || ""); }
        return;
      }
      if (helperPinned) hideHelperPop(true);
    });
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") hideHelperPop(true); });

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
      if (e.code === "Space") {
        e.preventDefault();
        if (!state.run && state.trigMode === 2) { setTrigMode(lastContTrigMode); setRun(true); }
        else setRun(!state.run);
      }
      else if (e.key === "s" || e.key === "S") {
        if (state.trigMode !== 2) lastContTrigMode = state.trigMode;
        setTrigMode(2); setRun(true);
      }
      else if (e.key === "e" || e.key === "E") setEdge(state.edge ^ 1);
      else if (e.key === "a" || e.key === "A") setTrigMode((state.trigMode + 1) % 3);
      else if (e.key === "c" || e.key === "C") $("btnCursors").click();
      else if (e.key === "Home") {
        if (activeTab === "viewer") { viewer.start = 0; viewer.frac = 1; drawAll(); return; }
        resetViewport();
      }
    });

    window.addEventListener("resize", () => drawAll());
    if (navigator.serial?.addEventListener) {
      navigator.serial.addEventListener("connect", () => {
        if (!userDisconnected && mode === "reconnecting" && Date.now() < autoReconnectUntil) tryAutoReconnect();
      });
    }
  }

  /* ---- Boot ---- */
  initSelectors();
  I.setLang(I.getLang());
  syncLangBadge();
  setHelper(helperOn);
  refreshStaticI18n();
  renderInspector();
  initDrags();
  initEvents();
  syncUI();
  startDemo();
  showSafetyBanner(2000);
})();
