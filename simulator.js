// ============================================================================
// js/simulator.js
// High-Fidelity Dual-Flywheel Physics Simulator • Battery Sag • Burst Impulse
// HIVE Tip & G407/G408 Sensor Sim • Real OLS SysId (kS, kV, kA, R²) & Safe Step
// ============================================================================

/** Solve 3x3 linear system A * x = b using Gaussian elimination with partial pivoting */
export function solve3x3(A, b) {
  const M = [
    [A[0][0], A[0][1], A[0][2], b[0]],
    [A[1][0], A[1][1], A[1][2], b[1]],
    [A[2][0], A[2][1], A[2][2], b[2]]
  ];
  for (let col = 0; col < 3; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(M[r][col]) > maxVal) {
        maxVal = Math.abs(M[r][col]);
        pivotRow = r;
      }
    }
    if (maxVal < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const piv = M[col][col];
    for (let j = col; j < 4; j++) M[col][j] /= piv;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j < 4; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return [M[0][3], M[1][3], M[2][3]];
}

/**
 * Ordinary Least Squares regression for flywheel model:
 *   V = kS * sgn(w) + kV * w + kA * alpha
 * Input samples: [{ tSec, volts, vel }]
 * Returns { kS, kV, kA, r2, sampleCount }
 */
export function fitSysIdOLS(samples) {
  if (!samples || samples.length < 15) return null;

  // Build smoothed central-difference acceleration samples above deadband
  const rows = [];
  for (let i = 2; i < samples.length - 2; i++) {
    const sPrev2 = samples[i - 2];
    const sPrev1 = samples[i - 1];
    const sCurr = samples[i];
    const sNext1 = samples[i + 1];
    const sNext2 = samples[i + 2];

    if (sCurr.vel < 90) continue; // ignore static stiction deadzone
    const dt = sNext2.tSec - sPrev2.tSec;
    if (dt <= 0.004 || dt > 0.25) continue;

    // 5-point low-noise derivative stencil: (-v2 + 8v1 - 8v-1 + v-2) / (12 * h)
    const h = dt / 4.0;
    const accel = (-sNext2.vel + 8 * sNext1.vel - 8 * sPrev1.vel + sPrev2.vel) / (12 * h);
    rows.push({
      x0: 1.0,
      x1: sCurr.vel,
      x2: accel,
      y: sCurr.volts
    });
  }

  if (rows.length < 12) return null;

  // Normal equations: (X^T X) beta = X^T y
  const XtX = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const Xty = [0, 0, 0];
  let ySum = 0;

  for (const r of rows) {
    const x = [r.x0, r.x1, r.x2];
    ySum += r.y;
    for (let i = 0; i < 3; i++) {
      Xty[i] += x[i] * r.y;
      for (let j = 0; j < 3; j++) {
        XtX[i][j] += x[i] * x[j];
      }
    }
  }

  const beta = solve3x3(XtX, Xty);
  if (!beta) return null;

  const [kS, kV, kA] = beta;
  const yMean = ySum / rows.length;
  let ssTot = 0;
  let ssRes = 0;
  for (const r of rows) {
    const yHat = kS * r.x0 + kV * r.x1 + kA * r.x2;
    const res = r.y - yHat;
    ssRes += res * res;
    const dy = r.y - yMean;
    ssTot += dy * dy;
  }
  const r2 = ssTot > 1e-9 ? Math.max(0, Math.min(1, 1.0 - ssRes / ssTot)) : 0;

  return {
    kS: Math.max(0, kS),
    kV: Math.max(0.0001, kV),
    kA: Math.max(0.00001, kA),
    r2,
    sampleCount: rows.length
  };
}

export class DualFlywheelSimulator {
  constructor(callbacks = {}) {
    this.onLog = callbacks.onLog || (() => {});
    this.onAutoTuneStatus = callbacks.onAutoTuneStatus || (() => {});
    this.onAutoTuneComplete = callbacks.onAutoTuneComplete || (() => {});

    // Physical plant constants (dual flywheel, ticks/s domain for 28 TPR motor)
    this.trueKS = 0.34;          // Static friction (V)
    this.trueKV = 0.00212;       // Back-EMF + viscous slope (V / (ticks/s))
    this.trueKA = 0.00042;       // Inertial acceleration constant (V / (ticks/s²))
    this.armatureR = 0.68;       // Motor winding resistance (ohm)
    this.battVoc = 12.68;        // Battery resting open-circuit voltage (V)
    this.battRint = 0.044;       // Battery + wiring internal resistance (ohm)

    // Left / Right wheel realistic mismatch
    this.velL = 0;
    this.velR = 0;
    this.currL = 0;
    this.currR = 0;
    this.battV = this.battVoc;
    this.motorPower = 0;
    this.lastAppliedVolts = 0;

    // Control state
    this.enabled = false;
    this.controlMode = 'CUSTOM_SOFTWARE_PIDF'; // 'SDK_HARDWARE_PIDF' | 'CUSTOM_SOFTWARE_PIDF'
    this.voltageComp = true;
    this.nominalV = 12.0;
    this.gains = {
      kS: 0.32, kV: 0.00215, kA: 0.00038,
      kP: 0.0024, kI: 0.0001, kD: 0.00012,
      kF: 11.8, iZone: 250, dAlpha: 0.25
    };

    // Setpoints
    this.targetVel = 0;
    this.prevTargetVel = 0;
    this.hoodDeg = 42.5;
    this.turretDeg = 0.0;
    this.intakePower = 0.0;
    this.transferPower = 0.0;

    // CRServo Turret Physics Model (mirrors BaseCRTurret.java)
    this.turretEnabled = false;
    this.turretActualDeg = 0.0;
    this.turretVelDegPerSec = 0.0;
    this.turretPower = 0.0;
    this.turretIntegral = 0.0;
    this.turretPrevErr = 0.0;
    this.turretGains = {
      kP: 0.002, kI: 0.0, kD: 0.0, kF: 0.0,
      ccwF: 0.175, cwF: 0.23, tolerance: 1.5
    };
    this.turretLimits = { minDeg: -170, maxDeg: 170 };
    // True simulated turret plant constants (asymmetric CW/CCW stiction + inertia)
    this.trueTurretCcwF = 0.185;
    this.trueTurretCwF = 0.225;
    this.trueTurretMaxRate = 240.0; // deg/s at full net power
    this.trueTurretTau = 0.085;     // mechanical time constant (s)

    // Internal PID state
    this.integral = 0;
    this.prevErr = 0;
    this.filtDeriv = 0;

    // Magazine, Burst & BIOBUZZ Field Sensors
    this.pollenCount = 4;
    this.opponentNectarDetected = false;
    this.ejectTimerSec = 0;
    this.burstQueueMs = [];

    // Limelight 3A HIVE AprilTag Cluster Sim
    this.tagId = 12;
    this.distM = 2.40;
    this.txDeg = 0.4;
    this.rollDeg = 0.0;
    this.hiveTipped = false;
    this.hiveTipTargetRoll = 0.0;
    this.chassisVx = 0;
    this.chassisVy = 0;
    this.chassisOmega = 0;

    // Auto-characterization state ('IDLE' | 'SYSID' | 'SAFE_STEP')
    this.routine = {
      type: 'IDLE',
      phase: 'IDLE',
      startMs: 0,
      phaseStartMs: 0,
      samples: [],
      baseTarget: 2800,
      highTarget: 3300,
      stepStartVal: 0,
      stepPeakVal: 0,
      t10: null,
      t90: null,
      sseList: []
    };

    this.lastStepMs = performance.now();
    this.autoTune = null;
  }

  setControlConfig(mode, voltageComp, gains) {
    this.controlMode = mode;
    this.voltageComp = Boolean(voltageComp);
    this.gains = { ...this.gains, ...gains };
  }

  setTurretConfig(gains, limits) {
    if (gains) this.turretGains = { ...this.turretGains, ...gains };
    if (limits) this.turretLimits = { ...this.turretLimits, ...limits };
  }

  setTurretCommand({ targetDeg, enabled }) {
    if (targetDeg !== undefined && Number.isFinite(Number(targetDeg))) {
      const clamped = Math.max(this.turretLimits.minDeg, Math.min(this.turretLimits.maxDeg, Number(targetDeg)));
      this.turretDeg = clamped;
    }
    if (enabled !== undefined) {
      this.turretEnabled = Boolean(enabled);
      if (!this.turretEnabled) {
        this.turretPower = 0;
        this.turretIntegral = 0;
        this.turretPrevErr = 0;
      }
    }
  }

  setSetpoints({ targetVel, hoodDeg, turretDeg, intakePower, transferPower, enabled }) {
    if (this.autoTune) return;
    if (targetVel !== undefined) this.targetVel = Number(targetVel) || 0;
    if (hoodDeg !== undefined) this.hoodDeg = Number(hoodDeg) || 42.5;
    if (turretDeg !== undefined) this.turretDeg = Number(turretDeg) || 0;
    if (intakePower !== undefined) this.intakePower = Number(intakePower) || 0;
    if (transferPower !== undefined) this.transferPower = Number(transferPower) || 0;
    if (enabled !== undefined) this.enabled = Boolean(enabled);
  }

  setPollenCount(count) {
    this.pollenCount = Math.max(0, Math.min(5, Math.round(count)));
  }

  setSimulatedDistance(distM) {
    this.distM = Math.max(0.8, Math.min(5.5, Number(distM) || 2.4));
  }

  toggleHiveTip() {
    this.hiveTipped = !this.hiveTipped;
    this.hiveTipTargetRoll = this.hiveTipped ? 148.0 : 0.0;
    this.onLog(this.hiveTipped
      ? '[SIM] HIVE Cell tipping past 90° — Shoot Interlock will LOCK!'
      : '[SIM] HIVE Cell returning upright (0°).');
    return this.hiveTipped;
  }

  injectOpponentNectar(active = true) {
    this.opponentNectarDetected = Boolean(active);
    if (active) this.onLog('[SIM] G408 Color/Prox Sensor: Opponent NECTAR detected in intake!');
  }

  triggerEjectIntake() {
    if (this.autoTune) return;
    this.ejectTimerSec = 0.75;
    this.intakePower = -0.9;
    this.transferPower = -0.5;
    this.opponentNectarDetected = false;
    this.onLog('[SIM] EJECT_INTAKE running — purging opponent NECTAR (G408).');
  }

  fireBurst(count, nowMs = performance.now()) {
    if (this.autoTune) return;
    const n = Math.max(1, Math.min(4, Math.round(count)));
    this.burstQueueMs = [];
    for (let i = 0; i < n; i++) {
      this.burstQueueMs.push(nowMs + 80 + i * 260);
    }
    this.onLog(`[SIM] Firing ${n} POLLEN burst (260ms cadence).`);
  }

  estop() {
    this.enabled = false;
    this.turretEnabled = false;
    this.turretPower = 0;
    this.turretIntegral = 0;
    this.targetVel = 0;
    this.intakePower = 0;
    this.transferPower = 0;
    this.motorPower = 0;
    this.integral = 0;
    this.burstQueueMs = [];
    if (this.routine.type !== 'IDLE') {
      this.abortRoutine(true);
    }
  }

  // --- Flywheel-Safe SysId Characterization (0->10V Ramp + Dynamic Step) ---
  startAutoTune(targetVel, nowMs = performance.now()) {
    if (this.routine.type !== 'IDLE' || !Number.isFinite(targetVel) || targetVel <= 100) return false;
    this.autoTune = { targetVel, mode: this.controlMode, gains: { ...this.gains }, trial: 0, model: null };
    this.intakePower = this.transferPower = 0;
    this.startSysId(nowMs);
    return true;
  }

  startSysId(nowMs = performance.now()) {
    this.enabled = true;
    this.burstQueueMs = [];
    this.integral = 0;
    this.routine = {
      type: 'SYSID',
      phase: 'QUASISTATIC',
      startMs: nowMs,
      phaseStartMs: nowMs,
      samples: [],
      baseTarget: 0,
      highTarget: 0,
      stepStartVal: 0,
      stepPeakVal: 0,
      t10: null,
      t90: null,
      sseList: []
    };
    this.onAutoTuneStatus('SysId: Quasistatic 0→10V', 'warn');
    this.onLog('[SIM] SysId started: Phase 1 Quasistatic Ramp (0V → 10V, 4.0s).');
  }

  // --- Flywheel-Safe ±15% Closed-Loop Refinement ---
  startSafeStepTune(operatingTargetVel, nowMs = performance.now()) {
    const highT = this.autoTune ? operatingTargetVel : Math.max(1200, Number(operatingTargetVel) || 3300);
    const baseT = highT * 0.85;
    this.enabled = true;
    this.burstQueueMs = [];
    this.integral = 0;
    this.targetVel = baseT;
    this.routine = {
      type: 'SAFE_STEP',
      phase: 'SPINUP_BASE',
      startMs: nowMs,
      phaseStartMs: nowMs,
      samples: [],
      baseTarget: baseT,
      highTarget: highT,
      stepStartVal: 0,
      stepPeakVal: 0,
      t10: null,
      t90: null,
      sseList: []
    };
    this.onAutoTuneStatus(`Safe Step: Settling @ ${baseT}`, 'warn');
    this.onLog(`[SIM] Safe Step Refinement started: ${baseT} → ${highT} ticks/s (+15% step).`);
  }

  abortRoutine(silent = false) {
    if (this.autoTune) this.setControlConfig(this.autoTune.mode, this.voltageComp, this.autoTune.gains);
    this.autoTune = null;
    this.routine.type = 'IDLE';
    this.routine.phase = 'IDLE';
    this.enabled = false;
    this.targetVel = this.motorPower = 0;
    this.onAutoTuneStatus('Aborted', 'danger');
    if (!silent) this.onLog('[SIM] Characterization routine aborted.');
  }

  /** Advance dual-flywheel physics by one frame and return compact telemetry object */
  step(nowMs = performance.now()) {
    const dt = Math.min(0.04, Math.max(0.002, (nowMs - this.lastStepMs) / 1000.0));
    this.lastStepMs = nowMs;

    // Animate HIVE tip smoothly (generates realistic dRoll/dt angular velocity)
    const rollErr = this.hiveTipTargetRoll - this.rollDeg;
    if (Math.abs(rollErr) > 0.25) {
      const maxRate = 115.0; // deg/s tipping velocity
      const stepDeg = Math.sign(rollErr) * Math.min(Math.abs(rollErr), maxRate * dt);
      this.rollDeg += stepDeg;
    } else {
      this.rollDeg = this.hiveTipTargetRoll + (Math.random() - 0.5) * 0.35;
    }

    // Subtle realistic Limelight tx jitter
    this.txDeg = 0.4 * Math.sin(nowMs * 0.0012) + (Math.random() - 0.5) * 0.15;

    // Auto-stop eject pulse
    if (this.ejectTimerSec > 0) {
      this.ejectTimerSec -= dt;
      if (this.ejectTimerSec <= 0) {
        this.ejectTimerSec = 0;
        this.intakePower = 0;
        this.transferPower = 0;
      }
    }

    // Fire queued POLLEN shots: momentum transfer impulse removes rotational kinetic energy
    if (this.burstQueueMs.length > 0 && nowMs >= this.burstQueueMs[0]) {
      this.burstQueueMs.shift();
      const baseImpulse = Math.max(190, 0.5 * (this.velL + this.velR) * 0.115);
      this.velL = Math.max(0, this.velL - baseImpulse * 1.03);
      this.velR = Math.max(0, this.velR - baseImpulse * 0.97);
      if (this.pollenCount > 0) this.pollenCount--;
    }

    // Determine motor duty command u in [-1, 1]
    const velAvg = 0.5 * (this.velL + this.velR);
    let u = 0;
    let appliedVoltsOverride = null;

    if (this.routine.type === 'SYSID') {
      const pSec = (nowMs - this.routine.phaseStartMs) / 1000.0;
      const totalSec = (nowMs - this.routine.startMs) / 1000.0;

      if (this.routine.phase === 'QUASISTATIC') {
        const peak = this.autoTune ? Math.min(10, (this.autoTune.targetVel * this.trueKV + this.trueKS)) : 10;
        const vCmd = Math.min(peak, (pSec / 4.0) * peak);
        appliedVoltsOverride = vCmd;
        this.targetVel = this.autoTune ? this.autoTune.targetVel : vCmd / this.trueKV;
        this.routine.samples.push({ tSec: totalSec, volts: this.lastAppliedVolts, vel: velAvg });
        if (pSec >= 4.0) {
          this.routine.phase = 'COAST_BASE';
          this.routine.phaseStartMs = nowMs;
          this.onAutoTuneStatus('SysId: Pre-Step Settle', 'warn');
        }
      } else if (this.routine.phase === 'COAST_BASE') {
        appliedVoltsOverride = this.autoTune ? Math.min(2.4, (this.autoTune.targetVel * this.trueKV + this.trueKS) * 0.25) : 2.4;
        this.targetVel = this.autoTune ? this.autoTune.targetVel : 2.4 / this.trueKV;
        if (pSec >= 1.1) {
          this.routine.phase = 'DYNAMIC_STEP';
          this.routine.phaseStartMs = nowMs;
          this.onAutoTuneStatus('SysId: Dynamic Step 9.5V', 'warn');
        }
      } else if (this.routine.phase === 'DYNAMIC_STEP') {
        const vCmd = this.autoTune ? Math.min(10, this.autoTune.targetVel * this.trueKV + this.trueKS) : 9.5;
        appliedVoltsOverride = vCmd;
        this.targetVel = this.autoTune ? this.autoTune.targetVel : vCmd / this.trueKV;
        this.routine.samples.push({ tSec: totalSec, volts: this.lastAppliedVolts, vel: velAvg });
        if (pSec >= 1.8) {
          this._finishSysId(nowMs);
          appliedVoltsOverride = 0;
        }
      }
    } else if (this.routine.type === 'SAFE_STEP') {
      const pSec = (nowMs - this.routine.phaseStartMs) / 1000.0;
      if (this.routine.phase === 'SPINUP_BASE') {
        this.targetVel = this.routine.baseTarget;
        u = this._computeControllerDuty(velAvg, dt);
        if (pSec >= 1.35) {
          this.routine.phase = 'MEASURE_STEP';
          this.routine.phaseStartMs = nowMs;
          this.routine.stepStartVal = velAvg;
          this.routine.stepPeakVal = velAvg;
          this.routine.t10 = null;
          this.routine.t90 = null;
          this.routine.sseList = [];
          this.targetVel = this.routine.highTarget;
          this.onAutoTuneStatus(`Safe Step: ${this.routine.baseTarget}→${this.routine.highTarget}`, 'warn');
        }
      } else if (this.routine.phase === 'MEASURE_STEP') {
        this.targetVel = this.routine.highTarget;
        u = this._computeControllerDuty(velAvg, dt);
        const d = Math.max(1, this.routine.highTarget - this.routine.stepStartVal);
        const prog = (velAvg - this.routine.stepStartVal) / d;
        if (this.routine.t10 === null && prog >= 0.1) this.routine.t10 = nowMs;
        if (this.routine.t90 === null && prog >= 0.9) this.routine.t90 = nowMs;
        if (velAvg > this.routine.stepPeakVal) this.routine.stepPeakVal = velAvg;
        if (pSec >= 1.15) this.routine.sseList.push(this.routine.highTarget - velAvg);
        if (pSec >= 1.85) {
          this._finishSafeStep(nowMs);
          u = 0;
        }
      }
    } else if (this.enabled) {
      u = this._computeControllerDuty(velAvg, dt);
    } else {
      u = 0;
      this.integral = 0;
      this.prevErr = 0;
      this.filtDeriv = 0;
    }

    if (appliedVoltsOverride !== null) {
      u = Math.max(-1, Math.min(1, appliedVoltsOverride / Math.max(8.0, this.battV)));
    }
    this.motorPower = u;

    // Effective terminal voltage applied to both flywheel motors
    const vApplied = u * this.battV;
    this.lastAppliedVolts = vApplied;

    // Sub-step dual-flywheel ODE (2 sub-steps for crisp numerical stability)
    const subDt = dt * 0.5;
    for (let s = 0; s < 2; s++) {
      // Left wheel (nominal) & Right wheel (+1.8% friction / -1.2% inertia variance)
      const stepWheel = (vel, kSMult, kVMult, kAMult) => {
        const kS = this.trueKS * kSMult;
        const kV = this.trueKV * kVMult;
        const kA = this.trueKA * kAMult;
        const backEmf = kV * vel;
        const frictionV = Math.abs(vel) > 5 ? Math.sign(vel) * kS : (Math.abs(vApplied) > kS ? Math.sign(vApplied) * kS : vApplied);
        const netV = vApplied - backEmf - frictionV;
        const accel = netV / kA;
        let nextVel = vel + accel * subDt;
        if (Math.abs(vApplied) < kS && Math.sign(nextVel) !== Math.sign(vel)) nextVel = 0;
        const curr = Math.max(0, Math.abs(vApplied - backEmf) / this.armatureR);
        return { vel: nextVel, curr };
      };

      const resL = stepWheel(this.velL, 1.00, 1.000, 1.000);
      const resR = stepWheel(this.velR, 1.02, 1.016, 0.988);
      this.velL = resL.vel;
      this.velR = resR.vel;
      this.currL = resL.curr;
      this.currR = resR.curr;
    }

    // Battery voltage sag under combined mechanism current draw
    const auxCurrent = 1.6 + Math.abs(this.intakePower) * 4.2 + Math.abs(this.transferPower) * 2.8;
    const totalCurrent = this.currL + this.currR + auxCurrent;
    const targetBatt = Math.max(9.2, this.battVoc - totalCurrent * this.battRint);
    this.battV = this.battV * 0.72 + targetBatt * 0.28;

    // Step CRServo Turret Physics (mirrors BaseCRTurret.periodic)
    const tg = this.turretGains;
    const clampedTarget = Math.max(this.turretLimits.minDeg, Math.min(this.turretLimits.maxDeg, this.turretDeg));
    if (this.turretEnabled) {
      const tErr = clampedTarget - this.turretActualDeg;
      const tol = Math.max(0.1, Number(tg.tolerance) || 1.5);
      if (Math.abs(tErr) <= tol) {
        this.turretIntegral = 0;
        this.turretPower = 0;
        this.turretPrevErr = tErr;
      } else {
        this.turretIntegral = Math.max(-40, Math.min(40, this.turretIntegral + tErr * dt));
        const dErr = (tErr - this.turretPrevErr) / dt;
        this.turretPrevErr = tErr;
        const pidOut = (tg.kP || 0) * tErr + (tg.kI || 0) * this.turretIntegral + (tg.kD || 0) * dErr;
        const staticFF = tErr > 0 ? (tg.ccwF || 0) : -(tg.cwF || 0);
        const vComp = 12.0 / Math.max(8.5, this.battV);
        this.turretPower = Math.max(-1.0, Math.min(1.0, (pidOut + staticFF) * vComp));
      }
    } else {
      this.turretPower = 0;
      this.turretIntegral = 0;
    }

    // Turret mechanical ODE with asymmetric CW/CCW stiction + viscous damping
    const tSubDt = dt * 0.5;
    for (let s = 0; s < 2; s++) {
      const effPower = this.turretPower * (this.battV / 12.0);
      let netPower = 0;
      if (Math.abs(this.turretVelDegPerSec) > 1.5) {
        const coulomb = this.turretVelDegPerSec > 0 ? this.trueTurretCcwF : -this.trueTurretCwF;
        netPower = effPower - coulomb;
      } else {
        if (effPower > this.trueTurretCcwF) netPower = effPower - this.trueTurretCcwF;
        else if (effPower < -this.trueTurretCwF) netPower = effPower + this.trueTurretCwF;
        else netPower = 0;
      }
      const targetRate = netPower * this.trueTurretMaxRate;
      const accel = (targetRate - this.turretVelDegPerSec) / this.trueTurretTau;
      this.turretVelDegPerSec += accel * tSubDt;
      if (netPower === 0 && Math.abs(this.turretVelDegPerSec) < 2.0) this.turretVelDegPerSec = 0;
      this.turretActualDeg += this.turretVelDegPerSec * tSubDt;
      if (this.turretActualDeg > this.turretLimits.maxDeg) {
        this.turretActualDeg = this.turretLimits.maxDeg;
        this.turretVelDegPerSec = Math.min(0, this.turretVelDegPerSec);
      } else if (this.turretActualDeg < this.turretLimits.minDeg) {
        this.turretActualDeg = this.turretLimits.minDeg;
        this.turretVelDegPerSec = Math.max(0, this.turretVelDegPerSec);
      }
    }
    const noisyTurretDeg = this.turretActualDeg + (Math.random() - 0.5) * 0.08;

    // Realistic encoder quantization + sensor noise
    const noisyVelL = Math.max(0, this.velL + (Math.random() - 0.5) * 9.0);
    const noisyVelR = Math.max(0, this.velR + (Math.random() - 0.5) * 9.0);

    return {
      timestampMs: nowMs,
      targetVel: this.enabled ? this.targetVel : 0,
      velL: noisyVelL,
      velR: noisyVelR,
      motorPower: this.motorPower,
      currL: this.currL + Math.random() * 0.12,
      currR: this.currR + Math.random() * 0.12,
      battV: this.battV + (Math.random() - 0.5) * 0.02,
      turretDeg: noisyTurretDeg,
      turretTargetDeg: clampedTarget,
      turretPower: this.turretPower,
      tagId: this.tagId,
      distM: this.distM,
      txDeg: this.txDeg,
      rollDeg: this.rollDeg,
      pollenCount: this.pollenCount,
      opponentNectarDetected: this.opponentNectarDetected,
      controlModeId: this.controlMode === 'CUSTOM_SOFTWARE_PIDF' ? 1 : 0
    };
  }

  _computeControllerDuty(velAvg, dt) {
    const g = this.gains;
    const err = this.targetVel - velAvg;
    const rawDeriv = (err - this.prevErr) / dt;
    this.prevErr = err;

    if (this.controlMode === 'SDK_HARDWARE_PIDF') {
      // REV Hub firmware RUN_USING_ENCODER approximation (no IZone, no voltageComp, uses kF)
      this.integral = Math.max(-4000, Math.min(4000, this.integral + err * dt));
      // REV SDK kF ~ 11.8 maps ~32767 / maxVel -> scale cleanly to duty cycle
      const ffDuty = (g.kF / 32767.0) * this.targetVel * 1.48;
      const pidDuty = (g.kP * err + g.kI * this.integral + g.kD * rawDeriv) / 12.0;
      return Math.max(-1.0, Math.min(1.0, ffDuty + pidDuty));
    }

    // CUSTOM_SOFTWARE_PIDF (RUN_WITHOUT_ENCODER)
    const alpha = Math.max(0.05, Math.min(1.0, Number(g.dAlpha) || 0.25));
    this.filtDeriv = this.filtDeriv * (1.0 - alpha) + rawDeriv * alpha;

    // IZone anti-windup
    if (g.iZone <= 0 || Math.abs(err) <= g.iZone) {
      this.integral = Math.max(-3000, Math.min(3000, this.integral + err * dt));
    } else {
      this.integral *= 0.92;
    }

    const targetAccel = (this.targetVel - this.prevTargetVel) / dt;
    this.prevTargetVel = this.targetVel;
    const accelLimit = this.autoTune ? 6000 : 18000;
    const clampedAccel = Math.max(-accelLimit, Math.min(accelLimit, targetAccel));

    const ffVolts = (Math.abs(this.targetVel) > 5 ? Math.sign(this.targetVel) * g.kS : 0)
      + g.kV * this.targetVel
      + g.kA * clampedAccel;
    const fbVolts = g.kP * err + g.kI * this.integral + g.kD * this.filtDeriv;
    const totalVolts = ffVolts + fbVolts;

    // Battery Voltage Compensation: duty = V_cmd / V_batt (equiv to scaling by V_nom / V_batt)
    const denomV = this.voltageComp ? Math.max(8.5, this.battV) : this.nominalV;
    return Math.max(this.autoTune ? 0 : -1.0, Math.min(this.autoTune ? 10 / this.battV : 1.0, totalVolts / denomV));
  }

  _finishSysId(nowMs) {
    const samples = this.routine.samples;
    this.routine.type = 'IDLE';
    this.routine.phase = 'IDLE';
    const fit = fitSysIdOLS(samples);
    if (!fit || fit.r2 < 0.70) {
      this.abortRoutine(true);
      this.onAutoTuneStatus('Fit Failed', 'danger');
      this.onLog('[SIM] SysId OLS regression failed (insufficient valid dynamic samples).');
      return;
    }

    // Derive flywheel-safe closed-loop kP from identified kA & target closed-loop time constant tau=0.14s
    const recKP = this.autoTune ? Math.max(0.0001, Math.min(0.015, fit.kA / 0.25)) : Math.max(0.0005, Math.min(0.015, fit.kA / 0.14));
    const recKI = this.autoTune ? Math.min(0.001, recKP * 0.08) : 0.0001;
    const recKD = Math.max(0, fit.kA * (this.autoTune ? 0.12 : 0.22));
    const recKF = fit.kV;

    const rec = {
      kS: fit.kS,
      kV: fit.kV,
      kA: fit.kA,
      kP: recKP,
      kI: recKI,
      kD: recKD,
      kF: recKF
    };

    if (this.autoTune) {
      this.autoTune.model = { ...fit };
      this.autoTune.best = null;
      this.autoTune.bestScore = Infinity;
      this._startAutoTrial({ ...rec, iZone: 250, dAlpha: 0.25 }, nowMs);
      return;
    }

    this.onAutoTuneStatus('SysId Complete', 'ok');
    this.onAutoTuneComplete({
      method: 'SYSID',
      r2: fit.r2,
      sampleCount: fit.sampleCount,
      rec,
      detail: `OLS fit (${fit.sampleCount} pts) • R²=${fit.r2.toFixed(4)}`
    });
  }

  _startAutoTrial(gains, nowMs) {
    this.autoTune.trial++;
    this.setControlConfig('CUSTOM_SOFTWARE_PIDF', this.voltageComp, gains);
    this.prevErr = this.filtDeriv = 0;
    this.startSafeStepTune(this.autoTune.targetVel, nowMs);
    this.onAutoTuneStatus(`Auto tune ${this.autoTune.trial}/4`, 'warn');
  }

  _finishSafeStep(nowMs) {
    const r = this.routine;
    this.routine.type = 'IDLE';
    this.routine.phase = 'IDLE';

    const d = Math.max(1, r.highTarget - r.stepStartVal);
    const osPct = Math.max(0, ((r.stepPeakVal - r.highTarget) / d) * 100.0);
    const riseMs = (r.t10 !== null && r.t90 !== null) ? Math.max(10, r.t90 - r.t10) : Infinity;
    const avgSse = r.sseList.length
      ? r.sseList.reduce((a, b) => a + b, 0) / r.sseList.length
      : 0;

    if (this.autoTune) {
      const {trial, model} = this.autoTune;
      const meanError = r.sseList.length ? r.sseList.reduce((sum, error) => sum + Math.abs(error), 0) / r.sseList.length / r.highTarget : Infinity;
      const lowError = Math.abs(r.stepStartVal - r.baseTarget) / r.baseTarget;
      const metrics = `rise ${Math.round(riseMs)} ms · overshoot ${osPct.toFixed(1)}% · mean error ${(meanError * 100).toFixed(2)}%`;
      const oscillation = Math.sqrt(r.sseList.reduce((sum, error) => sum + (error - avgSse) ** 2, 0) / Math.max(1,r.sseList.length)) / r.highTarget;
      if (riseMs <= 550 && osPct <= 5 && meanError <= 0.02 && lowError <= 0.05 && oscillation <= 0.02) {
        const score = meanError * 10 + osPct / 100 + oscillation * 5 + riseMs / 1000 * 0.15;
        if (score < this.autoTune.bestScore) {
          this.autoTune.bestScore = score;
          this.autoTune.best = {rec:{...this.gains}, detail:`Auto tune verified · trial ${trial} · ${metrics}`};
        }
      }
      if (this.autoTune.best && (trial >= 4 || (trial >= 2 && meanError <= 0.01 && osPct <= 3 && oscillation <= 0.01))) {
        const {rec,detail} = this.autoTune.best;
        this.setControlConfig('CUSTOM_SOFTWARE_PIDF', this.voltageComp, rec);
        this.autoTune = null;
        this.enabled = false;
        this.targetVel = 0;
        this.onAutoTuneStatus('Auto tune applied', 'ok');
        this.onAutoTuneComplete({method:'AUTO_TUNE', r2:model.r2, rec, detail});
      } else if (trial < 4) {
        const gains = { ...this.gains };
        if (osPct > 5 || oscillation > 0.02) { gains.kP *= 0.8; gains.kD *= 1.15; gains.kA *= 0.5; gains.kI *= 0.5; }
        else if (riseMs > 350) gains.kP *= 1.2;
        else { gains.kP *= 0.95; gains.kD *= 0.9; }
        if (osPct <= 5 && meanError > 0.02 && Math.abs(avgSse) / r.highTarget > 0.01) {
          gains.kI = Math.min(0.002, gains.kP * 0.5, gains.kI + gains.kP * 0.08);
        }
        gains.kP = Math.max(0.0001, Math.min(0.015, gains.kP));
        gains.kD = Math.min(0.003, gains.kD);
        gains.kV = Math.max(model.kV * 0.6, Math.min(model.kV * 1.4, gains.kV * (1 + Math.max(-0.12, Math.min(0.12, avgSse / r.highTarget)))));
        gains.kF = gains.kV;
        this._startAutoTrial(gains, nowMs);
      } else {
        this.abortRoutine(true);
        this.onAutoTuneStatus('Auto tune failed', 'danger', `Response targets not met · ${metrics} · original gains retained`);
        this.onLog(`[SIM] Response targets not met · ${metrics} · original gains retained`);
      }
      return;
    }

    let nextP = this.gains.kP;
    let nextI = this.gains.kI;
    let nextD = this.gains.kD;
    let nextV = this.gains.kV;

    if (osPct > 8.0) {
      nextP *= 0.80;
      nextD = Math.min(0.003, Math.max(nextD * 1.35, nextP * 0.06));
    } else if (osPct > 3.5) {
      nextP *= 0.90;
      nextD = Math.min(0.003, Math.max(nextD * 1.15, nextP * 0.04));
    } else if (riseMs > 240) {
      nextP = Math.min(0.015, nextP * 1.22);
    }

    if (Math.abs(avgSse) > r.highTarget * 0.012) {
      nextV = Math.max(0.0005, nextV + (avgSse / r.highTarget) * 0.00025);
      nextI = Math.min(0.002, nextI + 0.00008);
    }

    const rec = {
      kS: this.gains.kS,
      kV: nextV,
      kA: this.gains.kA,
      kP: nextP,
      kI: nextI,
      kD: nextD,
      kF: this.gains.kF
    };

    this.onAutoTuneStatus('Step Fit Ready', 'ok');
    this.onAutoTuneComplete({
      method: 'SAFE_STEP',
      r2: null,
      rec,
      detail: `±15% Step: Rise ${Math.round(riseMs)}ms, OS ${osPct.toFixed(1)}%, SSE ${avgSse.toFixed(0)}`
    });
  }
}
