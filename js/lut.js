// ============================================================================
// js/lut.js
// POLLEN Distance LUT • Fritsch-Carlson Monotone Cubic Hermite Spline
// Shoot-on-the-Move Lead Calculator • FTC Java Exporter (PollenShooterLUT.java)
// ============================================================================

export const LUT_STORAGE_KEY = 'arise39081_biobuzz_pollen_lut_v1'; // simulation
export const ROBOT_LUT_STORAGE_KEY = 'arise39081_robot_lut_v1';

export function normalizeLutRow(r) {
  return {
    gamePiece: r.gamePiece || 'POLLEN',
    distanceM: Number(r.distanceM) || 1.0,
    targetVel: Number.isFinite(Number(r.targetVel)) ? Number(r.targetVel) : 0,
    hoodDeg: Number.isFinite(Number(r.hoodDeg)) ? Number(r.hoodDeg) : 0,
    turretOffsetDeg: Number(r.turretOffsetDeg) || 0,
    tofSec: Number(r.tofSec) || 0.5,
    notes: String(r.notes || '')
  };
}

export const DEFAULT_POLLEN_LUT = [
  { gamePiece: 'POLLEN', distanceM: 1.25, targetVel: 2550, hoodDeg: 28.0, turretOffsetDeg:  0.0, tofSec: 0.34, notes: 'Close HIVE arc' },
  { gamePiece: 'POLLEN', distanceM: 1.80, targetVel: 2880, hoodDeg: 34.5, turretOffsetDeg:  0.2, tofSec: 0.44, notes: 'Mid-near sweet spot' },
  { gamePiece: 'POLLEN', distanceM: 2.40, targetVel: 3250, hoodDeg: 41.5, turretOffsetDeg:  0.4, tofSec: 0.55, notes: 'Standard auto shot' },
  { gamePiece: 'POLLEN', distanceM: 3.10, targetVel: 3680, hoodDeg: 48.0, turretOffsetDeg:  0.5, tofSec: 0.68, notes: 'Centerline launch' },
  { gamePiece: 'POLLEN', distanceM: 3.90, targetVel: 4180, hoodDeg: 54.5, turretOffsetDeg:  0.8, tofSec: 0.83, notes: 'Far zone high arc' },
  { gamePiece: 'POLLEN', distanceM: 4.80, targetVel: 4720, hoodDeg: 60.0, turretOffsetDeg:  1.0, tofSec: 0.99, notes: 'Deep field lob' }
];

export class ShooterLUTManager {
  constructor({storageKey = LUT_STORAGE_KEY, defaults = DEFAULT_POLLEN_LUT} = {}) {
    this.storageKey = storageKey;
    this.defaults = defaults;
    this.interpMode = 'monotone'; // 'linear' | 'monotone'
    this.rows = this._load();
    this._sortRows();
  }

  _load() {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length >= 2) {
          return parsed.map(normalizeLutRow);
        }
      }
    } catch (_) { /* ignore */ }
    return this.defaults.map(r => ({gamePiece:'POLLEN',...r}));
  }

  /** Pick up rows another part of the page (or another tab) wrote to storage. */
  reload() {
    this.rows = this._load();
    this._sortRows();
  }

  save() {
    this._sortRows();
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.rows));
    } catch (_) { /* ignore */ }
  }

  resetDefaults() {
    this.rows = this.defaults.map(r => ({gamePiece:'POLLEN',...r}));
    this.save();
  }

  _sortRows() {
    this.rows.sort((a, b) => a.distanceM - b.distanceM);
  }

  addRow(row) {
    this.rows.push({
      gamePiece: 'POLLEN',
      distanceM: Number(row.distanceM) || 2.5,
      targetVel: Number.isFinite(Number(row.targetVel)) ? Number(row.targetVel) : 0,
      hoodDeg: Number.isFinite(Number(row.hoodDeg)) ? Number(row.hoodDeg) : 0,
      turretOffsetDeg: Number(row.turretOffsetDeg) || 0.0,
      tofSec: Number(row.tofSec) || 0.55,
      notes: String(row.notes || '')
    });
    this.save();
  }

  updateRow(index, patch) {
    if (!this.rows[index]) return;
    Object.assign(this.rows[index], patch, { gamePiece: 'POLLEN' });
    this.save();
  }

  deleteRow(index) {
    if (this.rows.length <= 2) return false;
    this.rows.splice(index, 1);
    this.save();
    return true;
  }

  /**
   * Exact Fritsch-Carlson Monotone Cubic Hermite Spline (zero overshoot ripples).
   */
  static evalMonotoneCubic(xs, ys, xQuery) {
    const n = xs.length;
    if (n === 0) return 0;
    if (n === 1) return ys[0];
    if (xQuery <= xs[0]) return ys[0];
    if (xQuery >= xs[n - 1]) return ys[n - 1];

    const h = new Float64Array(n - 1);
    const delta = new Float64Array(n - 1);
    for (let i = 0; i < n - 1; i++) {
      h[i] = Math.max(1e-6, xs[i + 1] - xs[i]);
      delta[i] = (ys[i + 1] - ys[i]) / h[i];
    }

    const m = new Float64Array(n);
    m[0] = delta[0];
    m[n - 1] = delta[n - 2];
    for (let i = 1; i < n - 1; i++) {
      if (delta[i - 1] * delta[i] <= 0) {
        m[i] = 0;
      } else {
        const w1 = 2 * h[i] + h[i - 1];
        const w2 = h[i] + 2 * h[i - 1];
        m[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
      }
    }

    // Fritsch-Carlson overshoot clamp (alpha^2 + beta^2 <= 9)
    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(delta[i]) < 1e-12) {
        m[i] = 0;
        m[i + 1] = 0;
      } else {
        const alpha = m[i] / delta[i];
        const beta = m[i + 1] / delta[i];
        const sq = alpha * alpha + beta * beta;
        if (sq > 9.0) {
          const tau = 3.0 / Math.sqrt(sq);
          m[i] = tau * alpha * delta[i];
          m[i + 1] = tau * beta * delta[i];
        }
      }
    }

    let seg = 0;
    for (let i = 0; i < n - 1; i++) {
      if (xQuery >= xs[i] && xQuery <= xs[i + 1]) {
        seg = i;
        break;
      }
    }

    const t = (xQuery - xs[seg]) / h[seg];
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    return h00 * ys[seg] + h10 * h[seg] * m[seg] + h01 * ys[seg + 1] + h11 * h[seg] * m[seg + 1];
  }

  static evalLinear(xs, ys, xQuery) {
    const n = xs.length;
    if (n === 0) return 0;
    if (n === 1 || xQuery <= xs[0]) return ys[0];
    if (xQuery >= xs[n - 1]) return ys[n - 1];
    for (let i = 0; i < n - 1; i++) {
      if (xQuery >= xs[i] && xQuery <= xs[i + 1]) {
        const span = Math.max(1e-6, xs[i + 1] - xs[i]);
        const frac = (xQuery - xs[i]) / span;
        return ys[i] + frac * (ys[i + 1] - ys[i]);
      }
    }
    return ys[n - 1];
  }

  evaluate(distanceM) {
    this._sortRows();
    const xs = this.rows.map(r => r.distanceM);
    const fn = this.interpMode === 'linear' ? ShooterLUTManager.evalLinear : ShooterLUTManager.evalMonotoneCubic;
    return {
      gamePiece: 'POLLEN',
      distanceM,
      targetVel: fn(xs, this.rows.map(r => r.targetVel), distanceM),
      hoodDeg: fn(xs, this.rows.map(r => r.hoodDeg), distanceM),
      turretOffsetDeg: fn(xs, this.rows.map(r => r.turretOffsetDeg), distanceM),
      tofSec: Math.max(0.05, fn(xs, this.rows.map(r => r.tofSec), distanceM))
    };
  }

  /**
   * 2-Pass Iterative Shoot-on-the-Move Lead Solver
   * vx: velocity toward HIVE (m/s), vy: lateral strafe velocity (m/s),
   * omegaDegPerSec: chassis yaw rate (deg/s) for actuator latency feed-ahead (~60 ms).
   */
  solveMovingShot(distanceM, vx, vy, omegaDegPerSec = 0) {
    const d0 = Math.max(0.3, Number(distanceM) || 2.0);
    const latencySec = 0.06;

    let sol = this.evaluate(d0);
    let tof = sol.tofSec;

    let effX = d0 - vx * tof;
    let effY = -vy * tof;
    let effDist = Math.max(0.4, Math.hypot(effX, effY));

    // Pass 2: self-consistent ToF convergence at effective distance
    sol = this.evaluate(effDist);
    tof = sol.tofSec;
    effX = d0 - vx * tof;
    effY = -vy * tof;
    effDist = Math.max(0.4, Math.hypot(effX, effY));
    sol = this.evaluate(effDist);

    const geometricLeadDeg = Math.atan2(effY, Math.max(0.15, effX)) * (180.0 / Math.PI);
    const yawCompDeg = -omegaDegPerSec * latencySec;
    const totalLeadDeg = geometricLeadDeg + yawCompDeg + sol.turretOffsetDeg;

    return {
      gamePiece: 'POLLEN',
      rawDistM: d0,
      effectiveDistM: effDist,
      turretLeadDeg: totalLeadDeg,
      targetVel: sol.targetVel,
      hoodDeg: sol.hoodDeg,
      tofSec: sol.tofSec
    };
  }

  generateJavaClass(motorMeta = { tpr: 28, gearRatio: 1.0 }) {
    this._sortRows();
    const today = new Date().toISOString().slice(0, 10);
    const fmtArr = (arr) => arr.map(v => Number(v).toFixed(4).replace(/\.?0+$/, '') || '0').join(', ');
    const dArr = fmtArr(this.rows.map(r => r.distanceM));
    const vArr = fmtArr(this.rows.map(r => r.targetVel));
    const hArr = fmtArr(this.rows.map(r => r.hoodDeg));
    const tArr = fmtArr(this.rows.map(r => r.turretOffsetDeg));
    const fArr = fmtArr(this.rows.map(r => r.tofSec));

    return `package org.firstinspires.ftc.teamcode.arise;

/**
 * ARISE 39081 — BIOBUZZ 2026-2027 POLLEN Shooter LUT & Shoot-on-the-Move Lead Solver
 * Generated: ${today}
 * GamePiece: POLLEN | Motor TPR: ${motorMeta.tpr} | Gear Ratio: ${motorMeta.gearRatio}:1
 * Interpolation: Fritsch-Carlson Monotone Cubic Hermite Spline (zero overshoot ripples)
 */
public final class PollenShooterLUT {
    public static final String GAME_PIECE = "POLLEN";
    public static final double MOTOR_TPR = ${motorMeta.tpr};
    public static final double GEAR_RATIO = ${motorMeta.gearRatio};

    private static final double[] DIST_M     = { ${dArr} };
    private static final double[] VEL_TPS    = { ${vArr} };
    private static final double[] HOOD_DEG   = { ${hArr} };
    private static final double[] TURRET_OFF = { ${tArr} };
    private static final double[] TOF_SEC    = { ${fArr} };

    public static final class ShotSolution {
        public final String gamePiece = GAME_PIECE;
        public final double effectiveDistM;
        public final double targetVelTps;
        public final double hoodDeg;
        public final double turretLeadDeg;
        public final double tofSec;

        public ShotSolution(double effectiveDistM, double targetVelTps, double hoodDeg, double turretLeadDeg, double tofSec) {
            this.effectiveDistM = effectiveDistM;
            this.targetVelTps = targetVelTps;
            this.hoodDeg = hoodDeg;
            this.turretLeadDeg = turretLeadDeg;
            this.tofSec = tofSec;
        }
    }

    private PollenShooterLUT() {}

    public static ShotSolution lookupStatic(double distM) {
        double vel = evalMonotoneCubic(DIST_M, VEL_TPS, distM);
        double hood = evalMonotoneCubic(DIST_M, HOOD_DEG, distM);
        double off = evalMonotoneCubic(DIST_M, TURRET_OFF, distM);
        double tof = Math.max(0.05, evalMonotoneCubic(DIST_M, TOF_SEC, distM));
        return new ShotSolution(distM, vel, hood, off, tof);
    }

    /**
     * 2-Pass iterative Shoot-on-the-Move compensation.
     * @param distM           Limelight distance to HIVE AprilTag cluster (m)
     * @param vxTowardMps     Robot velocity toward HIVE (m/s)
     * @param vyStrafeMps     Robot lateral strafe velocity (m/s)
     * @param omegaDegPerSec  Robot angular yaw velocity (deg/s)
     */
    public static ShotSolution solveMovingShot(double distM, double vxTowardMps, double vyStrafeMps, double omegaDegPerSec) {
        final double latencySec = 0.06;
        double d0 = Math.max(0.3, distM);

        double tof = Math.max(0.05, evalMonotoneCubic(DIST_M, TOF_SEC, d0));
        double effX = d0 - vxTowardMps * tof;
        double effY = -vyStrafeMps * tof;
        double effDist = Math.max(0.4, Math.hypot(effX, effY));

        tof = Math.max(0.05, evalMonotoneCubic(DIST_M, TOF_SEC, effDist));
        effX = d0 - vxTowardMps * tof;
        effY = -vyStrafeMps * tof;
        effDist = Math.max(0.4, Math.hypot(effX, effY));

        double vel = evalMonotoneCubic(DIST_M, VEL_TPS, effDist);
        double hood = evalMonotoneCubic(DIST_M, HOOD_DEG, effDist);
        double off = evalMonotoneCubic(DIST_M, TURRET_OFF, effDist);
        double leadDeg = Math.toDegrees(Math.atan2(effY, Math.max(0.15, effX))) - (omegaDegPerSec * latencySec) + off;

        return new ShotSolution(effDist, vel, hood, leadDeg, tof);
    }

    public static double evalMonotoneCubic(double[] xs, double[] ys, double x) {
        int n = xs.length;
        if (n == 0) return 0.0;
        if (n == 1 || x <= xs[0]) return ys[0];
        if (x >= xs[n - 1]) return ys[n - 1];

        double[] h = new double[n - 1];
        double[] d = new double[n - 1];
        for (int i = 0; i < n - 1; i++) {
            h[i] = Math.max(1e-6, xs[i + 1] - xs[i]);
            d[i] = (ys[i + 1] - ys[i]) / h[i];
        }

        double[] m = new double[n];
        m[0] = d[0];
        m[n - 1] = d[n - 2];
        for (int i = 1; i < n - 1; i++) {
            if (d[i - 1] * d[i] <= 0.0) {
                m[i] = 0.0;
            } else {
                double w1 = 2.0 * h[i] + h[i - 1];
                double w2 = h[i] + 2.0 * h[i - 1];
                m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
            }
        }

        for (int i = 0; i < n - 1; i++) {
            if (Math.abs(d[i]) < 1e-12) {
                m[i] = 0.0;
                m[i + 1] = 0.0;
            } else {
                double a = m[i] / d[i];
                double b = m[i + 1] / d[i];
                double sq = a * a + b * b;
                if (sq > 9.0) {
                    double tau = 3.0 / Math.sqrt(sq);
                    m[i] = tau * a * d[i];
                    m[i + 1] = tau * b * d[i];
                }
            }
        }

        int seg = 0;
        for (int i = 0; i < n - 1; i++) {
            if (x >= xs[i] && x <= xs[i + 1]) {
                seg = i;
                break;
            }
        }

        double t = (x - xs[seg]) / h[seg];
        double t2 = t * t;
        double t3 = t2 * t;
        double h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
        double h10 = t3 - 2.0 * t2 + t;
        double h01 = -2.0 * t3 + 3.0 * t2;
        double h11 = t3 - t2;

        return h00 * ys[seg] + h10 * h[seg] * m[seg] + h01 * ys[seg + 1] + h11 * h[seg] * m[seg + 1];
    }
}
`;
  }
}
