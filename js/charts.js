// ============================================================================
// js/charts.js
// HiDPI Dual-Y Telemetry Canvas • Ghost Trace • Hover Crosshair
// LUT Spline Visualizer • Session A/B Compare Chart • 2×/3× Portfolio PNG Export
// ============================================================================

import { TELEMETRY_CHANNELS, tpsToRpm } from './telemetry.js?v=25';

/**
 * Compute human-friendly "nice" tick values within [minVal, maxVal].
 */
export function computeNiceTicks(minVal, maxVal, targetCount = 6) {
  const span = maxVal - minVal;
  if (!Number.isFinite(span) || span <= 0) return [minVal];
  const rawStep = span / Math.max(2, targetCount);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let niceNorm;
  if (norm <= 1.2) niceNorm = 1;
  else if (norm <= 2.2) niceNorm = 2;
  else if (norm <= 3.5) niceNorm = 2.5;
  else if (norm <= 7.0) niceNorm = 5;
  else niceNorm = 10;
  const step = niceNorm * mag;

  const first = Math.ceil(minVal / step - 1e-9) * step;
  const ticks = [];
  for (let v = first; v <= maxVal + step * 1e-6 && ticks.length < 24; v += step) {
    // Clean floating-point artifacts
    ticks.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toFixed(6)));
  }
  return { step, ticks };
}

/**
 * Compute smart Y-axis target bounds [min, max] for the Shooter velocity graph.
 * When autoZoom is enabled and the flywheel is approaching or stabilized near a
 * nonzero target velocity, zooms tightly around the target/active band so small
 * oscillations, overshoot, and steady-state error are clearly visible.
 */
export function computeSmartVelocityRange({
  allMin,
  allMax,
  recentMin,
  recentMax,
  activeTarget,
  latestVel,
  unitMode = 'tps',
  autoZoom = true
}) {
  if (!Number.isFinite(allMin) || !Number.isFinite(allMax)) {
    return { min: 0, max: unitMode === 'rpm' ? 6000 : 4500, zoomed: false };
  }

  const fixedStep = unitMode === 'rpm' ? 500 : 250;
  if (!autoZoom) {
    const min = allMin < 0 ? Math.floor(allMin / fixedStep) * fixedStep : 0;
    const max = Math.max(fixedStep, Math.ceil((allMax * 1.08) / fixedStep) * fixedStep);
    return { min, max, zoomed: false };
  }

  const minTarget = unitMode === 'rpm' ? 120 : 80;
  const hasTarget = Number.isFinite(activeTarget) && activeTarget > minTarget;
  const hasRecent = Number.isFinite(recentMin) && Number.isFinite(recentMax);

  if (hasTarget && hasRecent && Number.isFinite(latestVel)) {
    const nearTarget = Math.abs(latestVel - activeTarget) <= activeTarget * 0.25;
    const recentNearTarget =
      recentMin >= activeTarget * 0.65 &&
      recentMax <= activeTarget * 1.35;

    // Zoom tightly around target velocity once approaching / stabilized near target
    if (nearTarget || recentNearTarget) {
      const halfSpread = Math.max(
        Math.abs(recentMax - activeTarget),
        Math.abs(activeTarget - recentMin)
      );
      const minHalf = unitMode === 'rpm' ? 60 : 40;
      // Show at least ±2.5% of target (framing the ±2% tolerance band cleanly) or 1.45× active spread
      const halfRange = Math.max(halfSpread * 1.45, activeTarget * 0.028, minHalf);
      const min = Math.max(0, activeTarget - halfRange);
      const max = activeTarget + halfRange;
      if (min > fixedStep * 0.5) {
        return { min, max, zoomed: true };
      }
    }
  }

  // During active spinup or wide step transitions, frame the visible data cleanly
  const span = Math.max(1, allMax - allMin);
  if (allMin > fixedStep && span < allMax * 0.55) {
    const pad = Math.max(span * 0.18, unitMode === 'rpm' ? 60 : 40);
    return { min: Math.max(0, allMin - pad), max: allMax + pad, zoomed: true };
  }

  const min = allMin < 0 ? Math.floor(allMin / fixedStep) * fixedStep : 0;
  const max = Math.max(fixedStep, Math.ceil((allMax * 1.08) / fixedStep) * fixedStep);
  return { min, max, zoomed: false };
}

function getThemeGraphColors(keepDark = false) {
  if (keepDark) {
    return {
      bg: '#171419',
      grid: 'rgba(237,232,242, 0.09)',
      axis: '#B3A9BB',
      zero: 'rgba(237,232,242, 0.25)',
      band: 'rgba(165,144,214, 0.13)',
      text: '#EDE8F2',
      ghost: '#A590D6'
    };
  }
  const st = getComputedStyle(document.documentElement);
  return {
    bg: st.getPropertyValue('--graph-bg').trim() || '#171419',
    grid: st.getPropertyValue('--graph-grid').trim() || 'rgba(237,232,242,0.08)',
    axis: st.getPropertyValue('--graph-axis').trim() || '#B3A9BB',
    zero: st.getPropertyValue('--graph-zero').trim() || 'rgba(237,232,242,0.24)',
    band: st.getPropertyValue('--graph-band').trim() || 'rgba(165,144,214,0.12)',
    text: st.getPropertyValue('--text').trim() || '#EDE8F2',
    ghost: st.getPropertyValue('--purple').trim() || '#A590D6'
  };
}

// ============================================================================
// 1. LIVE DUAL-Y TELEMETRY OSCILLOSCOPE CANVAS
// ============================================================================
export class TelemetryChart {
  constructor(canvas, wrapEl, hudEl, tooltipEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.wrapEl = wrapEl;
    this.hudEl = hudEl;
    this.tooltipEl = tooltipEl;

    this.windowSec = 10;
    this.unitMode = 'tps'; // 'tps' | 'rpm'
    this.tpr = 28;
    this.gearRatio = 1.0;
    this.keepDark = true;
    this.autoZoom = true;

    // Smooth Y-axis auto-zoom state
    this._smoothLMin = null;
    this._smoothLMax = null;
    this._lastRenderMs = 0;
    this.isZoomed = false;
    this.onResize = null;

    this.hoverX = null;
    this.hoverY = null;
    this.hoverActive = false;

    this._bindHover();
    this._bindResizeObserver();
  }

  resetZoom() {
    this._smoothLMin = null;
    this._smoothLMax = null;
    this.isZoomed = false;
  }

  _bindResizeObserver() {
    if (typeof ResizeObserver === 'undefined' || !this.wrapEl) return;
    this._resizeObserver = new ResizeObserver(() => {
      if (this.resize() && typeof this.onResize === 'function') {
        this.onResize();
      }
    });
    this._resizeObserver.observe(this.wrapEl);
  }

  _bindHover() {
    this.canvas.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.hoverX = e.clientX - rect.left;
      this.hoverY = e.clientY - rect.top;
      this.hoverActive = true;
    });
    this.canvas.addEventListener('mouseleave', () => {
      this.hoverActive = false;
      this.hoverX = null;
      if (this.tooltipEl) this.tooltipEl.classList.add('hidden');
    });
  }

  resize() {
    if (!this.wrapEl || this.wrapEl.clientWidth < 10 || this.wrapEl.clientHeight < 10) return false;
    const dpr = window.devicePixelRatio || 1;
    const w = this.wrapEl.clientWidth;
    const h = this.wrapEl.clientHeight;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return true;
    }
    return false;
  }

  _convertVel(v) {
    return this.unitMode === 'rpm' ? tpsToRpm(v, this.tpr, this.gearRatio) : v;
  }

  render(store, sourceLabel = 'Offline') {
    this.resize();
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w < 20 || h < 20) return;

    const nowMs = performance.now();
    const dtSec = this._lastRenderMs ? Math.min(0.1, Math.max(0.008, (nowMs - this._lastRenderMs) / 1000.0)) : 0.016;
    this._lastRenderMs = nowMs;

    const ctx = this.ctx;
    const colors = getThemeGraphColors(this.keepDark);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62, padR = 56, padT = 22, padB = 28;
    const plotW = Math.max(20, w - padL - padR);
    const plotH = Math.max(20, h - padT - padB);

    const idxs = store.getVisibleIndices(this.windowSec);
    const tMax = idxs.length ? store.t[idxs[idxs.length - 1]] : nowMs;
    const winMs = this.windowSec * 1000;
    const tMin = tMax - winMs;

    const leftChs = TELEMETRY_CHANNELS.filter(c => c.enabled && c.axis === 'left');
    const rightChs = TELEMETRY_CHANNELS.filter(c => c.enabled && c.axis === 'right');

    // Inspect both full visible window and recent active tail (last 3.5s or 40% of window)
    const recentCutoffMs = tMax - Math.min(3500, winMs * 0.42);
    let allMin = Infinity, allMax = -Infinity;
    let recentMin = Infinity, recentMax = -Infinity;
    for (let i = 0; i < idxs.length; i++) {
      const k = idxs[i];
      const isRecent = store.t[k] >= recentCutoffMs;
      for (const ch of leftChs) {
        const raw = store[ch.key][k];
        if (!Number.isFinite(raw)) continue;
        const v = this._convertVel(raw);
        if (v < allMin) allMin = v;
        if (v > allMax) allMax = v;
        if (isRecent) {
          if (v < recentMin) recentMin = v;
          if (v > recentMax) recentMax = v;
        }
      }
    }
    if (store.ghostTrace) {
      for (let i = 0; i < store.ghostTrace.count; i++) {
        const gv = this._convertVel(store.ghostTrace.velAvg[i]);
        if (!Number.isFinite(gv)) continue;
        if (gv < allMin) allMin = gv;
        if (gv > allMax) allMax = gv;
      }
    }

    const activeTarget = Number.isFinite(store.latest.targetVel) ? this._convertVel(store.latest.targetVel) : NaN;
    const latestVel = Number.isFinite(store.latest.velAvg) ? this._convertVel(store.latest.velAvg) : NaN;

    const targetRange = computeSmartVelocityRange({
      allMin,
      allMax,
      recentMin,
      recentMax,
      activeTarget,
      latestVel,
      unitMode: this.unitMode,
      autoZoom: this.autoZoom
    });

    // Smoothly transition Y-axis bounds (expand fast to prevent clipping, zoom in smoothly)
    if (this._smoothLMin === null || this._smoothLMax === null || !Number.isFinite(this._smoothLMin) || !Number.isFinite(this._smoothLMax)) {
      this._smoothLMin = targetRange.min;
      this._smoothLMax = targetRange.max;
    } else {
      const expandMin = targetRange.min < this._smoothLMin;
      const expandMax = targetRange.max > this._smoothLMax;
      const alphaMin = 1 - Math.exp(-dtSec / (expandMin ? 0.08 : 0.28));
      const alphaMax = 1 - Math.exp(-dtSec / (expandMax ? 0.08 : 0.28));
      this._smoothLMin += (targetRange.min - this._smoothLMin) * alphaMin;
      this._smoothLMax += (targetRange.max - this._smoothLMax) * alphaMax;
      if (Math.abs(targetRange.min - this._smoothLMin) < 0.25) this._smoothLMin = targetRange.min;
      if (Math.abs(targetRange.max - this._smoothLMax) < 0.25) this._smoothLMax = targetRange.max;
    }

    const lMin = this._smoothLMin;
    const lMax = Math.max(lMin + 10, this._smoothLMax);
    const lSpan = Math.max(1, lMax - lMin);
    this.isZoomed = targetRange.zoomed && lMin > 1;

    // Auto-range Right Y (Power %, Current A, Battery V, Error)
    let rMin = Infinity, rMax = -Infinity;
    for (let i = 0; i < idxs.length; i++) {
      const k = idxs[i];
      for (const ch of rightChs) {
        const raw = store[ch.key][k];
        if (!Number.isFinite(raw)) continue;
        const v = ch.unitType === 'vel' ? this._convertVel(raw) : raw;
        if (v < rMin) rMin = v;
        if (v > rMax) rMax = v;
      }
    }
    if (!isFinite(rMin) || !isFinite(rMax)) {
      rMin = 0; rMax = 100;
    } else if (Math.abs(rMax - rMin) < 1) {
      rMin -= 5; rMax += 5;
    } else {
      const pad = (rMax - rMin) * 0.14;
      rMin -= pad; rMax += pad;
    }
    const rSpan = Math.max(1e-3, rMax - rMin);

    // Nice-Number Horizontal Grid & Left Y Axis
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    ctx.font = '11px ui-monospace, Consolas, monospace';
    ctx.fillStyle = colors.axis;

    const { step: lTickStep, ticks: lTicks } = computeNiceTicks(lMin, lMax, 6);
    const lDecimals = lTickStep < 1 ? 1 : 0;
    for (const lVal of lTicks) {
      const py = padT + ((lMax - lVal) / lSpan) * plotH;
      if (py < padT - 1 || py > padT + plotH + 1) continue;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();

      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(lVal.toFixed(lDecimals), padL - 8, py);
    }

    // Right Y ticks (when right channels active)
    if (rightChs.length > 0) {
      const rTicks = 5;
      for (let i = 0; i <= rTicks; i++) {
        const frac = i / rTicks;
        const py = padT + plotH * frac;
        const rVal = rMax - frac * rSpan;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(Math.abs(rVal) >= 100 ? rVal.toFixed(0) : rVal.toFixed(1), padL + plotW + 7, py);
      }
    }

    // Left / Right axis unit captions
    ctx.font = 'bold 10px Inter, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(this.unitMode === 'rpm' ? 'RPM' : 'ticks/s', 6, 4);
    if (rightChs.length > 0) {
      ctx.textAlign = 'right';
      ctx.fillText('Aux (R)', w - 6, 4);
    }

    // X-axis grid (seconds ago)
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const xTicks = 5;
    for (let i = 0; i <= xTicks; i++) {
      const frac = i / xTicks;
      const px = padL + plotW * frac;
      const secAgo = -((1 - frac) * this.windowSec);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
      ctx.fillText(secAgo === 0 ? '0s' : `${secAgo.toFixed(0)}s`, px, padT + plotH + 6);
    }

    // Clip to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // ±2% Target Tolerance Band
    if (idxs.length >= 2 && idxs.every(k => Number.isFinite(store.targetVel[k]))) {
      ctx.fillStyle = colors.band;
      ctx.beginPath();
      for (let i = 0; i < idxs.length; i++) {
        const k = idxs[i];
        const px = padL + ((store.t[k] - tMin) / winMs) * plotW;
        const tv = this._convertVel(store.targetVel[k]);
        const hi = tv * 1.02;
        const py = padT + ((lMax - hi) / lSpan) * plotH;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      for (let i = idxs.length - 1; i >= 0; i--) {
        const k = idxs[i];
        const px = padL + ((store.t[k] - tMin) / winMs) * plotW;
        const tv = this._convertVel(store.targetVel[k]);
        const lo = tv * 0.98;
        const py = padT + ((lMax - lo) / lSpan) * plotH;
        ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    }

    // Ghost Trace A/B Overlay
    if (store.ghostTrace && store.ghostTrace.count >= 2) {
      const g = store.ghostTrace;
      const gSpanSec = Math.max(0.5, g.windowSec || this.windowSec);
      ctx.strokeStyle = colors.ghost;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      let drawing = false;
      for (let i = 0; i < g.count; i++) {
        const px = padL + (g.relSec[i] / gSpanSec) * plotW;
        const py = padT + ((lMax - this._convertVel(g.velAvg[i])) / lSpan) * plotH;
        if (!Number.isFinite(py)) { drawing = false; continue; }
        if (!drawing) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        drawing = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Draw Left & Right Channels
    const drawSeries = (ch, isLeft) => {
      if (idxs.length < 2) return;
      ctx.strokeStyle = ch.color;
      ctx.lineWidth = ch.key === 'velAvg' ? 2.5 : (ch.key === 'targetVel' || ch.key === 'velL' ? 2.0 : 1.7);
      ctx.setLineDash(ch.dashed ? [6, 4] : []);
      ctx.beginPath();
      let drawing = false;
      let filtered = NaN, previousTime = NaN;
      for (let i = 0; i < idxs.length; i++) {
        const k = idxs[i];
        const px = padL + ((store.t[k] - tMin) / winMs) * plotW;
        const raw = store[ch.key][k];
        let v = ch.unitType === 'vel' ? this._convertVel(raw) : raw;
        // Display-only smoothing; telemetry store and exported/analysis values stay raw.
        const dt = store.t[k] - previousTime;
        if (dt > 500) { drawing = false; filtered = NaN; }
        if (ch.key === 'velAvg' && Number.isFinite(v)) {
          filtered = Number.isFinite(filtered) && dt > 0 ? filtered + (v - filtered) * (1 - Math.exp(-dt / 90)) : v;
          v = filtered;
        }
        previousTime = store.t[k];
        const py = isLeft
          ? padT + ((lMax - v) / lSpan) * plotH
          : padT + ((rMax - v) / rSpan) * plotH;
        if (!Number.isFinite(py)) { drawing = false; filtered = NaN; continue; }
        if (!drawing) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        drawing = true;
      }
      ctx.stroke();
    };

    for (const ch of rightChs) drawSeries(ch, false);
    for (const ch of leftChs) drawSeries(ch, true);
    ctx.setLineDash([]);

    // Hover Crosshair & Readout
    if (this.hoverActive && this.hoverX >= padL && this.hoverX <= padL + plotW && idxs.length > 0) {
      const hoverT = tMin + ((this.hoverX - padL) / plotW) * winMs;
      // Binary search nearest visible sample
      let lo = 0, hi = idxs.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (store.t[idxs[mid]] < hoverT) lo = mid + 1;
        else hi = mid;
      }
      const k = idxs[lo];
      const snapX = padL + ((store.t[k] - tMin) / winMs) * plotW;

      ctx.strokeStyle = colors.axis;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(snapX, padT);
      ctx.lineTo(snapX, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      if (this.tooltipEl) {
        const relS = ((store.t[k] - tMax) / 1000.0).toFixed(2);
        const uLbl = this.unitMode === 'rpm' ? 'RPM' : 'tps';
        const lines = [`<strong>t = ${relS}s</strong>`];
        for (const ch of TELEMETRY_CHANNELS) {
          if (!ch.enabled) continue;
          const raw = store[ch.key][k];
          const valStr = !Number.isFinite(raw) ? '—' : ch.unitType === 'vel'
            ? `${this._convertVel(raw).toFixed(0)} ${uLbl}`
            : (ch.unitType === 'pct' ? `${raw.toFixed(1)}%` : `${raw.toFixed(2)}`);
          lines.push(`<span style="color:${ch.color}">■</span> ${ch.label}: ${valStr}`);
        }
        this.tooltipEl.innerHTML = lines.join('<br>');
        this.tooltipEl.classList.remove('hidden');
      }
    }

    ctx.restore();

    if (this.hudEl) {
      const ghostTxt = store.ghostTrace ? ' • Ghost ON' : '';
      const uLbl = this.unitMode === 'rpm' ? 'RPM' : 'tps';
      const zoomTxt = this.isZoomed ? ` • Auto-Zoom ${Math.round(lMin)}–${Math.round(lMax)} ${uLbl}` : '';
      this.hudEl.textContent = `${sourceLabel} • ${idxs.length} pts • ${this.windowSec}s${zoomTxt}${ghostTxt}`;
    }
  }
}

// ============================================================================
// 2. LUT CURVE VISUALIZER CANVAS (VELOCITY & HOOD VS DISTANCE)
// ============================================================================
export class LutChart {
  constructor(canvas, wrapEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.wrapEl = wrapEl;
  }

  resize() {
    if (!this.wrapEl || this.wrapEl.clientWidth < 10) return;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.wrapEl.clientWidth * dpr);
    this.canvas.height = Math.round(this.wrapEl.clientHeight * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  render(lutMgr, { testDistM, liveDistM, unitMode, tpr, gearRatio, keepDark }) {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w < 20 || h < 20 || lutMgr.rows.length < 2) return;

    const ctx = this.ctx;
    const colors = getThemeGraphColors(keepDark);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 54, padR = 46, padT = 18, padB = 26;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const convVel = (v) => unitMode === 'rpm' ? tpsToRpm(v, tpr, gearRatio) : v;
    const rows = lutMgr.rows;
    const dMin = Math.max(0.5, rows[0].distanceM - 0.25);
    const dMax = rows[rows.length - 1].distanceM + 0.25;
    const dSpan = Math.max(0.5, dMax - dMin);

    let vMin = Infinity, vMax = -Infinity;
    let hMin = Infinity, hMax = -Infinity;
    for (const r of rows) {
      const vv = convVel(r.targetVel);
      if (vv < vMin) vMin = vv;
      if (vv > vMax) vMax = vv;
      if (r.hoodDeg < hMin) hMin = r.hoodDeg;
      if (r.hoodDeg > hMax) hMax = r.hoodDeg;
    }
    const vPad = Math.max(150, (vMax - vMin) * 0.15);
    vMin = Math.max(0, vMin - vPad);
    vMax += vPad;
    const hPad = Math.max(4, (hMax - hMin) * 0.15);
    hMin = Math.max(0, hMin - hPad);
    hMax += hPad;

    const mapX = (d) => padL + ((d - dMin) / dSpan) * plotW;
    const mapYVel = (v) => padT + ((vMax - v) / (vMax - vMin)) * plotH;
    const mapYHood = (ang) => padT + ((hMax - ang) / (hMax - hMin)) * plotH;

    // Grid
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = colors.axis;

    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const py = padT + f * plotH;
      ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(padL + plotW, py); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#E58F5B';
      ctx.fillText((vMax - f * (vMax - vMin)).toFixed(0), padL - 6, py);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#D9A441';
      ctx.fillText((hMax - f * (hMax - hMin)).toFixed(1) + '°', padL + plotW + 6, py);
    }

    ctx.fillStyle = colors.axis;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const px = padL + f * plotW;
      ctx.beginPath(); ctx.moveTo(px, padT); ctx.lineTo(px, padT + plotH); ctx.stroke();
      ctx.fillText((dMin + f * dSpan).toFixed(1) + 'm', px, padT + plotH + 6);
    }

    // Smooth curve samples
    const steps = 120;
    ctx.strokeStyle = '#E58F5B';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const d = rows[0].distanceM + (i / steps) * (rows[rows.length - 1].distanceM - rows[0].distanceM);
      const sol = lutMgr.evaluate(d);
      const px = mapX(d), py = mapYVel(convVel(sol.targetVel));
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.strokeStyle = '#D9A441';
    ctx.lineWidth = 2.0;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const d = rows[0].distanceM + (i / steps) * (rows[rows.length - 1].distanceM - rows[0].distanceM);
      const sol = lutMgr.evaluate(d);
      const px = mapX(d), py = mapYHood(sol.hoodDeg);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Knot dots
    for (const r of rows) {
      const px = mapX(r.distanceM);
      ctx.fillStyle = '#E58F5B';
      ctx.beginPath(); ctx.arc(px, mapYVel(convVel(r.targetVel)), 4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#D9A441';
      ctx.beginPath(); ctx.arc(px, mapYHood(r.hoodDeg), 3.5, 0, Math.PI * 2); ctx.fill();
    }

    // Live Limelight distance line
    if (liveDistM > 0.3) {
      const lx = mapX(liveDistM);
      ctx.strokeStyle = 'rgba(165,144,214,0.65)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(lx, padT); ctx.lineTo(lx, padT + plotH); ctx.stroke();
      ctx.setLineDash([]);
    }

    // Test scrubber vertical line
    const tx = mapX(testDistM);
    ctx.strokeStyle = colors.text;
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(tx, padT); ctx.lineTo(tx, padT + plotH); ctx.stroke();
  }
}

// ============================================================================
// 3. SESSION A VS B COMPARISON CANVAS
// ============================================================================
export class CompareChart {
  constructor(canvas, wrapEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.wrapEl = wrapEl;
  }

  resize() {
    if (!this.wrapEl || this.wrapEl.clientWidth < 10) return;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.wrapEl.clientWidth * dpr);
    this.canvas.height = Math.round(this.wrapEl.clientHeight * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  render(sessionA, sessionB, { keepDark }) {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w < 20 || h < 20) return;

    const ctx = this.ctx;
    const colors = getThemeGraphColors(keepDark);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, w, h);

    const traceA = sessionA?.trace || [];
    const traceB = sessionB?.trace || [];
    if (traceA.length < 2 && traceB.length < 2) {
      ctx.fillStyle = colors.axis;
      ctx.font = '12px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Select two saved sessions with captured traces to compare curves.', w / 2, h / 2);
      return;
    }

    const padL = 52, padR = 16, padT = 22, padB = 24;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    let tMax = 1, yMin = Infinity, yMax = -Infinity;
    for (const tr of [traceA, traceB]) {
      for (const [tSec, targ, act] of tr) {
        if (tSec > tMax) tMax = tSec;
        if (Number.isFinite(targ) && targ < yMin) yMin = targ;
        if (Number.isFinite(targ) && targ > yMax) yMax = targ;
        if (Number.isFinite(act) && act < yMin) yMin = act;
        if (Number.isFinite(act) && act > yMax) yMax = act;
      }
    }
    if (!Number.isFinite(yMin)) { yMin = 0; yMax = 1000; }
    const yPad = Math.max(100, (yMax - yMin) * 0.14);
    yMin = Math.max(0, yMin - yPad);
    yMax += yPad;
    const ySpan = Math.max(1, yMax - yMin);

    ctx.strokeStyle = colors.grid;
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = colors.axis;
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const py = padT + f * plotH;
      ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(padL + plotW, py); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText((yMax - f * ySpan).toFixed(0), padL - 6, py);
    }

    const plotCurve = (trace, color, dashed) => {
      if (trace.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = dashed ? 1.5 : 2.2;
      ctx.setLineDash(dashed ? [5, 4] : []);
      ctx.beginPath();
      trace.forEach(([tSec, , act], idx) => {
        const px = padL + (tSec / tMax) * plotW;
        const py = padT + ((yMax - act) / ySpan) * plotH;
        if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    };

    plotCurve(traceA, '#A590D6', true);
    plotCurve(traceB, '#E58F5B', false);

    // Mini legend
    ctx.font = 'bold 11px Inter, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    if (sessionA) {
      ctx.fillStyle = '#A590D6';
      ctx.fillText(`--- A: ${sessionA.name}`, padL + 6, 4);
    }
    if (sessionB) {
      ctx.fillStyle = '#E58F5B';
      ctx.fillText(`─── B: ${sessionB.name}`, padL + 210, 4);
    }
  }
}

// ============================================================================
// 4. 2× / 3× HiDPI ENGINEERING PORTFOLIO PNG EXPORTER (BIOBUZZ 2026+ COMPLIANT)
// ============================================================================
export function exportPortfolioPng({
  title,
  style = 'light',
  scale = 2,
  mode = 'live', // 'live' | 'compare'
  store,
  sessionA,
  sessionB,
  windowSec = 10,
  unitMode = 'tps',
  meta = {}
}) {
  const baseW = 1200;
  const baseH = 675;
  const sc = Math.max(2, Math.min(3, Number(scale) || 2));
  const off = document.createElement('canvas');
  off.width = baseW * sc;
  off.height = baseH * sc;
  const ctx = off.getContext('2d');
  ctx.scale(sc, sc);

  const isLight = style === 'light';
  const pal = isLight
    ? {
        bg: '#FFFFFF', panel: '#FAF7F5', border: '#E8DFE6',
        text: '#2E2A33', muted: '#7A7080', grid: 'rgba(46,42,51,0.10)',
        badgeBg: '#F2A272', badgeTxt: '#2E2A33',
        band: 'rgba(165,144,214,0.16)',
        cTarget: '#8F78C8', cL: '#E58F5B', cR: '#5FA8A0', cGhost: '#A590D6'
      }
    : {
        bg: '#1B1820', panel: '#242029', border: '#3A3441',
        text: '#EDE8F2', muted: '#A59CAF', grid: 'rgba(237,232,242,0.10)',
        badgeBg: '#F2A272', badgeTxt: '#2E2A33',
        band: 'rgba(165,144,214, 0.14)',
        cTarget: '#8F78C8', cL: '#E58F5B', cR: '#7FC4BC', cGhost: '#A590D6'
      };

  // Background
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, baseW, baseH);

  // Header Band
  const todayStr = new Date().toISOString().slice(0, 10);
  ctx.fillStyle = pal.panel;
  ctx.fillRect(0, 0, baseW, 64);
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, 64); ctx.lineTo(baseW, 64); ctx.stroke();

  // ARISE 39081 Badge
  ctx.fillStyle = pal.badgeBg;
  ctx.fillRect(24, 16, 128, 32);
  ctx.fillStyle = pal.badgeTxt;
  ctx.font = '800 14px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ARISE 39081', 88, 32);

  // Title
  ctx.fillStyle = pal.text;
  ctx.font = '800 18px Inter, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(title || 'ARISE 39081 — BIOBUZZ POLLEN Flywheel Telemetry', 168, 28);
  ctx.fillStyle = pal.muted;
  ctx.font = '600 11px Inter, sans-serif';
  ctx.fillText('FTC BIOBUZZ 2026–2027 • Engineering Portfolio Verification Plot • GamePiece: POLLEN', 168, 47);

  // YYYY-MM-DD Date Stamp (BIOBUZZ 2026+ Compliance)
  ctx.fillStyle = pal.text;
  ctx.font = '700 14px ui-monospace, Consolas, monospace';
  ctx.textAlign = 'right';
  ctx.fillText(todayStr, baseW - 24, 32);

  // Plot Frame
  const padL = 78, padR = 36, padT = 92, padB = 132;
  const plotW = baseW - padL - padR;
  const plotH = baseH - padT - padB;

  ctx.strokeStyle = pal.border;
  ctx.strokeRect(padL, padT, plotW, plotH);

  const convVel = (v) => unitMode === 'rpm' ? tpsToRpm(v, meta.tpr, meta.gearRatio) : v;
  const uLabel = unitMode === 'rpm' ? 'RPM' : 'ticks/s';

  if (mode === 'compare' && sessionA && sessionB) {
    const tA = sessionA.trace || [];
    const tB = sessionB.trace || [];
    let tMax = 1, yMin = Infinity, yMax = -Infinity;
    for (const [tr,session] of [[tA,sessionA],[tB,sessionB]]) {
      for (const [ts, tg, ac] of tr) {
        if (ts > tMax) tMax = ts;
        for (const v of [tg,ac]) {
          if (!Number.isFinite(v)) continue;
          const converted = unitMode === 'rpm' ? tpsToRpm(v,session.tpr,session.gearRatio) : v;
          yMin = Math.min(yMin,converted);
          yMax = Math.max(yMax,converted);
        }
      }
    }
    if (!isFinite(yMin)) { yMin = 0; yMax = 4000; }
    const pad = Math.max(120, (yMax - yMin) * 0.14);
    yMin = Math.max(0, yMin - pad);
    yMax += pad;
    const ySpan = Math.max(1, yMax - yMin);

    drawExportGrid(ctx, padL, padT, plotW, plotH, yMin, yMax, tMax, uLabel, pal);

    const drawTr = (tr, col, dash, session) => {
      if (tr.length < 2) return;
      ctx.strokeStyle = col;
      ctx.lineWidth = dash ? 2.2 : 2.8;
      ctx.setLineDash(dash ? [7, 5] : []);
      ctx.beginPath();
      tr.forEach(([ts, , ac], i) => {
        const px = padL + (ts / tMax) * plotW;
        const velocity = unitMode === 'rpm' ? tpsToRpm(ac,session.tpr,session.gearRatio) : ac;
        const py = padT + ((yMax - velocity) / ySpan) * plotH;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    };
    drawTr(tA, pal.cGhost, true, sessionA);
    drawTr(tB, pal.cL, false, sessionB);

    // Legend
    ctx.font = '700 12px Inter, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.cGhost;
    ctx.fillText(`--- Session A: ${sessionA.name}`, padL + 12, padT - 14);
    ctx.fillStyle = pal.cL;
    ctx.fillText(`─── Session B: ${sessionB.name}`, padL + 320, padT - 14);
  } else {
    const idxs = store.getVisibleIndices(windowSec);
    const tMaxMs = idxs.length ? store.t[idxs[idxs.length - 1]] : performance.now();
    const winMs = windowSec * 1000;
    const tMinMs = tMaxMs - winMs;

    let yMin = Infinity, yMax = -Infinity;
    for (const k of idxs) {
      for (const v of [store.targetVel[k],store.velL[k],store.velR[k]]) {
        if (!Number.isFinite(v)) continue;
        yMin = Math.min(yMin,convVel(v));
        yMax = Math.max(yMax,convVel(v));
      }
    }
    if (!isFinite(yMin)) { yMin = 0; yMax = 4000; }
    const pad = Math.max(120, (yMax - yMin) * 0.14);
    yMin = Math.max(0, yMin - pad);
    yMax += pad;
    const ySpan = Math.max(1, yMax - yMin);

    drawExportGrid(ctx, padL, padT, plotW, plotH, yMin, yMax, windowSec, uLabel, pal);

    // ±2% Tolerance Band
    if (idxs.length >= 2) {
      if (idxs.every(k => Number.isFinite(store.targetVel[k]))) {
        ctx.fillStyle = pal.band;
        ctx.beginPath();
        idxs.forEach((k, i) => {
          const px = padL + ((store.t[k] - tMinMs) / winMs) * plotW;
          const py = padT + ((yMax - convVel(store.targetVel[k]) * 1.02) / ySpan) * plotH;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        });
        for (let i = idxs.length - 1; i >= 0; i--) {
          const k = idxs[i];
          const px = padL + ((store.t[k] - tMinMs) / winMs) * plotW;
          const py = padT + ((yMax - convVel(store.targetVel[k]) * 0.98) / ySpan) * plotH;
          ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }

      const drawKey = (key, color, width, dashed) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.setLineDash(dashed ? [7, 5] : []);
        ctx.beginPath();
        let drawing = false;
        idxs.forEach((k, i) => {
          const px = padL + ((store.t[k] - tMinMs) / winMs) * plotW;
          const py = padT + ((yMax - convVel(store[key][k])) / ySpan) * plotH;
          if (!Number.isFinite(py)) { drawing = false; return; }
          if (!drawing) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          drawing = true;
        });
        ctx.stroke();
        ctx.setLineDash([]);
      };
      drawKey('targetVel', pal.cTarget, 2.0, true);
      drawKey('velR', pal.cR, 2.0, false);
      drawKey('velL', pal.cL, 2.6, false);
    }

    // Legend
    ctx.font = '700 12px Inter, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.cTarget; ctx.fillText('--- Target (±2% band)', padL + 10, padT - 14);
    ctx.fillStyle = pal.cL;      ctx.fillText('─── Flywheel Left', padL + 190, padT - 14);
    ctx.fillStyle = pal.cR;      ctx.fillText('─── Flywheel Right', padL + 350, padT - 14);
  }

  // Metadata Footer
  const footY = baseH - 96;
  ctx.fillStyle = pal.panel;
  ctx.fillRect(0, footY, baseW, 96);
  ctx.strokeStyle = pal.border;
  ctx.beginPath(); ctx.moveTo(0, footY); ctx.lineTo(baseW, footY); ctx.stroke();

  const g = meta.gains || {};
  const line1 = `Source: ${meta.source || 'Arise'} | Mode: ${meta.controlMode || 'CUSTOM_SOFTWARE_PIDF'} | Motor: ${meta.tpr || 28} TPR | Gear ${meta.gearRatio || 1}:1 | Battery: ${Number.isFinite(meta.battV) ? meta.battV.toFixed(2) + ' V' : 'N/A'}`;
  const line2 = `Gains: kS=${g.kS ?? '--'}  kV=${g.kV ?? '--'}  kA=${g.kA ?? '--'}  kP=${g.kP ?? '--'}  kI=${g.kI ?? '--'}  kD=${g.kD ?? '--'}  kF=${g.kF ?? '--'}`;
  const line3 = `Step KPIs: Rise=${meta.riseMs ?? '--'} ms  Overshoot=${meta.overPct ?? '--'}%  Settle=${meta.settleMs ?? '--'} ms  SSE=${meta.sse ?? '--'}   |   Burst KPIs: MaxDrop=${meta.burstDrop ?? '--'}  Rec=${meta.burstRec ?? '--'} ms  4-Ball=${meta.burstTotal ?? '--'} s`;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = pal.text;
  ctx.font = '700 12px ui-monospace, Consolas, monospace';
  ctx.fillText(line1, 24, footY + 14);
  ctx.fillStyle = pal.muted;
  ctx.font = '600 12px ui-monospace, Consolas, monospace';
  ctx.fillText(line2, 24, footY + 39);
  ctx.fillStyle = pal.text;
  ctx.fillText(line3, 24, footY + 64);

  // Trigger download
  const safeName = (title || 'ARISE39081_Portfolio').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48);
  const a = document.createElement('a');
  a.download = `${safeName}_${todayStr}_${sc}x.png`;
  a.href = off.toDataURL('image/png');
  a.click();
}

function drawExportGrid(ctx, padL, padT, plotW, plotH, yMin, yMax, tSpanSec, uLabel, pal) {
  const ySpan = Math.max(1, yMax - yMin);
  ctx.strokeStyle = pal.grid;
  ctx.lineWidth = 1;
  ctx.font = '11px ui-monospace, Consolas, monospace';
  ctx.fillStyle = pal.muted;

  for (let i = 0; i <= 5; i++) {
    const f = i / 5;
    const py = padT + f * plotH;
    ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(padL + plotW, py); ctx.stroke();
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText((yMax - f * ySpan).toFixed(0), padL - 10, py);
  }
  for (let i = 0; i <= 5; i++) {
    const f = i / 5;
    const px = padL + f * plotW;
    ctx.beginPath(); ctx.moveTo(px, padT); ctx.lineTo(px, padT + plotH); ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText(`${(f * tSpanSec).toFixed(1)}s`, px, padT + plotH + 8);
  }
  ctx.save();
  ctx.translate(22, padT + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.font = '700 12px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`Flywheel Velocity (${uLabel})`, 0, 0);
  ctx.restore();
}

// ============================================================================
// 5. TURRET POSITION TELEMETRY CHART (SMART AUTO-ZOOM + RESIZEOBSERVER)
// ============================================================================

/**
 * Compute smart Y-axis target bounds [min, max] for Turret Angle (degrees).
 * Auto-zooms tightly around the active/target angle once approaching or settled,
 * while expanding smoothly during large slews so curves never clip.
 */
export function computeSmartAngleRange({
  allMin,
  allMax,
  recentMin,
  recentMax,
  activeTarget,
  latestAngle,
  toleranceDeg = 1.5,
  softLimits = { minDeg: -170, maxDeg: 170 },
  autoZoom = true
}) {
  const minLim = Number.isFinite(softLimits?.minDeg) ? softLimits.minDeg : -170;
  const maxLim = Number.isFinite(softLimits?.maxDeg) ? softLimits.maxDeg : 170;

  if (!Number.isFinite(allMin) || !Number.isFinite(allMax)) {
    return { min: minLim, max: maxLim, zoomed: false };
  }

  if (!autoZoom) {
    const pad = 10;
    return {
      min: Math.min(minLim, Math.floor((allMin - pad) / 10) * 10),
      max: Math.max(maxLim, Math.ceil((allMax + pad) / 10) * 10),
      zoomed: false
    };
  }

  const hasTarget = Number.isFinite(activeTarget);
  const hasRecent = Number.isFinite(recentMin) && Number.isFinite(recentMax);
  const safeTol = Math.max(0.5, Number(toleranceDeg) || 1.5);

  if (hasTarget && hasRecent && Number.isFinite(latestAngle)) {
    const nearTarget = Math.abs(latestAngle - activeTarget) <= Math.max(18, safeTol * 8);
    const recentSpan = recentMax - recentMin;
    if (nearTarget && recentSpan <= 45) {
      const halfSpread = Math.max(
        Math.abs(recentMax - activeTarget),
        Math.abs(activeTarget - recentMin)
      );
      const halfRange = Math.max(halfSpread * 1.45, safeTol * 3.2, 6.0);
      return {
        min: activeTarget - halfRange,
        max: activeTarget + halfRange,
        zoomed: true
      };
    }
  }

  // Active slew: frame visible angle sweep cleanly with 15% breathing room
  const span = Math.max(12, allMax - allMin);
  const pad = Math.max(span * 0.15, 5.0);
  return {
    min: allMin - pad,
    max: allMax + pad,
    zoomed: span < (maxLim - minLim) * 0.75
  };
}

export class TurretChart {
  constructor(canvas, wrapEl, hudEl, tooltipEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.wrapEl = wrapEl;
    this.hudEl = hudEl;
    this.tooltipEl = tooltipEl;

    this.windowSec = 10;
    this.keepDark = true;
    this.autoZoom = true;
    this.toleranceDeg = 1.5;
    this.softLimits = { minDeg: -170, maxDeg: 170 };
    this.channels = {
      target: true,
      actual: true,
      error: false,
      power: true
    };

    this._smoothMin = null;
    this._smoothMax = null;
    this._lastRenderMs = 0;
    this.isZoomed = false;
    this.onResize = null;

    this.hoverX = null;
    this.hoverY = null;
    this.hoverActive = false;

    this._bindHover();
    this._bindResizeObserver();
  }

  resetZoom() {
    this._smoothMin = null;
    this._smoothMax = null;
    this.isZoomed = false;
  }

  _bindHover() {
    this.canvas.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.hoverX = e.clientX - rect.left;
      this.hoverY = e.clientY - rect.top;
      this.hoverActive = true;
    });
    this.canvas.addEventListener('mouseleave', () => {
      this.hoverActive = false;
      this.hoverX = null;
      if (this.tooltipEl) this.tooltipEl.classList.add('hidden');
    });
  }

  _bindResizeObserver() {
    if (typeof ResizeObserver === 'undefined' || !this.wrapEl) return;
    this._resizeObserver = new ResizeObserver(() => {
      if (this.resize() && typeof this.onResize === 'function') {
        this.onResize();
      }
    });
    this._resizeObserver.observe(this.wrapEl);
  }

  resize() {
    if (!this.wrapEl || this.wrapEl.clientWidth < 10 || this.wrapEl.clientHeight < 10) return false;
    const dpr = window.devicePixelRatio || 1;
    const w = this.wrapEl.clientWidth;
    const h = this.wrapEl.clientHeight;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return true;
    }
    return false;
  }

  render(store, sourceLabel = 'Offline') {
    this.resize();
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w < 20 || h < 20) return;

    const nowMs = performance.now();
    const dtSec = this._lastRenderMs ? Math.min(0.1, Math.max(0.008, (nowMs - this._lastRenderMs) / 1000.0)) : 0.016;
    this._lastRenderMs = nowMs;

    const ctx = this.ctx;
    const colors = getThemeGraphColors(this.keepDark);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, w, h);

    const showRight = this.channels.power || this.channels.error;
    const padL = 62, padR = showRight ? 54 : 24, padT = 22, padB = 28;
    const plotW = Math.max(20, w - padL - padR);
    const plotH = Math.max(20, h - padT - padB);

    const idxs = store.getVisibleIndices(this.windowSec);
    const tMax = idxs.length ? store.t[idxs[idxs.length - 1]] : nowMs;
    const winMs = this.windowSec * 1000;
    const tMin = tMax - winMs;
    const recentCutoffMs = tMax - Math.min(3200, winMs * 0.42);

    let allMin = Infinity, allMax = -Infinity;
    let recentMin = Infinity, recentMax = -Infinity;
    let latestAngle = NaN, activeTarget = NaN;

    for (let i = 0; i < idxs.length; i++) {
      const k = idxs[i];
      const isRecent = store.t[k] >= recentCutoffMs;
      const a = store.turretDeg[k];
      const tgt = store.turretTargetDeg[k];
      if (this.channels.actual && Number.isFinite(a)) {
        latestAngle = a;
        if (a < allMin) allMin = a;
        if (a > allMax) allMax = a;
        if (isRecent) {
          if (a < recentMin) recentMin = a;
          if (a > recentMax) recentMax = a;
        }
      }
      if (this.channels.target && Number.isFinite(tgt)) {
        activeTarget = tgt;
        if (tgt < allMin) allMin = tgt;
        if (tgt > allMax) allMax = tgt;
        if (isRecent) {
          if (tgt < recentMin) recentMin = tgt;
          if (tgt > recentMax) recentMax = tgt;
        }
      }
    }

    const targetRange = computeSmartAngleRange({
      allMin,
      allMax,
      recentMin,
      recentMax,
      activeTarget,
      latestAngle,
      toleranceDeg: this.toleranceDeg,
      softLimits: this.softLimits,
      autoZoom: this.autoZoom
    });

    if (this._smoothMin === null || this._smoothMax === null || !Number.isFinite(this._smoothMin) || !Number.isFinite(this._smoothMax)) {
      this._smoothMin = targetRange.min;
      this._smoothMax = targetRange.max;
    } else {
      const expandMin = targetRange.min < this._smoothMin;
      const expandMax = targetRange.max > this._smoothMax;
      const alphaMin = 1 - Math.exp(-dtSec / (expandMin ? 0.08 : 0.28));
      const alphaMax = 1 - Math.exp(-dtSec / (expandMax ? 0.08 : 0.28));
      this._smoothMin += (targetRange.min - this._smoothMin) * alphaMin;
      this._smoothMax += (targetRange.max - this._smoothMax) * alphaMax;
      if (Math.abs(targetRange.min - this._smoothMin) < 0.05) this._smoothMin = targetRange.min;
      if (Math.abs(targetRange.max - this._smoothMax) < 0.05) this._smoothMax = targetRange.max;
    }

    const lMin = this._smoothMin;
    const lMax = Math.max(lMin + 2, this._smoothMax);
    const lSpan = Math.max(1, lMax - lMin);
    this.isZoomed = targetRange.zoomed;

    // Right Y axis: Power (-1..+1) or Error (°)
    let rMin = -1.05, rMax = 1.05;
    if (this.channels.error && !this.channels.power) {
      let eMax = 5;
      for (let i = 0; i < idxs.length; i++) {
        const k = idxs[i];
        const e = store.turretTargetDeg[k] - store.turretDeg[k];
        if (Number.isFinite(e) && Math.abs(e) > eMax) eMax = Math.abs(e);
      }
      rMin = -eMax * 1.15;
      rMax = eMax * 1.15;
    }
    const rSpan = Math.max(1e-3, rMax - rMin);

    // Nice-Number Grid & Left Y Axis (Angle °)
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    ctx.font = '11px ui-monospace, Consolas, monospace';
    ctx.fillStyle = colors.axis;

    const { step: lTickStep, ticks: lTicks } = computeNiceTicks(lMin, lMax, 6);
    const lDec = lTickStep < 1 ? 1 : 0;
    for (const val of lTicks) {
      const py = padT + ((lMax - val) / lSpan) * plotH;
      if (py < padT - 1 || py > padT + plotH + 1) continue;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${val.toFixed(lDec)}°`, padL - 8, py);
    }

    if (showRight) {
      for (let i = 0; i <= 4; i++) {
        const frac = i / 4;
        const py = padT + plotH * frac;
        const rVal = rMax - frac * rSpan;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(this.channels.power ? rVal.toFixed(2) : `${rVal.toFixed(1)}°`, padL + plotW + 7, py);
      }
    }

    ctx.font = 'bold 10px Inter, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('Angle (°)', 6, 4);
    if (showRight) {
      ctx.textAlign = 'right';
      ctx.fillText(this.channels.power ? 'Power' : 'Err (°)', w - 6, 4);
    }

    // X-axis grid
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= 5; i++) {
      const frac = i / 5;
      const px = padL + plotW * frac;
      const secAgo = -((1 - frac) * this.windowSec);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
      ctx.fillText(secAgo === 0 ? '0s' : `${secAgo.toFixed(0)}s`, px, padT + plotH + 6);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // Tolerance band around Target Angle (±toleranceDeg)
    const tol = Math.max(0.2, Number(this.toleranceDeg) || 1.5);
    if (this.channels.target && idxs.length >= 2) {
      ctx.fillStyle = colors.band;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < idxs.length; i++) {
        const k = idxs[i];
        const tv = store.turretTargetDeg[k];
        if (!Number.isFinite(tv)) continue;
        const px = padL + ((store.t[k] - tMin) / winMs) * plotW;
        const py = padT + ((lMax - (tv + tol)) / lSpan) * plotH;
        if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
      }
      for (let i = idxs.length - 1; i >= 0; i--) {
        const k = idxs[i];
        const tv = store.turretTargetDeg[k];
        if (!Number.isFinite(tv)) continue;
        const px = padL + ((store.t[k] - tMin) / winMs) * plotW;
        const py = padT + ((lMax - (tv - tol)) / lSpan) * plotH;
        ctx.lineTo(px, py);
      }
      if (started) {
        ctx.closePath();
        ctx.fill();
      }
    }

    const drawLine = (getter, color, width, dashed, isLeft) => {
      if (idxs.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dashed ? [6, 4] : []);
      ctx.beginPath();
      let drawing = false;
      let prevT = NaN;
      for (let i = 0; i < idxs.length; i++) {
        const k = idxs[i];
        const v = getter(k);
        if (!Number.isFinite(v) || (Number.isFinite(prevT) && store.t[k] - prevT > 500)) {
          drawing = false;
          prevT = store.t[k];
          continue;
        }
        prevT = store.t[k];
        const px = padL + ((store.t[k] - tMin) / winMs) * plotW;
        const py = isLeft
          ? padT + ((lMax - v) / lSpan) * plotH
          : padT + ((rMax - v) / rSpan) * plotH;
        if (!drawing) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        drawing = true;
      }
      ctx.stroke();
    };

    if (this.channels.power) drawLine(k => store.turretPower[k], '#D9A441', 1.6, false, false);
    if (this.channels.error) {
      drawLine(k => store.turretTargetDeg[k] - store.turretDeg[k], '#D96C75', 1.5, false, !this.channels.power ? false : true);
    }
    if (this.channels.target) drawLine(k => store.turretTargetDeg[k], '#A590D6', 2.0, true, true);
    if (this.channels.actual) drawLine(k => store.turretDeg[k], '#E58F5B', 2.5, false, true);
    ctx.setLineDash([]);

    // Hover Crosshair
    if (this.hoverActive && this.hoverX >= padL && this.hoverX <= padL + plotW && idxs.length > 0) {
      const hoverT = tMin + ((this.hoverX - padL) / plotW) * winMs;
      let lo = 0, hi = idxs.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (store.t[idxs[mid]] < hoverT) lo = mid + 1;
        else hi = mid;
      }
      const k = idxs[lo];
      const snapX = padL + ((store.t[k] - tMin) / winMs) * plotW;
      ctx.strokeStyle = colors.axis;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(snapX, padT);
      ctx.lineTo(snapX, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      if (this.tooltipEl) {
        const relS = ((store.t[k] - tMax) / 1000.0).toFixed(2);
        const a = store.turretDeg[k];
        const t = store.turretTargetDeg[k];
        const p = store.turretPower[k];
        const err = Number.isFinite(t) && Number.isFinite(a) ? (t - a) : NaN;
        const lines = [
          `<strong>t = ${relS}s</strong>`,
          `<span style="color:#A590D6">■</span> Target: ${Number.isFinite(t) ? t.toFixed(1) + '°' : '—'}`,
          `<span style="color:#E58F5B">■</span> Actual: ${Number.isFinite(a) ? a.toFixed(2) + '°' : '—'}`,
          `<span style="color:#D96C75">■</span> Error: ${Number.isFinite(err) ? (err >= 0 ? '+' : '') + err.toFixed(2) + '°' : '—'}`,
          `<span style="color:#D9A441">■</span> Power: ${Number.isFinite(p) ? p.toFixed(3) : '—'}`
        ];
        this.tooltipEl.innerHTML = lines.join('<br>');
        this.tooltipEl.classList.remove('hidden');
      }
    }

    ctx.restore();

    if (this.hudEl) {
      const zoomTxt = this.isZoomed ? ` • Auto-Zoom ${lMin.toFixed(1)}°–${lMax.toFixed(1)}°` : '';
      this.hudEl.textContent = `${sourceLabel} • ${idxs.length} pts • ${this.windowSec}s${zoomTxt}`;
    }
  }
}
