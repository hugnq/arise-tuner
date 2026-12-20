import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {PanelsBridge,TESTER_GROUP,SHOOTER_GROUP,TELEMETRY_VERSION} from '../js/panels-bridge.js';
import {TelemetryStore} from '../js/telemetry.js';
import {ShooterLUTManager} from '../js/lut.js';
import {DualFlywheelSimulator} from '../js/simulator.js';
import {
  analyzeVelocityResponse,
  recommendPidfGains,
  AutonomousShooterTuner,
  formatGain10,
  clampBallCount,
  fireCommandForBallCount,
  formatShooterJavaPidf,
  clampAutoTuneDurationSec
} from '../js/shooter-tuner.js';
import { computeSmartVelocityRange, computeNiceTicks, computeSmartAngleRange } from '../js/charts.js';
import {
  analyzeTurretResponse,
  recommendTurretGains,
  AutonomousTurretTuner,
  formatTurretJavaPidf
} from '../js/turret-tuner.js';

global.location = new URL('http://hub:8001/arise/');
const sockets = [];
global.WebSocket = class {
  static OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  sent = [];
  constructor(url) {
    assert.equal(url.href, 'ws://hub:8002/');
    sockets.push(this);
  }
  send(json) { this.sent.push(JSON.parse(json)); }
  close() { this.readyState = 3; this.onclose?.(); }
  receive(messageID,data) {
    this.onmessage({data:JSON.stringify({pluginID:'com.bylazar.configurables',messageID,data})});
  }
};
const groups = {
  [TESTER_GROUP]:[
    {fieldName:'emergencyStop',type:'BOOLEAN',id:'stop',value:'false'},
    {fieldName:'masterEnable',type:'BOOLEAN',id:'master',value:'false'},
    {fieldName:'ariseHeartbeat',type:'INT',id:'pulse',value:'0'},
    {fieldName:'shooterRPM',type:'DOUBLE',id:'rpm',value:'0'}
  ],
  [SHOOTER_GROUP]:[
    {fieldName:'shooterPIDFCoefficients',customValues:[{fieldName:'p',type:'DOUBLE',id:'gain',value:'0.002'}]}
  ]
};
const bridge = new PanelsBridge();
bridge.connect();
const socket = sockets[0];
socket.receive('configurables',groups);
assert.equal(bridge.ready,true);
await wait(450);
assert.equal(socket.sent.length,0);
assert.equal(bridge.writeGroup(SHOOTER_GROUP,{'shooterPIDFCoefficients.p':0.004}),true);
assert.deepEqual(socket.sent.at(-1).data,[{id:'gain',newValueString:'0.004'}]);
socket.receive('newConfigurables',[{id:'gain',newValueString:'0.005'}]);
assert.equal(bridge.getNumber(SHOOTER_GROUP,'shooterPIDFCoefficients.p'),0.005);
socket.receive('newConfigurables',[{id:'master',newValueString:'true'}]);
assert.equal(bridge.getBool(TESTER_GROUP,'masterEnable'),true);
assert.equal(bridge.leaseActive,false);
socket.receive('newConfigurables',[{id:'master',newValueString:'false'}]);
bridge.writeGroup(TESTER_GROUP,{masterEnable:true});
const enable = socket.sent.at(-1).data;
assert.deepEqual(enable.at(-1),{id:'master',newValueString:'true'});
assert.equal(enable[0].id,'pulse');
socket.receive('newConfigurables',enable);
await wait(450);
assert.equal(socket.sent.at(-1).data[0].id,'pulse');
socket.receive('newConfigurables',socket.sent.at(-1).data);
socket.receive('ariseTelemetry',{version:1,phase:'RUNNING',velL:1200,velR:1210});
assert.equal(bridge.live,true);
assert.equal(bridge.telemetry.velL,1200);

// ---- Unsupported telemetry versions: warned about, ignored as data, cleared by valid telemetry ----
const versionEvents = [];
let telemetryEvents = 0;
const unsubscribe = bridge.subscribe((type,data) => {
  if (type === 'version') versionEvents.push(data);
  if (type === 'telemetry') telemetryEvents++;
});
const sentBeforeVersions = socket.sent.length;
const badVersion = (data,received) => {
  socket.receive('ariseTelemetry',data);
  assert.deepEqual(bridge.versionMismatch,{received,expected:String(TELEMETRY_VERSION)});
};
assert.equal(bridge.versionMismatch,null);
badVersion({version:2,phase:'RUNNING',velL:9999},'2');
badVersion({version:2,phase:'RUNNING',velL:9999},'2');
assert.equal(versionEvents.length,1,'A repeated mismatch is reported once');
badVersion({version:'1',velL:9999},'"1"');
badVersion({velL:9999},'none');
badVersion(null,'none');
badVersion({version:'x'.repeat(500)},'"' + 'x'.repeat(39));
assert.equal(telemetryEvents,0,'Unsupported frames never reach telemetry listeners');
assert.equal(bridge.telemetry.velL,1200,'Unsupported frames never replace valid data');
assert.equal(socket.sent.length,sentBeforeVersions,'A mismatch never writes to the robot');
socket.receive('ariseTelemetry',{version:TELEMETRY_VERSION,phase:'RUNNING',velL:1300,velR:1310});
assert.equal(bridge.versionMismatch,null);
assert.equal(versionEvents.at(-1),null,'Valid telemetry clears the warning');
assert.equal(telemetryEvents,1);
assert.equal(bridge.telemetry.velL,1300);
badVersion({version:3},'3');
unsubscribe();
socket.receive('newConfigurables',[{id:'master',newValueString:'false'}]);
assert.equal(bridge.leaseActive,false);
bridge.writeGroup(TESTER_GROUP,{emergencyStop:true,masterEnable:false});
assert.deepEqual(socket.sent.at(-1).data,[{id:'stop',newValueString:'true'},{id:'master',newValueString:'false'}]);
socket.close();
await wait(550);
assert.equal(sockets.length,2);
assert.equal(bridge.ready,false);
assert.equal(bridge.versionMismatch,null,'Losing the link clears the warning');
// Connecting to a robot whose master is already enabled must not write or take control.
groups[TESTER_GROUP].find(field => field.id === 'master').value = 'true';
sockets[1].receive('configurables',groups);
sockets[1].receive('ariseTelemetry',{version:TELEMETRY_VERSION,phase:'RUNNING',masterEnable:true});
await wait(450);
assert.equal(sockets[1].sent.length,0,'Connecting sends nothing');
assert.equal(bridge.leaseActive,false);
assert.equal(bridge.ready,true);
bridge.disconnect();
assert.equal(bridge.status,'OFFLINE');

const store = new TelemetryStore();
store.pushFrame({live:true, timestampMs:10,loopMs:7,velL:1200,velR:1210,hoodDeg:8,turretDeg:15,intakeCurrent:1.8});
assert.equal(store.latest.loopMs,7);
assert.equal(store.latest.velAvg,1205);
assert.ok(Number.isNaN(store.latest.targetVel));
assert.ok(Number.isNaN(store.latest.currL));
assert.equal(store.latest.hoodDeg,8);
const csv = store.exportCsv();
assert.ok(!csv.includes('NaN'));
assert.ok(csv.includes('hood_deg,turret_deg'));
assert.ok(!store.evaluateShootInterlock().scorable);

const saved = new Map();
global.localStorage = {getItem:key => saved.get(key),setItem:(key,value) => saved.set(key,value)};
const sim = new ShooterLUTManager();
const robot = new ShooterLUTManager({storageKey:'robot-test',defaults:[
  {distanceM:1,targetVel:0,hoodDeg:0,turretOffsetDeg:0,tofSec:0.5},
  {distanceM:2,targetVel:0,hoodDeg:0,turretOffsetDeg:0,tofSec:0.5}
]});
robot.save();
assert.equal(robot.rows[0].targetVel,0);
assert.notEqual(sim.rows[0].targetVel,0);
assert.equal(new ShooterLUTManager({storageKey:'robot-test'}).rows[0].hoodDeg,0);

// ---- Shooter Tune: 15-decimal formatting, Manual Tune analysis & Autonomous Auto Tune ----
assert.equal(formatGain10(0.000123456789012), '0.000123456789012');
assert.equal(formatGain10(0.00215), '0.002150000000000');

// Manual Tune analysis on undershooting response: kP & kF required, kI/kD optional
const undershootSamples = [];
for (let i = 0; i <= 100; i++) {
  const tSec = i * 0.02;
  const vel = 2850 * (1 - Math.exp(-tSec / 0.25));
  undershootSamples.push({ tSec, vel, targetVel: 3300, power: 0.56, battV: 12.2 });
}
const manualMetrics = analyzeVelocityResponse(undershootSamples, 3300);
assert.equal(manualMetrics.valid, true);
assert.equal(manualMetrics.converged, false);
assert.ok(manualMetrics.steadyStateError > 300, 'Detects undershoot SSE');
const manualRec = recommendPidfGains({
  metrics: manualMetrics,
  currentGains: { kS: 0.32, kV: 0.0016, kA: 0.00038, kP: 0.0012, kI: 0, kD: 0, kF: 0.0016 },
  controlMode: 'CUSTOM_SOFTWARE_PIDF',
  iteration: 1
});
assert.equal(manualRec.needsAdjustment, true);
assert.deepEqual(manualRec.requiredKeys, ['kP', 'kF']);
assert.ok(manualRec.gains.kF > 0.0016, 'Increases required kF on undershoot');
assert.ok(manualRec.gains.kP > 0, 'Provides required kP');
assert.equal(formatGain10(manualRec.gains.kF).split('.')[1].length, 15);

// Full autonomous Auto Tune convergence on DualFlywheelSimulator from mistuned gains
const flywheelSim = new DualFlywheelSimulator();
const badGains = { kS: 0.32, kV: 0.00135, kA: 0.00038, kP: 0.0008, kI: 0.0, kD: 0.0, kF: 0.00135, iZone: 250, dAlpha: 0.25 };
flywheelSim.setControlConfig('CUSTOM_SOFTWARE_PIDF', true, badGains);
flywheelSim.setSetpoints({ targetVel: 3300, enabled: true });

let applyCalls = 0;
let autoResult = null;
const autoTuner = new AutonomousShooterTuner({
  onApplyGains: (nextGains) => {
    applyCalls++;
    flywheelSim.setControlConfig('CUSTOM_SOFTWARE_PIDF', true, nextGains);
  },
  onComplete: (res) => {
    autoResult = res;
  }
});

let simMs = 1000;
flywheelSim.lastStepMs = simMs;
assert.equal(autoTuner.start({
  targetVel: 3300,
  controlMode: 'CUSTOM_SOFTWARE_PIDF',
  initialGains: badGains,
  nowMs: simMs,
  maxDurationSec: 12
}), true);

for (let stepIdx = 0; stepIdx < 700 && autoTuner.active; stepIdx++) {
  simMs += 20;
  const frame = flywheelSim.step(simMs);
  autoTuner.feed({
    timestampMs: simMs,
    velAvg: 0.5 * (frame.velL + frame.velR),
    targetVel: 3300,
    motorPower: frame.motorPower,
    battV: frame.battV
  });
}

assert.ok(autoResult !== null, 'Autonomous Auto Tune must complete');
assert.ok(applyCalls >= 1, 'Autonomous Auto Tune must automatically apply parameter updates');
assert.equal(autoResult.converged, true, `Auto Tune must converge cleanly: ${autoResult.detail}`);
assert.ok(Math.abs(autoResult.metrics.steadyStateError) <= 15, `Final SSE must be negligible, got ${autoResult.metrics.steadyStateError}`);
assert.ok(autoResult.metrics.oscillationPct <= 0.5, `Final oscillation must be stable, got ${autoResult.metrics.oscillationPct}%`);

// ---- Smart Auto-Zoom & Nice Ticks for Shooter Velocity Graph ----
const zoomed = computeSmartVelocityRange({
  allMin: 0,
  allMax: 3340,
  recentMin: 3285,
  recentMax: 3320,
  activeTarget: 3300,
  latestVel: 3304,
  unitMode: 'tps',
  autoZoom: true
});
assert.equal(zoomed.zoomed, true, 'Zooms in tightly once velocity stabilizes near target');
assert.ok(zoomed.min > 3000 && zoomed.max < 3600, `Zoomed range should focus around 3300, got ${zoomed.min}..${zoomed.max}`);

const fullScale = computeSmartVelocityRange({
  allMin: 0,
  allMax: 3340,
  recentMin: 3285,
  recentMax: 3320,
  activeTarget: 3300,
  latestVel: 3304,
  unitMode: 'tps',
  autoZoom: false
});
assert.equal(fullScale.zoomed, false);
assert.equal(fullScale.min, 0);

const spinup = computeSmartVelocityRange({
  allMin: 0,
  allMax: 1200,
  recentMin: 400,
  recentMax: 1200,
  activeTarget: 3300,
  latestVel: 1200,
  unitMode: 'tps',
  autoZoom: true
});
assert.equal(spinup.zoomed, false, 'Keeps full view during early spinup far from target');
assert.equal(spinup.min, 0);

const nice = computeNiceTicks(zoomed.min, zoomed.max, 6);
assert.ok(nice.ticks.length >= 4 && nice.ticks.length <= 12, 'Produces readable tick count when zoomed');
for (let i = 1; i < nice.ticks.length; i++) {
  assert.ok(nice.ticks[i] > nice.ticks[i - 1], 'Ticks are strictly increasing');
}

// ---- Selectable Consecutive Ball Count (0 to 4: 0 = dry spin) during Auto Tune ----
assert.equal(clampBallCount(-1), 0);
assert.equal(clampBallCount(0), 0);
assert.equal(clampBallCount(3), 3);
assert.equal(clampBallCount(7), 4);
assert.equal(fireCommandForBallCount(0), null);
assert.equal(fireCommandForBallCount(1), 'FIRE_ONE');
assert.equal(fireCommandForBallCount(2), 'FIRE_TWO');
assert.equal(fireCommandForBallCount(3), 'FIRE_THREE');
assert.equal(fireCommandForBallCount(4), 'FIRE_FOUR');

// Dry-spin (0 balls) Auto Tune must NEVER call onFireBurst while converging cleanly
const drySim = new DualFlywheelSimulator();
const dryInitGains = { kS: 0.32, kV: 0.00155, kA: 0.00038, kP: 0.0011, kI: 0.0, kD: 0.0, kF: 0.00155, iZone: 250, dAlpha: 0.25 };
drySim.setControlConfig('CUSTOM_SOFTWARE_PIDF', true, dryInitGains);
drySim.setSetpoints({ targetVel: 3300, enabled: true });
let dryBurstCalls = 0;
let dryAutoResult = null;
const dryTuner = new AutonomousShooterTuner({
  onFireBurst: () => { dryBurstCalls++; },
  onApplyGains: (g) => drySim.setControlConfig('CUSTOM_SOFTWARE_PIDF', true, g),
  onComplete: (res) => { dryAutoResult = res; }
});
let dryMs = 1000;
drySim.lastStepMs = dryMs;
assert.equal(dryTuner.start({
  targetVel: 3300,
  controlMode: 'CUSTOM_SOFTWARE_PIDF',
  initialGains: dryInitGains,
  nowMs: dryMs,
  maxDurationSec: 10,
  ballCount: 0
}), true);
for (let i = 0; i < 600 && dryTuner.active; i++) {
  dryMs += 20;
  const f = drySim.step(dryMs);
  dryTuner.feed({ timestampMs: dryMs, velAvg: 0.5 * (f.velL + f.velR), targetVel: 3300, motorPower: f.motorPower, battV: f.battV });
}
assert.equal(dryBurstCalls, 0, 'Dry spin (0 balls) must never trigger feeder/burst');
assert.ok(dryAutoResult && dryAutoResult.converged && dryAutoResult.ballCount === 0, 'Dry spin Auto Tune must converge cleanly');

// Locked kI & kD in Auto Tune must keep kI and kD unchanged
const lockedRec = recommendPidfGains({
  metrics: manualMetrics,
  currentGains: { kS: 0.32, kV: 0.0016, kA: 0.00038, kP: 0.0012, kI: 0.00025, kD: 0.00015, kF: 0.0016 },
  controlMode: 'CUSTOM_SOFTWARE_PIDF',
  iteration: 1,
  tuneKI: false,
  tuneKD: false
});
assert.equal(lockedRec.gains.kI, 0.00025, 'kI must stay unchanged when tuneKI=false');
assert.equal(lockedRec.gains.kD, 0.00015, 'kD must stay unchanged when tuneKD=false');
assert.ok(lockedRec.gains.kF > 0.0016, 'Required kF still adjusts when kI/kD locked');

// Auto Tune duration clamping (5 to 1000 seconds) & time limit enforcement
assert.equal(clampAutoTuneDurationSec(2), 5);
assert.equal(clampAutoTuneDurationSec(600), 600);
assert.equal(clampAutoTuneDurationSec(2500), 1000);
let timedResult = null;
const timedTuner = new AutonomousShooterTuner({ onComplete: (res) => { timedResult = res; } });
timedTuner.start({
  targetVel: 3300,
  controlMode: 'CUSTOM_SOFTWARE_PIDF',
  initialGains: dryInitGains,
  nowMs: 1000,
  maxDurationSec: 5,
  ballCount: 0
});
for (let ms = 1020; ms <= 6200 && timedTuner.active; ms += 20) {
  timedTuner.feed({ timestampMs: ms, velAvg: 2400, targetVel: 3300, motorPower: 0.5, battV: 12.0 });
}
assert.ok(timedResult && timedResult.timedOut === true && timedResult.elapsedSec >= 5, 'Auto Tune must stop cleanly at configured duration limit');

const burstSim = new DualFlywheelSimulator();
const burstInitGains = { kS: 0.32, kV: 0.0016, kA: 0.00038, kP: 0.0012, kI: 0.0, kD: 0.0, kF: 0.0016, iZone: 250, dAlpha: 0.25 };
burstSim.setControlConfig('CUSTOM_SOFTWARE_PIDF', true, burstInitGains);
burstSim.setSetpoints({ targetVel: 3300, enabled: true });

const firedBursts = [];
let burstAutoResult = null;
const burstAutoTuner = new AutonomousShooterTuner({
  onFireBurst: (count, nowMs) => {
    firedBursts.push(count);
    burstSim.setPollenCount(count);
    burstSim.fireBurst(count, nowMs);
  },
  onApplyGains: (nextGains) => {
    burstSim.setControlConfig('CUSTOM_SOFTWARE_PIDF', true, nextGains);
  },
  onComplete: (res) => {
    burstAutoResult = res;
  }
});

let burstMs = 1000;
burstSim.lastStepMs = burstMs;
assert.equal(burstAutoTuner.start({
  targetVel: 3300,
  controlMode: 'CUSTOM_SOFTWARE_PIDF',
  initialGains: burstInitGains,
  nowMs: burstMs,
  maxDurationSec: 16,
  ballCount: 3
}), true);

for (let i = 0; i < 900 && burstAutoTuner.active; i++) {
  burstMs += 20;
  const f = burstSim.step(burstMs);
  burstAutoTuner.feed({
    timestampMs: burstMs,
    velAvg: 0.5 * (f.velL + f.velR),
    targetVel: 3300,
    motorPower: f.motorPower,
    battV: f.battV
  });
}

assert.ok(firedBursts.length >= 1 && firedBursts.every(c => c === 3), `Must fire exact selected 3-ball bursts, got ${JSON.stringify(firedBursts)}`);
assert.ok(burstAutoResult !== null, 'Burst Auto Tune must complete');
assert.equal(burstAutoResult.ballCount, 3);
assert.equal(burstAutoResult.converged, true, `3-ball Burst Auto Tune must converge cleanly: ${burstAutoResult.detail}`);

// ---- Turret Tune: Analysis, 10-decimal PIDF+FF recommendations, Auto-Zoom & Autonomous Auto Tune ----
const turretZoom = computeSmartAngleRange({
  allMin: 0,
  allMax: 47,
  recentMin: 43.8,
  recentMax: 46.1,
  activeTarget: 45,
  latestAngle: 44.7,
  toleranceDeg: 1.5,
  softLimits: { minDeg: -170, maxDeg: 170 },
  autoZoom: true
});
assert.equal(turretZoom.zoomed, true, 'Turret graph auto-zooms around settled target angle');
assert.ok(turretZoom.min > 30 && turretZoom.max < 60, `Turret zoom should focus tightly around 45°, got ${turretZoom.min}..${turretZoom.max}`);

const turretSim = new DualFlywheelSimulator();
const mistunedTurret = { kP: 0.001, kI: 0.0, kD: 0.0, kF: 0.0, ccwF: 0.10, cwF: 0.12, tolerance: 1.5 };
turretSim.setTurretConfig(mistunedTurret, { minDeg: -170, maxDeg: 170 });

let turretApplies = 0;
let turretAutoRes = null;
const turretTuner = new AutonomousTurretTuner({
  onCommandTarget: (deg) => {
    turretSim.setTurretCommand({ targetDeg: deg, enabled: true });
  },
  onApplyGains: (nextGains) => {
    turretApplies++;
    turretSim.setTurretConfig(nextGains, { minDeg: -170, maxDeg: 170 });
  },
  onComplete: (res) => {
    turretAutoRes = res;
  }
});

let tMs = 1000;
turretSim.lastStepMs = tMs;
assert.equal(turretTuner.start({
  targetDeg: 60,
  currentAngleDeg: 0,
  initialGains: mistunedTurret,
  toleranceDeg: 1.5,
  softLimits: { minDeg: -170, maxDeg: 170 },
  nowMs: tMs,
  maxDurationSec: 16
}), true);

for (let i = 0; i < 900 && turretTuner.active; i++) {
  tMs += 20;
  const f = turretSim.step(tMs);
  turretTuner.feed({
    timestampMs: tMs,
    turretDeg: f.turretDeg,
    turretPower: f.turretPower,
    battV: f.battV
  });
}

assert.ok(turretAutoRes !== null, 'Autonomous Turret Auto Tune must complete');
assert.ok(turretApplies >= 1, 'Turret Auto Tune must automatically apply gain updates');
assert.equal(turretAutoRes.converged, true, `Turret Auto Tune must converge smoothly: ${turretAutoRes.detail}`);
assert.equal(formatGain10(turretAutoRes.gains.kP).split('.')[1].length, 15);
assert.ok(Math.abs(turretAutoRes.metrics.steadyStateErrorDeg) <= 1.5, `Final turret SSE must be small, got ${turretAutoRes.metrics.steadyStateErrorDeg}`);
assert.ok(turretAutoRes.metrics.overshootDeg <= 2.5, `Final turret overshoot must be minimal, got ${turretAutoRes.metrics.overshootDeg}`);

// ---- Java PIDF Exporter Formatting (10-decimal precision) ----
const shooterJava = formatShooterJavaPidf({
  controlMode: 'CUSTOM_SOFTWARE_PIDF',
  gains: { kS: 0.32, kV: 0.00212, kA: 0.00042, kP: 0.0024, kI: 0.0001, kD: 0.00012 },
  voltageComp: true
});
assert.ok(shooterJava.includes('kV = 0.002120000000000;'));
assert.ok(shooterJava.includes('kP = 0.002400000000000;'));
const turretJava = formatTurretJavaPidf({
  gains: turretAutoRes.gains,
  softLimits: { minDeg: -170, maxDeg: 170 }
});
assert.ok(turretJava.includes('PIDFCoefficients pidfValue'));
assert.ok(turretJava.includes('CCW_F = ' + formatGain10(turretAutoRes.gains.ccwF)));
assert.ok(turretJava.includes('CW_F = ' + formatGain10(turretAutoRes.gains.cwF)));

console.log('Passed: shared configuration registry, live controls, telemetry version warning, read-only connect, watchdog, reconnect, missing telemetry, CSV, separate LUTs, Shooter Tune (Manual/Auto/1-4 Balls), Smart Graph Auto-Zoom, Turret Tune (Manual/Auto/Auto-Zoom), and Java PIDF Exporters.');
process.exit(0);

