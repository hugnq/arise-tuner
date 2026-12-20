// ============================================================================
// js/shooter-tuner.js
// Shooter Velocity Response Analyzer, Manual Tune PIDF Recommender &
// Autonomous Closed-Loop Auto-Tune Engine (10-decimal-place precision)
// ============================================================================

export const GAIN_DECIMALS = 15;

export function round15(value) {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(GAIN_DECIMALS));
}

export function formatGain15(value) {
  return Number.isFinite(value) ? value.toFixed(GAIN_DECIMALS) : '—';
}

// Backward-compatible aliases now outputting full 15-decimal precision
export const round10 = round15;
export const formatGain10 = formatGain15;

export function clampBallCount(count) {
  const n = Math.round(Number(count));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(4, n));
}

export function clampAutoTuneDurationSec(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n)) return 30;
  return Math.max(5, Math.min(1000, Math.round(n)));
}

export function fireCommandForBallCount(count) {
  const n = clampBallCount(count);
  if (n === 0) return null;
  return ['FIRE_ONE', 'FIRE_TWO', 'FIRE_THREE', 'FIRE_FOUR'][n - 1];
}

/**
 * Format Shooter PIDF gains as ready-to-paste Java constants for Android Studio.
 */
export function formatShooterJavaPidf({ controlMode = 'CUSTOM_SOFTWARE_PIDF', gains = {}, voltageComp = true } = {}) {
  const f10 = (v) => formatGain10(Number.isFinite(v) ? v : 0);
  if (controlMode === 'CUSTOM_SOFTWARE_PIDF') {
    return [
      '// AriseShooterConfig (CUSTOM_SOFTWARE_PIDF)',
      `public static volatile double kS = ${f10(gains.kS)};`,
      `public static volatile double kV = ${f10(gains.kV ?? gains.kF)};`,
      `public static volatile double kA = ${f10(gains.kA)};`,
      `public static volatile double kP = ${f10(gains.kP)};`,
      `public static volatile double kI = ${f10(gains.kI)};`,
      `public static volatile double kD = ${f10(gains.kD)};`,
      `public static volatile boolean voltageCompensation = ${Boolean(voltageComp)};`
    ].join('\n');
  }
  return [
    `// SFShooterConfig (${controlMode})`,
    `public static volatile PIDFCoefficients shooterPIDFCoefficients = new PIDFCoefficients(`,
    `    ${f10(gains.kP)},`,
    `    ${f10(gains.kI)},`,
    `    ${f10(gains.kD)},`,
    `    ${f10(gains.kF)}`,
    `);`
  ].join('\n');
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Analyze a recorded velocity response window against a target velocity (ticks/s).
 * @param {Array<{tSec:number, vel:number, targetVel?:number, power?:number, battV?:number}>} samples
 * @param {number} targetVel
 */
export function analyzeVelocityResponse(samples, targetVel) {
  if (!Array.isArray(samples) || samples.length < 10 || !Number.isFinite(targetVel) || targetVel <= 50) {
    return {
      valid: false,
      sampleCount: Array.isArray(samples) ? samples.length : 0,
      targetVel: Number.isFinite(targetVel) ? targetVel : 0,
      durationSec: 0,
      initialVel: 0,
      peakVel: 0,
      finalVel: 0,
      riseTimeMs: null,
      overshootPct: 0,
      settlingTimeMs: null,
      steadyStateError: NaN,
      steadyStateErrorPct: NaN,
      meanAbsError: NaN,
      meanAbsErrorPct: NaN,
      oscillationRms: NaN,
      oscillationPct: NaN,
      meanPower: 0,
      meanBattV: 12.0,
      converged: false
    };
  }

  const t0 = samples[0].tSec;
  const tEnd = samples[samples.length - 1].tSec;
  const durationSec = Math.max(0.001, tEnd - t0);

  const headCount = Math.min(3, samples.length);
  let initSum = 0;
  for (let i = 0; i < headCount; i++) initSum += samples[i].vel;
  const initialVel = initSum / headCount;

  let peakVel = -Infinity;
  const stepDelta = targetVel - initialVel;
  const isStepUp = stepDelta > Math.max(80, targetVel * 0.08);
  let t10 = null;
  let t90 = null;

  const band = Math.max(12, targetVel * 0.02);
  let lastOutsideSec = t0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.vel > peakVel) peakVel = s.vel;
    if (isStepUp) {
      const prog = (s.vel - initialVel) / stepDelta;
      if (t10 === null && prog >= 0.1) t10 = s.tSec;
      if (t90 === null && prog >= 0.9) t90 = s.tSec;
    }
    if (Math.abs(s.vel - targetVel) > band) {
      lastOutsideSec = s.tSec;
    }
  }

  const riseTimeMs = (t10 !== null && t90 !== null && t90 >= t10)
    ? Math.max(1, (t90 - t10) * 1000.0)
    : null;

  const overshootDenom = isStepUp ? Math.max(50, stepDelta) : Math.max(50, targetVel);
  const overshootPct = Math.max(0, ((peakVel - targetVel) / overshootDenom) * 100.0);

  // Tail window: last 40% of samples (at least 8 samples) for steady-state analysis
  const tailStart = Math.max(0, Math.min(samples.length - 8, Math.floor(samples.length * 0.60)));
  const tail = samples.slice(tailStart);
  const nTail = tail.length;

  let sumVel = 0;
  let sumErr = 0;
  let sumAbsErr = 0;
  let sumPower = 0;
  let sumBatt = 0;
  let battCount = 0;

  for (let i = 0; i < nTail; i++) {
    const s = tail[i];
    const err = targetVel - s.vel;
    sumVel += s.vel;
    sumErr += err;
    sumAbsErr += Math.abs(err);
    sumPower += Number.isFinite(s.power) ? s.power : 0;
    if (Number.isFinite(s.battV) && s.battV > 5) {
      sumBatt += s.battV;
      battCount++;
    }
  }

  const finalVel = sumVel / nTail;
  const steadyStateError = sumErr / nTail; // positive = below target, negative = above target
  const steadyStateErrorPct = (steadyStateError / targetVel) * 100.0;
  const meanAbsError = sumAbsErr / nTail;
  const meanAbsErrorPct = (meanAbsError / targetVel) * 100.0;
  const meanPower = sumPower / nTail;
  const meanBattV = battCount > 0 ? sumBatt / battCount : 12.0;

  let sumSqDev = 0;
  for (let i = 0; i < nTail; i++) {
    const err = targetVel - tail[i].vel;
    const dev = err - steadyStateError;
    sumSqDev += dev * dev;
  }
  const oscillationRms = Math.sqrt(sumSqDev / Math.max(1, nTail));
  const oscillationPct = (oscillationRms / targetVel) * 100.0;

  const settledAtEnd = Math.abs(finalVel - targetVel) <= band && oscillationRms <= band;
  const settlingTimeMs = settledAtEnd ? Math.max(0, (lastOutsideSec - t0) * 1000.0) : null;

  // Tight convergence criteria: negligible error & stable tracking
  const sseTol = Math.max(6.0, targetVel * 0.0035);
  const maeTol = Math.max(10.0, targetVel * 0.005);
  const oscTol = Math.max(10.0, targetVel * 0.005);
  const converged =
    Math.abs(steadyStateError) <= sseTol &&
    meanAbsError <= maeTol &&
    oscillationRms <= oscTol &&
    overshootPct <= 3.0;

  return {
    valid: true,
    sampleCount: samples.length,
    targetVel,
    durationSec,
    initialVel,
    peakVel,
    finalVel,
    riseTimeMs,
    overshootPct,
    settlingTimeMs,
    steadyStateError,
    steadyStateErrorPct,
    meanAbsError,
    meanAbsErrorPct,
    oscillationRms,
    oscillationPct,
    meanPower,
    meanBattV,
    converged
  };
}

function gainLimitsForMode(controlMode) {
  if (controlMode === 'SDK_HARDWARE_PIDF') {
    return {
      kP: [0.01, 30.0],
      kI: [0.0, 5.0],
      kD: [0.0, 10.0],
      kF: [0.5, 32.0],
      defaultKP: 1.5,
      defaultKF: 11.8
    };
  }
  if (controlMode === 'BANGBANG_PIDF') {
    return {
      kP: [0.00001, 0.02],
      kI: [0.0, 0.005],
      kD: [0.0, 0.005],
      kF: [0.00005, 0.005],
      defaultKP: 0.0008,
      defaultKF: 0.0003
    };
  }
  // CUSTOM_SOFTWARE_PIDF (volts / (ticks/s))
  return {
    kP: [0.00005, 0.02],
    kI: [0.0, 0.005],
    kD: [0.0, 0.003],
    kF: [0.0002, 0.01],
    defaultKP: 0.0024,
    defaultKF: 0.00215
  };
}

/**
 * Compute recommended PIDF gains (kP, kF required when any adjustment is needed;
 * kI and kD optional) with 10-decimal-place precision.
 */
export function recommendPidfGains({
  metrics,
  currentGains,
  controlMode = 'CUSTOM_SOFTWARE_PIDF',
  iteration = 1,
  tuneKI = true,
  tuneKD = true
}) {
  const limits = gainLimitsForMode(controlMode);
  const g = currentGains || {};
  const isCustom = controlMode === 'CUSTOM_SOFTWARE_PIDF';

  const curKP = Number.isFinite(g.kP) && g.kP > 0 ? g.kP : limits.defaultKP;
  const curKI = Number.isFinite(g.kI) && g.kI >= 0 ? g.kI : 0;
  const curKD = Number.isFinite(g.kD) && g.kD >= 0 ? g.kD : 0;
  const curKF = isCustom
    ? (Number.isFinite(g.kV) && g.kV > 0 ? g.kV : (Number.isFinite(g.kF) && g.kF > 0 ? g.kF : limits.defaultKF))
    : (Number.isFinite(g.kF) && g.kF > 0 ? g.kF : limits.defaultKF);
  const curKS = Number.isFinite(g.kS) && g.kS >= 0 ? g.kS : 0.32;
  const curKA = Number.isFinite(g.kA) && g.kA >= 0 ? g.kA : 0.00038;

  if (!metrics || !metrics.valid) {
    return {
      needsAdjustment: false,
      converged: false,
      gains: {
        kP: round10(curKP),
        kI: round10(curKI),
        kD: round10(curKD),
        kF: round10(curKF),
        ...(isCustom ? { kS: round10(curKS), kV: round10(curKF), kA: round10(curKA) } : {})
      },
      requiredKeys: ['kP', 'kF'],
      optionalUsed: { kI: false, kD: false },
      diagnosis: 'Waiting for sufficient velocity telemetry to analyze.'
    };
  }

  if (metrics.converged) {
    // Still compute a gentle micro-polish suggestion when Auto Tune continues refining during remaining time
    const microKF = isCustom && metrics.finalVel > 100 && metrics.meanPower > 0.04 && metrics.meanBattV > 7.5
      ? clamp(curKF + (((metrics.meanPower * metrics.meanBattV - curKS) / metrics.finalVel) - curKF) * 0.18, limits.kF[0], limits.kF[1])
      : clamp(curKF * (1.0 + clamp((metrics.steadyStateError / Math.max(50, metrics.targetVel)) * 0.18, -0.004, 0.004)), limits.kF[0], limits.kF[1]);
    return {
      needsAdjustment: false,
      converged: true,
      gains: {
        kP: round15(curKP),
        kI: round15(curKI),
        kD: round15(curKD),
        kF: round15(microKF),
        ...(isCustom ? { kS: round15(curKS), kV: round15(microKF), kA: round15(curKA) } : {})
      },
      requiredKeys: ['kP', 'kF'],
      optionalUsed: { kI: false, kD: false },
      diagnosis: `Converged (micro-polishing): SSE ${metrics.steadyStateError.toFixed(2)} tps (${metrics.steadyStateErrorPct.toFixed(3)}%), oscillation ${metrics.oscillationPct.toFixed(3)}%.`
    };
  }

  // Adaptive damping across iterations so Auto Tune converges smoothly without hunting
  const blend = iteration <= 2 ? 0.72 : iteration <= 6 ? 0.50 : 0.32;
  const errFrac = metrics.steadyStateError / Math.max(50, metrics.targetVel); // + means too slow
  const absErrFrac = Math.abs(errFrac);
  const osPct = metrics.overshootPct;
  const oscPct = metrics.oscillationPct;
  const riseMs = metrics.riseTimeMs;

  const notes = [];

  // 1. REQUIRED: Feedforward kF (and kV = kF in Custom Software PIDF)
  let nextKF = curKF;
  if (isCustom && metrics.finalVel > 100 && metrics.meanPower > 0.04 && metrics.meanBattV > 7.5) {
    // Direct physics-based steady-state identification: V_applied = kS + kV * vel
    const vApplied = metrics.meanPower * metrics.meanBattV;
    const measuredKF = clamp((vApplied - curKS) / metrics.finalVel, limits.kF[0], limits.kF[1]);
    // Combine measured feedforward with proportional error trim
    const targetKF = measuredKF * (1.0 + clamp(errFrac * 0.25, -0.08, 0.08));
    nextKF = curKF + (targetKF - curKF) * blend;
  } else if (metrics.finalVel > 80) {
    const ratio = clamp(metrics.targetVel / metrics.finalVel, 0.75, 1.35);
    const targetKF = curKF * ratio;
    nextKF = curKF + (targetKF - curKF) * blend;
  } else {
    nextKF = curKF * (1.0 + clamp(errFrac * blend, -0.18, 0.25));
  }
  nextKF = clamp(nextKF, limits.kF[0], limits.kF[1]);

  if (absErrFrac > 0.004) {
    notes.push(errFrac > 0 ? `undershoot (${metrics.steadyStateErrorPct.toFixed(2)}%) → raising kF` : `overspeed (${metrics.steadyStateErrorPct.toFixed(2)}%) → lowering kF`);
  }

  // 2. REQUIRED: Proportional kP
  let nextKP = curKP;
  if (osPct > 4.5 || oscPct > 1.2) {
    const cut = osPct > 10 || oscPct > 2.5 ? 0.75 : 0.86;
    nextKP = curKP * (1.0 - (1.0 - cut) * Math.min(1, blend + 0.25));
    notes.push(`overshoot/oscillation (${osPct.toFixed(1)}% / ${oscPct.toFixed(2)}%) → reducing kP`);
  } else if (riseMs !== null && riseMs > 320 && osPct < 2.0) {
    const boost = riseMs > 550 ? 1.25 : 1.12;
    nextKP = curKP * (1.0 + (boost - 1.0) * Math.min(1, blend + 0.15));
    notes.push(`slow rise (${Math.round(riseMs)} ms) → increasing kP`);
  } else if (absErrFrac > 0.015 && osPct < 2.5 && oscPct < 0.8) {
    nextKP = curKP * (1.0 + clamp(absErrFrac * 1.4, 0.04, 0.16) * blend);
    notes.push(`tracking lag → nudging kP up`);
  } else if (osPct > 2.8) {
    nextKP = curKP * (1.0 - 0.08 * blend);
    notes.push(`mild overshoot (${osPct.toFixed(1)}%) → trimming kP`);
  } else {
    // Small stabilizing nudge so kP is always actively refined when not yet converged
    nextKP = curKP * (oscPct > 0.55 ? 0.97 : 1.02);
  }
  nextKP = clamp(nextKP, limits.kP[0], limits.kP[1]);

  // 3. OPTIONAL: Integral kI (only if tuneKI enabled and persistent steady-state offset exists or needs damping)
  let nextKI = curKI;
  let useKI = false;
  if (tuneKI) {
    if (osPct > 5.0 || oscPct > 1.2) {
      if (curKI > 0) {
        nextKI = curKI * 0.65;
        useKI = true;
        notes.push('damping optional kI');
      }
    } else if (absErrFrac > 0.005 && osPct <= 3.5 && oscPct <= 0.9) {
      const deltaKI = Math.min(nextKP * 0.08, limits.kI[1] * 0.12) * clamp(absErrFrac * 12, 0.2, 1.0) * blend;
      nextKI = clamp(curKI + deltaKI, limits.kI[0], Math.min(limits.kI[1], nextKP * 0.45));
      useKI = true;
      notes.push('optional kI added to eliminate steady-state offset');
    }
  }

  // 4. OPTIONAL: Derivative kD (only if tuneKD enabled and overshoot or oscillation warrants damping)
  let nextKD = curKD;
  let useKD = false;
  if (tuneKD) {
    if (osPct > 3.2 || oscPct > 0.85) {
      const minDamp = nextKP * 0.04;
      const stepD = Math.max(curKD * 1.2, minDamp);
      nextKD = clamp(curKD + (stepD - curKD) * Math.min(1, blend + 0.2), limits.kD[0], Math.min(limits.kD[1], nextKP * 0.35));
      useKD = true;
      notes.push('optional kD increased to damp overshoot/ripple');
    } else if (riseMs !== null && riseMs > 400 && curKD > nextKP * 0.08) {
      nextKD = clamp(curKD * 0.85, limits.kD[0], limits.kD[1]);
      useKD = true;
      notes.push('optional kD trimmed for faster rise');
    }
  }

  // Ensure kP and kF are rounded to 10 decimal places
  const rec = {
    kP: round10(nextKP),
    kI: round10(nextKI),
    kD: round10(nextKD),
    kF: round10(nextKF)
  };
  if (isCustom) {
    rec.kS = round10(curKS);
    rec.kV = rec.kF;
    rec.kA = round10(osPct > 5.0 ? curKA * 0.8 : curKA);
  }

  const diagnosis = notes.length
    ? notes.join(' · ')
    : `Fine-tuning kF & kP (SSE ${metrics.steadyStateError.toFixed(1)} tps, MAE ${metrics.meanAbsErrorPct.toFixed(2)}%).`;

  return {
    needsAdjustment: true,
    converged: false,
    gains: rec,
    requiredKeys: ['kP', 'kF'],
    optionalUsed: { kI: useKI, kD: useKD },
    diagnosis
  };
}

/**
 * Score a velocity response (lower is better).
 */
export function scoreVelocityResponse(metrics) {
  if (!metrics || !metrics.valid) return Infinity;
  return (
    Math.abs(metrics.steadyStateErrorPct) * 10.0 +
    metrics.meanAbsErrorPct * 12.0 +
    metrics.oscillationPct * 8.0 +
    metrics.overshootPct * 0.45 +
    (Number.isFinite(metrics.riseTimeMs) ? (metrics.riseTimeMs / 1000.0) * 0.5 : 0)
  );
}

/**
 * Fully autonomous closed-loop shooter auto-tuner.
 * Continuously observes velocity telemetry, computes PIDF updates (10-decimal precision),
 * applies them immediately without confirmation, and iterates until error is negligible
 * and tracking is stable.
 */
export class AutonomousShooterTuner {
  constructor(callbacks = {}) {
    this.onApplyGains = callbacks.onApplyGains || (() => {});
    this.onIteration = callbacks.onIteration || (() => {});
    this.onComplete = callbacks.onComplete || (() => {});
    this.onAbort = callbacks.onAbort || (() => {});
    this.onFireBurst = typeof callbacks.onFireBurst === 'function' ? callbacks.onFireBurst : null;

    this.active = false;
    this.targetVel = 0;
    this.ballCount = 1;
    this.tuneKI = true;
    this.tuneKD = true;
    this.controlMode = 'CUSTOM_SOFTWARE_PIDF';
    this.currentGains = {};
    this.iteration = 0;
    this.maxIterations = 40;
    this.startMs = 0;
    this.maxDurationSec = 30;
    this.windowStartMs = 0;
    this.burstFiredThisIter = false;
    this.burstFiredAtMs = 0;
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

  start({ targetVel, controlMode, initialGains, nowMs = performance.now(), maxIterations = null, maxDurationSec = 30, ballCount = 1, tuneKI = true, tuneKD = true }) {
    if (!Number.isFinite(targetVel) || targetVel <= 100) return false;
    this.active = true;
    this.targetVel = targetVel;
    this.ballCount = clampBallCount(ballCount);
    this.tuneKI = Boolean(tuneKI);
    this.tuneKD = Boolean(tuneKD);
    this.controlMode = controlMode || 'CUSTOM_SOFTWARE_PIDF';
    this.currentGains = { ...initialGains };
    this.iteration = 1;
    this.startMs = nowMs;
    this.maxDurationSec = clampAutoTuneDurationSec(maxDurationSec);
    this.maxIterations = Number.isFinite(maxIterations)
      ? Math.max(2, Math.round(maxIterations))
      : Math.max(8, Math.ceil(this.maxDurationSec / 0.8));
    this.windowStartMs = nowMs;
    this.burstFiredThisIter = false;
    this.burstFiredAtMs = 0;
    this.samples = [];
    this.consecutiveConverged = 0;
    this.bestScore = Infinity;
    this.bestGains = { ...initialGains };
    this.bestMetrics = null;
    this.lastMetrics = null;
    this.lastRec = null;
    return true;
  }

  abort(reason = 'Stopped by user') {
    if (!this.active) return;
    this.active = false;
    this.onAbort(reason);
  }

  /**
   * Feed a telemetry sample. Call continuously at the telemetry frame rate.
   * @param {{timestampMs:number, velAvg:number, targetVel?:number, motorPower?:number, battV?:number}} frame
   */
  feed(frame) {
    if (!this.active || !frame || !Number.isFinite(frame.velAvg)) return;
    const nowMs = Number.isFinite(frame.timestampMs) ? frame.timestampMs : performance.now();
    if (this.samples.length === 0) this.windowStartMs = nowMs;

    const totalElapsedSec = (nowMs - this.startMs) / 1000.0;
    const elapsedSec = (nowMs - this.windowStartMs) / 1000.0;
    this.samples.push({
      tSec: elapsedSec,
      vel: frame.velAvg,
      targetVel: this.targetVel,
      power: Number.isFinite(frame.motorPower) ? frame.motorPower : 0,
      battV: Number.isFinite(frame.battV) ? frame.battV : 12.0
    });

    // Enforce user-configured Auto Tune duration limit (5–60s)
    if (totalElapsedSec >= this.maxDurationSec) {
      if (this.samples.length >= 10) {
        const curMetrics = analyzeVelocityResponse(this.samples, this.targetVel);
        if (curMetrics.valid) {
          this.lastMetrics = curMetrics;
          const sc = scoreVelocityResponse(curMetrics);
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
      this.active = false;
      const bm = this.bestMetrics || this.lastMetrics || analyzeVelocityResponse(this.samples, this.targetVel);
      const burstLabel = this.ballCount === 0 ? 'dry spin · 0 balls' : `${this.ballCount}-ball burst`;
      const sseTxt = bm && Number.isFinite(bm.steadyStateError) ? `${bm.steadyStateError.toFixed(1)} tps (${bm.steadyStateErrorPct.toFixed(2)}%)` : '—';
      this.onComplete({
        converged: !!bm?.converged,
        timedOut: true,
        elapsedSec: totalElapsedSec,
        iterations: this.iteration,
        ballCount: this.ballCount,
        gains: finalGains,
        metrics: bm,
        detail: `Time limit ${this.maxDurationSec}s reached (${burstLabel}) · best gains applied · SSE ${sseTxt}`
      });
      return;
    }

    // If burst firing is wired AND ballCount >= 1, trigger the selected consecutive balls (1–4) once spun up.
    // When ballCount === 0 (No ball / dry spin), skip feeding/firing completely for pure velocity tuning.
    const wantsBurst = Boolean(this.onFireBurst) && this.ballCount > 0;
    if (wantsBurst && !this.burstFiredThisIter) {
      const readyToFire =
        (elapsedSec >= 0.65 && frame.velAvg >= this.targetVel * 0.85) ||
        elapsedSec >= 1.25;
      if (readyToFire) {
        this.burstFiredThisIter = true;
        this.burstFiredAtMs = nowMs;
        this.onFireBurst(this.ballCount, nowMs, this.iteration);
      }
      return;
    }

    // Wait for either burst completion + post-shot recovery or standard dry-spin settling window
    if (wantsBurst && this.burstFiredThisIter) {
      const sinceBurstSec = (nowMs - this.burstFiredAtMs) / 1000.0;
      const requiredPostBurstSec = this.ballCount * 0.28 + 1.25;
      if (sinceBurstSec < requiredPostBurstSec || this.samples.length < 15) return;
    } else {
      const requiredSec = this.iteration === 1 ? 1.85 : 1.35;
      if (elapsedSec < requiredSec || this.samples.length < 15) return;
    }

    const metrics = analyzeVelocityResponse(this.samples, this.targetVel);
    this.lastMetrics = metrics;

    const score = scoreVelocityResponse(metrics);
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

    const rec = recommendPidfGains({
      metrics,
      currentGains: this.currentGains,
      controlMode: this.controlMode,
      iteration: this.iteration,
      tuneKI: this.tuneKI,
      tuneKD: this.tuneKD
    });
    this.lastRec = rec;

    // Immediately and autonomously apply updated/micro-polished gains and keep refining for the full configured duration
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
      ballCount: this.ballCount,
      metrics,
      recommendation: rec,
      applied: true,
      confirming: metrics.converged
    });

    this.iteration++;
    this.samples = [];
    this.windowStartMs = nowMs;
    this.burstFiredThisIter = false;
    this.burstFiredAtMs = 0;
  }
}
