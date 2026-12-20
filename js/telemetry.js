// ============================================================================
// js/telemetry.js
// Float32Array Ring Buffers • Ghost Trace • Step & POLLEN Burst KPI Analyzers
// HIVE Roll Interlock • Exact TPR/Gear Conversion • CSV Export
// ============================================================================

export const RING_CAPACITY = 3600; // 36s @ 100 Hz, zero Array.push/shift GC churn

export const TELEMETRY_CHANNELS = [
  { key: 'targetVel', label: 'Target Vel', axis: 'left',  color: '#A590D6', dashed: true,  enabled: true,  unitType: 'vel' },
  { key: 'velAvg',    label: 'Actual velocity (avg)', axis: 'left', color: '#E58F5B', dashed: false, enabled: true, unitType: 'vel' },
  { key: 'velL',      label: 'Vel L',      axis: 'left',  color: '#D9A441', dashed: false, enabled: false,  unitType: 'vel' },
  { key: 'velR',      label: 'Vel R',      axis: 'left',  color: '#5FA8A0', dashed: false, enabled: false,  unitType: 'vel' },
  { key: 'powerPct',  label: 'Power %',    axis: 'right', color: '#C97BB5', dashed: false, enabled: false, unitType: 'pct' },
  { key: 'currL',     label: 'Curr L (A)', axis: 'right', color: '#E58F9A', dashed: false, enabled: false, unitType: 'amp' },
  { key: 'currR',     label: 'Curr R (A)', axis: 'right', color: '#B65FA0', dashed: false, enabled: false, unitType: 'amp' },
  { key: 'battV',     label: 'Batt (V)',   axis: 'right', color: '#8FAE5E', dashed: false, enabled: false, unitType: 'volt' },
  { key: 'error',     label: 'Error',      axis: 'right', color: '#D96C75', dashed: false, enabled: false, unitType: 'vel' },
  { key: 'hoodDeg', label: 'Hood (°)', axis: 'right', color: '#B8863B', dashed:false, enabled:false, unitType:'angle', liveOnly:true },
  { key: 'turretDeg', label: 'Turret (°)', axis: 'right', color: '#8F78C8', dashed:false, enabled:false, unitType:'angle', liveOnly:true },
  { key: 'turretTargetDeg', label: 'Turret target (°)', axis: 'right', color: '#B7A6E3', dashed:true, enabled:false, unitType:'angle', liveOnly:true },
  { key: 'turretPower', label: 'Turret power', axis: 'right', color: '#6F7FD0', dashed:false, enabled:false, unitType:'raw', liveOnly:true },
  { key: 'intakeVelocity', label: 'Intake velocity (tps)', axis: 'right', color: '#F2B48A', dashed:false, enabled:false, unitType:'raw', liveOnly:true },
  { key: 'intakeCurrent', label: 'Intake current (A)', axis: 'right', color: '#E07B3F', dashed:false, enabled:false, unitType:'amp', liveOnly:true },
  { key: 'intakePowerPct', label: 'Intake power %', axis: 'right', color: '#D9733F', dashed:false, enabled:false, unitType:'pct', liveOnly:true }
];

export function tpsToRpm(tps, tpr, gearRatio) {
  const safeTpr = Math.max(1, Number(tpr) || 28);
  const safeRatio = Math.max(0.05, Number(gearRatio) || 1.0);
  return (tps / safeTpr) * 60.0 * safeRatio;
}

export function rpmToTps(rpm, tpr, gearRatio) {
  const safeTpr = Math.max(1, Number(tpr) || 28);
  const safeRatio = Math.max(0.05, Number(gearRatio) || 1.0);
  return (rpm / 60.0 / safeRatio) * safeTpr;
}

export function formatVelValue(tps, unitMode, tpr, gearRatio) {
  const v = unitMode === 'rpm' ? tpsToRpm(tps, tpr, gearRatio) : tps;
  return v.toFixed(0);
}

export class TelemetryStore {
  constructor(capacity = RING_CAPACITY) {
    this.capacity = capacity;
    this.head = 0; // next write slot
    this.count = 0;

    // Float64 for millisecond timestamps to avoid 24-bit mantissa precision loss
    this.t = new Float64Array(capacity);
    this.targetVel = new Float32Array(capacity);
    this.velL = new Float32Array(capacity);
    this.velR = new Float32Array(capacity);
    this.velAvg = new Float32Array(capacity);
    this.powerPct = new Float32Array(capacity);
    this.currL = new Float32Array(capacity);
    this.currR = new Float32Array(capacity);
    this.battV = new Float32Array(capacity);
    this.error = new Float32Array(capacity);
    this.tagId = new Float32Array(capacity);
    this.distM = new Float32Array(capacity);
    this.txDeg = new Float32Array(capacity);
    this.rollDeg = new Float32Array(capacity);
    this.pollenCount = new Float32Array(capacity);
    this.nectarFlag = new Float32Array(capacity);
    for (const key of ['hoodDeg','turretDeg','turretTargetDeg','turretPower','intakeVelocity','intakePowerPct','intakeCurrent']) {
      this[key] = new Float32Array(capacity);
    }

    this.paused = false;
    this.dirty = true;

    // Ghost trace A/B overlay (relative seconds from window start)
    this.ghostTrace = null; // { relSec: Float32Array, targetVel: Float32Array, velAvg: Float32Array, count: number, label: string }

    // Live derived state
    this.latest = {
      timestampMs: 0,
      loopMs: 0,
      targetVel: 0,
      velL: 0,
      velR: 0,
      velAvg: 0,
      motorPower: 0,
      powerPct: 0,
      currL: 0,
      currR: 0,
      battV: 0,
      error: 0,
      tagId: 0,
      distM: 0,
      txDeg: 0,
      rollDeg: 0,
      rollRateDegPerSec: 0,
      pollenCount: 0,
      opponentNectarDetected: false,
      controlModeId: 1
    };

    this._prevTs = 0;
    this._prevRoll = 0;
    this._filteredRollRate = 0;

    // Step-Response Metrics Tracker
    this.step = {
      active: false,
      startMs: 0,
      initialVal: 0,
      targetVal: 0,
      delta: 0,
      t10: null,
      t90: null,
      peakVal: 0,
      lastOutsideMs: 0,
      riseMs: null,
      overshootPct: null,
      settleMs: null,
      sse: null
    };

    // POLLEN Burst Analyzer
    this.burst = {
      inDip: false,
      dipStartMs: 0,
      dipMinVel: Infinity,
      dipRefTarget: 0,
      burstStartMs: 0,
      lastDipEndMs: 0,
      shotDrops: [],       // velocity drops (ticks/s) in current burst
      recoveryTimesMs: [], // recovery times (ms) in current burst
      maxDropTps: null,
      lastRecoveryMs: null,
      fourBallTimeSec: null,
      syncDiffTps: 0
    };
  }

  clear() {
    this.head = 0;
    this.count = 0;
    this.resetStepMetrics();
    this.resetBurstMetrics();
    this.dirty = true;
  }

  resetStepMetrics() {
    this.step.active = false;
    this.step.riseMs = null;
    this.step.overshootPct = null;
    this.step.settleMs = null;
    this.step.sse = null;
  }

  resetBurstMetrics() {
    this.burst.inDip = false;
    this.burst.shotDrops = [];
    this.burst.recoveryTimesMs = [];
    this.burst.maxDropTps = null;
    this.burst.lastRecoveryMs = null;
    this.burst.fourBallTimeSec = null;
    this.burst.burstStartMs = 0;
    this.burst.lastDipEndMs = 0;
  }

  triggerStepTracker(newTarget, currentActual, nowMs = performance.now()) {
    if (!Number.isFinite(newTarget) || !Number.isFinite(currentActual)) return;
    const delta = newTarget - currentActual;
    if (Math.abs(delta) < 15) return;
    this.step.active = true;
    this.step.startMs = nowMs;
    this.step.initialVal = currentActual;
    this.step.targetVal = newTarget;
    this.step.delta = delta;
    this.step.t10 = null;
    this.step.t90 = null;
    this.step.peakVal = currentActual;
    this.step.lastOutsideMs = nowMs;
    this.step.riseMs = null;
    this.step.overshootPct = 0;
    this.step.settleMs = null;
    this.step.sse = delta;
  }

  pushFrame(frame) {
    const nowMs = Number(frame.timestampMs) || performance.now();
    const dtMs = this._prevTs > 0 ? Math.max(1, Math.min(250, nowMs - this._prevTs)) : 10;
    const number = key => frame.live
      ? (Number.isFinite(frame[key]) ? frame[key] : NaN)
      : (Number(frame[key]) || 0);

    // Filter HIVE roll angular velocity (dRoll/dt) for scorable interlock check
    const rawRoll = number('rollDeg');
    if (this._prevTs > 0 && Number.isFinite(rawRoll) && Number.isFinite(this._prevRoll)) {
      let dRoll = rawRoll - this._prevRoll;
      if (dRoll > 180) dRoll -= 360;
      if (dRoll < -180) dRoll += 360;
      const instRate = (dRoll / dtMs) * 1000.0;
      this._filteredRollRate = this._filteredRollRate * 0.65 + instRate * 0.35;
    }
    this._prevRoll = rawRoll;
    this._prevTs = nowMs;

    const targetVel = number('targetVel');
    const velL = number('velL');
    const velR = number('velR');
    const velAvg = 0.5 * (velL + velR);
    const motorPower = number('motorPower');
    const powerPct = motorPower * 100.0;
    const currL = number('currL');
    const currR = number('currR');
    const battV = number('battV');
    const err = targetVel - velAvg;

    this.latest = {
      timestampMs: nowMs,
      loopMs: frame.live && Number.isFinite(frame.loopMs) ? frame.loopMs : dtMs,
      targetVel,
      velL,
      velR,
      velAvg,
      motorPower,
      powerPct,
      currL,
      currR,
      battV,
      error: err,
      tagId: number('tagId'),
      distM: number('distM'),
      txDeg: number('txDeg'),
      rollDeg: rawRoll,
      rollRateDegPerSec: this._filteredRollRate,
      pollenCount: number('pollenCount'),
      opponentNectarDetected: frame.live && frame.opponentNectarDetected == null ? null : Boolean(frame.opponentNectarDetected),
      controlModeId: number('controlModeId'),
      hoodDeg: frame.live ? number('hoodDeg') : NaN,
      turretDeg: Number.isFinite(frame.turretDeg) ? Number(frame.turretDeg) : NaN,
      turretTargetDeg: Number.isFinite(frame.turretTargetDeg) ? Number(frame.turretTargetDeg) : NaN,
      turretPower: Number.isFinite(frame.turretPower) ? Number(frame.turretPower) : NaN,
      intakeVelocity: frame.live ? number('intakeVelocity') : NaN,
      intakePowerPct: frame.live ? number('intakePower') * 100 : NaN,
      intakeCurrent: frame.live ? number('intakeCurrent') : NaN
    };

    this.burst.syncDiffTps = Math.abs(velL - velR);

    if (this.paused) return;

    const idx = this.head;
    this.t[idx] = nowMs;
    this.targetVel[idx] = targetVel;
    this.velL[idx] = velL;
    this.velR[idx] = velR;
    this.velAvg[idx] = velAvg;
    this.powerPct[idx] = powerPct;
    this.currL[idx] = currL;
    this.currR[idx] = currR;
    this.battV[idx] = battV;
    this.error[idx] = err;
    this.tagId[idx] = this.latest.tagId;
    this.distM[idx] = this.latest.distM;
    this.txDeg[idx] = this.latest.txDeg;
    this.rollDeg[idx] = rawRoll;
    this.pollenCount[idx] = this.latest.pollenCount;
    this.nectarFlag[idx] = this.latest.opponentNectarDetected === null ? NaN : this.latest.opponentNectarDetected ? 1 : 0;
    for (const key of ['hoodDeg','turretDeg','turretTargetDeg','turretPower','intakeVelocity','intakePowerPct','intakeCurrent']) {
      this[key][idx] = this.latest[key];
    }

    this.head = (idx + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
    this.dirty = true;

    if (Number.isFinite(targetVel) && Number.isFinite(velAvg)) {
      this._updateStepMetrics(nowMs, targetVel, velAvg);
      this._updateBurstAnalyzer(nowMs, targetVel, velAvg);
    }
  }

  _updateStepMetrics(nowMs, targetVal, actualVal) {
    if (!this.step.active) {
      if (Math.abs(targetVal - this.step.targetVal) > 40) {
        this.triggerStepTracker(targetVal, actualVal, nowMs);
      }
      return;
    }
    if (Math.abs(targetVal - this.step.targetVal) > 40) {
      this.triggerStepTracker(targetVal, actualVal, nowMs);
      return;
    }

    const d = this.step.delta;
    const progress = (actualVal - this.step.initialVal) / d;
    if (this.step.t10 === null && progress >= 0.1) this.step.t10 = nowMs;
    if (this.step.t90 === null && progress >= 0.9) {
      this.step.t90 = nowMs;
      if (this.step.t10 !== null) this.step.riseMs = Math.max(0, this.step.t90 - this.step.t10);
    }

    if ((d > 0 && actualVal > this.step.peakVal) || (d < 0 && actualVal < this.step.peakVal)) {
      this.step.peakVal = actualVal;
    }
    const over = ((this.step.peakVal - this.step.targetVal) / d) * 100.0;
    this.step.overshootPct = Math.max(0, over);

    const tol = Math.max(0.02 * Math.abs(d), 15);
    if (Math.abs(actualVal - this.step.targetVal) > tol) {
      this.step.lastOutsideMs = nowMs;
      this.step.settleMs = null;
    } else if (nowMs - this.step.lastOutsideMs >= 200 && this.step.settleMs === null) {
      this.step.settleMs = Math.max(0, this.step.lastOutsideMs - this.step.startMs);
    }

    this.step.sse = this.step.targetVal - actualVal;
  }

  _updateBurstAnalyzer(nowMs, targetVal, actualVal) {
    // Only analyze shot dips when flywheel is spinning up above 600 ticks/s and step is not mid-spinup
    if (targetVal < 600) {
      this.burst.inDip = false;
      return;
    }
    const tolBand = Math.max(20, targetVal * 0.02);
    const dipTrigger = Math.max(65, targetVal * 0.032);
    const stepRecentlyTriggered = this.step.active && (nowMs - this.step.startMs < 600);

    if (!this.burst.inDip) {
      if (!stepRecentlyTriggered && (targetVal - actualVal) > dipTrigger) {
        // Start of a POLLEN shot dip
        if (this.burst.lastDipEndMs > 0 && (nowMs - this.burst.lastDipEndMs) > 2500) {
          // New burst window
          this.burst.shotDrops = [];
          this.burst.recoveryTimesMs = [];
          this.burst.burstStartMs = nowMs;
        } else if (this.burst.burstStartMs === 0) {
          this.burst.burstStartMs = nowMs;
        }
        this.burst.inDip = true;
        this.burst.dipStartMs = nowMs;
        this.burst.dipMinVel = actualVal;
        this.burst.dipRefTarget = targetVal;
      }
    } else {
      if (actualVal < this.burst.dipMinVel) {
        this.burst.dipMinVel = actualVal;
      }
      const dropMag = Math.max(0, this.burst.dipRefTarget - this.burst.dipMinVel);
      if (this.burst.maxDropTps === null || dropMag > this.burst.maxDropTps) {
        this.burst.maxDropTps = dropMag;
      }
      // Recovered back inside ±2% tolerance band
      if (Math.abs(targetVal - actualVal) <= tolBand || (nowMs - this.burst.dipStartMs) > 1800) {
        const recMs = Math.max(10, nowMs - this.burst.dipStartMs);
        this.burst.inDip = false;
        this.burst.lastDipEndMs = nowMs;
        this.burst.shotDrops.push(dropMag);
        this.burst.recoveryTimesMs.push(recMs);
        this.burst.maxDropTps = Math.max(...this.burst.shotDrops);
        this.burst.lastRecoveryMs = recMs;
        if (this.burst.shotDrops.length >= 2) {
          const totalSec = (nowMs - this.burst.burstStartMs) / 1000.0;
          // Normalize or report actual 4-ball burst duration once 4 shots complete (or projected/elapsed)
          this.burst.fourBallTimeSec = this.burst.shotDrops.length >= 4
            ? totalSec
            : (totalSec * (4 / this.burst.shotDrops.length));
        }
      }
    }
  }

  /** Evaluates HIVE AprilTag Cluster Scorable Cell Interlock */
  evaluateShootInterlock(maxRollRateDegPerSec = 18) {
    const { tagId, rollDeg, rollRateDegPerSec } = this.latest;
    if (!Number.isFinite(tagId) || !Number.isFinite(rollDeg) || tagId <= 0) {
      return { scorable: false, reason: 'LOCKED: NO HIVE TAG' };
    }
    const normRoll = Math.abs((((rollDeg + 180) % 360) + 360) % 360 - 180);
    if (normRoll >= 90) {
      return { scorable: false, reason: 'LOCKED: CELL INVERTED' };
    }
    if (Math.abs(rollRateDegPerSec) > maxRollRateDegPerSec) {
      return { scorable: false, reason: 'LOCKED: CELL TIPPING' };
    }
    return { scorable: true, reason: 'READY • HIVE SCORABLE' };
  }

  /** Returns oldest-to-newest logical index mapping for samples within windowSec */
  getVisibleIndices(windowSec) {
    if (this.count === 0) return [];
    const latestIdx = (this.head - 1 + this.capacity) % this.capacity;
    const tMax = this.t[latestIdx];
    const tMin = tMax - windowSec * 1000;
    const startLogical = (this.head - this.count + this.capacity) % this.capacity;
    const out = [];
    for (let i = 0; i < this.count; i++) {
      const idx = (startLogical + i) % this.capacity;
      if (this.t[idx] >= tMin) out.push(idx);
    }
    return out;
  }

  pinGhostTrace(windowSec, label = 'Ghost A') {
    const idxs = this.getVisibleIndices(windowSec);
    if (idxs.length < 2) return false;
    const n = idxs.length;
    const relSec = new Float32Array(n);
    const tVel = new Float32Array(n);
    const vAvg = new Float32Array(n);
    const t0 = this.t[idxs[0]];
    for (let i = 0; i < n; i++) {
      const k = idxs[i];
      relSec[i] = (this.t[k] - t0) / 1000.0;
      tVel[i] = this.targetVel[k];
      vAvg[i] = this.velAvg[k];
    }
    this.ghostTrace = { relSec, targetVel: tVel, velAvg: vAvg, count: n, windowSec, label };
    this.dirty = true;
    return true;
  }

  clearGhostTrace() {
    this.ghostTrace = null;
    this.dirty = true;
  }

  /** Compact downsampled curve snapshot for localStorage sessions (<= 220 pts) */
  captureSessionTrace(windowSec = 10) {
    const idxs = this.getVisibleIndices(windowSec);
    if (idxs.length < 2) return [];
    const maxPts = 220;
    const step = Math.max(1, Math.floor(idxs.length / maxPts));
    const t0 = this.t[idxs[0]];
    const pts = [];
    for (let i = 0; i < idxs.length; i += step) {
      const k = idxs[i];
      if (!Number.isFinite(this.velAvg[k])) continue;
      pts.push([
        Number(((this.t[k] - t0) / 1000.0).toFixed(3)),
        Number.isFinite(this.targetVel[k]) ? Number(this.targetVel[k].toFixed(1)) : null,
        Number(this.velAvg[k].toFixed(1))
      ]);
    }
    return pts;
  }

  exportCsv(meta = {}) {
    const lines = [
      `# ARISE 39081 BIOBUZZ 2026-2027 Telemetry Export`,
      `# Date: ${new Date().toISOString().slice(0, 10)}, GamePiece: POLLEN, Source: ${meta.source || ''}, ControlMode: ${meta.controlMode || ''}, TPR: ${meta.tpr || 28}, GearRatio: ${meta.gearRatio || 1}`,
      'timestampMs,relSec,targetVel_tps,velL_tps,velR_tps,velAvg_tps,velAvg_rpm,powerPct,currL_A,currR_A,battV,error_tps,tagId,distM,txDeg,rollDeg,pollenCount,opponentNectar,hood_deg,turret_deg,turret_target_deg,turret_power,intake_velocity_tps,intake_power_pct,intake_current_A'
    ];
    if (this.count > 0) {
      const startLogical = (this.head - this.count + this.capacity) % this.capacity;
      const t0 = this.t[startLogical];
      for (let i = 0; i < this.count; i++) {
        const k = (startLogical + i) % this.capacity;
        const rpm = tpsToRpm(this.velAvg[k], meta.tpr, meta.gearRatio);
        lines.push([
          Math.round(this.t[k]),
          ((this.t[k] - t0) / 1000.0).toFixed(3),
          this.targetVel[k].toFixed(1),
          this.velL[k].toFixed(1),
          this.velR[k].toFixed(1),
          this.velAvg[k].toFixed(1),
          rpm.toFixed(1),
          this.powerPct[k].toFixed(2),
          this.currL[k].toFixed(2),
          this.currR[k].toFixed(2),
          this.battV[k].toFixed(2),
          this.error[k].toFixed(1),
          Math.round(this.tagId[k]),
          this.distM[k].toFixed(3),
          this.txDeg[k].toFixed(2),
          this.rollDeg[k].toFixed(2),
          Math.round(this.pollenCount[k]),
          Math.round(this.nectarFlag[k]),
          this.hoodDeg[k].toFixed(2),
          this.turretDeg[k].toFixed(2),
          this.turretTargetDeg[k].toFixed(2),
          this.turretPower[k].toFixed(3),
          this.intakeVelocity[k].toFixed(1),
          this.intakePowerPct[k].toFixed(2),
          this.intakeCurrent[k].toFixed(2)
        ].map(value => value === 'NaN' || (typeof value === 'number' && !Number.isFinite(value)) ? '' : value).join(','));
      }
    }
    return lines.join('\n');
  }
}
