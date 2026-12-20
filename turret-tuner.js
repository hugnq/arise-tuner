// ============================================================================
// js/turret-tuner.js
// Turret Position Response Analyzer, Manual Tune PIDF+FF Recommender &
// Autonomous Closed-Loop Turret Auto-Tuner (10-decimal-place precision)
// Tailored for ARISE BaseCRTurret (pidfValue.p/i/d/f, CCW_F, CW_F, tolerance)
// ============================================================================

export const GAIN_DECIMALS = 15;

export function round15(value) {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(GAIN_DECIMALS));
}

export function formatGain15(value) {
  return Number.isFinite(value) ? value.toFixed(GAIN_DECIMALS) : '—';
}

export const round10 = round15;
export const formatGain10 = formatGain15;

export function clampTurretAutoDurationSec(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n)) return 30;
  return Math.max(5, Math.min(1000, Math.round(n)));
}

/**
 * Format Turret PIDF & directional static FF gains as ready-to-paste Java for TurretConfig.java.
 */
export function formatTurretJavaPidf({ gains = {}, softLimits = { minDeg: -170, maxDeg: 170 } } = {}) {
  const f10 = (v) => formatGain10(Number.isFinite(v) ? v : 0);
  const tol = Number.isFinite(gains.tolerance) ? gains.tolerance.toFixed(2) : '1.50';
  return [
    '// TurretConfig (BaseCRTurret)',
    `public static volatile PIDFCoefficients pidfValue = new PIDFCoefficients(`,
    `    ${f10(gains.kP)},`,
    `    ${f10(gains.kI)},`,
    `    ${f10(gains.kD)},`,
    `    ${f10(gains.kF)}`,
    `);`,
    `public static volatile double CCW_F = ${f10(gains.ccwF)};`,
    `public static volatile double CW_F = ${f10(gains.cwF)};`,
    `public static volatile double TURRET_TOLERANCE = ${tol};`,
    `public static volatile double MIN_NEG_DEG = ${Number(softLimits.minDeg ?? -170)};`,
    `public static volatile double MAX_POS_DEG = ${Number(softLimits.maxDeg ?? 170)};`
  ].join('\n');
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Analyze a recorded turret angle response window against a target angle (degrees).
 * @param {Array<{tSec:number, angle:number, targetDeg?:number, power?:number, battV?:number}>} samples
 * @param {number} targetDeg
 * @param {number} toleranceDeg
 */
export function analyzeTurretResponse(samples, targetDeg, toleranceDeg = 1.5) {
  const safeTol = Math.max(0.2, Number(toleranceDeg) || 1.5);
  if (!Array.isArray(samples) || samples.length < 10 || !Number.isFinite(targetDeg)) {
    return {
      valid: false,
      sampleCount: Array.isArray(samples) ? samples.length : 0,
      targetDeg: Number.isFinite(targetDeg) ? targetDeg : 0,
      toleranceDeg: safeTol,
      durationSec: 0,
      initialDeg: 0,
      finalDeg: 0,
      stepDeltaDeg: 0,
      direction: 'HOLD',
      riseTimeMs: null,
      overshootDeg: 0,
      overshootPct: 0,
      settlingTimeMs: null,
      steadyStateErrorDeg: NaN,
      meanAbsErrorDeg: NaN,
      oscillationRmsDeg: NaN,
      meanAbsPower: 0,
      converged: false
    };
  }

  const t0 = samples[0].tSec;
  const tEnd = samples[samples.length - 1].tSec;
  const durationSec = Math.max(0.001, tEnd - t0);

  const headCount = Math.min(3, samples.length);
  let initSum = 0;
  for (let i = 0; i < headCount; i++) initSum += samples[i].angle;
  const initialDeg = initSum / headCount;

  const stepDeltaDeg = targetDeg - initialDeg;
  const absStep = Math.abs(stepDeltaDeg);
  const sign = stepDeltaDeg >= 0 ? 1 : -1;
  const isSignificantStep = absStep >= 5.0;
  const direction = absStep < 2.0 ? 'HOLD' : (sign > 0 ? 'CCW' : 'CW');

  let t10 = null;
  let t90 = null;
  let maxOvershootDeg = 0;

  const settleBand = Math.max(1.2, safeTol);
  let lastOutsideSec = t0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const err = targetDeg - s.angle;
    if (Math.abs(err) > settleBand) {
      lastOutsideSec = s.tSec;
    }
    if (isSignificantStep) {
      const progress = ((s.angle - initialDeg) * sign) / absStep;
      if (t10 === null && progress >= 0.1) t10 = s.tSec;
      if (t90 === null && progress >= 0.9) t90 = s.tSec;
      const pastTarget = (s.angle - targetDeg) * sign;
      if (pastTarget > maxOvershootDeg) maxOvershootDeg = pastTarget;
    } else {
      const dev = Math.abs(s.angle - targetDeg);
      if (dev > maxOvershootDeg) maxOvershootDeg = dev;
    }
  }

  const riseTimeMs = (t10 !== null && t90 !== null && t90 >= t10)
    ? Math.max(1, (t90 - t10) * 1000.0)
    : null;

  const overshootDeg = Math.max(0, maxOvershootDeg);
  const overshootPct = isSignificantStep ? (overshootDeg / absStep) * 100.0 : 0;

  // Tail window: last 35% of samples (at least 8 samples) for steady-state settling analysis
  const tailStart = Math.max(0, Math.min(samples.length - 8, Math.floor(samples.length * 0.65)));
  const tail = samples.slice(tailStart);
  const nTail = tail.length;

  let sumAngle = 0;
  let sumErr = 0;
  let sumAbsErr = 0;
  let sumAbsPower = 0;

  for (let i = 0; i < nTail; i++) {
    const s = tail[i];
    const err = targetDeg - s.angle;
    sumAngle += s.angle;
    sumErr += err;
    sumAbsErr += Math.abs(err);
    sumAbsPower += Number.isFinite(s.power) ? Math.abs(s.power) : 0;
  }

  const finalDeg = sumAngle / nTail;
  const steadyStateErrorDeg = sumErr / nTail;
  const meanAbsErrorDeg = sumAbsErr / nTail;
  const meanAbsPower = sumAbsPower / nTail;

  let sumSqDev = 0;
  for (let i = 0; i < nTail; i++) {
    const err = targetDeg - tail[i].angle;
    const dev = err - steadyStateErrorDeg;
    sumSqDev += dev * dev;
  }
  const oscillationRmsDeg = Math.sqrt(sumSqDev / Math.max(1, nTail));

  const settledAtEnd = Math.abs(finalDeg - targetDeg) <= settleBand && oscillationRmsDeg <= settleBand;
  const settlingTimeMs = settledAtEnd ? Math.max(0, (lastOutsideSec - t0) * 1000.0) : null;

  // Tight convergence criteria for smooth, accurate turret positioning
  const sseLimit = Math.max(0.45, Math.min(1.2, safeTol * 0.75));
  const maeLimit = Math.max(0.6, Math.min(1.4, safeTol * 0.85));
  const oscLimit = 0.45;
  const riseOk = !isSignificantStep || riseTimeMs === null || riseTimeMs <= Math.max(650, absStep * 8.5);
  const converged =
    Math.abs(steadyStateErrorDeg) <= sseLimit &&
    meanAbsErrorDeg <= maeLimit &&
    oscillationRmsDeg <= oscLimit &&
    overshootPct <= 4.5 &&
    overshootDeg <= 2.5 &&
    riseOk;

  return {
    valid: true,
    sampleCount: samples.length,
    targetDeg,
    toleranceDeg: safeTol,
    durationSec,
    initialDeg,
    finalDeg,
    stepDeltaDeg,
    direction,
    riseTimeMs,
    overshootDeg,
    overshootPct,
    settlingTimeMs,
    steadyStateErrorDeg,
    meanAbsErrorDeg,
    oscillationRmsDeg,
    meanAbsPower,
    converged
  };
}

/**
 * Recommend turret PIDF + directional static FF gains (10 decimal places).
 * Primary gains (kP, ccwF, cwF) are required whenever any adjustment is needed;
 * kI and kD are optional and only adjusted when warranted.
 */
export function recommendTurretGains({
  metrics,
  currentGains,
  iteration = 1,
  tuneKI = true,
  tuneKD = true
}) {
  const g = currentGains || {};
  const curKP = Number.isFinite(g.kP) && g.kP > 0 ? g.kP : 0.002;
  const curKI = Number.isFinite(g.kI) && g.kI >= 0 ? g.kI : 0.0;
  const curKD = Number.isFinite(g.kD) && g.kD >= 0 ? g.kD : 0.0;
  const curKF = Number.isFinite(g.kF) && g.kF >= 0 ? g.kF : 0.0;
  const curCcwF = Number.isFinite(g.ccwF) && g.ccwF >= 0 ? g.ccwF : 0.175;
  const curCwF = Number.isFinite(g.cwF) && g.cwF >= 0 ? g.cwF : 0.23;

  if (!metrics || !metrics.valid) {
    return {
      needsAdjustment: false,
      converged: false,
      gains: {
        kP: round10(curKP),
        kI: round10(curKI),
        kD: round10(curKD),
        kF: round10(curKF),
        ccwF: round10(curCcwF),
        cwF: round10(curCwF)
      },
      requiredKeys: ['kP', 'ccwF', 'cwF'],
      optionalUsed: { kI: false, kD: false },
      diagnosis: 'Run a turret move to analyze response and generate recommended gains.'
    };
  }

  if (metrics.converged) {
    return {
      needsAdjustment: false,
      converged: true,
      gains: {
        kP: round10(curKP),
        kI: round10(curKI),
        kD: round10(curKD),
        kF: round10(curKF),
        ccwF: round10(curCcwF),
        cwF: round10(curCwF)
      },
      requiredKeys: ['kP', 'ccwF', 'cwF'],
      optionalUsed: { kI: false, kD: false },
      diagnosis: `Converged: SS error ${metrics.steadyStateErrorDeg.toFixed(2)}°, overshoot ${metrics.overshootDeg.toFixed(2)}°, oscillation ${metrics.oscillationRmsDeg.toFixed(2)}°.`
    };
  }

  const blend = iteration <= 2 ? 0.72 : iteration <= 6 ? 0.50 : 0.32;
  const absSse = Math.abs(metrics.steadyStateErrorDeg);
  const osPct = metrics.overshootPct;
  const osDeg = metrics.overshootDeg;
  const oscDeg = metrics.oscillationRmsDeg;
  const riseMs = metrics.riseTimeMs;
  const absStep = Math.abs(metrics.stepDeltaDeg);
  const notes = [];

  // 1. REQUIRED: kP
  let nextKP = curKP;
  if (osPct > 5.0 || osDeg > 2.5 || oscDeg > 0.65) {
    const cut = (osPct > 12 || oscDeg > 6 || oscDeg > 1.5) ? 0.72 : 0.84;
    nextKP = curKP * (1.0 - (1.0 - cut) * Math.min(1, blend + 0.2));
    notes.push(`overshoot/oscillation (${osDeg.toFixed(1)}° / ${oscDeg.toFixed(2)}°) → reducing kP`);
  } else if (absSse > metrics.toleranceDeg * 1.2 || (riseMs !== null && riseMs > Math.max(450, absStep * 6.5))) {
    const boost = absSse > 8 || (riseMs !== null && riseMs > 900) ? 1.35 : 1.18;
    nextKP = curKP * (1.0 + (boost - 1.0) * Math.min(1, blend + 0.15));
    notes.push(`sluggish/undershoot (SSE ${metrics.steadyStateErrorDeg.toFixed(2)}°) → raising kP`);
  } else if (absSse > 0.5) {
    nextKP = curKP * (1.0 + 0.10 * blend);
    notes.push(`residual offset (${metrics.steadyStateErrorDeg.toFixed(2)}°) → nudging kP`);
  } else {
    nextKP = curKP * (oscDeg > 0.4 ? 0.95 : 1.03);
  }
  nextKP = clamp(nextKP, 0.0005, 0.08);

  // 2. REQUIRED: Directional Static Feedforward (CCW_F for + error, CW_F for - error)
  let nextCcwF = curCcwF;
  let nextCwF = curCwF;

  const isCcwMove = metrics.direction === 'CCW' || (metrics.direction === 'HOLD' && metrics.steadyStateErrorDeg > 0);
  const isCwMove = metrics.direction === 'CW' || (metrics.direction === 'HOLD' && metrics.steadyStateErrorDeg < 0);

  if (isCcwMove) {
    if (metrics.steadyStateErrorDeg > metrics.toleranceDeg * 0.75) {
      // Fell short moving CCW → stiction higher than CCW_F
      const step = clamp(metrics.steadyStateErrorDeg * 0.004, 0.005, 0.035) * blend;
      nextCcwF = clamp(curCcwF + step, 0.02, 0.50);
      notes.push(`CCW undershoot → raising CCW_F`);
    } else if (osDeg > 2.5 || oscDeg > 0.75) {
      const step = clamp((osDeg * 0.003 + oscDeg * 0.01), 0.004, 0.03) * blend;
      nextCcwF = clamp(curCcwF - step, 0.02, 0.50);
      notes.push(`CCW overshoot/hunting → lowering CCW_F`);
    }
  } else if (isCwMove) {
    if (metrics.steadyStateErrorDeg < -metrics.toleranceDeg * 0.75) {
      // Fell short moving CW → stiction higher than CW_F
      const step = clamp(Math.abs(metrics.steadyStateErrorDeg) * 0.004, 0.005, 0.035) * blend;
      nextCwF = clamp(curCwF + step, 0.02, 0.50);
      notes.push(`CW undershoot → raising CW_F`);
    } else if (osDeg > 2.5 || oscDeg > 0.75) {
      const step = clamp((osDeg * 0.003 + oscDeg * 0.01), 0.004, 0.03) * blend;
      nextCwF = clamp(curCwF - step, 0.02, 0.50);
      notes.push(`CW overshoot/hunting → lowering CW_F`);
    }
  }

  // 3. OPTIONAL: Integral kI (only if tuneKI enabled and persistent steady-state offset remains)
  let nextKI = curKI;
  let useKI = false;
  if (tuneKI) {
    if (osPct > 5.0 || osDeg > 2.5 || oscDeg > 0.65) {
      if (curKI > 0) {
        nextKI = curKI * 0.55;
        useKI = true;
        notes.push('damping optional kI');
      }
    } else if (absSse > Math.max(0.8, metrics.toleranceDeg * 0.8) && osDeg <= 1.5 && oscDeg <= 0.4) {
      const deltaKI = clamp(absSse * 0.00018 * blend, 0.00005, 0.0012);
      nextKI = clamp(curKI + deltaKI, 0, Math.min(0.015, nextKP * 0.4));
      useKI = true;
      notes.push('optional kI added for steady-state holding accuracy');
    }
  }

  // 4. OPTIONAL: Derivative kD (only if tuneKD enabled and overshoot or oscillation needs damping)
  let nextKD = curKD;
  let useKD = false;
  if (tuneKD) {
    if (osPct > 4.0 || osDeg > 2.0 || oscDeg > 0.55) {
      const minD = nextKP * 0.045;
      const targetD = Math.max(curKD * 1.25, minD);
      nextKD = clamp(curKD + (targetD - curKD) * Math.min(1, blend + 0.2), 0, Math.min(0.02, nextKP * 0.35));
      useKD = true;
      notes.push('optional kD increased to damp overshoot/oscillation');
    } else if (riseMs !== null && riseMs > 650 && curKD > nextKP * 0.1) {
      nextKD = clamp(curKD * 0.82, 0, 0.02);
      useKD = true;
      notes.push('optional kD reduced for quicker settling');
    }
  }

  const gains = {
    kP: round10(nextKP),
    kI: round10(nextKI),
    kD: round10(nextKD),
    kF: round10(curKF),
    ccwF: round10(nextCcwF),
    cwF: round10(nextCwF)
  };

  return {
    needsAdjustment: true,
    converged: false,
    gains,
    requiredKeys: ['kP', 'ccwF', 'cwF'],
    optionalUsed: { kI: useKI, kD: useKD },
    diagnosis: notes.length
      ? notes.join(' · ')
      : `Fine-tuning kP & static FF (SSE ${metrics.steadyStateErrorDeg.toFixed(2)}°, osc ${oscDeg.toFixed(2)}°).`
  };
}

export function scoreTurretResponse(metrics) {
  if (!metrics || !metrics.valid) return Infinity;
  return (
    Math.abs(metrics.steadyStateErrorDeg) * 4.0 +
    metrics.meanAbsErrorDeg * 4.5 +
    metrics.oscillationRmsDeg * 6.0 +
    metrics.overshootDeg * 1.8 +
    (Number.isFinite(metrics.riseTimeMs) ? (metrics.riseTimeMs / 1000.0) * 0.8 : 0)
  );
}

/**
 * Fully autonomous closed-loop Turret Auto-Tuner.
 * Steps between a safe baseline and the user's Target Angle (respecting soft limits),
 * continuously observes actual turret angle response, applies gain updates immediately
 * with 10-decimal precision (no confirmation pauses), and stops when converged.
 */
export class AutonomousTurretTuner {
  constructor(callbacks = {}) {
    this.onCommandTarget = callbacks.onCommandTarget || (() => {});
    this.onApplyGains = callbacks.onApplyGains || (() => {});
    this.onIteration = callbacks.onIteration || (() => {});
    this.onComplete = callbacks.onComplete || (() => {});
    this.onAbort = callbacks.onAbort || (() => {});

    this.active = false;
    this.userTargetDeg = 0;
    this.stepTargetDeg = 0;
    this.baseDeg = 0;
    this.toleranceDeg = 1.5;
    this.tuneKI = true;
    this.tuneKD = true;
    this.softLimits = { minDeg: -170, maxDeg: 170 };
    this.currentGains = {};
    this.iteration = 0;
    this.maxIterations = 40;
    this.startMs = 0;
    this.maxDurationSec = 30;
    this.windowStartMs = 0;
    this.samples = [];
    this.consecutiveConverged = 0;
    this.bestScore = Infinity;
    this.bestGains = null;
    this.bestMetrics = null;
    this.lastMetrics = null;
    this.lastRec = null;
  }

  setOptionalGains({ tuneKI, tuneKD } = {}) {
    if (tuneKI !== undefined) this.tuneKI = Boolean(tuneKI);
    if (tuneKD !== undefined) this.tuneKD = Boolean(tuneKD);
  }

  start({
    targetDeg,
    currentAngleDeg = 0,
    initialGains,
    toleranceDeg = 1.5,
    softLimits = { minDeg: -170, maxDeg: 170 },
    nowMs = performance.now(),
    maxIterations = null,
    maxDurationSec = 30,
    tuneKI = true,
    tuneKD = true
  }) {
    if (!Number.isFinite(targetDeg)) return false;
    const minDeg = Number.isFinite(softLimits.minDeg) ? softLimits.minDeg : -170;
    const maxDeg = Number.isFinite(softLimits.maxDeg) ? softLimits.maxDeg : 170;
    const clampedTarget = clamp(targetDeg, minDeg, maxDeg);

    // Choose a safe alternating step partner at least 35° away within soft limits
    let base = Number.isFinite(currentAngleDeg) ? clamp(currentAngleDeg, minDeg, maxDeg) : 0;
    if (Math.abs(clampedTarget - base) < 25) {
      const candidateMinus = clampedTarget - 45;
      const candidatePlus = clampedTarget + 45;
      if (candidateMinus >= minDeg) base = candidateMinus;
      else if (candidatePlus <= maxDeg) base = candidatePlus;
      else base = clamp(0, minDeg, maxDeg);
    }

    this.active = true;
    this.userTargetDeg = clampedTarget;
    this.baseDeg = base;
    this.stepTargetDeg = clampedTarget;
    this.toleranceDeg = Math.max(0.2, Number(toleranceDeg) || 1.5);
    this.tuneKI = Boolean(tuneKI);
    this.tuneKD = Boolean(tuneKD);
    this.softLimits = { minDeg, maxDeg };
    this.currentGains = { ...initialGains };
    this.iteration = 1;
    this.startMs = nowMs;
    this.maxDurationSec = clampTurretAutoDurationSec(maxDurationSec);
    this.maxIterations = Number.isFinite(maxIterations)
      ? Math.max(2, Math.round(maxIterations))
      : Math.max(8, Math.ceil(this.maxDurationSec / 1.0));
    this.windowStartMs = nowMs;
    this.samples = [];
    this.consecutiveConverged = 0;
    this.bestScore = Infinity;
    this.bestGains = { ...initialGains };
    this.bestMetrics = null;
    this.lastMetrics = null;
    this.lastRec = null;

    this.onCommandTarget(this.stepTargetDeg, this.iteration);
    return true;
  }

  abort(reason = 'Stopped by user') {
    if (!this.active) return;
    this.active = false;
    this.onAbort(reason);
  }

  feed(frame) {
    if (!this.active || !frame || !Number.isFinite(frame.turretDeg)) return;
    const nowMs = Number.isFinite(frame.timestampMs) ? frame.timestampMs : performance.now();
    if (this.samples.length === 0) this.windowStartMs = nowMs;

    const totalElapsedSec = (nowMs - this.startMs) / 1000.0;
    const elapsedSec = (nowMs - this.windowStartMs) / 1000.0;
    this.samples.push({
      tSec: elapsedSec,
      angle: frame.turretDeg,
      targetDeg: this.stepTargetDeg,
      power: Number.isFinite(frame.turretPower) ? frame.turretPower : 0,
      battV: Number.isFinite(frame.battV) ? frame.battV : 12.0
    });

    // Enforce user-configured Auto Tune duration limit (5–60s)
    if (totalElapsedSec >= this.maxDurationSec) {
      if (this.samples.length >= 10) {
        const curMetrics = analyzeTurretResponse(this.samples, this.stepTargetDeg, this.toleranceDeg);
        if (curMetrics.valid) {
          this.lastMetrics = curMetrics;
          const sc = scoreTurretResponse(curMetrics);
          if (sc < this.bestScore) {
            this.bestScore = sc;
            this.bestGains = { ...this.currentGains };
            this.bestMetrics = curMetrics;
          }
        }
      }
      const finalGains = { ...this.bestGains };
      this.currentGains = finalGains;
      this.onApplyGains(finalGains, { iteration: this.iteration, finalBest: true });
      this.onCommandTarget(this.userTargetDeg, this.iteration);
      this.active = false;
      const bm = this.bestMetrics || this.lastMetrics || analyzeTurretResponse(this.samples, this.stepTargetDeg, this.toleranceDeg);
      const sseTxt = bm && Number.isFinite(bm.steadyStateErrorDeg) ? `${bm.steadyStateErrorDeg.toFixed(2)}°` : '—';
      this.onComplete({
        converged: !!bm?.converged,
        timedOut: true,
        elapsedSec: totalElapsedSec,
        iterations: this.iteration,
        gains: finalGains,
        metrics: bm,
        detail: `Time limit ${this.maxDurationSec}s reached · best gains applied · SSE ${sseTxt}`
      });
      return;
    }

    const requiredSec = 1.65;
    if (elapsedSec < requiredSec || this.samples.length < 15) return;

    const metrics = analyzeTurretResponse(this.samples, this.stepTargetDeg, this.toleranceDeg);
    this.lastMetrics = metrics;

    const score = scoreTurretResponse(metrics);
    if (score < this.bestScore) {
      this.bestScore = score;
      this.bestGains = { ...this.currentGains };
      this.bestMetrics = metrics;
    }

    if (metrics.converged) {
      this.consecutiveConverged++;
    } else {
      this.consecutiveConverged = 0;
    }

    const rec = recommendTurretGains({
      metrics,
      currentGains: this.currentGains,
      iteration: this.iteration,
      tuneKI: this.tuneKI,
      tuneKD: this.tuneKD
    });
    this.lastRec = rec;

    // Immediately and autonomously apply updated gains and continue refining for the full configured duration
    const nextGains = { ...this.currentGains, ...rec.gains };
    this.currentGains = nextGains;
    this.onApplyGains(nextGains, {
      iteration: this.iteration,
      metrics,
      recommendation: rec
    });
    this.onIteration({
      iteration: this.iteration,
      maxIterations: this.maxIterations,
      targetDeg: this.stepTargetDeg,
      metrics,
      recommendation: rec,
      applied: true,
      confirming: metrics.converged
    });

    this.iteration++;
    this.stepTargetDeg = (this.stepTargetDeg === this.userTargetDeg) ? this.baseDeg : this.userTargetDeg;
    this.onCommandTarget(this.stepTargetDeg, this.iteration);
    this.samples = [];
    this.windowStartMs = nowMs;
  }
}
