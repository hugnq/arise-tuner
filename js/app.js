// ============================================================================
// js/app.js
// ARISE 39081 • FTC BIOBUZZ 2026–2027 Main SPA Orchestrator
// 10–12 Hz DOM Throttler • Dirty-Flag RAF Loop • Sessions • Theme • Shortcuts
// ============================================================================

import {generateJavaWebSocketStub} from './protocol.js?v=26';
import {PanelsBridge, TESTER_GROUP, SHOOTER_GROUP, INTAKE_GROUP, TURRET_GROUP, ARISE_SHOOTER_GROUP, MATCH_GROUP} from './panels-bridge.js?v=26';
import {mountMechanismTester} from './tester.js?v=26';
import { TelemetryStore, TELEMETRY_CHANNELS, tpsToRpm, rpmToTps } from './telemetry.js?v=26';
import { DualFlywheelSimulator } from './simulator.js?v=26';
import { TelemetryChart, TurretChart, LutChart, CompareChart, exportPortfolioPng } from './charts.js?v=26';
import { ShooterLUTManager, ROBOT_LUT_STORAGE_KEY } from './lut.js?v=26';
import {SESSIONS_KEY, LUTS, MAX_BACKUP_BYTES, createBackup, parseBackup, planImport, applyImport} from './backup.js?v=26';
import { analyzeVelocityResponse, recommendPidfGains, AutonomousShooterTuner, formatGain10, round10, scoreVelocityResponse, clampBallCount, fireCommandForBallCount, formatShooterJavaPidf, clampAutoTuneDurationSec } from './shooter-tuner.js?v=26';
import { analyzeTurretResponse, recommendTurretGains, AutonomousTurretTuner, scoreTurretResponse, formatTurretJavaPidf, clampTurretAutoDurationSec } from './turret-tuner.js?v=26';

const HUB_ADDRESS_KEY = 'arise39081_desktop_hub_v1';
const DEFAULT_HUB_ADDRESS = '192.168.43.1:8001';

/** The desktop app is hosted locally, while Panels remains on the Control Hub. */
function desktopHubAddress() {
  const input = document.getElementById('wsHostInput');
  const host = input.value.trim();
  try {
    const url = new URL(/^https?:\/\//i.test(host) ? host : 'http://' + host);
    if (!url.hostname || url.username || url.password) return null;
    url.protocol = 'http:';
    url.port = '8001';
    url.pathname = '/';
    url.search = '';
    url.hash = '';
    document.getElementById('nativePanelsLink').href = url.href;
    return url.host;
  } catch (_) { return null; }
}

function connectDesktopHub() {
  const host = desktopHubAddress();
  if (!host) return showToast('Enter a valid Control Hub address.', true);
  document.getElementById('wsHostInput').value = host;
  try { localStorage.setItem(HUB_ADDRESS_KEY, host); } catch (_) {}
  wsClient.connect(host);
}

const THEME_KEY = 'arise39081_theme_v3';
const GRAPH_DARK_KEY = 'arise39081_keep_graph_dark_v3';
const GRAPH_AUTO_ZOOM_KEY = 'arise39081_graph_auto_zoom_v1';
const TUNE_BALLS_KEY = 'arise39081_tune_balls_v1';
const COMPACT_HEADER_KEY = 'arise39081_compact_header_v1';
const SIDEBAR_WIDTH_KEY = 'arise39081_sidebar_width_v1';
const DOM_THROTTLE_MS = 85; // ~11.8 Hz numeric DOM updates

const MOTOR_PRESETS = {
  gobilda_6000: { label: 'goBILDA 5203 6000 RPM', tpr: 28.0 },
  gobilda_1620: { label: 'goBILDA 5203 1620 RPM', tpr: 103.8 },
  gobilda_1150: { label: 'goBILDA 5203 1150 RPM', tpr: 145.1 },
  rev_hd_bare:  { label: 'REV HD Hex Bare',       tpr: 28.0 },
  rev_hd_20:    { label: 'REV HD Hex 20:1',       tpr: 560.0 }
};

const DEFAULT_HUB_HARDWARE = {
  motors: ['flywheelLeft', 'flywheelRight', 'intakeMotor', 'transferMotor', 'liftMotor', 'frontLeft', 'frontRight', 'backLeft'],
  servos: ['turretServo', 'hoodServo', 'indexerGate', 'rampServo', 'blockerServo']
};

// ============================================================================
// APPLICATION STATE
// ============================================================================
const appState = {
  activePage: 'tune', // 'tune' | 'lut' | 'sessions'
  simMode: false,
  unitMode: 'tps', // 'tps' | 'rpm'
  tpr: 28.0,
  gearRatio: 1.0,
  maxRollRateDegPerSec: 18.0,
  controlMode: 'CUSTOM_SOFTWARE_PIDF',
  voltageComp: true,
  gains: {
    kS: 0.32, kV: 0.00215, kA: 0.00038,
    kP: 0.0024, kI: 0.0001, kD: 0.00012,
    kF: 11.8, iZone: 250, dAlpha: 0.25
  },
  lastKnownGoodGains: null,
  pendingRecGains: null,

  setpoints: {
    targetVel: 3300, // always stored internally in ticks/s
    hoodDeg: 42.5,
    turretDeg: 0.0,
    liftIn: 0.0,
    intakePower: 0.80,
    transferPower: 0.75
  },
  shooterRunning: false,
  stepTestHigh: false,
  lockVisionLut: false,
  autoEjectNectar: true,
  magSlots: [true, true, true, true],
  g407OverloadActive: false,

  softLimits: {
    hoodMin: 15, hoodMax: 72,
    turretMin: -170, turretMax: 170,
    liftMax: 14.0
  },

  stallGuard: {
    ampsThresh: 8.5,
    durationMs: 400,
    overStartMs: 0,
    tripped: false
  },

  hardware: {
    motors: [...DEFAULT_HUB_HARDWARE.motors],
    servos: [...DEFAULT_HUB_HARDWARE.servos]
  },

  lead: { vx: 0.0, vy: 0.8, omega: 0.0 },
  lutTestDistM: 2.40,
  sessions: [],
  compareIdA: '',
  compareIdB: ''
};

// Core subsystems
let store = new TelemetryStore();
const simulationLut = new ShooterLUTManager();
const robotLut = new ShooterLUTManager({
  storageKey: ROBOT_LUT_STORAGE_KEY,
  defaults: [
    {distanceM: 1.5, targetVel: 0, hoodDeg: 0, turretOffsetDeg: 0, tofSec: 0.5, notes: 'Enter measured values'},
    {distanceM: 3.0, targetVel: 0, hoodDeg: 0, turretOffsetDeg: 0, tofSec: 0.5, notes: 'Enter measured values'}
  ]
});
let lutMgr = robotLut;
const telemetryChart = new TelemetryChart(
  document.getElementById('telemetryCanvas'),
  document.getElementById('telemetryCanvasWrap'),
  document.getElementById('telemetryHud'),
  document.getElementById('telemetryTooltip')
);
const turretChart = new TurretChart(
  document.getElementById('turretCanvas'),
  document.getElementById('turretCanvasWrap'),
  document.getElementById('turretHud'),
  document.getElementById('turretTooltip')
);
const lutChart = new LutChart(
  document.getElementById('lutCanvas'),
  document.getElementById('lutCanvasWrap')
);
const compareChart = new CompareChart(
  document.getElementById('compareCanvas'),
  document.getElementById('compareCanvasWrap')
);

const sim = new DualFlywheelSimulator({
  onLog: (m) => appendLog(m),
  onAutoTuneStatus: (text, cls, detail) => {
    setSysIdStatus(text, cls);
    if (appState.simMode && cls === 'danger') {
      appState.shooterRunning = false;
      document.getElementById('sysidDetailText').textContent = detail || text;
      document.getElementById('tuneProgress').textContent = text;
      updateSimTuneControls(false);
    }
  },
  onAutoTuneComplete: (res) => handleAutoTuneComplete(res)
});

const wsClient = new PanelsBridge();
const mechanismView = mountMechanismTester(wsClient);
let simulationProfile = captureProfile();
let stepBase = null;
let liveInventory = '';
let robotTpr = NaN;
let previousRobotFrame = null;
let robotClockOffset = 0;
let robotSampleHz = NaN;
let lastVisionWrite = 0;
let lastHoodUserEdit = 0;
let lastTurretUserEdit = 0;
let lastRobotTuneState = '';
let rollbackMode = '';

function liveGainBindings(mode) {
  if (mode === 'CUSTOM_SOFTWARE_PIDF') return ['kS','kV','kA','kP','kI','kD','iZone','dAlpha']
    .map(key => [key,ARISE_SHOOTER_GROUP,key]);
  if (mode === 'SDK_HARDWARE_PIDF') return ['P','I','D','F']
    .map(key => ['k'+key,ARISE_SHOOTER_GROUP,'sdk'+key]);
  return ['P','I','D','F'].map(key => ['k'+key,SHOOTER_GROUP,'shooterPIDFCoefficients.'+key.toLowerCase()]);
}

let lastDomFlushMs = 0;
let toastTimer = null;

// ============================================================================
// UTILITIES: LOGGING, TOAST, CLIPBOARD, DOWNLOADS
// ============================================================================
function appendLog(msg) {
  const box = document.getElementById('tuneLogBox');
  if (!box) return;
  const ts = new Date().toLocaleTimeString();
  const line = document.createElement('div');
  line.textContent = `[${ts}] ${msg}`;
  box.prepend(line);
  while (box.childElementCount > 120) box.removeChild(box.lastChild);
}

function showToast(msg, isWarn = false) {
  const el = document.getElementById('toastEl');
  if (!el) return;
  el.textContent = msg;
  el.style.borderColor = isWarn ? 'var(--amber)' : 'var(--accent)';
  el.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

async function copyTextToClipboard(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMsg);
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast(okMsg);
  }
}

function downloadTextFile(filename, content, mime = 'text/plain') {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  // Phones may ask for confirmation before reading the file.
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
}

// Robot setpoints and simulation presets have different limits, feedback units and gains.
function captureProfile() {
  return JSON.parse(JSON.stringify({
    unitMode:appState.unitMode, tpr:appState.tpr, gearRatio:appState.gearRatio,
    controlMode:appState.controlMode, voltageComp:appState.voltageComp,
    gains:appState.gains, setpoints:appState.setpoints, softLimits:appState.softLimits,
    hardware:appState.hardware, lead:appState.lead, lutTestDistM:appState.lutTestDistM,
    autoEjectNectar:appState.autoEjectNectar, maxRollRateDegPerSec:appState.maxRollRateDegPerSec
  }));
}

function liveWrite(updates) {
  if (appState.simMode) return false;
  if (!wsClient.writeBatch(updates)) {
    showToast(wsClient.lastError, true);
    return false;
  }
  return true;
}

function robotWrite(group, values) {
  return liveWrite(Object.entries(values).map(([path,value]) => ({group,path,value})));
}

function targetRpm() {
  const maximum = Math.min(4000, Math.max(0, wsClient.getNumber(SHOOTER_GROUP, 'MAX_RPM', 4000)));
  return clampSoftLimit(tpsToRpm(appState.setpoints.targetVel, appState.tpr, appState.gearRatio), 0, maximum);
}

function updateLiveConfig(changed) {
  if (appState.simMode || !wsClient.ready) return;
  const did = (group,path) => !changed || changed.includes(wsClient.getField(group,path));
  const any = (group, paths) => paths.some(path => did(group,path));
  const sp = appState.setpoints;
  let syncSetpoints = false;

  if (any(SHOOTER_GROUP, ['MAX_RAISE_DEGREES','MAX_RPM']) ||
      any(TURRET_GROUP, ['MIN_NEG_DEG','MAX_POS_DEG'])) {
    const maximum = Math.min(18, Math.max(0, wsClient.getNumber(SHOOTER_GROUP,'MAX_RAISE_DEGREES',18)));
    appState.softLimits.hoodMin = 0;
    appState.softLimits.hoodMax = maximum;
    appState.softLimits.turretMin = Math.max(-200, wsClient.getNumber(TURRET_GROUP,'MIN_NEG_DEG',-200));
    appState.softLimits.turretMax = Math.min(300, wsClient.getNumber(TURRET_GROUP,'MAX_POS_DEG',300));
    document.getElementById('inHoodMin').value = 0;
    document.getElementById('inHoodMax').value = maximum;
    document.getElementById('inTurretMin').value = appState.softLimits.turretMin;
    document.getElementById('inTurretMax').value = appState.softLimits.turretMax;
    syncTurretLimitsUI();
    syncSetpoints = true;
  }
  if (any(TURRET_GROUP, ['pidfValue.p','pidfValue.i','pidfValue.d','pidfValue.f','CW_F','CCW_F','TURRET_TOLERANCE'])) {
    if (did(TURRET_GROUP,'pidfValue.p')) turretState.gains.kP = wsClient.getNumber(TURRET_GROUP,'pidfValue.p',turretState.gains.kP);
    if (did(TURRET_GROUP,'pidfValue.i')) turretState.gains.kI = wsClient.getNumber(TURRET_GROUP,'pidfValue.i',turretState.gains.kI);
    if (did(TURRET_GROUP,'pidfValue.d')) turretState.gains.kD = wsClient.getNumber(TURRET_GROUP,'pidfValue.d',turretState.gains.kD);
    if (did(TURRET_GROUP,'pidfValue.f')) turretState.gains.kF = wsClient.getNumber(TURRET_GROUP,'pidfValue.f',turretState.gains.kF);
    if (did(TURRET_GROUP,'CCW_F')) turretState.gains.ccwF = wsClient.getNumber(TURRET_GROUP,'CCW_F',turretState.gains.ccwF);
    if (did(TURRET_GROUP,'CW_F')) turretState.gains.cwF = wsClient.getNumber(TURRET_GROUP,'CW_F',turretState.gains.cwF);
    if (did(TURRET_GROUP,'TURRET_TOLERANCE')) turretState.gains.tolerance = wsClient.getNumber(TURRET_GROUP,'TURRET_TOLERANCE',turretState.gains.tolerance);
    syncTurretGainsUI();
    markTurretGainsDirty(false);
  }
  if (did(TESTER_GROUP,'shooterRPM')) {
    sp.targetVel = rpmToTps(wsClient.getNumber(TESTER_GROUP,'shooterRPM',0),appState.tpr,appState.gearRatio);
    syncSetpoints = true;
  }
  if (did(TESTER_GROUP,'shooterHoodDeg')) {
    sp.hoodDeg = wsClient.getNumber(TESTER_GROUP,'shooterHoodDeg',0);
    syncSetpoints = true;
  }
  if (did(TESTER_GROUP,'turretDegrees')) {
    sp.turretDeg = wsClient.getNumber(TESTER_GROUP,'turretDegrees',0);
    syncSetpoints = true;
  }
  if (any(TESTER_GROUP, ['intakeMode']) || did(INTAKE_GROUP,'DEFAULT_POWER')) {
    sp.intakePower = clampSoftLimit(wsClient.getNumber(INTAKE_GROUP,'DEFAULT_POWER',0),0,1);
    sp.transferPower = sp.intakePower;
    document.getElementById('slIntakePwr').value = sp.intakePower;
    document.getElementById('inIntakePwr').value = sp.intakePower;
    document.getElementById('slTransferPwr').value = sp.transferPower;
    document.getElementById('inTransferPwr').value = sp.transferPower;
  }
  if (did(TESTER_GROUP,'shooterOpenLoop')) {
    document.getElementById('liveShooterMode').value = wsClient.getBool(TESTER_GROUP,'shooterOpenLoop') ? 'POWER' : 'RPM';
  }
  if (did(TESTER_GROUP,'shooterPower')) document.getElementById('liveShooterPower').value = wsClient.getNumber(TESTER_GROUP,'shooterPower',0);
  if (syncSetpoints) syncSetpointInputsFromState();

  const nextMode = wsClient.get(ARISE_SHOOTER_GROUP,'controllerMode') || 'BANGBANG_PIDF';
  const modeChanged = did(ARISE_SHOOTER_GROUP,'controllerMode') && (!changed || nextMode !== appState.controlMode);
  if (modeChanged) {
    appState.controlMode = nextMode;
    document.getElementById('selControlMode').value = appState.controlMode;
    appState.lastKnownGoodGains = null;
    document.getElementById('btnRollbackGains').disabled = true;
    updateControlModeFieldStates();
  }
  if (did(ARISE_SHOOTER_GROUP,'voltageCompensation')) {
    appState.voltageComp = wsClient.getBool(ARISE_SHOOTER_GROUP,'voltageCompensation');
    document.getElementById('chkVoltComp').checked = appState.voltageComp;
    updateControlModeFieldStates();
  }
  let gainChanged = modeChanged;
  for (const gain of ['kS','kV','kA','iZone','dAlpha']) {
    if (modeChanged || did(ARISE_SHOOTER_GROUP,gain)) {
      appState.gains[gain] = wsClient.getNumber(ARISE_SHOOTER_GROUP,gain,0);
      gainChanged = true;
    }
  }
  if (appState.controlMode === 'CUSTOM_SOFTWARE_PIDF' && (modeChanged || did(ARISE_SHOOTER_GROUP,'kV'))) {
    appState.gains.kF = wsClient.getNumber(ARISE_SHOOTER_GROUP,'kV',0);
    gainChanged = true;
  }
  for (const [gain,group,path] of liveGainBindings(appState.controlMode)) {
    if (modeChanged || did(group,path)) {
      appState.gains[gain] = wsClient.getNumber(group,path,0);
      gainChanged = true;
    }
  }
  if (gainChanged) {
    syncGainsUI();
    markGainsDirty(false);
  }
  if (did(ARISE_SHOOTER_GROUP,'autoApplyRecommendation')) {
    document.getElementById('chkAutoApplyLive').checked = wsClient.getBool(ARISE_SHOOTER_GROUP,'autoApplyRecommendation');
  }
  if (did(ARISE_SHOOTER_GROUP,'maxTuneVoltage')) document.getElementById('inTuneVoltage').value = wsClient.getNumber(ARISE_SHOOTER_GROUP,'maxTuneVoltage',10);
  if (did(ARISE_SHOOTER_GROUP,'stallCurrentA')) {
    appState.stallGuard.ampsThresh = wsClient.getNumber(ARISE_SHOOTER_GROUP,'stallCurrentA',8.5);
    document.getElementById('inStallAmps').value = appState.stallGuard.ampsThresh;
  }
  if (did(ARISE_SHOOTER_GROUP,'stallDurationMs')) {
    appState.stallGuard.durationMs = wsClient.getNumber(ARISE_SHOOTER_GROUP,'stallDurationMs',400);
    document.getElementById('inStallMs').value = appState.stallGuard.durationMs;
  }
  if (did(MATCH_GROUP,'maxHiveRollRate')) {
    appState.maxRollRateDegPerSec = wsClient.getNumber(MATCH_GROUP,'maxHiveRollRate',18);
    document.getElementById('inRollRateThresh').value = appState.maxRollRateDegPerSec;
  }
  if (did(MATCH_GROUP,'requireHiveLock')) document.getElementById('chkHiveLock').checked = wsClient.getBool(MATCH_GROUP,'requireHiveLock');
  if (did(MATCH_GROUP,'alliance')) document.getElementById('selMatchAlliance').value = wsClient.get(MATCH_GROUP,'alliance') || 'RED';
  if (did(MATCH_GROUP,'audienceSide')) document.getElementById('selMatchSide').value = String(wsClient.getBool(MATCH_GROUP,'audienceSide'));
  if (did(MATCH_GROUP,'autoEjectNectar')) {
    appState.autoEjectNectar = wsClient.getBool(MATCH_GROUP,'autoEjectNectar');
    document.getElementById('chkAutoEjectNectar').checked = appState.autoEjectNectar;
  }
  if (did(MATCH_GROUP,'visionLutTracking')) {
    appState.lockVisionLut = wsClient.getBool(MATCH_GROUP,'visionLutTracking');
    document.getElementById('chkLockVisionLut').checked = appState.lockVisionLut;
  }
  updateLiveStatus();
}

function updateLiveStatus() {
  if (appState.simMode) return;
  const frame = wsClient.live ? wsClient.telemetry : null;
  const master = wsClient.getBool(TESTER_GROUP,'masterEnable');
  const emergency = wsClient.getBool(TESTER_GROUP,'emergencyStop');
  const masterButton = document.getElementById('btnMaster');
  masterButton.disabled = !wsClient.ready || !wsClient.getField(TESTER_GROUP,'masterEnable') ||
    (!master && (frame?.phase !== 'RUNNING' || emergency));
  masterButton.textContent = master ? 'Disable master' : 'Enable master';
  masterButton.className = master ? 'btn btn-amber sm' : 'btn btn-primary sm';
  document.getElementById('btnClearEmergency').disabled = !wsClient.ready || !emergency;
  document.getElementById('livePhase').textContent = !wsClient.ready ? 'Panels disconnected'
    : !frame ? (wsClient.versionMismatch ? 'Unsupported telemetry version' : 'Waiting for Combined Mechanism Testing')
    : emergency ? 'Emergency stop' : frame.lines?.[0]?.replace(/^Master: /,'') || frame.phase;
  document.getElementById('masterDot').className = 'status-dot' + (emergency ? ' fault' : frame && master ? ' armed' : '');
  document.getElementById('masterHint').textContent = !frame || frame.phase !== 'RUNNING'
    ? 'Center turret before INIT. Press START on Driver Station.' : wsClient.leaseActive
      ? 'Arise watchdog active' : 'Panels control ready';
  const show = (id, value, unit, digits) => {
    document.getElementById(id).textContent = Number.isFinite(value) ? value.toFixed(digits) + unit : '—';
  };
  show('liveRpm',frame?.actualRpm,' RPM',0);
  show('liveHood',frame?.hoodDeg,'°',1);
  show('liveTurret',frame?.turretDeg,'°',1);
  show('liveIntakeCurrent',frame?.intakeCurrent,' A',2);
  show('livePollen',frame?.pollenCount,' / 4',0);
  const ctrlShooterSt = document.getElementById('ctrlShooterStatus');
  const ctrlTurretSt = document.getElementById('ctrlTurretStatus');
  if (ctrlShooterSt) {
    const sLine = frame?.lines?.find(l => l.startsWith('Shooter: '))?.replace(/^Shooter:\s*/, '');
    ctrlShooterSt.textContent = 'Shooter/Hood: ' + (sLine || (wsClient.ready ? 'Waiting for OpMode' : 'Disconnected'));
  }
  if (ctrlTurretSt) {
    const tLine = frame?.lines?.find(l => l.startsWith('Turret: '))?.replace(/^Turret:\s*/, '');
    ctrlTurretSt.textContent = 'Turret: ' + (tLine || (wsClient.ready ? 'Waiting for OpMode' : 'Disconnected'));
  }
  document.getElementById('liveSampler').textContent = frame ?
    frame.phase + (Number.isFinite(robotSampleHz) ? ' · ' + robotSampleHz.toFixed(0) + ' Hz' : '') : 'Waiting';
  document.getElementById('transferStateBadge').textContent = frame?.intakeMode || 'IDLE';
  if (!appState.simMode) appState.shooterRunning = !!frame?.shooterActive;
  const running = !!frame && frame.phase === 'RUNNING' && master && !emergency;
  updateReadinessStepper({ connected: wsClient.ready, opModeRunning: !!frame && frame.phase === 'RUNNING', masterEnabled: master && !emergency, ready: running });
  const tuning = !!frame?.tune?.active || autoTuner.active;
  const manualRunning = manualTuneSession.active;
  document.getElementById('btnRunAutoTune').disabled = !running || tuning || manualRunning;
  document.getElementById('btnManualTuneRun').disabled = !running || tuning;
  document.getElementById('btnManualTuneStop').disabled = !manualRunning && !frame?.shooterActive;
  const turretTuning = turretAutoTuner.active;
  const elTmRun = document.getElementById('btnTurretManualRun');
  const elTaRun = document.getElementById('btnTurretAutoRun');
  const elTz = document.getElementById('btnTurretZero');
  const elTApply = document.getElementById('btnApplyTurretGains');
  const elRunTur = document.getElementById('btnRunTurret');
  const elStopTur = document.getElementById('btnStopTurret');
  if (elTmRun) elTmRun.disabled = !running || turretTuning;
  if (elTaRun) elTaRun.disabled = !running || turretTuning;
  if (elTz) elTz.disabled = !running || turretTuning;
  if (elTApply) elTApply.disabled = turretTuning || !wsClient.ready;
  if (elRunTur) elRunTur.disabled = !running || turretTuning;
  if (elStopTur) elStopTur.disabled = !wsClient.ready;
  document.getElementById('inTuneTargetVel').disabled = tuning;
  const maxLiveRpm = Math.floor(Math.min(4000, wsClient.getNumber(SHOOTER_GROUP,'MAX_RPM',4000)));
  const maxLiveTps = Math.round(rpmToTps(maxLiveRpm, appState.tpr, appState.gearRatio));
  document.getElementById('inTuneTargetVel').max = appState.unitMode === 'rpm' ? maxLiveRpm : maxLiveTps;
  document.getElementById('btnApplyGains').disabled = tuning || !wsClient.ready;
  document.getElementById('selControlMode').disabled = tuning || !wsClient.ready;
  document.getElementById('btnRunSysId').disabled = !running || tuning;
  document.getElementById('btnRunSafeStep').disabled = !running || tuning;
  document.getElementById('btnAbortTune').disabled = !tuning || !wsClient.ready;
  const hasManualRec = !!appState.pendingRecGains;
  const hasRobotRec = !!frame?.tune?.rec && !frame.tune.applied;
  document.getElementById('btnApplyRecommended').disabled = !wsClient.ready || tuning || (!hasManualRec && !hasRobotRec);
  syncShooterRollbackButtons(tuning || !wsClient.ready);
  document.getElementById('btnFire1').disabled = !running || tuning || !frame?.blockerAvailable || !!frame?.fireActive;
  document.getElementById('btnFire4').disabled = document.getElementById('btnFire1').disabled;
  document.getElementById('btnAbortBurst').disabled = !running || !frame?.fireActive && !frame?.ejectActive;
  document.getElementById('btnStripEject').disabled = !running || tuning;
  document.getElementById('btnRampInsert').disabled = !running || tuning || !frame?.rampAvailable;
  document.getElementById('btnRampNormal').disabled = document.getElementById('btnRampInsert').disabled;
  document.getElementById('liveFireStatus').textContent = !frame?.blockerAvailable
    ? 'Shot blocker unavailable. Start the tester with configured hardware.'
    : (frame.fireState || 'Idle') + (frame.estimatedShots ? ' · ' + frame.estimatedShots + ' estimated shots' : '');
  document.getElementById('btnSimHiveTip').disabled = true;
  document.getElementById('btnSimG407').disabled = true;
  document.getElementById('btnSimG408').disabled = true;
  document.getElementById('chkAutoEjectNectar').disabled = !wsClient.ready || !frame?.nectarAvailable;
  document.getElementById('txtLiftLimit').textContent = 'Extender is not configured on this robot';
  const manual = wsClient.getNumber(MATCH_GROUP,'manualPollenCount',-1);
  const count = manual >= 0 ? manual : frame?.pollenCount;
  if (Number.isFinite(count)) {
    appState.magSlots = [0,1,2,3].map(i=>i<count);
    renderMagazineSlots();
    document.getElementById('magCountBadge').textContent = count + ' / 4 ' + (manual >= 0 ? 'manual' : 'estimated');
  } else {
    appState.magSlots = [false,false,false,false];
    renderMagazineSlots();
    document.getElementById('magCountBadge').textContent = 'Count unknown';
  }
  if (frame?.tune) renderRobotTune(frame.tune);
  else if (!wsClient.ready) setSysIdStatus('Disconnected','danger');
}

function renderOpModes(message) {
  const select = document.getElementById('opModeSelect');
  const state = wsClient.activeOpMode?.status;
  const pending = wsClient.opModePending;
  const active = wsClient.activeOpMode?.opMode?.name;
  const wanted = state !== 'STOPPED' && active ? active : select.value || 'Combined Mechanism Testing';
  if (select.dataset.list !== JSON.stringify(wsClient.opModes)) {
    select.dataset.list = JSON.stringify(wsClient.opModes);
    select.replaceChildren(new Option('Select OpMode', ''));
    for (const mode of wsClient.opModes) select.add(new Option(`${mode.group ? mode.group + ' · ' : ''}${mode.name}`,mode.name));
    select.value = wanted;
  } else if (active && state !== 'STOPPED' && select.value !== active) select.value = active;
  const online = !!wsClient.sendMessage && !!state;
  select.disabled = !online || state !== 'STOPPED' || !!pending;
  document.getElementById('btnOpModeInit').disabled = !online || state !== 'STOPPED' || !!pending || !select.value;
  document.getElementById('btnOpModeStart').disabled = !online || state !== 'INIT' || !!pending;
  document.getElementById('btnOpModeStop').disabled = !online || (state === 'STOPPED' && pending !== 'INIT');
  const badge = document.getElementById('opModeStatus');
  badge.textContent = message || (pending ? `Waiting for ${pending}` : online ? `${state}${active && state !== 'STOPPED' ? ' · ' + active : ''}` : 'Offline');
  badge.className = 'badge ' + (pending ? 'warn' : state === 'RUNNING' ? 'ok' : 'neutral');
}

function renderRobotTune(tune) {
  const frame = wsClient.telemetry;
  const error = frame?.targetVel - (frame?.velL + frame?.velR) / 2;
  document.getElementById('tuneVelocityError').textContent = formatTuneVelErr(error);
  if (autoTuner.active || manualTuneSession.active || (appState.pendingRecSource === 'manual' && !tune.active)) {
    return;
  }
  const changed = lastRobotTuneState !== tune.state + tune.detail + tune.applied;
  lastRobotTuneState = tune.state + tune.detail + tune.applied;
  setSysIdStatus(tune.state === 'COMPLETE' ? (tune.applied ? 'Applied' : 'Fit ready') : tune.active ? 'Running' : tune.state,
    tune.active ? 'warn' : tune.state === 'COMPLETE' ? 'ok' : tune.state === 'FAILED' || tune.state === 'ABORTED' ? 'danger' : 'neutral');
  document.getElementById('sysidDetailText').textContent = tune.detail || 'No characterization run yet.';
  document.getElementById('sysidR2').textContent = Number.isFinite(tune.r2) ? 'R² = ' + tune.r2.toFixed(4) : 'R² = —';
  const gains = tune.active ? tune.trialGains : tune.rec;
  document.getElementById('tuneProgress').textContent = tune.active ? (tune.rawVoltage ? 'Characterizing · open loop' : `Closed-loop trial ${tune.trial || '—'}`) : tune.applied ? 'Converged · applied & saved' : tune.state;
  for (const [key,id] of [['kS','KS'],['kV','KV'],['kA','KA'],['kP','KP'],['kI','KI'],['kD','KD'],['kF','KF']]) {
    const value = gains?.[key];
    const recEl = document.getElementById('rec'+id);
    if (recEl) recEl.textContent = gainText(value);
    if (tune.active && Number.isFinite(value)) document.getElementById('in'+id).value = gainText(value);
  }
  if (tune.active && gains) document.getElementById('gainsSyncBadge').textContent = 'Trial gains';
  if (!tune.active && changed) {
    if (tune.applied && gains) {
      Object.assign(appState.gains, gains);
      if (tune.mode) appState.controlMode = tune.mode;
      document.getElementById('selControlMode').value = appState.controlMode;
      updateControlModeFieldStates();
    }
    syncGainsUI();
    markGainsDirty(false);
  }
  if (changed && tune.detail && tune.state !== 'IDLE') appendLog(tune.detail);
}

function renderVersionWarning() {
  const mismatch = wsClient.versionMismatch;
  document.getElementById('versionBanner').classList.toggle('hidden', appState.simMode || !mismatch);
  if (!mismatch) return;
  document.getElementById('versionReceived').textContent = mismatch.received;
  document.getElementById('versionExpected').textContent = mismatch.expected;
}

function onPanelsEvent(type, data) {
  if (type === 'opmode') {
    renderOpModes(data);
    updateLiveStatus();
  } else if (type === 'status') {
    if (!wsClient.ready) {
      previousRobotFrame = null;
      robotSampleHz = NaN;
    }
    updateConnectionUI(wsClient.status, data);
    lockMotionControls(!wsClient.ready);
    document.getElementById('linkLostBanner').classList.toggle('hidden', appState.simMode || wsClient.status !== 'STALE');
    store.dirty = true;
    renderOpModes();
  } else if (type === 'version') {
    renderVersionWarning();
    if (data) appendLog(`Telemetry ignored: hub sent version ${data.received}, dashboard expects ${data.expected}.`);
    updateLiveStatus();
  } else if (type === 'config') {
    updateLiveConfig();
  } else if (type === 'changes') {
    updateLiveConfig(data);
  } else if (type === 'telemetry' && !appState.simMode) {
    if (Number.isFinite(data.timestampMs)) {
      if (previousRobotFrame === null) {
        robotClockOffset = performance.now() - data.timestampMs;
        store.clear();
      }
      const delta = previousRobotFrame === null ? 0 : data.timestampMs - previousRobotFrame;
      if (previousRobotFrame !== null && delta <= 0) return;
      if (delta > 0 && delta < 2000) {
        const hz = 1000 / delta;
        robotSampleHz = Number.isFinite(robotSampleHz) ? 0.7 * robotSampleHz + 0.3 * hz : hz;
      }
      previousRobotFrame = data.timestampMs;
    }
    if (Number.isFinite(data.tpr) && data.tpr > 0 && data.tpr !== robotTpr) {
      robotTpr = data.tpr;
      appState.tpr = robotTpr;
      appState.gearRatio = 1;
      document.getElementById('inMotorTpr').value = robotTpr;
      document.getElementById('inGearRatio').value = 1;
      updateLiveConfig();
      updateMotorGeometryUI();
    }
    const inventory = JSON.stringify(data.hardware || {});
    if (inventory !== liveInventory) {
      liveInventory = inventory;
      appState.hardware = {motors:data.hardware?.motors || [], servos:data.hardware?.servos || []};
      renderHardwareList();
    }
    appState.shooterRunning = !!data.shooterActive;
    ingestTelemetryFrame({...data,timestampMs:Number.isFinite(data.timestampMs) ? data.timestampMs + robotClockOffset : performance.now(),live:true});
    // Only the page that already owns control may follow vision. Without the lease check,
    // merely connecting to an armed robot would write setpoints and take over control.
    if (wsClient.leaseActive && appState.lockVisionLut && data.hiveScorable && Number.isFinite(data.distM) &&
        data.masterEnable && !data.tune?.active && !data.fireActive && performance.now() - lastVisionWrite > 250) {
      const solution = lutMgr.solveMovingShot(data.distM,appState.lead.vx,appState.lead.vy,appState.lead.omega);
      const rpm = clampSoftLimit(tpsToRpm(solution.targetVel,appState.tpr,appState.gearRatio),0,
        Math.min(4000,wsClient.getNumber(SHOOTER_GROUP,'MAX_RPM',4000)));
      if (rpm > 0) {
        lastVisionWrite = performance.now();
        const hood = clampSoftLimit(solution.hoodDeg,0,appState.softLimits.hoodMax);
        const turret = clampSoftLimit(solution.turretLeadDeg,appState.softLimits.turretMin,appState.softLimits.turretMax);
        if (Math.abs(rpm - wsClient.getNumber(TESTER_GROUP,'shooterRPM',0)) > 5 ||
            Math.abs(hood - wsClient.getNumber(TESTER_GROUP,'shooterHoodDeg',0)) > .1 ||
            Math.abs(turret - wsClient.getNumber(TESTER_GROUP,'turretDegrees',0)) > .2) {
          wsClient.writeGroup(TESTER_GROUP,{shooterRPM:rpm,shooterHoodDeg:hood,turretDegrees:turret});
        }
      }
    }
    updateLiveStatus();
  }
}
wsClient.subscribe(onPanelsEvent);

// ============================================================================
// THEME & SPA NAVIGATION
// ============================================================================
function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
  const btn = document.getElementById('btnThemeToggle');
  if (btn) btn.textContent = t === 'dark' ? '☀ Light' : '☾ Dark';
  try { localStorage.setItem(THEME_KEY, t); } catch (_) { /* ignore */ }
  store.dirty = true;
  if (appState.activePage === 'lut') renderLutCanvas();
  if (appState.activePage === 'sessions') renderCompareView();
}

function setActivePage(pageId) {
  appState.activePage = pageId;
  document.querySelectorAll('.spa-page').forEach(p => {
    p.classList.toggle('active', p.id === `page-${pageId}`);
  });
  document.querySelectorAll('.spa-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.page === pageId);
  });
  requestAnimationFrame(() => {
    if (pageId === 'tune') {
      telemetryChart.resize();
      store.dirty = true;
    } else if (pageId === 'lut') {
      lutChart.resize();
      renderLutCanvas();
    } else if (pageId === 'sessions') {
      compareChart.resize();
      renderCompareView();
    }
  });
}

function setActiveSubtab(subId) {
  document.querySelectorAll('.subtab-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.subtab === subId);
  });
  document.querySelectorAll('.subtab-pane').forEach(p => {
    p.classList.toggle('active', p.id === `subtab-${subId}`);
  });
}

// ============================================================================
// CONNECTION, SIM MODE, ESTOP & MOTION LOCKOUT
// ============================================================================
function updateConnectionUI(status, detail) {
  const pill = document.getElementById('watchdogPill');
  const txt = document.getElementById('watchdogText');
  const btn = document.getElementById('btnWsConnect');

  if (appState.simMode) {
    pill.className = 'status-pill sim';
    txt.textContent = 'Sim Active';
  } else if (status === 'ONLINE') {
    pill.className = 'status-pill online';
    txt.textContent = 'Panels connected';
  } else if (status === 'STALE') {
    pill.className = 'status-pill stale';
    txt.textContent = 'STALE / LINK LOST';
  } else if (status === 'CONNECTING') {
    pill.className = 'status-pill';
    txt.textContent = detail || 'Connecting…';
  } else {
    pill.className = 'status-pill offline';
    txt.textContent = 'Offline';
  }
  btn.textContent = (status === 'ONLINE' || status === 'CONNECTING' || status === 'STALE') ? 'Disconnect' : 'Connect';
}

function lockMotionControls(locked) {
  document.querySelectorAll('.motion-ctl').forEach(el => {
    el.disabled = locked && !appState.simMode;
  });
  if (appState.simMode) document.getElementById('btnApplyRecommended').disabled = !appState.pendingRecGains;
  else updateLiveStatus();
}

function setAppMode(simulation) {
  if (appState.simMode && !simulation) simulationProfile = captureProfile();
  if (simulation) wsClient.stopOwnership();
  sim.estop();
  store = new TelemetryStore();
  previousRobotFrame = null;
  robotSampleHz = NaN;
  stepBase = null;
  appState.simMode = simulation;
  appState.shooterRunning = false;
  appState.lastKnownGoodGains = null;
  appState.pendingRecGains = null;
  appState.lockVisionLut = false;
  appState.g407OverloadActive = false;
  appState.stallGuard.overStartMs = 0;
  appState.stallGuard.tripped = false;
  document.body.dataset.mode = simulation ? 'sim' : 'live';
  mechanismView.setSimulation(simulation);
  lutMgr = simulation ? simulationLut : robotLut;
  document.getElementById('chkLockVisionLut').checked = false;
  document.getElementById('btnClearGhost').classList.add('hidden');
  document.getElementById('btnRollbackGains').disabled = true;
  document.getElementById('btnAbortTune').disabled = true;
  document.getElementById('btnApplyRecommended').disabled = true;
  const btn = document.getElementById('btnSimToggle');
  btn.textContent = simulation ? 'Simulation: ON' : 'Simulation: OFF';
  btn.classList.toggle('active-toggle', simulation);
  if (simulation) {
    Object.assign(appState, JSON.parse(JSON.stringify(simulationProfile)));
    sim.lastStepMs = performance.now();
    sim.setControlConfig(appState.controlMode, appState.voltageComp, appState.gains);
    sim.setPollenCount(getLoadedPollenCount());
    appendLog('Simulation enabled. Robot controls are separate.');
  } else {
    appState.controlMode = 'BANGBANG_PIDF';
    appState.voltageComp = true;
    appState.unitMode = 'rpm';
    appState.tpr = Number.isFinite(robotTpr) ? robotTpr : 28;
    appState.gearRatio = 1;
    appState.gains = {
      kP: 0.000082270545250,
      kI: 0.000000000000000,
      kD: 0.000028794690838,
      kF: 0.000204209537527,
      kS: 0, kV: 0, kA: 0, iZone: 0, dAlpha: 0
    };
    appState.setpoints = {targetVel:0,hoodDeg:0,turretDeg:0,liftIn:0,intakePower:0,transferPower:0};
    appState.softLimits = {hoodMin:0,hoodMax:18,turretMin:-200,turretMax:300,liftMax:0};
    appState.hardware = {motors:[],servos:[]};
    appState.lead = {vx:0,vy:0,omega:0};
    liveInventory = '';
    updateLiveConfig();
    appendLog('Live robot mode enabled.');
  }
  const pairs = [['HoodMin','hoodMin'],['HoodMax','hoodMax'],['TurretMin','turretMin'],['TurretMax','turretMax'],['LiftMax','liftMax']];
  for (const [suffix,key] of pairs) document.getElementById('in'+suffix).value = appState.softLimits[key];
  document.getElementById('inMotorTpr').value = appState.tpr;
  document.getElementById('inGearRatio').value = appState.gearRatio;
  document.getElementById('selControlMode').value = appState.controlMode;
  document.getElementById('chkVoltComp').checked = appState.voltageComp;
  document.getElementById('slIntakePwr').value = appState.setpoints.intakePower;
  document.getElementById('inIntakePwr').value = appState.setpoints.intakePower;
  document.getElementById('slIntakePwr').min = simulation ? -1 : 0;
  document.getElementById('inIntakePwr').min = simulation ? -1 : 0;
  document.getElementById('slTransferPwr').value = appState.setpoints.transferPower;
  document.getElementById('inTransferPwr').value = appState.setpoints.transferPower;
  document.getElementById('slTransferPwr').min = simulation ? -1 : 0;
  document.getElementById('inTransferPwr').min = simulation ? -1 : 0;
  document.getElementById('transferPowerLabel').textContent = simulation ? 'Transfer Pwr' : 'Transfer Pwr (shared)';
  document.getElementById('slLiftIn').disabled = !simulation;
  document.getElementById('inLiftIn').disabled = !simulation;
  for (const id of ['btnSimHiveTip','btnSimG407','btnSimG408','chkAutoEjectNectar']) {
    document.getElementById(id).disabled = !simulation;
  }
  document.getElementById('autoApplyLabel').textContent = 'Auto-apply individual SysId / Step tests';
  document.getElementById('chkAutoApplyLive').checked = simulation ? false : wsClient.getBool(ARISE_SHOOTER_GROUP,'autoApplyRecommendation');
  document.getElementById('chkAutoEjectNectar').checked = appState.autoEjectNectar;
  document.getElementById('sysidDetailText').textContent = 'No characterization run yet.';
  document.getElementById('sysidR2').textContent = 'R² = —';
  for (const id of ['KS','KV','KA','KP','KI','KD','KF']) document.getElementById('rec'+id).textContent = '—';
  setSysIdStatus('Idle','neutral');
  for (const [suffix,key] of [['Vx','vx'],['Vy','vy'],['Omega','omega']]) {
    document.getElementById('slLead'+suffix).value = appState.lead[key];
    document.getElementById('inLead'+suffix).value = appState.lead[key];
  }
  document.getElementById('slLutTestDist').value = appState.lutTestDistM;
  document.getElementById('btnEstop').textContent = simulation ? 'Stop simulation [Space]' : 'Stop all [Space]';
  document.getElementById('btnRunPrimTransfer').textContent = simulation ? 'Run Primary + Transfer' : 'Run intake / transfer';
  document.getElementById('btnReverseUnjam').textContent = simulation ? 'Reverse / Unjam' : 'Reverse intake';
  document.getElementById('kpiRecoveryLabel').textContent = simulation ? 'POLLEN Burst' : 'Velocity recovery';
  document.getElementById('kpiBurstLabel').textContent = simulation ? '4-Ball Burst Time' : '4-dip estimate';
  document.getElementById('kpiMotorDiffLabel').textContent = simulation ? 'Dual-Wheel Diff |L−R|' : 'Motor speed difference';
  for (const id of ['selMotorPreset','inMotorTpr','inGearRatio','inHoodMin','inLiftMax']) {
    document.getElementById(id).disabled = !simulation;
  }
  document.querySelectorAll('[data-unit]').forEach(b => b.classList.toggle('active',b.dataset.unit === appState.unitMode));
  telemetryChart.unitMode = appState.unitMode;
  TELEMETRY_CHANNELS.find(c => c.key === 'velL').label = simulation ? 'Vel L' : 'Top motor';
  TELEMETRY_CHANNELS.find(c => c.key === 'velR').label = simulation ? 'Vel R' : 'Bottom motor';
  TELEMETRY_CHANNELS.find(c => c.key === 'currL').label = simulation ? 'Curr L (A)' : 'Top current';
  TELEMETRY_CHANNELS.find(c => c.key === 'currR').label = simulation ? 'Curr R (A)' : 'Bottom current';
  initChannelStrip();
  syncGainsUI();
  updateControlModeFieldStates();
  updateMotorGeometryUI();
  renderHardwareList();
  renderMagazineSlots();
  lockMotionControls(!wsClient.ready);
  if (simulation) updateSimTuneControls(false);
  if (simulation) {
    document.getElementById('inTuneTargetVel').max = appState.unitMode === 'rpm'
      ? Math.round(tpsToRpm(5600, appState.tpr, appState.gearRatio))
      : 5600;
  }
  updateConnectionUI(wsClient.status);
  updateLiveStatus();
  document.getElementById('linkLostBanner').classList.toggle('hidden',simulation || wsClient.status !== 'STALE');
  renderVersionWarning();
  store.dirty = true;
}

function toggleSimMode() {
  setAppMode(!appState.simMode);
}

function triggerEmergencyStop() {
  appState.shooterRunning = false;
  appState.stepTestHigh = false;
  appState.stallGuard.overStartMs = 0;
  appState.stallGuard.tripped = false;
  document.getElementById('stallGuardBadge').textContent = 'ARMED';
  document.getElementById('stallGuardBadge').className = 'badge ok';
  document.getElementById('transferStateBadge').textContent = 'E-STOPPED';
  document.getElementById('transferStateBadge').className = 'badge danger';

  const sent = appState.simMode ? false : wsClient.writeGroup(TESTER_GROUP,{emergencyStop:true,masterEnable:false});
  if (autoTuner.active) autoTuner.abort('Emergency stop');
  if (manualTuneSession.active) stopManualTuneSession(false);
  if (turretAutoTuner.active) turretAutoTuner.abort('Emergency stop');
  if (turretManualSession.active) stopTurretManualSession(false);
  sim.estop();
  document.getElementById('btnAbortTune').disabled = true;
  appendLog(appState.simMode ? 'Simulation stopped.' : sent ? 'Emergency stop sent to Panels.' : 'Emergency stop could not be sent. Use Driver Station STOP.');
  showToast(appState.simMode ? 'Simulation stopped' : sent ? 'Emergency stop sent' : 'Use Driver Station STOP — Panels disconnected', true);
  store.dirty = true;
}

// ============================================================================
// TELEMETRY INGESTION, STALL GUARD & 10-12 HZ DOM THROTTLER
// ============================================================================
function ingestTelemetryFrame(frame) {
  store.pushFrame(frame);

  // Feed Manual Tune analyzer and Autonomous Auto-Tune loop with live velocity telemetry
  const latestVelAvg = store.latest.velAvg;
  const latestPower = Number.isFinite(frame.motorPower) ? frame.motorPower : (Number.isFinite(store.latest.motorPower) ? store.latest.motorPower : 0);
  const latestBattV = Number.isFinite(frame.battV) ? frame.battV : (Number.isFinite(store.latest.battV) ? store.latest.battV : 12.0);
  const frameTs = Number.isFinite(frame.timestampMs) ? frame.timestampMs : performance.now();

  if (manualTuneSession.active && Number.isFinite(latestVelAvg)) {
    feedManualTuneSample({
      timestampMs: frameTs,
      velAvg: latestVelAvg,
      motorPower: latestPower,
      battV: latestBattV
    });
  }
  if (autoTuner.active && Number.isFinite(latestVelAvg)) {
    autoTuner.feed({
      timestampMs: frameTs,
      velAvg: latestVelAvg,
      targetVel: autoTuner.targetVel,
      motorPower: latestPower,
      battV: latestBattV
    });
  }

  // Feed Turret Manual Tune & Autonomous Auto Tune with live turret telemetry
  const latestTurretDeg = store.latest.turretDeg;
  const latestTurretPower = store.latest.turretPower;
  if (turretManualSession.active && Number.isFinite(latestTurretDeg)) {
    feedTurretManualSample({
      timestampMs: frameTs,
      turretDeg: latestTurretDeg,
      turretPower: latestTurretPower,
      battV: latestBattV
    });
  }
  if (turretAutoTuner.active && Number.isFinite(latestTurretDeg)) {
    turretAutoTuner.feed({
      timestampMs: frameTs,
      turretDeg: latestTurretDeg,
      turretPower: latestTurretPower,
      battV: latestBattV
    });
  }

  // G408 Auto-Eject Opponent NECTAR safety trigger
  if (appState.simMode && frame.opponentNectarDetected && appState.autoEjectNectar) {
    sim.triggerEjectIntake();
    appendLog('G408 AUTO-EJECT triggered on opponent NECTAR detection!');
  }

  // Stall Guard: Current > threshold for > duration -> auto-cutoff
  const maxCurr = Math.max(frame.currL || 0, frame.currR || 0);
  const now = performance.now();
  if (appState.simMode && maxCurr > appState.stallGuard.ampsThresh) {
    if (appState.stallGuard.overStartMs === 0) {
      appState.stallGuard.overStartMs = now;
    } else if (!appState.stallGuard.tripped && (now - appState.stallGuard.overStartMs) >= appState.stallGuard.durationMs) {
      appState.stallGuard.tripped = true;
      document.getElementById('stallGuardBadge').textContent = 'TRIPPED!';
      document.getElementById('stallGuardBadge').className = 'badge danger';
      appendLog(`STALL GUARD TRIPPED: ${maxCurr.toFixed(1)}A > ${appState.stallGuard.ampsThresh}A for ${appState.stallGuard.durationMs}ms — cutting power!`);
      showToast(`STALL GUARD CUTOFF (${maxCurr.toFixed(1)}A)`, true);
      sim.estop();
      appState.shooterRunning = false;
    }
  } else {
    appState.stallGuard.overStartMs = 0;
  }

  // Optional Lock to Vision LUT (auto-tracks live Limelight distance + moving lead)
  if (appState.simMode && appState.lockVisionLut && frame.tagId > 0 && frame.distM > 0.4) {
    const sol = lutMgr.solveMovingShot(frame.distM, appState.lead.vx, appState.lead.vy, appState.lead.omega);
    const clampedHood = clampSoftLimit(sol.hoodDeg, appState.softLimits.hoodMin, appState.softLimits.hoodMax);
    const clampedTurret = clampSoftLimit(sol.turretLeadDeg, appState.softLimits.turretMin, appState.softLimits.turretMax);
    appState.setpoints.targetVel = Math.round(sol.targetVel);
    appState.setpoints.hoodDeg = Number(clampedHood.toFixed(1));
    appState.setpoints.turretDeg = Number(clampedTurret.toFixed(1));
    if (appState.simMode && appState.shooterRunning) {
      sim.setSetpoints({
        targetVel: appState.setpoints.targetVel,
        hoodDeg: appState.setpoints.hoodDeg,
        turretDeg: appState.setpoints.turretDeg
      });
    }
  }
}

function flushThrottledDOM(nowMs) {
  if (nowMs - lastDomFlushMs < DOM_THROTTLE_MS) return;
  lastDomFlushMs = nowMs;

  const d = store.latest;
  const activeFeed = appState.simMode || !!wsClient.live;
  flushTurretDOM(d, activeFeed);
  updateAutoTuneBanner(d);
  if (appState.simMode) {
    const errVal = appState.unitMode === 'rpm'
      ? tpsToRpm(d.error, appState.tpr, appState.gearRatio)
      : d.error;
    const errUnit = appState.unitMode === 'rpm' ? 'RPM' : 'tps';
    document.getElementById('tuneVelocityError').textContent = Number.isFinite(errVal)
      ? `${errVal >= 0 ? '+' : ''}${errVal.toFixed(1)} ${errUnit}`
      : '—';
    if (sim.autoTune) {
      document.getElementById('tuneProgress').textContent = sim.routine.type === 'SYSID' ? 'Characterizing · open loop' : `Closed-loop trial ${sim.autoTune.trial}`;
      if (sim.routine.type === 'SAFE_STEP') {
        for (const [key,suffix] of [['kP','KP'],['kI','KI'],['kD','KD'],['kF','KF'],['kS','KS'],['kV','KV'],['kA','KA']]) {
          const recEl = document.getElementById('rec'+suffix);
          if (recEl) recEl.textContent = gainText(sim.gains[key]);
          const inEl = document.getElementById('in'+suffix);
          if (inEl) inEl.value = gainText(sim.gains[key]);
        }
      }
    }
  }

  // Top bar Loop ms & Battery V (sag warning < 11.8V)
  document.getElementById('hdrLoopMs').textContent = activeFeed && Number.isFinite(d.loopMs) ? d.loopMs.toFixed(1) : '--';
  const battEl = document.getElementById('hdrBattV');
  const battPill = document.getElementById('hdrBattPill');
  battEl.textContent = activeFeed && Number.isFinite(d.battV) ? d.battV.toFixed(2) : '--';
  battPill.classList.toggle('batt-warn', activeFeed && d.battV > 1 && d.battV < 11.8);

  // Vision & Match-Safety Strip
  const liveFrame = !appState.simMode && wsClient.live ? wsClient.telemetry : null;
  document.getElementById('visTagId').textContent = liveFrame?.tagLabel || (activeFeed && d.tagId > 0 ? `#${Math.round(d.tagId)}` : '--');
  document.getElementById('visDistM').textContent = activeFeed && Number.isFinite(d.distM) && d.distM > 0 ? `${d.distM.toFixed(2)} m` : '-- m';
  document.getElementById('visTxDeg').textContent = activeFeed && Number.isFinite(d.txDeg) && (appState.simMode ? d.tagId > 0 : liveFrame?.tagLabel) ? `${d.txDeg.toFixed(1)}°` : '--°';
  document.getElementById('visRollDeg').textContent = activeFeed && Number.isFinite(d.rollDeg) && (appState.simMode ? d.tagId > 0 : liveFrame?.tagLabel) ? `${d.rollDeg.toFixed(1)}°` : '--°';
  const rollRate = appState.simMode ? d.rollRateDegPerSec : liveFrame?.rollRateDegPerSec;
  document.getElementById('visRollRate').textContent = activeFeed && Number.isFinite(rollRate) ? `(${rollRate.toFixed(0)}°/s)` : '(—°/s)';

  // Shoot Interlock Badge
  const requiresLock = wsClient.get(MATCH_GROUP,'requireHiveLock') !== 'false';
  const interlock = appState.simMode ? store.evaluateShootInterlock(appState.maxRollRateDegPerSec)
    : {scorable:!!liveFrame && (!!liveFrame.hiveScorable || !requiresLock),
      reason:!requiresLock ? 'BENCH MODE · HIVE LOCK OFF'
        : liveFrame?.hiveScorable ? 'READY · HIVE LOCK'
        : liveFrame?.tagLabel ? 'LOCKED · ' + (liveFrame.hiveState || 'HIVE MOVING') : 'LOCKED · NO HIVE TAG'};
  const ilBadge = document.getElementById('shootInterlockBadge');
  ilBadge.textContent = interlock.reason;
  ilBadge.className = 'interlock-badge ' + (interlock.scorable ? 'ready' : 'locked');

  // G407 POLLEN cap (4 max, 5+ = overload alert)
  const manualCount = !appState.simMode ? wsClient.getNumber(MATCH_GROUP,'manualPollenCount',-1) : -1;
  const pollenCnt = manualCount >= 0 ? manualCount : activeFeed ? Math.round(d.pollenCount) : appState.simMode ? getLoadedPollenCount() : NaN;
  const pollenEl = document.getElementById('visPollenBadge');
  const g407Flag = pollenCnt > 4 || appState.g407OverloadActive;
  pollenEl.textContent = !Number.isFinite(pollenCnt) ? '— / 4' :
    g407Flag ? `${Math.max(5, pollenCnt)} / 4 G407 OVERLOAD!` : `${pollenCnt} / 4`;
  pollenEl.classList.toggle('alert-danger', g407Flag);

  // G408 Opponent NECTAR sensor
  const nectarWrap = document.getElementById('nectarStripItem');
  const nectarTxt = document.getElementById('visNectarBadge');
  nectarWrap.classList.toggle('detected', d.opponentNectarDetected);
  nectarTxt.textContent = !appState.simMode && liveFrame?.opponentNectarDetected == null ? '—' :
    d.opponentNectarDetected ? 'DETECTED! EJECT' : 'CLEAR';

  // Mode readout
  document.getElementById('visControlMode').textContent = appState.controlMode === 'CUSTOM_SOFTWARE_PIDF' ? 'CUSTOM SW'
    : appState.controlMode === 'SDK_HARDWARE_PIDF' ? 'SDK HW' : 'BANGBANG PIDF';

  // Channel live readouts
  for (const ch of TELEMETRY_CHANNELS) {
    const valEl = document.getElementById(`chVal_${ch.key}`);
    if (!valEl) continue;
    if (!activeFeed) { valEl.textContent = '--'; continue; }
    const raw = d[ch.key];
    if (!Number.isFinite(raw)) { valEl.textContent = '—'; continue; }
    if (ch.unitType === 'vel') {
      const v = appState.unitMode === 'rpm' ? tpsToRpm(raw, appState.tpr, appState.gearRatio) : raw;
      valEl.textContent = v.toFixed(0);
    } else if (ch.unitType === 'pct') {
      valEl.textContent = raw.toFixed(1) + '%';
    } else if (ch.unitType === 'amp') {
      valEl.textContent = raw.toFixed(1) + 'A';
    } else if (ch.unitType === 'volt') {
      valEl.textContent = raw.toFixed(2) + 'V';
    } else {
      valEl.textContent = raw.toFixed(1);
    }
  }

  // KPI Strip (Row 1: Step Response, Row 2: POLLEN Burst)
  const st = store.step;
  const br = store.burst;
  const convV = (v) => appState.unitMode === 'rpm' ? tpsToRpm(v, appState.tpr, appState.gearRatio) : v;
  const uSuffix = appState.unitMode === 'rpm' ? ' RPM' : ' tps';

  document.getElementById('kpiRise').textContent = st.riseMs !== null ? `${Math.round(st.riseMs)} ms` : '-- ms';
  const overEl = document.getElementById('kpiOver');
  overEl.textContent = st.overshootPct !== null ? `${st.overshootPct.toFixed(1)} %` : '-- %';
  overEl.className = 'kpi-v tnum' + (st.overshootPct > 12 ? ' danger' : (st.overshootPct > 5 ? ' warn' : ''));
  document.getElementById('kpiSettle').textContent = st.settleMs !== null ? `${Math.round(st.settleMs)} ms` : '-- ms';
  document.getElementById('kpiSse').textContent = st.sse !== null ? `${convV(st.sse).toFixed(0)}${uSuffix}` : '--';

  document.getElementById('kpiBurstDrop').textContent = br.maxDropTps !== null ? `-${convV(br.maxDropTps).toFixed(0)}${uSuffix}` : '--';
  document.getElementById('kpiBurstRec').textContent = br.lastRecoveryMs !== null ? `${Math.round(br.lastRecoveryMs)} ms` : '-- ms';
  document.getElementById('kpiBurstTotal').textContent = br.fourBallTimeSec !== null ? `${br.fourBallTimeSec.toFixed(2)} s` : '-- s';
  document.getElementById('kpiSyncDiff').textContent = activeFeed && Number.isFinite(br.syncDiffTps) ? `${convV(br.syncDiffTps).toFixed(0)}${uSuffix}` : '--';

  // Update live currents in Hardware list if visible
  if (activeFeed && document.getElementById('subtab-hardware').classList.contains('active')) {
    const cL = document.getElementById('hwAmp_' + (appState.simMode ? 'flywheelLeft' : 'shooter1'));
    const cR = document.getElementById('hwAmp_' + (appState.simMode ? 'flywheelRight' : 'shooter2'));
    if (cL) { cL.textContent = Number.isFinite(d.currL) ? `${d.currL.toFixed(1)} A` : '—'; cL.classList.toggle('hot', d.currL > appState.stallGuard.ampsThresh * 0.8); }
    if (cR) { cR.textContent = Number.isFinite(d.currR) ? `${d.currR.toFixed(1)} A` : '—'; cR.classList.toggle('hot', d.currR > appState.stallGuard.ampsThresh * 0.8); }
    const intake = document.getElementById('hwAmp_intakeTransfer');
    if (intake) intake.textContent = Number.isFinite(wsClient.telemetry?.intakeCurrent) ? wsClient.telemetry.intakeCurrent.toFixed(1) + ' A' : '—';
  }
  if (!appState.simMode) updateLiveStatus();

  // Sync magazine slots visually in Sim mode as balls fire
  if (appState.simMode) {
    const cnt = Math.min(4, Math.max(0, Math.round(d.pollenCount)));
    for (let i = 0; i < 4; i++) {
      appState.magSlots[i] = i < cnt;
    }
    renderMagazineSlots();
  }

  // Sync vision-locked sliders visually
  if (appState.simMode && appState.lockVisionLut && activeFeed) {
    syncSetpointInputsFromState();
  }
}

// ============================================================================
// SOFT LIMITS, SETPOINTS & POLLEN MAGAZINE
// ============================================================================
function clampSoftLimit(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function getLoadedPollenCount() {
  return appState.magSlots.filter(Boolean).length;
}

function renderMagazineSlots() {
  const btns = document.querySelectorAll('#magSlots .mag-slot');
  let loaded = 0;
  btns.forEach((btn, idx) => {
    const on = Boolean(appState.magSlots[idx]);
    if (on) loaded++;
    btn.classList.toggle('loaded', on);
    btn.querySelector('small').textContent = on ? 'POLLEN' : 'EMPTY';
  });
  const badge = document.getElementById('magCountBadge');
  badge.textContent = appState.g407OverloadActive ? '5! G407' : `${loaded} Loaded`;
  badge.className = 'badge tnum ' + (appState.g407OverloadActive ? 'danger' : (loaded > 0 ? 'ok' : 'neutral'));
}

function updateSoftLimitBars() {
  const lim = appState.softLimits;
  const sp = appState.setpoints;

  // Hood bar
  const hoodPct = ((sp.hoodDeg - lim.hoodMin) / Math.max(1, lim.hoodMax - lim.hoodMin)) * 100;
  const barHood = document.getElementById('barHoodFill');
  barHood.style.width = `${clampSoftLimit(hoodPct, 0, 100)}%`;
  barHood.parentElement.className = 'soft-limit-bar' + (hoodPct <= 3 || hoodPct >= 97 ? ' at-limit' : (hoodPct <= 10 || hoodPct >= 90 ? ' near-limit' : ''));
  document.getElementById('txtHoodLimit').textContent = `Soft Limit: ${lim.hoodMin}° – ${lim.hoodMax}°`;

  // Turret cable-guard wrap bar
  const turPct = ((sp.turretDeg - lim.turretMin) / Math.max(1, lim.turretMax - lim.turretMin)) * 100;
  const barTur = document.getElementById('barTurretFill');
  barTur.style.width = `${clampSoftLimit(turPct, 0, 100)}%`;
  const nearWrap = turPct <= 6 || turPct >= 94;
  barTur.parentElement.className = 'soft-limit-bar' + (turPct <= 1 || turPct >= 99 ? ' at-limit' : (nearWrap ? ' near-limit' : ''));
  document.getElementById('txtTurretLimit').textContent = `Cable-Guard: ${lim.turretMin}° to +${lim.turretMax}°`;

  const wrapWarn = document.getElementById('turretWrapWarn');
  if (nearWrap) {
    wrapWarn.textContent = `⚠ Cable-Guard Wrap Limit (${lim.turretMin}°..+${lim.turretMax}°) — shortest-path unwind clamp active.`;
    wrapWarn.classList.remove('hidden');
  } else {
    wrapWarn.classList.add('hidden');
  }

  // Lift / Extender 18x24x29 in envelope bar
  const liftPct = (sp.liftIn / Math.max(0.5, lim.liftMax)) * 100;
  const barLift = document.getElementById('barLiftFill');
  barLift.style.width = `${clampSoftLimit(liftPct, 0, 100)}%`;
  barLift.parentElement.className = 'soft-limit-bar' + (liftPct >= 98 ? ' at-limit' : (liftPct >= 85 ? ' near-limit' : ''));
  document.getElementById('txtLiftLimit').textContent = `Envelope 18×24×29 in • ${sp.liftIn.toFixed(1)} / ${lim.liftMax.toFixed(1)} in`;
}

function syncSetpointInputsFromState() {
  const sp = appState.setpoints;
  const dispVel = appState.unitMode === 'rpm'
    ? Math.round(tpsToRpm(sp.targetVel, appState.tpr, appState.gearRatio))
    : Math.round(sp.targetVel);
  const slV = document.getElementById('slTargetVel');
  const maximumTps = appState.simMode ? 5600
    : rpmToTps(Math.min(4000, Math.max(0,wsClient.getNumber(SHOOTER_GROUP,'MAX_RPM',4000))),appState.tpr,appState.gearRatio);
  slV.max = appState.unitMode === 'rpm' ? Math.round(tpsToRpm(maximumTps, appState.tpr, appState.gearRatio)) : Math.round(maximumTps);
  slV.value = dispVel;
  document.getElementById('inTargetVel').value = dispVel;
  const tuneVelInput = document.getElementById('inTuneTargetVel');
  if (tuneVelInput) {
    tuneVelInput.max = slV.max;
    tuneVelInput.value = dispVel;
  }
  const unitTxt = appState.unitMode === 'rpm' ? '(RPM)' : '(ticks/s)';
  document.getElementById('lblTargetUnit').textContent = unitTxt;
  const tuneUnitEl = document.getElementById('lblTuneTargetUnit');
  if (tuneUnitEl) tuneUnitEl.textContent = unitTxt;

  const slHood = document.getElementById('slHoodDeg');
  const inHood = document.getElementById('inHoodDeg');
  slHood.min = appState.softLimits.hoodMin;
  slHood.max = appState.softLimits.hoodMax;
  inHood.min = appState.softLimits.hoodMin;
  inHood.max = appState.softLimits.hoodMax;
  if (document.activeElement !== slHood && document.activeElement !== inHood && performance.now() - lastHoodUserEdit > 400) {
    slHood.value = sp.hoodDeg;
    inHood.value = sp.hoodDeg;
  }

  const slTur = document.getElementById('slTurretDeg');
  const inTur = document.getElementById('inTurretDeg');
  slTur.min = appState.softLimits.turretMin;
  slTur.max = appState.softLimits.turretMax;
  inTur.min = appState.softLimits.turretMin;
  inTur.max = appState.softLimits.turretMax;
  if (document.activeElement !== slTur && document.activeElement !== inTur && performance.now() - lastTurretUserEdit > 400) {
    slTur.value = sp.turretDeg;
    inTur.value = sp.turretDeg;
  }

  document.getElementById('slLiftIn').max = appState.softLimits.liftMax;
  document.getElementById('slLiftIn').value = sp.liftIn;
  document.getElementById('inLiftIn').value = sp.liftIn;

  updateSoftLimitBars();
}

function pushSetpointsToRobot(includeTransfer = false) {
  if (appState.simMode && sim.autoTune) return;
  const sp = appState.setpoints;
  const payload = {
    targetVel: appState.shooterRunning ? sp.targetVel : 0,
    hoodDeg: sp.hoodDeg,
    turretDeg: sp.turretDeg,
    intakePower: includeTransfer ? sp.intakePower : 0,
    transferPower: includeTransfer ? sp.transferPower : 0
  };
  if (appState.simMode) sim.setSetpoints({ ...payload, enabled: appState.shooterRunning });
}

function handleFireRequest(count) {
  if (appState.simMode && sim.autoTune) return showToast('Auto tune is running.', true);
  if (!appState.simMode) {
    const frame = wsClient.live ? wsClient.telemetry : null;
    if (!frame || !frame.masterEnable || !frame.blockerAvailable) return showToast('Enable master and connect the shot blocker.',true);
    if (wsClient.getBool(MATCH_GROUP,'requireHiveLock') && !frame.hiveScorable) {
      return showToast('HIVE interlock is locked. Check camera and selected side.',true);
    }
    const manual = wsClient.getNumber(MATCH_GROUP,'manualPollenCount',-1);
    const available = manual >= 0 ? manual : frame.pollenCount;
    if (!Number.isFinite(available) || available < 1 || available > 4) return showToast('Select or estimate one to four pieces first.',true);
    if (targetRpm() <= 0) return showToast('Enter a shooter RPM target.',true);
    robotWrite(TESTER_GROUP,{shooterOpenLoop:false,shooterRPM:targetRpm(),shooterHoodDeg:appState.setpoints.hoodDeg,
      shooterEnable:true,shooterStop:false,fireCommand:count === 1 ? 'FIRE_ONE' : 'FIRE_FOUR'});
    return;
  }
  const interlock = store.evaluateShootInterlock(appState.maxRollRateDegPerSec);
  if (!interlock.scorable) {
    appendLog(`FIRE BLOCKED — ${interlock.reason}`);
    showToast(`Fire blocked: ${interlock.reason}`, true);
    return;
  }
  if (appState.g407OverloadActive || store.latest.pollenCount > 4) {
    appendLog('FIRE BLOCKED — G407 Overload (>4 elements). Purge excess first.');
    showToast('Blocked: G407 >4 elements', true);
    return;
  }
  if (!appState.shooterRunning) {
    appState.shooterRunning = true;
    pushSetpointsToRobot(false);
  }
  store.resetBurstMetrics();
  sim.fireBurst(count);
  appendLog(`FIRE_BURST (${count} POLLEN) dispatched.`);
}

// ============================================================================
// DUAL CONTROL MODE, GAINS & FLYWHEEL-SAFE SYSID
// ============================================================================
function updateControlModeFieldStates() {
  const isCustom = appState.controlMode === 'CUSTOM_SOFTWARE_PIDF';
  const isSdk = appState.controlMode === 'SDK_HARDWARE_PIDF';
  document.querySelectorAll('[data-custom-only="1"]').forEach(row => {
    row.classList.toggle('disabled-row', !isCustom);
    row.querySelectorAll('input').forEach(inp => { inp.disabled = !isCustom; });
  });
  document.querySelectorAll('[data-sdk-only="1"]').forEach(row => {
    row.classList.remove('disabled-row');
    row.querySelectorAll('input').forEach(inp => {
      inp.disabled = isCustom && inp.type === 'range';
      if (inp.type === 'number') inp.readOnly = isCustom;
    });
  });
  const chkVc = document.getElementById('chkVoltComp');
  chkVc.disabled = isSdk;
  document.getElementById('selControlMode').disabled = !appState.simMode && !wsClient.ready;
  document.getElementById('labelKF').textContent = isSdk ? 'kF (SDK)' : isCustom ? 'kF = kV' : 'kF';
  document.getElementById('gainUnits').textContent = isCustom ? '(volts / ticks/s)' : isSdk ? '(REV firmware units)' : '(motor power / RPM)';
  const kfSlider = document.getElementById('slKF');
  const kfInput = document.getElementById('inKF');
  kfSlider.max = isSdk ? Math.max(20,appState.gains.kF * 1.5) : Math.max(0.005,appState.gains.kF * 1.5);
  kfSlider.step = isSdk ? '0.05' : '0.000001';
  kfInput.step = '0.000000000000001';
  for (const [key,max,step] of [['KP',isSdk ? 30 : .02,isSdk ? .1 : .0001],
      ['KI',isSdk ? 5 : .005,isSdk ? .01 : .00005],['KD',isSdk ? 10 : .005,isSdk ? .01 : .00002]]) {
    const slider = document.getElementById('sl'+key);
    slider.max = max;
    slider.step = step;
    document.getElementById('in'+key).step = '0.000000000000001';
  }
  document.getElementById('wrapVoltComp').title = isCustom
    ? 'Scale motor output by V_nominal (12.0V) / V_batt'
    : 'Not supported in REV Hub firmware SDK_HARDWARE_PIDF';
  document.getElementById('lblVoltComp').textContent = !isSdk
    ? (appState.voltageComp ? 'Enabled (12.0V nom)' : 'Disabled') : 'N/A (Firmware SDK)';
}

function gainText(value) {
  return Number.isFinite(value) ? value.toFixed(15) : '—';
}

function renderActiveShooterPidf() {
  const g = appState.gains;
  const kfVal = appState.controlMode === 'CUSTOM_SOFTWARE_PIDF' ? (g.kV ?? g.kF) : g.kF;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = gainText(v); };
  set('activeKP', g.kP);
  set('activeKF', kfVal);
  set('activeKI', g.kI);
  set('activeKD', g.kD);
  const tag = document.getElementById('activeShooterModeTag');
  if (tag) {
    tag.textContent = appState.controlMode === 'CUSTOM_SOFTWARE_PIDF' ? 'CUSTOM'
      : appState.controlMode === 'SDK_HARDWARE_PIDF' ? 'SDK' : 'BANGBANG';
  }
}

function syncShooterRollbackButtons(forceDisabled = false) {
  const canRollback = !forceDisabled && (!!appState.lastKnownGoodGains || (!appState.simMode && !!wsClient.telemetry?.tune?.canRollback));
  for (const id of ['btnRollbackGains', 'btnShooterTuneRollback', 'btnShooterAutoRollback']) {
    const el = document.getElementById(id);
    if (el) el.disabled = !canRollback;
  }
}

function syncGainsUI() {
  if (appState.controlMode === 'CUSTOM_SOFTWARE_PIDF') appState.gains.kF = appState.gains.kV;
  const pairs = [
    ['kS', 'KS'], ['kV', 'KV'], ['kA', 'KA'],
    ['kP', 'KP'], ['kI', 'KI'], ['kD', 'KD'],
    ['kF', 'KF'], ['iZone', 'IZone'], ['dAlpha', 'DAlpha']
  ];
  for (const [key, idSuffix] of pairs) {
    const val = appState.gains[key];
    const sl = document.getElementById('sl' + idSuffix);
    const inp = document.getElementById('in' + idSuffix);
    if (sl && inp) {
      if (val > parseFloat(sl.max)) sl.max = val * 1.5;
      sl.value = val;
      inp.step = '0.000000000000001';
      inp.value = gainText(val);
    }
  }
  renderActiveShooterPidf();
}

function markGainsDirty(dirty) {
  const b = document.getElementById('gainsSyncBadge');
  b.textContent = dirty ? 'Unsaved' : 'Synced';
  b.className = 'badge ' + (dirty ? 'warn' : 'ok');
}

function applyGainsToRobot(sourceLabel = 'Manual Apply') {
  if (appState.simMode) {
    appState.lastKnownGoodGains = {...simulationProfile.gains};
    rollbackMode = simulationProfile.controlMode;
    sim.setControlConfig(appState.controlMode, appState.voltageComp, appState.gains);
    simulationProfile.gains = {...appState.gains};
    simulationProfile.controlMode = appState.controlMode;
    markGainsDirty(false);
  } else {
    const previous = {};
    const updates = [];
    for (const [gain,group,path] of liveGainBindings(appState.controlMode)) {
      previous[gain] = wsClient.getNumber(group,path,0);
      updates.push({group,path,value:appState.gains[gain]});
    }
    if (appState.controlMode !== wsClient.get(ARISE_SHOOTER_GROUP,'controllerMode')) {
      updates.unshift({group:TESTER_GROUP,path:'shooterEnable',value:false},
        {group:ARISE_SHOOTER_GROUP,path:'controllerMode',value:appState.controlMode});
    }
    if (appState.voltageComp !== wsClient.getBool(ARISE_SHOOTER_GROUP,'voltageCompensation')) {
      updates.push({group:ARISE_SHOOTER_GROUP,path:'voltageCompensation',value:appState.voltageComp});
    }
    if (!liveWrite(updates)) return;
    appState.lastKnownGoodGains = previous;
    rollbackMode = appState.controlMode;
  }
  syncShooterRollbackButtons(false);
  renderActiveShooterPidf();
  appendLog(sourceLabel + (appState.simMode ? ': simulation gains applied.' : ': shooter PIDF sent to Panels.'));
  showToast(appState.simMode ? 'Simulation gains applied' : 'PIDF update sent to Panels');
}

function rollbackGains() {
  if (!appState.simMode && wsClient.telemetry?.tune?.canRollback && wsClient.telemetry.tune.applied) {
    robotWrite(TESTER_GROUP,{tuneCommand:'ROLLBACK_RECOMMENDATION'});
    return;
  }
  if (!appState.lastKnownGoodGains) return;
  appState.gains = { ...appState.gains,...appState.lastKnownGoodGains };
  syncGainsUI();
  if (appState.simMode) {
    if (rollbackMode) appState.controlMode = rollbackMode;
    document.getElementById('selControlMode').value = appState.controlMode;
    updateControlModeFieldStates();
    sim.setControlConfig(appState.controlMode, appState.voltageComp, appState.gains);
    simulationProfile.gains = {...appState.gains};
    simulationProfile.controlMode = appState.controlMode;
  } else {
    if (rollbackMode !== appState.controlMode) return showToast('Restore gains in their original controller mode.',true);
    if (!liveWrite(liveGainBindings(appState.controlMode).map(([gain,group,path]) =>
      ({group,path,value:appState.gains[gain]})))) return;
  }
  markGainsDirty(false);
  appendLog('↺ Rollback restored last known-good gain profile.');
  showToast('Rolled back to previous gains');
}

function setSysIdStatus(text, cls) {
  const b = document.getElementById('sysidStatusBadge');
  b.textContent = text;
  b.className = 'badge ' + (cls || 'neutral');
}

// ============================================================================
// SHOOTER TUNE: MANUAL TUNE & AUTONOMOUS AUTO TUNE
// ============================================================================
let shooterTuneMode = 'manual'; // 'manual' | 'auto'
let shooterTuneBallCount = 1;   // 1..4 consecutive balls per tuning run

function setShooterTuneBallCount(count) {
  shooterTuneBallCount = clampBallCount(count);
  document.querySelectorAll('#tuneBallSelector .tune-ball-btn').forEach(btn => {
    const active = Number(btn.dataset.tuneBalls) === shooterTuneBallCount;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  const hint = document.getElementById('lblTuneBallsHint');
  if (hint) {
    hint.textContent = shooterTuneBallCount === 0
      ? '(No ball — dry spin)'
      : shooterTuneBallCount === 1 ? '(1 shot)' : `(${shooterTuneBallCount} consecutive)`;
  }
  try { localStorage.setItem(TUNE_BALLS_KEY, String(shooterTuneBallCount)); } catch (_) { /* ignore */ }
}

function triggerTuningBurst(count, nowMs, sourceLabel = 'Tune') {
  const n = clampBallCount(count);
  if (n === 0) return false;
  const target = appState.setpoints.targetVel;
  if (appState.simMode) {
    if (sim.pollenCount < n) {
      sim.setPollenCount(n);
      appState.magSlots = [0, 1, 2, 3].map(i => i < n);
      renderMagazineSlots();
    }
    sim.fireBurst(n, nowMs);
    store.triggerBurstTracker(target, n);
    appendLog(`[${sourceLabel}] Firing ${n} consecutive ball${n === 1 ? '' : 's'} (sim).`);
    return true;
  }
  const cmd = fireCommandForBallCount(n);
  const rpm = Math.round(tpsToRpm(target, appState.tpr, appState.gearRatio));
  const ok = robotWrite(TESTER_GROUP, {
    shooterOpenLoop: false,
    shooterRPM: rpm,
    shooterHoodDeg: clampSoftLimit(appState.setpoints.hoodDeg, 0, appState.softLimits.hoodMax),
    shooterEnable: true,
    shooterStop: false,
    fireCommand: cmd
  });
  if (ok) {
    store.triggerBurstTracker(target, n);
    appendLog(`[${sourceLabel}] Sent ${cmd} (${n} consecutive ball${n === 1 ? '' : 's'}) to Panels.`);
  }
  return ok;
}

const manualTuneSession = {
  active: false,
  startMs: 0,
  targetVel: 0,
  ballCount: 1,
  burstFired: false,
  burstFiredSec: 0,
  samples: [],
  lastAnalyzeMs: 0,
  lastMetrics: null,
  lastRec: null,
  userTouchedKI: false,
  userTouchedKD: false
};

function setShooterTuneMode(mode) {
  shooterTuneMode = mode === 'auto' ? 'auto' : 'manual';
  const btnManual = document.getElementById('btnModeManualTune');
  const btnAuto = document.getElementById('btnModeAutoTune');
  const paneManual = document.getElementById('panelManualTune');
  const paneAuto = document.getElementById('panelAutoTune');
  if (btnManual) {
    btnManual.classList.toggle('active', shooterTuneMode === 'manual');
    btnManual.setAttribute('aria-selected', String(shooterTuneMode === 'manual'));
  }
  if (btnAuto) {
    btnAuto.classList.toggle('active', shooterTuneMode === 'auto');
    btnAuto.setAttribute('aria-selected', String(shooterTuneMode === 'auto'));
  }
  if (paneManual) paneManual.classList.toggle('active', shooterTuneMode === 'manual');
  if (paneAuto) paneAuto.classList.toggle('active', shooterTuneMode === 'auto');
}

function readTuneTargetTps() {
  const input = document.getElementById('inTuneTargetVel');
  const val = Number(input?.value);
  if (!Number.isFinite(val) || val <= 0) return NaN;
  return appState.unitMode === 'rpm' ? rpmToTps(val, appState.tpr, appState.gearRatio) : val;
}

function formatTuneVelErr(tpsErr) {
  if (!Number.isFinite(tpsErr)) return '--';
  const val = appState.unitMode === 'rpm' ? tpsToRpm(tpsErr, appState.tpr, appState.gearRatio) : tpsErr;
  const unit = appState.unitMode === 'rpm' ? 'RPM' : 'tps';
  return `${val >= 0 ? '+' : ''}${val.toFixed(1)} ${unit}`;
}

function applyDirectGainsQuietly(nextGains) {
  Object.assign(appState.gains, nextGains);
  if (appState.controlMode === 'CUSTOM_SOFTWARE_PIDF') {
    appState.gains.kF = appState.gains.kV = round10(nextGains.kF ?? nextGains.kV ?? appState.gains.kV);
  }
  syncGainsUI();
  if (appState.simMode) {
    sim.setControlConfig(appState.controlMode, appState.voltageComp, appState.gains);
    simulationProfile.gains = { ...appState.gains };
    simulationProfile.controlMode = appState.controlMode;
    markGainsDirty(false);
  } else {
    const updates = liveGainBindings(appState.controlMode).map(([gain, group, path]) => ({
      group, path, value: appState.gains[gain]
    }));
    liveWrite(updates);
  }
}

function renderAutoTunePidfReadout(gains) {
  document.getElementById('autoKP').textContent = formatGain10(gains.kP);
  document.getElementById('autoKF').textContent = formatGain10(gains.kF);
  document.getElementById('autoKI').textContent = formatGain10(gains.kI);
  document.getElementById('autoKD').textContent = formatGain10(gains.kD);
}

const autoTuner = new AutonomousShooterTuner({
  onFireBurst: (ballCount, nowMs, iter) => {
    triggerTuningBurst(ballCount, nowMs, `Auto Tune Iter ${iter}`);
    document.getElementById('tuneProgress').textContent = `Iter ${iter} · firing ${ballCount} ball${ballCount === 1 ? '' : 's'} & measuring recovery…`;
  },
  onApplyGains: (nextGains, info) => {
    applyDirectGainsQuietly(nextGains);
    renderAutoTunePidfReadout(nextGains);
    const iterLabel = info?.finalBest ? 'Final Best' : `Iter ${info?.iteration ?? '?'}`;
    appendLog(`[Auto Tune ${iterLabel}] Applied kP=${formatGain10(nextGains.kP)}, kF=${formatGain10(nextGains.kF)}, kI=${formatGain10(nextGains.kI)}, kD=${formatGain10(nextGains.kD)}`);
  },
  onIteration: ({ iteration, maxIterations, metrics, recommendation, applied, confirming }) => {
    document.getElementById('autoTuneIter').textContent = `Iter ${iteration} / ${maxIterations}`;
    document.getElementById('atSse').textContent = formatTuneVelErr(metrics.steadyStateError);
    document.getElementById('atMae').textContent = `${metrics.meanAbsErrorPct.toFixed(2)}%`;
    document.getElementById('atOsc').textContent = `${metrics.oscillationPct.toFixed(2)}%`;
    document.getElementById('atOver').textContent = `${metrics.overshootPct.toFixed(1)}%`;
    document.getElementById('sysidDetailText').textContent = recommendation.diagnosis;
    document.getElementById('tuneProgress').textContent = confirming
      ? 'Confirming stable tracking…'
      : applied ? `Auto-applied update (${iteration}/${maxIterations})` : `Observing (${iteration}/${maxIterations})`;
    setSysIdStatus(confirming ? 'Confirming' : `Auto · Iter ${iteration}`, 'warn');
    renderAutoTunePidfReadout(autoTuner.currentGains);
  },
  onComplete: ({ converged, iterations, gains, metrics, detail }) => {
    renderAutoTunePidfReadout(gains);
    document.getElementById('autoTuneIter').textContent = `Done (${iterations} iter)`;
    document.getElementById('atSse').textContent = formatTuneVelErr(metrics.steadyStateError);
    document.getElementById('atMae').textContent = `${metrics.meanAbsErrorPct.toFixed(2)}%`;
    document.getElementById('atOsc').textContent = `${metrics.oscillationPct.toFixed(2)}%`;
    document.getElementById('atOver').textContent = `${metrics.overshootPct.toFixed(1)}%`;
    document.getElementById('tuneProgress').textContent = converged ? 'Converged · applied' : 'Completed · best applied';
    document.getElementById('sysidDetailText').textContent = detail;
    setSysIdStatus(converged ? 'Converged' : 'Applied', 'ok');

    // Stop flywheel safely after convergence while keeping the tuned gains active
    if (appState.simMode) {
      appState.shooterRunning = false;
      pushSetpointsToRobot(false);
      updateSimTuneControls(false);
    } else {
      robotWrite(TESTER_GROUP, { shooterEnable: false, shooterStop: true });
      updateLiveStatus();
    }
    appendLog(`[Auto Tune Complete] ${detail} | kP=${formatGain10(gains.kP)}, kF=${formatGain10(gains.kF)}, kI=${formatGain10(gains.kI)}, kD=${formatGain10(gains.kD)}`);
    showToast(converged ? 'Auto Tune converged & applied!' : 'Auto Tune finished — best gains applied');
  },
  onAbort: (reason) => {
    document.getElementById('tuneProgress').textContent = 'Aborted';
    document.getElementById('sysidDetailText').textContent = reason;
    setSysIdStatus('Aborted', 'danger');
    if (appState.simMode) {
      appState.shooterRunning = false;
      pushSetpointsToRobot(false);
      updateSimTuneControls(false);
    } else {
      robotWrite(TESTER_GROUP, { shooterEnable: false, shooterStop: true });
      updateLiveStatus();
    }
    appendLog(`[Auto Tune Aborted] ${reason}`);
  }
});

function renderManualTuneAnalysis(metrics, rec) {
  if (!metrics || !metrics.valid) return;
  document.getElementById('mtRise').textContent = metrics.riseTimeMs !== null ? `${Math.round(metrics.riseTimeMs)} ms` : '-- ms';
  document.getElementById('mtOver').textContent = `${metrics.overshootPct.toFixed(1)}%`;
  document.getElementById('mtSse').textContent = formatTuneVelErr(metrics.steadyStateError);
  document.getElementById('mtOsc').textContent = `${metrics.oscillationPct.toFixed(2)}%`;
  document.getElementById('manualTuneDiagnosis').textContent = rec.diagnosis;
  const score = scoreVelocityResponse(metrics);
  document.getElementById('manualTuneScore').textContent = metrics.converged
    ? 'Converged'
    : `MAE ${metrics.meanAbsErrorPct.toFixed(2)}%`;

  document.getElementById('recKP').textContent = formatGain10(rec.gains.kP);
  document.getElementById('recKF').textContent = formatGain10(rec.gains.kF);
  document.getElementById('recKI').textContent = formatGain10(rec.gains.kI);
  document.getElementById('recKD').textContent = formatGain10(rec.gains.kD);
  renderGainDiff('diffKP', appState.gains.kP, rec.gains.kP);
  renderGainDiff('diffKF', appState.controlMode === 'CUSTOM_SOFTWARE_PIDF' ? appState.gains.kV : appState.gains.kF, rec.gains.kF);
  renderGainDiff('diffKI', appState.gains.kI, rec.gains.kI);
  renderGainDiff('diffKD', appState.gains.kD, rec.gains.kD);
  if (rec.gains.kS !== undefined) document.getElementById('recKS').textContent = formatGain10(rec.gains.kS);
  if (rec.gains.kV !== undefined) document.getElementById('recKV').textContent = formatGain10(rec.gains.kV);
  if (rec.gains.kA !== undefined) document.getElementById('recKA').textContent = formatGain10(rec.gains.kA);

  if (!manualTuneSession.userTouchedKI) {
    document.getElementById('chkApplyKI').checked = !!rec.optionalUsed.kI;
  }
  if (!manualTuneSession.userTouchedKD) {
    document.getElementById('chkApplyKD').checked = !!rec.optionalUsed.kD;
  }

  appState.pendingRecGains = { ...rec.gains };
  appState.pendingRecSource = 'manual';
  document.getElementById('btnApplyRecommended').disabled = false;
  setSysIdStatus(metrics.converged ? 'Converged' : 'Recommendation Ready', metrics.converged ? 'ok' : 'warn');
  document.getElementById('manualTuneProgress').textContent = manualTuneSession.active
    ? `Analyzing live (${metrics.sampleCount} pts · score ${score.toFixed(2)})`
    : `Analysis ready (${metrics.sampleCount} pts)`;
}

function feedManualTuneSample({ timestampMs, velAvg, motorPower, battV }) {
  if (!manualTuneSession.active) return;
  if (manualTuneSession.samples.length === 0) manualTuneSession.startMs = timestampMs;
  const tSec = (timestampMs - manualTuneSession.startMs) / 1000.0;
  manualTuneSession.samples.push({
    tSec,
    vel: velAvg,
    targetVel: manualTuneSession.targetVel,
    power: motorPower,
    battV
  });
  // Keep rolling window up to 8 seconds so multi-ball bursts + recovery stay intact
  if (manualTuneSession.samples.length > 800) {
    manualTuneSession.samples.shift();
  }

  // When ballCount === 0 (No ball / dry spin), skip feeding/firing and run pure velocity tuning
  if (manualTuneSession.ballCount === 0) {
    if (tSec >= 1.2 && (timestampMs - manualTuneSession.lastAnalyzeMs) >= 300) {
      manualTuneSession.lastAnalyzeMs = timestampMs;
      const metrics = analyzeVelocityResponse(manualTuneSession.samples, manualTuneSession.targetVel);
      if (metrics.valid) {
        const rec = recommendPidfGains({
          metrics,
          currentGains: appState.gains,
          controlMode: appState.controlMode,
          iteration: 1
        });
        manualTuneSession.lastMetrics = metrics;
        manualTuneSession.lastRec = rec;
        renderManualTuneAnalysis(metrics, rec);
      }
    }
    return;
  }

  // Trigger the selected consecutive ball count (1–4) once flywheel spins up to target
  if (!manualTuneSession.burstFired) {
    const ready =
      (tSec >= 0.65 && velAvg >= manualTuneSession.targetVel * 0.85) ||
      tSec >= 1.25;
    if (ready) {
      manualTuneSession.burstFired = true;
      manualTuneSession.burstFiredSec = tSec;
      const n = manualTuneSession.ballCount;
      triggerTuningBurst(n, timestampMs, 'Manual Tune');
      document.getElementById('manualTuneProgress').textContent = `Firing ${n} consecutive ball${n === 1 ? '' : 's'} & measuring recovery…`;
    }
    return;
  }

  // Wait until the consecutive shots and post-shot recovery complete before analyzing
  const postBurstSec = tSec - manualTuneSession.burstFiredSec;
  const requiredPostBurstSec = manualTuneSession.ballCount * 0.28 + 1.05;
  if (postBurstSec >= requiredPostBurstSec && (timestampMs - manualTuneSession.lastAnalyzeMs) >= 300) {
    manualTuneSession.lastAnalyzeMs = timestampMs;
    const metrics = analyzeVelocityResponse(manualTuneSession.samples, manualTuneSession.targetVel);
    if (metrics.valid) {
      const rec = recommendPidfGains({
        metrics,
        currentGains: appState.gains,
        controlMode: appState.controlMode,
        iteration: 1
      });
      manualTuneSession.lastMetrics = metrics;
      manualTuneSession.lastRec = rec;
      renderManualTuneAnalysis(metrics, rec);
    }
  }
}

function startManualTuneSession() {
  const target = readTuneTargetTps();
  const maxTps = appState.simMode
    ? 5600
    : rpmToTps(Math.min(4000, wsClient.getNumber(SHOOTER_GROUP, 'MAX_RPM', 4000)), appState.tpr, appState.gearRatio);
  if (!Number.isFinite(target) || target <= 100 || target > maxTps + 1) {
    const maxDisp = appState.unitMode === 'rpm' ? Math.round(tpsToRpm(maxTps, appState.tpr, appState.gearRatio)) : Math.round(maxTps);
    return showToast(`Enter a Target Velocity between 100 and ${maxDisp} ${appState.unitMode === 'rpm' ? 'RPM' : 'ticks/s'}.`, true);
  }
  if (autoTuner.active) autoTuner.abort('Switched to Manual Tune');

  appState.setpoints.targetVel = target;
  syncSetpointInputsFromState();

  manualTuneSession.active = true;
  manualTuneSession.startMs = performance.now();
  manualTuneSession.targetVel = target;
  manualTuneSession.ballCount = shooterTuneBallCount;
  manualTuneSession.burstFired = false;
  manualTuneSession.burstFiredSec = 0;
  manualTuneSession.samples = [];
  manualTuneSession.lastAnalyzeMs = 0;
  manualTuneSession.lastMetrics = null;
  manualTuneSession.lastRec = null;
  manualTuneSession.userTouchedKI = false;
  manualTuneSession.userTouchedKD = false;

  store.paused = false;
  store.triggerStepTracker(target, store.latest.velAvg);

  if (appState.simMode) {
    appState.shooterRunning = true;
    pushSetpointsToRobot(false);
  } else {
    const rpm = Math.round(tpsToRpm(target, appState.tpr, appState.gearRatio));
    const ok = robotWrite(TESTER_GROUP, {
      shooterOpenLoop: false,
      shooterRPM: rpm,
      shooterHoodDeg: clampSoftLimit(appState.setpoints.hoodDeg, 0, appState.softLimits.hoodMax),
      shooterStop: false,
      shooterEnable: true
    });
    if (!ok) {
      manualTuneSession.active = false;
      return;
    }
  }

  document.getElementById('btnManualTuneStop').disabled = false;
  const bCount = manualTuneSession.ballCount;
  if (bCount === 0) {
    document.getElementById('manualTuneProgress').textContent = 'Dry spin (0 balls) — capturing velocity response…';
    document.getElementById('manualTuneDiagnosis').textContent = 'Running pure flywheel velocity test (no balls fed) — analysis will appear automatically…';
    appendLog(`[Manual Tune] Started dry-spin shooter test (0 balls) at Target Velocity=${Math.round(target)} ticks/s.`);
  } else {
    document.getElementById('manualTuneProgress').textContent = `Spinning up to fire ${bCount} consecutive ball${bCount === 1 ? '' : 's'}…`;
    document.getElementById('manualTuneDiagnosis').textContent = `Spinning up to Target Velocity — will fire ${bCount} ball${bCount === 1 ? '' : 's'} in sequence and analyze recovery automatically…`;
    appendLog(`[Manual Tune] Started shooter test at Target Velocity=${Math.round(target)} ticks/s (${bCount} consecutive ball${bCount === 1 ? '' : 's'}).`);
  }
  setSysIdStatus('Manual Testing', 'warn');
}

function stopManualTuneSession(stopFlywheel = true) {
  const wasActive = manualTuneSession.active;
  manualTuneSession.active = false;
  if (wasActive && manualTuneSession.samples.length >= 10) {
    const metrics = analyzeVelocityResponse(manualTuneSession.samples, manualTuneSession.targetVel);
    if (metrics.valid) {
      const rec = recommendPidfGains({
        metrics,
        currentGains: appState.gains,
        controlMode: appState.controlMode,
        iteration: 1
      });
      manualTuneSession.lastMetrics = metrics;
      manualTuneSession.lastRec = rec;
      renderManualTuneAnalysis(metrics, rec);
    }
  }
  if (stopFlywheel) {
    if (appState.simMode) {
      appState.shooterRunning = false;
      pushSetpointsToRobot(false);
    } else {
      robotWrite(TESTER_GROUP, { shooterEnable: false, shooterStop: true });
    }
  }
  document.getElementById('btnManualTuneStop').disabled = true;
  if (!manualTuneSession.lastRec) {
    document.getElementById('manualTuneProgress').textContent = 'Stopped';
    setSysIdStatus('Idle', 'neutral');
  }
}

function startAutonomousAutoTune() {
  const target = readTuneTargetTps();
  const maxTps = appState.simMode
    ? 5600
    : rpmToTps(Math.min(4000, wsClient.getNumber(SHOOTER_GROUP, 'MAX_RPM', 4000)), appState.tpr, appState.gearRatio);
  if (!Number.isFinite(target) || target <= 100 || target > maxTps + 1) {
    const maxDisp = appState.unitMode === 'rpm' ? Math.round(tpsToRpm(maxTps, appState.tpr, appState.gearRatio)) : Math.round(maxTps);
    return showToast(`Enter a Target Velocity between 100 and ${maxDisp} ${appState.unitMode === 'rpm' ? 'RPM' : 'ticks/s'}.`, true);
  }
  if (manualTuneSession.active) stopManualTuneSession(false);

  appState.setpoints.targetVel = target;
  syncSetpointInputsFromState();
  appState.lastKnownGoodGains = { ...appState.gains };
  document.getElementById('btnRollbackGains').disabled = false;
  appState.pendingRecGains = null;

  store.clear();
  store.paused = false;

  if (appState.simMode) {
    appState.shooterRunning = true;
    pushSetpointsToRobot(false);
    updateSimTuneControls(true);
  } else {
    const rpm = Math.round(tpsToRpm(target, appState.tpr, appState.gearRatio));
    const ok = robotWrite(TESTER_GROUP, {
      shooterOpenLoop: false,
      shooterRPM: rpm,
      shooterHoodDeg: clampSoftLimit(appState.setpoints.hoodDeg, 0, appState.softLimits.hoodMax),
      shooterStop: false,
      shooterEnable: true
    });
    if (!ok) return;
    document.getElementById('btnRunAutoTune').disabled = true;
    document.getElementById('btnAbortTune').disabled = false;
  }

  const tuneKI = !!document.getElementById('chkAutoTuneKI')?.checked;
  const tuneKD = !!document.getElementById('chkAutoTuneKD')?.checked;
  const durInput = document.getElementById('inAutoTuneDuration');
  const maxDurationSec = clampAutoTuneDurationSec(durInput?.value);
  if (durInput) durInput.value = maxDurationSec;
  autoTuner.start({
    targetVel: target,
    controlMode: appState.controlMode,
    initialGains: { ...appState.gains },
    nowMs: performance.now(),
    maxDurationSec,
    ballCount: shooterTuneBallCount,
    tuneKI,
    tuneKD
  });

  renderAutoTunePidfReadout(appState.gains);
  const modeDesc = shooterTuneBallCount === 0 ? 'dry spin · 0 balls' : `${shooterTuneBallCount}-ball burst`;
  document.getElementById('autoTuneIter').textContent = 'Iter 1 / 16';
  document.getElementById('tuneProgress').textContent = shooterTuneBallCount === 0 ? 'Dry spin (0 balls) · observing velocity…' : `Spinning up (${modeDesc})…`;
  document.getElementById('sysidDetailText').textContent = shooterTuneBallCount === 0
    ? `Autonomously tuning flywheel velocity at ${Math.round(target)} ticks/s (No ball — dry spin). Updates apply automatically.`
    : `Autonomously tuning PIDF at ${Math.round(target)} ticks/s with ${shooterTuneBallCount} consecutive ball${shooterTuneBallCount === 1 ? '' : 's'} per iteration. Updates apply automatically.`;
  setSysIdStatus('Auto · Iter 1', 'warn');
  appendLog(`[Auto Tune] Started autonomous tuning at Target Velocity=${Math.round(target)} ticks/s (${modeDesc}, ${appState.controlMode}).`);
}

function updateSimTuneControls(active) {
  for (const id of ['btnRunAutoTune','btnManualTuneRun','btnRunSysId','btnRunSafeStep','btnApplyGains','btnRollbackGains','selControlMode','inTuneTargetVel',
    'btnStepTest','btnSendSetpoints','btnFire1','btnFire4','btnRunPrimTransfer','btnReverseUnjam']) {
    const el = document.getElementById(id);
    if (el) el.disabled = active;
  }
  syncShooterRollbackButtons(active);
  document.getElementById('btnAbortTune').disabled = !active;
  document.getElementById('btnManualTuneStop').disabled = !manualTuneSession.active;
  document.getElementById('btnApplyRecommended').disabled = active || !appState.pendingRecGains;
}

function handleAutoTuneComplete(res) {
  updateSimTuneControls(false);
  appState.pendingRecGains = res.rec;
  appState.pendingRecSource = 'sysid';

  document.getElementById('sysidDetailText').textContent = res.detail;
  document.getElementById('sysidR2').textContent = res.r2 !== null ? `R² = ${res.r2.toFixed(4)}` : 'Step Fit';
  for (const suffix of ['KS','KV','KA','KP','KI','KD','KF']) {
    const el = document.getElementById('rec'+suffix);
    if (el) el.textContent = gainText(res.rec['k'+suffix[1]]);
  }

  const autoApply = document.getElementById('chkAutoApplyLive').checked;
  if (res.method === 'AUTO_TUNE') {
    document.getElementById('tuneProgress').textContent = 'Converged · applied';
    appState.shooterRunning = false;
    appState.controlMode = 'CUSTOM_SOFTWARE_PIDF';
    document.getElementById('selControlMode').value = appState.controlMode;
    updateControlModeFieldStates();
    applyRecommendedGains();
  } else if (autoApply) {
    applyRecommendedGains();
  } else {
    document.getElementById('btnApplyRecommended').disabled = false;
    appendLog(`Characterization complete (${res.detail}) — review values & click Apply Suggested PIDF.`);
    showToast('Characterization ready — click Apply Suggested PIDF');
  }
}

function applyRecommendedGains() {
  if (!appState.simMode && appState.pendingRecSource !== 'manual' && !appState.pendingRecGains) {
    robotWrite(TESTER_GROUP,{tuneCommand:'APPLY_RECOMMENDATION'});
    return;
  }
  if (!appState.pendingRecGains) return;
  // Always snapshot current gains before applying new recommended gains so Rollback restores immediately
  appState.lastKnownGoodGains = { ...appState.gains };
  rollbackMode = appState.controlMode;
  syncShooterRollbackButtons(false);

  const rec = appState.pendingRecGains;
  const applyKI = appState.pendingRecSource === 'manual' ? document.getElementById('chkApplyKI').checked : true;
  const applyKD = appState.pendingRecSource === 'manual' ? document.getElementById('chkApplyKD').checked : true;

  // Required: kP and kF (and kV = kF in Custom Software PIDF)
  if (Number.isFinite(rec.kP)) appState.gains.kP = round10(rec.kP);
  if (Number.isFinite(rec.kF)) {
    appState.gains.kF = round10(rec.kF);
    if (appState.controlMode === 'CUSTOM_SOFTWARE_PIDF') appState.gains.kV = appState.gains.kF;
  } else if (Number.isFinite(rec.kV) && appState.controlMode === 'CUSTOM_SOFTWARE_PIDF') {
    appState.gains.kV = round10(rec.kV);
    appState.gains.kF = appState.gains.kV;
  }
  if (Number.isFinite(rec.kS) && appState.controlMode === 'CUSTOM_SOFTWARE_PIDF') appState.gains.kS = round10(rec.kS);
  if (Number.isFinite(rec.kA) && appState.controlMode === 'CUSTOM_SOFTWARE_PIDF') appState.gains.kA = round10(rec.kA);

  // Optional: kI and kD
  if (applyKI && Number.isFinite(rec.kI)) appState.gains.kI = round10(rec.kI);
  if (applyKD && Number.isFinite(rec.kD)) appState.gains.kD = round10(rec.kD);

  syncGainsUI();
  applyGainsToRobot('Applied Suggested PIDF');

  // If Manual Tune is currently running, reset sample buffer (and re-fire if ballCount > 0) with new gains
  if (manualTuneSession.active) {
    manualTuneSession.samples = [];
    manualTuneSession.startMs = performance.now();
    manualTuneSession.burstFired = false;
    manualTuneSession.burstFiredSec = 0;
    manualTuneSession.lastAnalyzeMs = 0;
    manualTuneSession.ballCount = shooterTuneBallCount;
    document.getElementById('manualTuneProgress').textContent = shooterTuneBallCount === 0
      ? 'Applied — re-analyzing dry spin response…'
      : `Applied — firing ${shooterTuneBallCount} ball${shooterTuneBallCount === 1 ? '' : 's'} to re-analyze…`;
  } else {
    appState.pendingRecGains = null;
    document.getElementById('btnApplyRecommended').disabled = true;
  }
  setSysIdStatus('Applied', 'ok');
}

// ============================================================================
// DEDICATED TURRET TUNE WORKSPACE (MANUAL TUNE & AUTONOMOUS AUTO TUNE)
// ============================================================================
let activeTuneSubsystem = 'shooter'; // 'shooter' | 'turret'

const turretState = {
  mode: 'manual', // 'manual' | 'auto'
  gains: {
    kP: 0.002,
    kI: 0.0,
    kD: 0.0,
    kF: 0.0,
    ccwF: 0.175,
    cwF: 0.23,
    tolerance: 1.5
  },
  lastKnownGood: null,
  pendingRec: null,
  lastMetrics: null
};

const turretManualSession = {
  active: false,
  startMs: 0,
  targetDeg: 0,
  samples: [],
  lastAnalyzeMs: 0,
  userTouchedKI: false,
  userTouchedKD: false
};

function setTuneSubsystem(subsys) {
  activeTuneSubsystem = subsys === 'turret' ? 'turret' : 'shooter';
  const isTurret = activeTuneSubsystem === 'turret';
  const shooterWs = document.getElementById('shooterTuneWorkspace');
  const turretWs = document.getElementById('turretTuneWorkspace');
  const btnS = document.getElementById('btnSubsysShooter');
  const btnT = document.getElementById('btnSubsysTurret');
  const hint = document.getElementById('tuneSubsysHint');
  if (shooterWs) shooterWs.classList.toggle('hidden', isTurret);
  if (turretWs) turretWs.classList.toggle('hidden', !isTurret);
  if (btnS) {
    btnS.classList.toggle('active', !isTurret);
    btnS.setAttribute('aria-selected', String(!isTurret));
  }
  if (btnT) {
    btnT.classList.toggle('active', isTurret);
    btnT.setAttribute('aria-selected', String(isTurret));
  }
  if (hint) {
    hint.textContent = isTurret
      ? 'CRServo turret positional PIDF, directional static FF (CCW_F / CW_F) & soft-limit safety'
      : 'Dual-flywheel velocity PIDF & burst recovery';
  }
  if (isTurret) {
    syncTurretLimitsUI();
    syncTurretGainsUI();
    turretChart.resize();
  } else {
    telemetryChart.resize();
  }
  store.dirty = true;
}

function setTurretTuneMode(mode) {
  turretState.mode = mode === 'auto' ? 'auto' : 'manual';
  const isAuto = turretState.mode === 'auto';
  document.getElementById('btnTurretModeManual').classList.toggle('active', !isAuto);
  document.getElementById('btnTurretModeManual').setAttribute('aria-selected', String(!isAuto));
  document.getElementById('btnTurretModeAuto').classList.toggle('active', isAuto);
  document.getElementById('btnTurretModeAuto').setAttribute('aria-selected', String(isAuto));
  document.getElementById('panelTurretManual').classList.toggle('active', !isAuto);
  document.getElementById('panelTurretAuto').classList.toggle('active', isAuto);
}

function setTurretStatus(text, cls) {
  const b = document.getElementById('turretTuneStatusBadge');
  if (!b) return;
  b.textContent = text;
  b.className = 'badge ' + (cls || 'neutral');
}

function markTurretGainsDirty(dirty) {
  const b = document.getElementById('turretGainsSyncBadge');
  if (!b) return;
  b.textContent = dirty ? 'Unsaved' : 'Synced';
  b.className = 'badge ' + (dirty ? 'warn' : 'ok');
}

function syncTurretLimitsUI() {
  const minDeg = appState.softLimits.turretMin;
  const maxDeg = appState.softLimits.turretMax;
  const targetInp = document.getElementById('inTurretTuneTarget');
  if (targetInp) {
    targetInp.min = minDeg;
    targetInp.max = maxDeg;
    const cur = Number(targetInp.value);
    if (Number.isFinite(cur)) targetInp.value = clampSoftLimit(cur, minDeg, maxDeg);
  }
  const txt = document.getElementById('txtTurretTuneLimits');
  if (txt) txt.textContent = `Soft Limits: ${minDeg}° to +${maxDeg}° (Tol ±${turretState.gains.tolerance.toFixed(1)}°)`;
  turretChart.softLimits = { minDeg, maxDeg };
  turretChart.toleranceDeg = turretState.gains.tolerance;
  if (appState.simMode) sim.setTurretConfig(turretState.gains, { minDeg, maxDeg });
}

function syncTurretGainsUI() {
  const g = turretState.gains;
  const pairs = [
    ['kP', 'TurretKP', true],
    ['kI', 'TurretKI', true],
    ['kD', 'TurretKD', true],
    ['kF', 'TurretKF', true],
    ['ccwF', 'TurretCcwF', true],
    ['cwF', 'TurretCwF', true],
    ['tolerance', 'TurretTol', false]
  ];
  for (const [key, suf, isTenDec] of pairs) {
    const val = Number(g[key]) || 0;
    const sl = document.getElementById('sl' + suf);
    const inp = document.getElementById('in' + suf);
    if (sl) {
      if (val > parseFloat(sl.max)) sl.max = val * 1.5;
      sl.value = val;
    }
    if (inp) {
      inp.value = isTenDec ? formatGain10(val) : val.toFixed(1);
    }
  }
  turretChart.toleranceDeg = g.tolerance;
  const txt = document.getElementById('txtTurretTuneLimits');
  if (txt) txt.textContent = `Soft Limits: ${appState.softLimits.turretMin}° to +${appState.softLimits.turretMax}° (Tol ±${g.tolerance.toFixed(1)}°)`;
  renderActiveTurretPidf();
}

function renderActiveTurretPidf() {
  const g = turretState.gains;
  const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  set('activeTurretKP', formatGain10(g.kP));
  set('activeTurretCcwF', formatGain10(g.ccwF));
  set('activeTurretCwF', formatGain10(g.cwF));
  set('activeTurretKI', formatGain10(g.kI));
  set('activeTurretKD', formatGain10(g.kD));
  set('activeTurretTol', `${(Number(g.tolerance) || 1.5).toFixed(1)}°`);
}

function syncTurretRollbackButtons(forceDisabled = false) {
  const canRollback = !forceDisabled && !!turretState.lastKnownGood;
  for (const id of ['btnRollbackTurretGains', 'btnTurretTuneRollback', 'btnTurretAutoRollback']) {
    const el = document.getElementById(id);
    if (el) el.disabled = !canRollback;
  }
}

function applyTurretGainsToRobot(sourceLabel = 'Turret Manual Apply', quiet = false) {
  const g = turretState.gains;
  if (!quiet) {
    turretState.lastKnownGood = turretState.lastKnownGood || { ...g };
    syncTurretRollbackButtons(false);
  }
  if (appState.simMode) {
    sim.setTurretConfig(g, { minDeg: appState.softLimits.turretMin, maxDeg: appState.softLimits.turretMax });
    markTurretGainsDirty(false);
  } else {
    const updates = [
      { group: TURRET_GROUP, path: 'pidfValue.p', value: round10(g.kP) },
      { group: TURRET_GROUP, path: 'pidfValue.i', value: round10(g.kI) },
      { group: TURRET_GROUP, path: 'pidfValue.d', value: round10(g.kD) },
      { group: TURRET_GROUP, path: 'pidfValue.f', value: round10(g.kF) },
      { group: TURRET_GROUP, path: 'CCW_F', value: round10(g.ccwF) },
      { group: TURRET_GROUP, path: 'CW_F', value: round10(g.cwF) },
      { group: TURRET_GROUP, path: 'TURRET_TOLERANCE', value: Number(g.tolerance.toFixed(2)) }
    ];
    if (!liveWrite(updates)) return false;
    markTurretGainsDirty(false);
  }
  if (!quiet) {
    appendLog(`[${sourceLabel}] Turret gains applied: kP=${formatGain10(g.kP)}, CCW_F=${formatGain10(g.ccwF)}, CW_F=${formatGain10(g.cwF)}, kI=${formatGain10(g.kI)}, kD=${formatGain10(g.kD)}`);
    showToast(appState.simMode ? 'Simulation turret gains applied' : 'Turret PIDF sent to Panels');
  }
  return true;
}

function rollbackTurretGains() {
  if (!turretState.lastKnownGood) return;
  turretState.gains = { ...turretState.gains, ...turretState.lastKnownGood };
  syncTurretGainsUI();
  applyTurretGainsToRobot('Turret Rollback', false);
}

function commandTurretAngle(deg, enable = true) {
  const clamped = clampSoftLimit(Number(deg) || 0, appState.softLimits.turretMin, appState.softLimits.turretMax);
  appState.setpoints.turretDeg = clamped;
  if (appState.simMode) {
    sim.setTurretConfig(turretState.gains, { minDeg: appState.softLimits.turretMin, maxDeg: appState.softLimits.turretMax });
    sim.setTurretCommand({ targetDeg: clamped, enabled: enable });
    return true;
  }
  return robotWrite(TESTER_GROUP, {
    turretDegrees: clamped,
    turretStop: !enable,
    turretEnable: enable
  });
}

function renderTurretAutoReadout(gains) {
  document.getElementById('autoTurretKP').textContent = formatGain10(gains.kP);
  document.getElementById('autoTurretCcwF').textContent = formatGain10(gains.ccwF);
  document.getElementById('autoTurretCwF').textContent = formatGain10(gains.cwF);
  document.getElementById('autoTurretKI').textContent = formatGain10(gains.kI);
  document.getElementById('autoTurretKD').textContent = formatGain10(gains.kD);
  document.getElementById('autoTurretKF').textContent = formatGain10(gains.kF);
}

function renderTurretMetricsKPIs(metrics) {
  if (!metrics || !metrics.valid) return;
  turretState.lastMetrics = metrics;
  document.getElementById('tkpiRise').textContent = metrics.riseTimeMs !== null ? `${Math.round(metrics.riseTimeMs)} ms` : '-- ms';
  document.getElementById('tkpiOver').textContent = `${metrics.overshootDeg.toFixed(2)}° (${metrics.overshootPct.toFixed(1)}%)`;
  document.getElementById('tkpiSettle').textContent = metrics.settlingTimeMs !== null ? `${Math.round(metrics.settlingTimeMs)} ms` : '-- ms';
  document.getElementById('tkpiOsc').textContent = `${metrics.oscillationRmsDeg.toFixed(2)}°`;
}

function renderTurretManualAnalysis(metrics, rec) {
  if (!metrics || !metrics.valid) return;
  renderTurretMetricsKPIs(metrics);
  document.getElementById('tmtRise').textContent = metrics.riseTimeMs !== null ? `${Math.round(metrics.riseTimeMs)} ms` : '-- ms';
  document.getElementById('tmtOver').textContent = `${metrics.overshootDeg.toFixed(2)}°`;
  document.getElementById('tmtSse').textContent = `${metrics.steadyStateErrorDeg >= 0 ? '+' : ''}${metrics.steadyStateErrorDeg.toFixed(2)}°`;
  document.getElementById('tmtOsc').textContent = `${metrics.oscillationRmsDeg.toFixed(2)}°`;
  document.getElementById('turretManualDiagnosis').textContent = rec.diagnosis;
  const sc = scoreTurretResponse(metrics);
  document.getElementById('turretManualScore').textContent = metrics.converged
    ? 'Converged'
    : `MAE ${metrics.meanAbsErrorDeg.toFixed(2)}°`;

  document.getElementById('recTurretKP').textContent = formatGain10(rec.gains.kP);
  document.getElementById('recTurretCcwF').textContent = formatGain10(rec.gains.ccwF);
  document.getElementById('recTurretCwF').textContent = formatGain10(rec.gains.cwF);
  document.getElementById('recTurretKF').textContent = formatGain10(rec.gains.kF);
  document.getElementById('recTurretKI').textContent = formatGain10(rec.gains.kI);
  document.getElementById('recTurretKD').textContent = formatGain10(rec.gains.kD);
  renderGainDiff('diffTurretKP', turretState.gains.kP, rec.gains.kP);
  renderGainDiff('diffTurretCcwF', turretState.gains.ccwF, rec.gains.ccwF);
  renderGainDiff('diffTurretCwF', turretState.gains.cwF, rec.gains.cwF);
  renderGainDiff('diffTurretKI', turretState.gains.kI, rec.gains.kI);
  renderGainDiff('diffTurretKD', turretState.gains.kD, rec.gains.kD);

  if (!turretManualSession.userTouchedKI) {
    document.getElementById('chkApplyTurretKI').checked = !!rec.optionalUsed.kI;
  }
  if (!turretManualSession.userTouchedKD) {
    document.getElementById('chkApplyTurretKD').checked = !!rec.optionalUsed.kD;
  }

  turretState.pendingRec = { ...rec.gains };
  document.getElementById('btnApplyTurretRec').disabled = false;
  setTurretStatus(metrics.converged ? 'Converged' : 'Recommendation Ready', metrics.converged ? 'ok' : 'warn');
  document.getElementById('turretManualProgress').textContent = turretManualSession.active
    ? `Analyzing live (${metrics.sampleCount} pts · score ${sc.toFixed(2)})`
    : `Analysis ready (${metrics.sampleCount} pts)`;
}

function feedTurretManualSample({ timestampMs, turretDeg, turretPower, battV }) {
  if (!turretManualSession.active) return;
  if (turretManualSession.samples.length === 0) turretManualSession.startMs = timestampMs;
  const tSec = (timestampMs - turretManualSession.startMs) / 1000.0;
  turretManualSession.samples.push({
    tSec,
    angle: turretDeg,
    targetDeg: turretManualSession.targetDeg,
    power: turretPower,
    battV
  });
  if (turretManualSession.samples.length > 600) turretManualSession.samples.shift();
  if (tSec >= 1.1 && (timestampMs - turretManualSession.lastAnalyzeMs) >= 280) {
    turretManualSession.lastAnalyzeMs = timestampMs;
    const metrics = analyzeTurretResponse(
      turretManualSession.samples,
      turretManualSession.targetDeg,
      turretState.gains.tolerance
    );
    if (metrics.valid) {
      const rec = recommendTurretGains({
        metrics,
        currentGains: turretState.gains,
        iteration: 1
      });
      renderTurretManualAnalysis(metrics, rec);
    }
  }
}

function startTurretManualSession() {
  const raw = Number(document.getElementById('inTurretTuneTarget').value);
  const minDeg = appState.softLimits.turretMin;
  const maxDeg = appState.softLimits.turretMax;
  if (!Number.isFinite(raw)) return showToast('Enter a valid Target Angle (°).', true);
  const targetDeg = clampSoftLimit(raw, minDeg, maxDeg);
  document.getElementById('inTurretTuneTarget').value = targetDeg;

  if (turretAutoTuner.active) turretAutoTuner.abort('Switched to Manual Tune');
  if (!commandTurretAngle(targetDeg, true)) return;

  turretManualSession.active = true;
  turretManualSession.startMs = performance.now();
  turretManualSession.targetDeg = targetDeg;
  turretManualSession.samples = [];
  turretManualSession.lastAnalyzeMs = 0;
  turretManualSession.userTouchedKI = false;
  turretManualSession.userTouchedKD = false;
  store.paused = false;

  document.getElementById('btnTurretManualStop').disabled = false;
  document.getElementById('turretManualProgress').textContent = `Moving to ${targetDeg.toFixed(1)}° & capturing response…`;
  document.getElementById('turretManualDiagnosis').textContent = 'Analyzing turret slew, overshoot, and settling automatically…';
  setTurretStatus('Manual Testing', 'warn');
  appendLog(`[Turret Manual Tune] Moving turret to ${targetDeg.toFixed(1)}° (limits ${minDeg}°..+${maxDeg}°).`);
}

function stopTurretManualSession(stopHardware = true) {
  const wasActive = turretManualSession.active;
  turretManualSession.active = false;
  if (wasActive && turretManualSession.samples.length >= 10) {
    const metrics = analyzeTurretResponse(
      turretManualSession.samples,
      turretManualSession.targetDeg,
      turretState.gains.tolerance
    );
    if (metrics.valid) {
      const rec = recommendTurretGains({ metrics, currentGains: turretState.gains, iteration: 1 });
      renderTurretManualAnalysis(metrics, rec);
    }
  }
  if (stopHardware) commandTurretAngle(appState.setpoints.turretDeg, false);
  document.getElementById('btnTurretManualStop').disabled = true;
  if (!turretState.pendingRec) {
    document.getElementById('turretManualProgress').textContent = 'Stopped';
    setTurretStatus('Idle', 'neutral');
  }
}

function applyTurretRecommendedGains() {
  if (!turretState.pendingRec) return;
  // Always snapshot current turret gains before applying new recommended gains so Rollback works immediately
  turretState.lastKnownGood = { ...turretState.gains };
  syncTurretRollbackButtons(false);
  const rec = turretState.pendingRec;
  // Required primary gains: kP, ccwF, cwF
  if (Number.isFinite(rec.kP)) turretState.gains.kP = round10(rec.kP);
  if (Number.isFinite(rec.ccwF)) turretState.gains.ccwF = round10(rec.ccwF);
  if (Number.isFinite(rec.cwF)) turretState.gains.cwF = round10(rec.cwF);
  // Optional: kI, kD
  if (document.getElementById('chkApplyTurretKI').checked && Number.isFinite(rec.kI)) {
    turretState.gains.kI = round10(rec.kI);
  }
  if (document.getElementById('chkApplyTurretKD').checked && Number.isFinite(rec.kD)) {
    turretState.gains.kD = round10(rec.kD);
  }
  syncTurretGainsUI();
  applyTurretGainsToRobot('Turret Suggested Apply', false);
  setTurretStatus('Applied', 'ok');
  if (turretManualSession.active) {
    turretManualSession.samples = [];
    turretManualSession.startMs = performance.now();
    turretManualSession.lastAnalyzeMs = 0;
  } else {
    turretState.pendingRec = null;
    document.getElementById('btnApplyTurretRec').disabled = true;
  }
}

const turretAutoTuner = new AutonomousTurretTuner({
  onCommandTarget: (deg, iter) => {
    commandTurretAngle(deg, true);
    document.getElementById('turretAutoProgress').textContent = `Iter ${iter} · stepping to ${deg.toFixed(1)}°…`;
  },
  onApplyGains: (nextGains, info) => {
    Object.assign(turretState.gains, nextGains);
    syncTurretGainsUI();
    applyTurretGainsToRobot('Turret Auto Tune', true);
    renderTurretAutoReadout(turretState.gains);
    const lbl = info?.finalBest ? 'Final Best' : `Iter ${info?.iteration ?? '?'}`;
    appendLog(`[Turret Auto ${lbl}] Applied kP=${formatGain10(nextGains.kP)}, CCW_F=${formatGain10(nextGains.ccwF)}, CW_F=${formatGain10(nextGains.cwF)}, kI=${formatGain10(nextGains.kI)}, kD=${formatGain10(nextGains.kD)}`);
  },
  onIteration: ({ iteration, maxIterations, targetDeg, metrics, recommendation, applied, confirming }) => {
    renderTurretMetricsKPIs(metrics);
    document.getElementById('turretAutoIter').textContent = `Iter ${iteration} / ${maxIterations}`;
    document.getElementById('tatSse').textContent = `${metrics.steadyStateErrorDeg >= 0 ? '+' : ''}${metrics.steadyStateErrorDeg.toFixed(2)}°`;
    document.getElementById('tatOver').textContent = `${metrics.overshootDeg.toFixed(2)}°`;
    document.getElementById('tatOsc').textContent = `${metrics.oscillationRmsDeg.toFixed(2)}°`;
    document.getElementById('tatRise').textContent = metrics.riseTimeMs !== null ? `${Math.round(metrics.riseTimeMs)} ms` : '-- ms';
    document.getElementById('turretAutoDetail').textContent = recommendation.diagnosis;
    document.getElementById('turretAutoProgress').textContent = confirming
      ? 'Confirming opposite direction…'
      : applied ? `Auto-applied (${iteration}/${maxIterations}) @ ${targetDeg.toFixed(0)}°` : `Observing (${iteration}/${maxIterations})`;
    setTurretStatus(confirming ? 'Confirming' : `Auto · Iter ${iteration}`, 'warn');
    renderTurretAutoReadout(turretAutoTuner.currentGains);
  },
  onComplete: ({ converged, iterations, gains, metrics, detail }) => {
    renderTurretMetricsKPIs(metrics);
    renderTurretAutoReadout(gains);
    document.getElementById('turretAutoIter').textContent = `Done (${iterations} iter)`;
    document.getElementById('turretAutoProgress').textContent = converged ? 'Converged · applied' : 'Completed · best applied';
    document.getElementById('turretAutoDetail').textContent = detail;
    setTurretStatus(converged ? 'Converged' : 'Applied', 'ok');
    document.getElementById('btnTurretAutoRun').disabled = false;
    document.getElementById('btnTurretAutoAbort').disabled = true;
    document.getElementById('btnTurretManualRun').disabled = false;
    appendLog(`[Turret Auto Complete] ${detail}`);
    showToast(converged ? 'Turret Auto Tune converged & applied!' : 'Turret Auto Tune complete — best gains applied');
  },
  onAbort: (reason) => {
    commandTurretAngle(appState.setpoints.turretDeg, false);
    document.getElementById('turretAutoProgress').textContent = 'Aborted';
    document.getElementById('turretAutoDetail').textContent = reason;
    setTurretStatus('Aborted', 'danger');
    document.getElementById('btnTurretAutoRun').disabled = false;
    document.getElementById('btnTurretAutoAbort').disabled = true;
    document.getElementById('btnTurretManualRun').disabled = false;
    appendLog(`[Turret Auto Aborted] ${reason}`);
  }
});

function startTurretAutoTune() {
  const raw = Number(document.getElementById('inTurretTuneTarget').value);
  const minDeg = appState.softLimits.turretMin;
  const maxDeg = appState.softLimits.turretMax;
  if (!Number.isFinite(raw)) return showToast('Enter a valid Target Angle (°).', true);
  const targetDeg = clampSoftLimit(raw, minDeg, maxDeg);
  document.getElementById('inTurretTuneTarget').value = targetDeg;

  if (turretManualSession.active) stopTurretManualSession(false);
  turretState.lastKnownGood = { ...turretState.gains };
  syncTurretRollbackButtons(false);
  store.paused = false;

  const curDeg = Number.isFinite(store.latest.turretDeg) ? store.latest.turretDeg : 0;
  const tuneKI = !!document.getElementById('chkTurretAutoTuneKI')?.checked;
  const tuneKD = !!document.getElementById('chkTurretAutoTuneKD')?.checked;
  const tDurInput = document.getElementById('inTurretAutoTuneDuration');
  const maxDurationSec = clampTurretAutoDurationSec(tDurInput?.value);
  if (tDurInput) tDurInput.value = maxDurationSec;
  const started = turretAutoTuner.start({
    targetDeg,
    currentAngleDeg: curDeg,
    initialGains: { ...turretState.gains },
    toleranceDeg: turretState.gains.tolerance,
    softLimits: { minDeg, maxDeg },
    nowMs: performance.now(),
    maxDurationSec,
    tuneKI,
    tuneKD
  });
  if (!started) return;

  renderTurretAutoReadout(turretState.gains);
  document.getElementById('btnTurretAutoRun').disabled = true;
  document.getElementById('btnTurretAutoAbort').disabled = false;
  document.getElementById('btnTurretManualRun').disabled = true;
  document.getElementById('turretAutoIter').textContent = 'Iter 1 / 16';
  document.getElementById('turretAutoDetail').textContent = `Autonomously tuning turret around ${targetDeg.toFixed(1)}° (limits ${minDeg}°..+${maxDeg}°). Updates apply automatically.`;
  setTurretStatus('Auto · Iter 1', 'warn');
  appendLog(`[Turret Auto Tune] Started autonomous tuning toward ${targetDeg.toFixed(1)}°.`);
}

function flushTurretDOM(d, activeFeed) {
  const actual = d.turretDeg;
  const target = d.turretTargetDeg;
  const power = d.turretPower;
  const err = Number.isFinite(target) && Number.isFinite(actual) ? (target - actual) : NaN;
  const show = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  show('tkpiActual', activeFeed && Number.isFinite(actual) ? `${actual.toFixed(2)}°` : '-- °');
  show('tkpiTarget', activeFeed && Number.isFinite(target) ? `${target.toFixed(1)}°` : '-- °');
  show('tkpiError', activeFeed && Number.isFinite(err) ? `${err >= 0 ? '+' : ''}${err.toFixed(2)}°` : '-- °');
  show('tkpiPower', activeFeed && Number.isFinite(power) ? power.toFixed(3) : '--');
  show('turretLiveErr', activeFeed && Number.isFinite(err) ? `${err >= 0 ? '+' : ''}${err.toFixed(2)}°` : '—');
  show('turChValTarget', activeFeed && Number.isFinite(target) ? `${target.toFixed(1)}°` : '--');
  show('turChValActual', activeFeed && Number.isFinite(actual) ? `${actual.toFixed(2)}°` : '--');
  show('turChValError', activeFeed && Number.isFinite(err) ? `${err.toFixed(2)}°` : '--');
  show('turChValPower', activeFeed && Number.isFinite(power) ? power.toFixed(2) : '--');

  const fill = document.getElementById('barTurretTuneFill');
  if (fill && Number.isFinite(actual)) {
    const span = Math.max(1, appState.softLimits.turretMax - appState.softLimits.turretMin);
    const pct = clampSoftLimit(((actual - appState.softLimits.turretMin) / span) * 100, 0, 100);
    fill.style.width = `${pct.toFixed(1)}%`;
  }
  updateTurretCompass(actual, target);
}

// ============================================================================
// UI/UX POLISH HELPERS: STEPPER, BANNER, DIFFS, COMPASS, FOCUS, RESIZER, JAVA COPY
// ============================================================================
function renderGainDiff(elId, beforeVal, nextVal) {
  const el = document.getElementById(elId);
  if (!el) return;
  if (!Number.isFinite(beforeVal) || !Number.isFinite(nextVal)) {
    el.textContent = '';
    el.className = 'rec-diff';
    return;
  }
  const delta = nextVal - beforeVal;
  if (Math.abs(delta) < 1e-15) {
    el.textContent = 'unchanged';
    el.className = 'rec-diff diff-keep';
    return;
  }
  const pct = Math.abs(beforeVal) > 1e-9
    ? `${delta > 0 ? '+' : ''}${((delta / Math.abs(beforeVal)) * 100).toFixed(1)}%`
    : `${delta > 0 ? '+' : ''}${delta.toFixed(6)}`;
  el.textContent = `${delta > 0 ? '▲' : '▼'} ${pct} (was ${beforeVal.toFixed(6)})`;
  el.className = 'rec-diff ' + (delta > 0 ? 'diff-up' : 'diff-down');
}

function updateReadinessStepper({ connected, opModeRunning, masterEnabled, ready }) {
  const wrap = document.getElementById('liveReadinessStepper');
  if (!wrap) return;
  wrap.classList.toggle('hidden', !!ready || appState.simMode);
  const s1 = document.getElementById('readyStep1');
  const s2 = document.getElementById('readyStep2');
  const s3 = document.getElementById('readyStep3');
  const s4 = document.getElementById('readyStep4');
  const setStep = (el, state) => {
    if (!el) return;
    el.classList.toggle('done', state === 'done');
    el.classList.toggle('active', state === 'active');
  };
  setStep(s1, connected ? 'done' : 'active');
  setStep(s2, !connected ? '' : opModeRunning ? 'done' : 'active');
  setStep(s3, !opModeRunning ? '' : masterEnabled ? 'done' : 'active');
  setStep(s4, ready ? 'done' : '');
}

function updateAutoTuneBanner(d) {
  const banner = document.getElementById('autoTuneBanner');
  if (!banner) return;
  const shooterActive = autoTuner.active;
  const turretActive = turretAutoTuner.active;
  const active = shooterActive || turretActive;
  banner.classList.toggle('hidden', !active);
  if (!active) return;

  const tag = document.getElementById('autoTuneBannerTag');
  const title = document.getElementById('autoTuneBannerTitle');
  const errEl = document.getElementById('autoTuneBannerError');
  const bar = document.getElementById('autoTuneBannerBar');

  if (shooterActive) {
    const elapsedSec = Math.max(0, (performance.now() - autoTuner.startMs) / 1000.0);
    const pct = Math.max(4, Math.min(100, (elapsedSec / Math.max(5, autoTuner.maxDurationSec)) * 100));
    const bTxt = autoTuner.ballCount === 0 ? 'Dry spin (0 balls)' : `${autoTuner.ballCount}-ball burst`;
    tag.textContent = 'SHOOTER AUTO TUNE';
    title.textContent = `Iter ${autoTuner.iteration} · ${Math.min(autoTuner.maxDurationSec, elapsedSec).toFixed(0)}s / ${autoTuner.maxDurationSec}s · ${bTxt}`;
    errEl.textContent = `Live Error: ${formatTuneVelErr(d.error)}`;
    bar.style.width = `${pct.toFixed(0)}%`;
  } else {
    const elapsedSec = Math.max(0, (performance.now() - turretAutoTuner.startMs) / 1000.0);
    const pct = Math.max(4, Math.min(100, (elapsedSec / Math.max(5, turretAutoTuner.maxDurationSec)) * 100));
    const tErr = Number.isFinite(d.turretTargetDeg) && Number.isFinite(d.turretDeg)
      ? d.turretTargetDeg - d.turretDeg : NaN;
    tag.textContent = 'TURRET AUTO TUNE';
    title.textContent = `Iter ${turretAutoTuner.iteration} · ${Math.min(turretAutoTuner.maxDurationSec, elapsedSec).toFixed(0)}s / ${turretAutoTuner.maxDurationSec}s · target ${turretAutoTuner.stepTargetDeg.toFixed(0)}°`;
    errEl.textContent = `Live Error: ${Number.isFinite(tErr) ? (tErr >= 0 ? '+' : '') + tErr.toFixed(2) + '°' : '—'}`;
    bar.style.width = `${pct.toFixed(0)}%`;
  }
}

function updateTurretCompass(actualDeg, targetDeg) {
  const minDeg = appState.softLimits.turretMin;
  const maxDeg = appState.softLimits.turretMax;
  const cx = 90, cy = 62, r = 44;
  // BaseCRTurret convention: 0° = up (forward), +90° = left (CCW), -90° = right (CW)
  const polar = (deg, rad) => {
    const radAngle = (-90 - deg) * (Math.PI / 180);
    return [cx + rad * Math.cos(radAngle), cy + rad * Math.sin(radAngle)];
  };

  const arcEl = document.getElementById('turretCompassArc');
  if (arcEl) {
    const span = Math.max(10, Math.min(350, maxDeg - minDeg));
    const [x1, y1] = polar(maxDeg, r);
    const [x2, y2] = polar(minDeg, r);
    const largeArc = span > 180 ? 1 : 0;
    arcEl.setAttribute('d', `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`);
  }

  const setNeedle = (id, deg, len) => {
    const el = document.getElementById(id);
    if (!el || !Number.isFinite(deg)) return;
    const [x, y] = polar(deg, len);
    el.setAttribute('x2', x.toFixed(1));
    el.setAttribute('y2', y.toFixed(1));
  };
  setNeedle('turretNeedleActual', Number.isFinite(actualDeg) ? actualDeg : 0, 38);
  setNeedle('turretNeedleTarget', Number.isFinite(targetDeg) ? targetDeg : 0, 41);

  const ca = document.getElementById('compassActual');
  const ct = document.getElementById('compassTarget');
  const cl = document.getElementById('compassLimits');
  if (ca) ca.textContent = Number.isFinite(actualDeg) ? `${actualDeg.toFixed(1)}°` : '—';
  if (ct) ct.textContent = Number.isFinite(targetDeg) ? `${targetDeg.toFixed(1)}°` : '—';
  if (cl) cl.textContent = `Limits: ${minDeg}°..+${maxDeg}°`;
}

function setCompactHeader(enabled) {
  document.body.classList.toggle('compact-header', !!enabled);
  const btn = document.getElementById('btnCompactHeader');
  if (btn) {
    btn.classList.toggle('active-toggle', !!enabled);
    btn.textContent = enabled ? 'Expand Header' : 'Compact Header';
  }
  try { localStorage.setItem(COMPACT_HEADER_KEY, enabled ? '1' : '0'); } catch (_) {}
  setTimeout(() => { telemetryChart.resize(); turretChart.resize(); store.dirty = true; }, 30);
}

function setFocusGraph(enabled) {
  document.body.classList.toggle('focus-graph', !!enabled);
  const btn = document.getElementById('btnFocusGraph');
  if (btn) {
    btn.classList.toggle('active-toggle', !!enabled);
    btn.textContent = enabled ? '✕ Exit Focus' : '⛶ Focus Graph';
  }
  setTimeout(() => { telemetryChart.resize(); turretChart.resize(); store.dirty = true; }, 30);
}

function syncShooterPresetLabels() {
  document.querySelectorAll('#shooterVelPresets .preset-chip').forEach(btn => {
    const baseTps = Number(btn.dataset.shooterPreset);
    if (appState.unitMode === 'rpm') {
      btn.textContent = `${Math.round(tpsToRpm(baseTps, appState.tpr, appState.gearRatio))} RPM`;
    } else {
      btn.textContent = `${baseTps} tps`;
    }
  });
}

function bindResizableDividers() {
  document.querySelectorAll('.tune-resizer').forEach(handle => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      handle.classList.add('dragging');
      const onMove = (ev) => {
        const w = Math.max(320, Math.min(620, window.innerWidth - ev.clientX));
        document.documentElement.style.setProperty('--sidebar-w', `${Math.round(w)}px`);
        telemetryChart.resize();
        turretChart.resize();
        store.dirty = true;
      };
      const onUp = () => {
        handle.classList.remove('dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        const cur = getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w').trim();
        if (cur) { try { localStorage.setItem(SIDEBAR_WIDTH_KEY, cur); } catch (_) {} }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  });
}

function exportTurretPng() {
  const canvas = document.getElementById('turretCanvas');
  if (!canvas) return;
  const a = document.createElement('a');
  a.download = `ARISE39081_Turret_${new Date().toISOString().slice(0, 10)}.png`;
  a.href = canvas.toDataURL('image/png');
  a.click();
  showToast('Exported Turret Graph PNG');
}

function exportTurretCsv() {
  const idxs = store.getVisibleIndices(turretChart.windowSec);
  const rows = ['time_ms,target_deg,actual_deg,error_deg,turret_power,batt_v'];
  for (const k of idxs) {
    const t = store.t[k];
    const tgt = store.turretTargetDeg[k];
    const act = store.turretDeg[k];
    const err = Number.isFinite(tgt) && Number.isFinite(act) ? tgt - act : NaN;
    const pwr = store.turretPower[k];
    const bv = store.battV[k];
    const fmt = (v, d) => Number.isFinite(v) ? v.toFixed(d) : '';
    rows.push([fmt(t, 1), fmt(tgt, 2), fmt(act, 3), fmt(err, 3), fmt(pwr, 4), fmt(bv, 2)].join(','));
  }
  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `ARISE39081_Turret_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  showToast('Exported Turret Telemetry CSV');
}

async function copyPidfToClipboard(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Copied ${label} to clipboard`);
  } catch {
    showToast(`Could not access clipboard for ${label}`, true);
  }
}

// ============================================================================
// HARDWARE LIST & 8-SERVO LEGALITY CHECK
// ============================================================================
function renderHardwareList() {
  const list = document.getElementById('hwDeviceList');
  list.innerHTML = '';

  const servoCnt = appState.hardware.servos.length;
  const servoBadge = document.getElementById('servoLegalBadge');
  servoBadge.textContent = appState.simMode ? `Sim servos: ${servoCnt} / 8` : `Configured servos: ${servoCnt}`;
  servoBadge.className = 'badge tnum neutral';

  if (!appState.simMode && !appState.hardware.motors.length && !servoCnt) {
    list.textContent = 'Waiting for hardware inventory from Combined Mechanism Testing.';
    return;
  }

  appState.hardware.motors.forEach(name => {
    const row = document.createElement('div');
    row.className = 'hw-item';
    row.innerHTML = '<div><span class="hw-name"></span> <span class="hw-type">DcMotorEx</span></div><span class="hw-amps">—</span>';
    row.querySelector('.hw-name').textContent = name;
    row.querySelector('.hw-amps').id = 'hwAmp_' + name;
    list.appendChild(row);
  });

  appState.hardware.servos.forEach(name => {
    const row = document.createElement('div');
    row.className = 'hw-item';
    row.innerHTML = '<div><span class="hw-name"></span> <span class="hw-type">Servo / CRServo</span></div><span class="hw-type">PWM</span>';
    row.querySelector('.hw-name').textContent = name;
    list.appendChild(row);
  });
}

// ============================================================================
// PAGE 2: SHOOTER LUT TABLE, SPLINE VISUALIZER & MOVING-SHOT LEAD
// ============================================================================
function renderLutTable() {
  const tbody = document.getElementById('lutTableBody');
  const unitHdr = document.getElementById('lutVelUnitHdr');
  unitHdr.textContent = appState.unitMode === 'rpm' ? 'RPM' : 'ticks/s';
  tbody.innerHTML = '';

  lutMgr.rows.forEach((row, idx) => {
    const dispVel = appState.unitMode === 'rpm'
      ? Math.round(tpsToRpm(row.targetVel, appState.tpr, appState.gearRatio))
      : Math.round(row.targetVel);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input type="number" step="0.05" value="${row.distanceM.toFixed(2)}" data-field="distanceM" data-idx="${idx}" /></td>
      <td><input type="number" step="25" value="${dispVel}" data-field="targetVel" data-idx="${idx}" /></td>
      <td><input type="number" step="0.5" value="${row.hoodDeg.toFixed(1)}" data-field="hoodDeg" data-idx="${idx}" /></td>
      <td><input type="number" step="0.1" value="${row.turretOffsetDeg.toFixed(1)}" data-field="turretOffsetDeg" data-idx="${idx}" /></td>
      <td><input type="number" step="0.02" value="${row.tofSec.toFixed(2)}" data-field="tofSec" data-idx="${idx}" /></td>
      <td><input type="text" value="${escapeHtml(row.notes)}" data-field="notes" data-idx="${idx}" /></td>
      <td><button class="btn btn-outline xs" data-del-lut="${idx}" title="Remove row">×</button></td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll('input').forEach(inp => {
    inp.addEventListener('change', () => {
      const idx = Number(inp.dataset.idx);
      const field = inp.dataset.field;
      if (field === 'notes') {
        lutMgr.updateRow(idx, { notes: inp.value });
      } else {
        let num = parseFloat(inp.value);
        if (isNaN(num)) return;
        if (field === 'targetVel' && appState.unitMode === 'rpm') {
          num = rpmToTps(num, appState.tpr, appState.gearRatio);
        }
        lutMgr.updateRow(idx, { [field]: num });
        if (field === 'distanceM') renderLutTable();
      }
      renderLutCanvas();
      updateLeadCalculatorUI();
    });
  });

  tbody.querySelectorAll('[data-del-lut]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (lutMgr.deleteRow(Number(btn.dataset.delLut))) {
        renderLutTable();
        renderLutCanvas();
        updateLeadCalculatorUI();
      } else {
        showToast('At least 2 LUT rows required for interpolation.', true);
      }
    });
  });
}

function renderLutCanvas() {
  lutChart.render(lutMgr, {
    testDistM: appState.lutTestDistM,
    liveDistM: store.latest.distM,
    unitMode: appState.unitMode,
    tpr: appState.tpr,
    gearRatio: appState.gearRatio,
    keepDark: telemetryChart.keepDark
  });

  const sol = lutMgr.evaluate(appState.lutTestDistM);
  const velDisp = appState.unitMode === 'rpm'
    ? `${tpsToRpm(sol.targetVel, appState.tpr, appState.gearRatio).toFixed(0)} RPM`
    : `${sol.targetVel.toFixed(0)} tps`;
  document.getElementById('lblLutTestDist').textContent = `${appState.lutTestDistM.toFixed(2)} m`;
  document.getElementById('lutOutVel').textContent = velDisp;
  document.getElementById('lutOutHood').textContent = `${sol.hoodDeg.toFixed(1)}°`;
  document.getElementById('lutOutTurret').textContent = `${sol.turretOffsetDeg.toFixed(1)}°`;
  document.getElementById('lutOutTof').textContent = `${sol.tofSec.toFixed(2)} s`;
}

function updateLeadCalculatorUI() {
  const sol = lutMgr.solveMovingShot(
    appState.lutTestDistM,
    appState.lead.vx,
    appState.lead.vy,
    appState.lead.omega
  );
  const velDisp = appState.unitMode === 'rpm'
    ? `${tpsToRpm(sol.targetVel, appState.tpr, appState.gearRatio).toFixed(0)} RPM`
    : `${sol.targetVel.toFixed(0)} tps`;
  document.getElementById('leadEffDist').textContent = `${sol.effectiveDistM.toFixed(2)} m`;
  document.getElementById('leadTurretAngle').textContent = `${sol.turretLeadDeg >= 0 ? '+' : ''}${sol.turretLeadDeg.toFixed(1)}°`;
  document.getElementById('leadAdjVel').textContent = velDisp;
  document.getElementById('leadAdjHood').textContent = `${sol.hoodDeg.toFixed(1)}°`;
}

// ============================================================================
// PAGE 3: SESSIONS MANAGER & BIOBUZZ 2026+ PORTFOLIO EXPORTER
// ============================================================================
function loadSessionsFromStorage() {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) appState.sessions = parsed;
    }
  } catch (_) { /* ignore */ }
}

function persistSessions() {
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(appState.sessions));
    return true;
  } catch (_) { return false; }
}

// ---- Move saved data between addresses. Changes browser storage only, never the robot. ----
let pendingBackup = null;

function showBackupPanel(title, lines, {choices = [], confirm = false} = {}) {
  document.getElementById('backupTitle').textContent = title;
  const item = line => { const li = document.createElement('li'); li.textContent = line; return li; };
  document.getElementById('backupDetails').replaceChildren(...lines.map(item));
  document.getElementById('backupChoices').replaceChildren(...choices.map(name => {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.dataset.replaceLut = name;
    label.append(box, ` Replace my ${LUTS[name].label} with the one in the file`);
    return label;
  }));
  document.getElementById('btnBackupConfirm').classList.toggle('hidden', !confirm);
  document.getElementById('btnBackupClose').textContent = confirm ? 'Cancel' : 'Close';
  const panel = document.getElementById('backupPanel');
  panel.classList.remove('hidden');
  panel.scrollIntoView({block:'nearest'});
}

function closeBackupPanel() {
  pendingBackup = null;
  document.getElementById('backupPanel').classList.add('hidden');
}

function describeImport(report, done) {
  const names = list => `${list.length}${list.length ? ' (' + list.slice(0, 5).join(', ') + (list.length > 5 ? ', …' : '') + ')' : ''}`;
  const lines = [`Snapshots ${done ? 'added' : 'to add'}: ${names(report.added)}`];
  if (report.copied.length) lines.push(`Same id but different content, ${done ? 'added' : 'to add'} as copies: ${names(report.copied)}`);
  if (report.skipped.length) lines.push(`Already here, skipped: ${names(report.skipped)}`);
  const lut = {
    absent:'not in the file', same:'already identical, skipped', added:done ? 'added' : 'will be added', replaced:'replaced',
    kept:done ? 'skipped, yours was kept' : 'different from yours; yours is kept unless you tick the box below'
  };
  for (const [name, {label}] of Object.entries(LUTS)) lines.push(`${label}: ${lut[report.luts[name]]}`);
  return lines;
}

function exportBackup() {
  try {
    const {backup, warnings} = createBackup(localStorage, appState.sessions);
    const tables = Object.keys(LUTS).filter(name => backup.luts[name]);
    const name = `arise-backup-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.json`;
    downloadTextFile(name, JSON.stringify(backup, null, 1), 'application/json');
    showBackupPanel('Backup file created', [
      `${name}: check that it is in your downloads.`,
      `Snapshots: ${backup.sessions.length}`,
      `LUTs: ${tables.map(t => LUTS[t].label).join(', ') || 'none saved in this browser'}`,
      ...warnings
    ]);
  } catch (e) { showBackupPanel('Export failed', [e.message]); }
}

/** While this page is in control, a new LUT could change the setpoints sent by vision tracking. */
function importBlocked() {
  if (!wsClient.leaseActive) return false;
  pendingBackup = null;
  showBackupPanel('Import not started', ['This page is controlling the robot. Click "Disable master", then import again. Nothing was changed.']);
  return true;
}

async function readBackupFile(file) {
  pendingBackup = null;
  try {
    if (file.size > MAX_BACKUP_BYTES) throw new Error('The file is too large to be a dashboard backup.');
    const backup = parseBackup(await file.text());
    if (importBlocked()) return;
    const {writes, report} = planImport(backup, localStorage);
    const choices = Object.keys(LUTS).filter(name => report.luts[name] === 'kept');
    const useful = writes.length > 0 || choices.length > 0;
    if (useful) pendingBackup = backup;
    showBackupPanel(useful ? 'Import this file?' : 'Nothing new to import', describeImport(report, !useful), {choices, confirm:useful});
  } catch (e) { showBackupPanel('Import failed', [e.message, 'Nothing was changed.']); }
}

function confirmImport() {
  if (!pendingBackup || importBlocked()) return;
  const replace = [...document.querySelectorAll('#backupChoices input:checked')].map(box => box.dataset.replaceLut);
  try {
    const report = applyImport(pendingBackup, localStorage, replace);
    reloadSavedData();
    showBackupPanel('Import finished', describeImport(report, true));
    appendLog('Imported a dashboard backup. Nothing was sent to the robot.');
  } catch (e) { showBackupPanel('Import failed', [e.message]); }
  pendingBackup = null;
}

function reloadSavedData() {
  loadSessionsFromStorage();
  simulationLut.reload();
  if (!wsClient.leaseActive) robotLut.reload(); // Never change the curve a controlling page is following.
  renderSessionList();
  renderCompareView();
  renderLutTable();
  renderLutCanvas();
  updateLeadCalculatorUI();
}

function saveCurrentSession() {
  if (!store.count) return showToast('Record telemetry before saving a session.',true);
  const nameIn = document.getElementById('inSessionName');
  const today = new Date().toISOString().slice(0, 10);
  const name = (nameIn.value || '').trim() || `POLLEN_Tune_${today}_${appState.sessions.length + 1}`;
  const snap = {
    id: 'sess_' + Date.now(),
    name,
    date: today,
    gamePiece: 'POLLEN',
    source: appState.simMode ? 'SIM' : 'ROBOT',
    controlMode: appState.controlMode,
    voltageComp: appState.voltageComp,
    tpr: appState.tpr,
    gearRatio: appState.gearRatio,
    battV: Number.isFinite(store.latest.battV) ? Number(store.latest.battV.toFixed(2)) : null,
    gains: { ...appState.gains },
    kpis: {
      riseMs: store.step.riseMs !== null ? Math.round(store.step.riseMs) : null,
      overPct: store.step.overshootPct !== null ? Number(store.step.overshootPct.toFixed(1)) : null,
      settleMs: store.step.settleMs !== null ? Math.round(store.step.settleMs) : null,
      sseTps: store.step.sse !== null ? Number(store.step.sse.toFixed(1)) : null,
      burstDropTps: store.burst.maxDropTps !== null ? Number(store.burst.maxDropTps.toFixed(0)) : null,
      burstRecMs: store.burst.lastRecoveryMs !== null ? Math.round(store.burst.lastRecoveryMs) : null,
      fourBallSec: store.burst.fourBallTimeSec !== null ? Number(store.burst.fourBallTimeSec.toFixed(2)) : null
    },
    trace: store.captureSessionTrace(telemetryChart.windowSec)
  };

  appState.sessions.unshift(snap);
  if (!appState.compareIdA) appState.compareIdA = snap.id;
  else appState.compareIdB = snap.id;
  nameIn.value = '';
  const saved = persistSessions();
  renderSessionList();
  renderCompareView();
  showToast(saved ? `Saved snapshot "${name}"` : 'Browser storage is full. Click Export data before closing this page.', !saved);
}

function renderSessionList() {
  const list = document.getElementById('sessionList');
  const selA = document.getElementById('selCompareA');
  const selB = document.getElementById('selCompareB');
  document.getElementById('sessionCountBadge').textContent = `${appState.sessions.length} Saved`;

  list.innerHTML = '';
  selA.innerHTML = '';
  selB.innerHTML = '';

  if (appState.sessions.length === 0) {
    list.innerHTML = '<div class="muted-txt center" style="padding:18px;">No saved sessions yet. Run a test in Tune &amp; Telemetry and click Save Snapshot.</div>';
    return;
  }

  appState.sessions.forEach(s => {
    const optA = new Option(`${s.name} (${s.date})`, s.id);
    const optB = new Option(`${s.name} (${s.date})`, s.id);
    selA.appendChild(optA);
    selB.appendChild(optB);

    const card = document.createElement('div');
    card.className = 'session-item';
    card.innerHTML = `
      <div class="session-top">
        <span class="session-name"></span>
        <span class="badge neutral tnum">${escapeHtml(s.date)}</span>
      </div>
      <div class="session-meta tnum">
        ${s.source === 'ROBOT' ? 'Robot' : 'Simulation / legacy'} • kP=${escapeHtml(s.gains.kP)} • Rise=${escapeHtml(s.kpis.riseMs ?? '--')}ms • OS=${escapeHtml(s.kpis.overPct ?? '--')}%
      </div>
      <div class="session-actions">
        <button class="btn btn-primary xs" data-restore="${escapeHtml(s.id)}">Restore</button>
        <button class="btn btn-outline xs" data-rename="${escapeHtml(s.id)}">Rename</button>
        <button class="btn btn-outline xs" data-delete="${escapeHtml(s.id)}">Delete</button>
      </div>
    `;
    card.querySelector('.session-name').textContent = s.name;
    list.appendChild(card);
  });

  if (!appState.sessions.some(s => s.id === appState.compareIdA)) appState.compareIdA = appState.sessions[0].id;
  if (!appState.sessions.some(s => s.id === appState.compareIdB)) appState.compareIdB = (appState.sessions[1] || appState.sessions[0]).id;
  selA.value = appState.compareIdA;
  selB.value = appState.compareIdB;

  list.querySelectorAll('[data-restore]').forEach(b => b.addEventListener('click', () => {
    const s = appState.sessions.find(x => x.id === b.dataset.restore);
    if (!s) return;
    if ((s.source === 'ROBOT') === appState.simMode) {
      return showToast('Switch to the session’s original source before restoring gains.',true);
    }
    appState.controlMode = s.controlMode;
    appState.voltageComp = s.voltageComp;
    appState.gains = { ...s.gains };
    document.getElementById('selControlMode').value = s.controlMode;
    document.getElementById('chkVoltComp').checked = s.voltageComp;
    updateControlModeFieldStates();
    syncGainsUI();
    applyGainsToRobot(`Restored "${s.name}"`);
  }));

  list.querySelectorAll('[data-rename]').forEach(b => b.addEventListener('click', () => {
    const s = appState.sessions.find(x => x.id === b.dataset.rename);
    if (!s) return;
    const next = prompt('Rename session:', s.name);
    if (next && next.trim()) {
      s.name = next.trim();
      persistSessions();
      renderSessionList();
      renderCompareView();
    }
  }));

  list.querySelectorAll('[data-delete]').forEach(b => b.addEventListener('click', () => {
    appState.sessions = appState.sessions.filter(x => x.id !== b.dataset.delete);
    persistSessions();
    renderSessionList();
    renderCompareView();
  }));
}

function renderCompareView() {
  const sA = appState.sessions.find(x => x.id === appState.compareIdA) || null;
  const sB = appState.sessions.find(x => x.id === appState.compareIdB) || null;

  compareChart.render(sA, sB, { keepDark: telemetryChart.keepDark });

  const tbody = document.getElementById('compareTableBody');
  document.getElementById('cmpHdrA').textContent = sA ? sA.name : 'Session A';
  document.getElementById('cmpHdrB').textContent = sB ? sB.name : 'Session B';

  if (!sA || !sB) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted-txt center">Save two snapshots to compare gains, KPIs, and overlaid curves.</td></tr>';
    return;
  }

  const rows = [
    ['Rise Time (ms)', sA.kpis.riseMs, sB.kpis.riseMs, 'ms', true],
    ['Overshoot (%)', sA.kpis.overPct, sB.kpis.overPct, '%', true],
    ['Settling (±2%, ms)', sA.kpis.settleMs, sB.kpis.settleMs, 'ms', true],
    ['Burst Max Drop (tps)', sA.kpis.burstDropTps, sB.kpis.burstDropTps, 'tps', true],
    ['Burst Recovery (ms)', sA.kpis.burstRecMs, sB.kpis.burstRecMs, 'ms', true],
    ['4-Ball Burst (s)', sA.kpis.fourBallSec, sB.kpis.fourBallSec, 's', true],
    ['kS (V)', sA.gains.kS, sB.gains.kS, '', false],
    ['kV', sA.gains.kV, sB.gains.kV, '', false],
    ['kA', sA.gains.kA, sB.gains.kA, '', false],
    ['kP', sA.gains.kP, sB.gains.kP, '', false],
    ['kI', sA.gains.kI, sB.gains.kI, '', false],
    ['kD', sA.gains.kD, sB.gains.kD, '', false]
  ];

  tbody.innerHTML = '';
  for (const [label, vA, vB, unit, lowerBetter] of rows) {
    const aTxt = vA !== null && vA !== undefined ? `${vA}${unit ? ' ' + unit : ''}` : '--';
    const bTxt = vB !== null && vB !== undefined ? `${vB}${unit ? ' ' + unit : ''}` : '--';
    let dTxt = '--';
    let dCls = '';
    if (typeof vA === 'number' && typeof vB === 'number') {
      const diff = vB - vA;
      const sign = diff > 0 ? '+' : '';
      const fmt = Math.abs(diff) < 0.05 && diff !== 0 ? diff.toFixed(5) : (Math.abs(diff) < 10 ? diff.toFixed(2) : diff.toFixed(0));
      dTxt = `${sign}${fmt}${unit ? ' ' + unit : ''}`;
      if (lowerBetter && diff !== 0) dCls = diff < 0 ? 'delta-good' : 'delta-bad';
    }
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${label}</td><td>${escapeHtml(aTxt)}</td><td>${escapeHtml(bTxt)}</td><td class="${dCls}">${dTxt}</td>`;
    tbody.appendChild(tr);
  }
}

function buildExportMetadata() {
  return {
    controlMode: appState.controlMode,
    voltageComp: appState.voltageComp,
    tpr: appState.tpr,
    gearRatio: appState.gearRatio,
    battV: Number.isFinite(store.latest.battV) ? store.latest.battV : null,
    source: appState.simMode ? 'Simulation' : 'Robot',
    gains: { ...appState.gains },
    riseMs: store.step.riseMs !== null ? Math.round(store.step.riseMs) : '--',
    overPct: store.step.overshootPct !== null ? store.step.overshootPct.toFixed(1) : '--',
    settleMs: store.step.settleMs !== null ? Math.round(store.step.settleMs) : '--',
    sse: store.step.sse !== null ? store.step.sse.toFixed(1) : '--',
    burstDrop: store.burst.maxDropTps !== null ? `-${store.burst.maxDropTps.toFixed(0)} tps` : '--',
    burstRec: store.burst.lastRecoveryMs !== null ? Math.round(store.burst.lastRecoveryMs) : '--',
    burstTotal: store.burst.fourBallTimeSec !== null ? store.burst.fourBallTimeSec.toFixed(2) : '--'
  };
}

// ============================================================================
// CHANNEL STRIP & EVENT WIRING
// ============================================================================
function initChannelStrip() {
  const wrap = document.getElementById('channelStrip');
  wrap.innerHTML = '';
  TELEMETRY_CHANNELS.forEach((ch, idx) => {
    if (ch.liveOnly && appState.simMode) {
      ch.enabled = false;
      return;
    }
    const lbl = document.createElement('label');
    lbl.className = 'ch-pill';
    lbl.innerHTML = `
      <input type="checkbox" ${ch.enabled ? 'checked' : ''} data-ch="${idx}" />
      <span class="ch-dot" style="background:${ch.color}"></span>
      <span>${ch.label}</span>
      <span class="ch-val tnum" id="chVal_${ch.key}">--</span>
    `;
    lbl.querySelector('input').addEventListener('change', (e) => {
      TELEMETRY_CHANNELS[idx].enabled = e.target.checked;
      store.dirty = true;
    });
    wrap.appendChild(lbl);
  });
}

function bindSliderPair(slId, inId, onVal, onCommit = () => {}) {
  const sl = document.getElementById(slId);
  const inp = document.getElementById(inId);
  sl.addEventListener('input', () => {
    const v = parseFloat(sl.value);
    if (isNaN(v)) return;
    inp.value = v;
    onVal(v);
  });
  sl.addEventListener('change', () => onCommit(parseFloat(sl.value)));
  inp.addEventListener('change', () => {
    const v = parseFloat(inp.value);
    if (isNaN(v)) return;
    if (v > parseFloat(sl.max)) sl.max = v * 1.5;
    if (v < parseFloat(sl.min)) sl.min = v < 0 ? v * 1.5 : 0;
    sl.value = v;
    onVal(v);
    onCommit(v);
  });
}

function bindEvents() {
  document.getElementById('opModeSelect').addEventListener('change', () => renderOpModes());
  for (const [id,action] of [['btnOpModeInit','initOpMode'],['btnOpModeStart','startActiveOpMode'],['btnOpModeStop','stopActiveOpMode']]) {
    document.getElementById(id).addEventListener('click', () => {
      if (!wsClient.controlOpMode(action, document.getElementById('opModeSelect').value)) showToast('OpMode command unavailable.', true);
    });
  }
  // SPA top navigation
  document.querySelectorAll('.spa-tab').forEach(btn => {
    btn.addEventListener('click', () => setActivePage(btn.dataset.page));
  });

  // Right sidebar sub-tabs
  document.querySelectorAll('.subtab-btn').forEach(btn => {
    btn.addEventListener('click', () => setActiveSubtab(btn.dataset.subtab));
  });

  // Theme & Dark Graph
  document.getElementById('btnThemeToggle').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });
  document.getElementById('chkKeepGraphDark').addEventListener('change', (e) => {
    telemetryChart.keepDark = e.target.checked;
    try { localStorage.setItem(GRAPH_DARK_KEY, e.target.checked ? '1' : '0'); } catch (_) { /* ignore */ }
    store.dirty = true;
    if (appState.activePage === 'lut') renderLutCanvas();
    if (appState.activePage === 'sessions') renderCompareView();
  });
  document.getElementById('chkAutoZoom').addEventListener('change', (e) => {
    telemetryChart.autoZoom = e.target.checked;
    telemetryChart.resetZoom();
    try { localStorage.setItem(GRAPH_AUTO_ZOOM_KEY, e.target.checked ? '1' : '0'); } catch (_) { /* ignore */ }
    store.dirty = true;
  });

  // WS Connect / Sim / ESTOP
  document.getElementById('btnWsConnect').addEventListener('click', () => {
    if (wsClient.status === 'OFFLINE') {
      connectDesktopHub();
    } else {
      wsClient.disconnect();
    }
  });
  document.getElementById('wsHostInput').addEventListener('input', desktopHubAddress);
  document.getElementById('wsHostInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && wsClient.status === 'OFFLINE') connectDesktopHub();
  });
  document.getElementById('btnSimToggle').addEventListener('click', toggleSimMode);
  document.getElementById('btnEstop').addEventListener('click', triggerEmergencyStop);
  document.getElementById('btnMaster').addEventListener('click', () => {
    robotWrite(TESTER_GROUP,{masterEnable:!wsClient.getBool(TESTER_GROUP,'masterEnable')});
  });
  document.getElementById('btnClearEmergency').addEventListener('click', () => {
    robotWrite(TESTER_GROUP,{masterEnable:false,emergencyStop:false});
  });
  document.getElementById('liveShooterMode').addEventListener('change', e => {
    robotWrite(TESTER_GROUP,{shooterEnable:false,shooterOpenLoop:e.target.value === 'POWER'});
  });
  document.getElementById('liveShooterPower').addEventListener('change', e => {
    const power = parseFloat(e.target.value);
    if (Number.isFinite(power)) robotWrite(TESTER_GROUP,{shooterPower:clampSoftLimit(power,-1,1)});
  });

  // Vision Strip Test Eject
  document.getElementById('btnStripEject').addEventListener('click', () => {
    if (appState.simMode) sim.triggerEjectIntake();
    else robotWrite(TESTER_GROUP,{fireCommand:'EJECT'});
    showToast('EJECT_INTAKE triggered (G408)');
  });

  // Graph Toolbar
  document.getElementById('btnGraphPause').addEventListener('click', toggleGraphPause);
  document.getElementById('btnGraphClear').addEventListener('click', () => {
    store.clear();
    telemetryChart.resetZoom();
    appendLog('Telemetry ring buffer cleared.');
  });
  document.getElementById('btnStepTest').addEventListener('click', runManualStepTest);
  document.getElementById('btnPinGhost').addEventListener('click', () => {
    if (store.pinGhostTrace(telemetryChart.windowSec, 'Ghost A')) {
      document.getElementById('btnClearGhost').classList.remove('hidden');
      showToast('Pinned current trace as Ghost A overlay');
    } else {
      showToast('Need live telemetry data before pinning ghost', true);
    }
  });
  document.getElementById('btnClearGhost').addEventListener('click', () => {
    store.clearGhostTrace();
    document.getElementById('btnClearGhost').classList.add('hidden');
  });

  document.querySelectorAll('[data-win]').forEach(btn => {
    btn.addEventListener('click', () => {
      telemetryChart.windowSec = Number(btn.dataset.win);
      document.querySelectorAll('[data-win]').forEach(b => b.classList.toggle('active', b === btn));
      store.dirty = true;
    });
  });

  document.querySelectorAll('[data-unit]').forEach(btn => {
    btn.addEventListener('click', () => {
      appState.unitMode = btn.dataset.unit;
      telemetryChart.unitMode = appState.unitMode;
      telemetryChart.resetZoom();
      document.querySelectorAll('[data-unit]').forEach(b => b.classList.toggle('active', b === btn));
      syncSetpointInputsFromState();
      syncShooterPresetLabels();
      renderLutTable();
      renderLutCanvas();
      updateLeadCalculatorUI();
      store.dirty = true;
    });
  });

  document.getElementById('btnQuickPng').addEventListener('click', () => {
    exportPortfolioPng({
      title: document.getElementById('inExportTitle').value,
      style: document.getElementById('selExportStyle').value,
      scale: Number(document.getElementById('selExportScale').value),
      mode: 'live',
      store,
      windowSec: telemetryChart.windowSec,
      unitMode: appState.unitMode,
      meta: buildExportMetadata()
    });
    showToast('Exported HiDPI Portfolio PNG');
  });

  document.getElementById('btnQuickCsv').addEventListener('click', () => {
    const csv = store.exportCsv(buildExportMetadata());
    downloadTextFile(`ARISE39081_Telemetry_${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv');
    showToast('Exported telemetry CSV');
  });

  // Control Sub-Tab: Magazine Slots, Burst, HIVE Tip, G407/G408 Injectors
  document.querySelectorAll('#magSlots .mag-slot').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.slot);
      appState.magSlots[idx] = !appState.magSlots[idx];
      appState.g407OverloadActive = false;
      if (appState.simMode) sim.setPollenCount(getLoadedPollenCount());
      else robotWrite(MATCH_GROUP,{manualPollenCount:getLoadedPollenCount()});
      renderMagazineSlots();
    });
  });

  document.getElementById('btnFire1').addEventListener('click', () => handleFireRequest(1));
  document.getElementById('btnFire4').addEventListener('click', () => handleFireRequest(4));
  document.getElementById('btnAutoPollen').addEventListener('click', () => robotWrite(MATCH_GROUP,{manualPollenCount:-1}));
  document.getElementById('btnAbortBurst').addEventListener('click', () => robotWrite(TESTER_GROUP,{fireCommand:'ABORT'}));
  document.getElementById('chkHiveLock').addEventListener('change', e => robotWrite(MATCH_GROUP,{requireHiveLock:e.target.checked}));
  document.getElementById('selMatchAlliance').addEventListener('change', e => robotWrite(MATCH_GROUP,{alliance:e.target.value}));
  document.getElementById('selMatchSide').addEventListener('change', e => robotWrite(MATCH_GROUP,{audienceSide:e.target.value==='true'}));
  document.getElementById('btnSimHiveTip').addEventListener('click', () => {
    if (!appState.simMode) { showToast('Enable Sim Mode to simulate HIVE Tip', true); return; }
    const tipped = sim.toggleHiveTip();
    document.getElementById('btnSimHiveTip').classList.toggle('active-toggle', tipped);
  });
  document.getElementById('btnSimG407').addEventListener('click', () => {
    appState.g407OverloadActive = !appState.g407OverloadActive;
    sim.setPollenCount(appState.g407OverloadActive ? 5 : getLoadedPollenCount());
    renderMagazineSlots();
    appendLog(appState.g407OverloadActive ? 'G407 TEST: 5th POLLEN overload flagged!' : 'G407 overload cleared.');
  });
  document.getElementById('btnSimG408').addEventListener('click', () => {
    if (!appState.simMode) { showToast('Enable Sim Mode to inject G408 NECTAR', true); return; }
    sim.injectOpponentNectar(true);
  });
  document.getElementById('chkAutoEjectNectar').addEventListener('change', (e) => {
    appState.autoEjectNectar = e.target.checked;
    if (!appState.simMode) robotWrite(MATCH_GROUP,{autoEjectNectar:e.target.checked});
  });
  document.getElementById('chkLockVisionLut').addEventListener('change', (e) => {
    appState.lockVisionLut = e.target.checked;
    if (!appState.simMode) robotWrite(MATCH_GROUP,{visionLutTracking:e.target.checked});
    appendLog(`Lock to Vision LUT: ${appState.lockVisionLut ? 'ENABLED' : 'DISABLED'}`);
  });

  // Shooter / Hood / Turret / Lift Sliders
  bindSliderPair('slTargetVel', 'inTargetVel', (v) => {
    appState.setpoints.targetVel = appState.unitMode === 'rpm'
      ? rpmToTps(v, appState.tpr, appState.gearRatio)
      : v;
    const tuneVelEl = document.getElementById('inTuneTargetVel');
    if (tuneVelEl) tuneVelEl.value = Math.round(v);
    if (appState.simMode && appState.shooterRunning) pushSetpointsToRobot(false);
  }, () => {
    if (!appState.simMode) {
      stepBase = null;
      robotWrite(TESTER_GROUP,{shooterRPM:targetRpm()});
    }
  });
  let lastLiveHoodSend = 0;
  let lastLiveTurretSend = 0;
  bindSliderPair('slHoodDeg', 'inHoodDeg', (v) => {
    lastHoodUserEdit = performance.now();
    const c = clampSoftLimit(v, appState.softLimits.hoodMin, appState.softLimits.hoodMax);
    appState.setpoints.hoodDeg = c;
    document.getElementById('slHoodDeg').value = c;
    document.getElementById('inHoodDeg').value = c;
    updateSoftLimitBars();
    if (appState.simMode) {
      sim.setSetpoints({ hoodDeg: c });
    } else if (wsClient.ready && performance.now() - lastLiveHoodSend > 80) {
      lastLiveHoodSend = performance.now();
      robotWrite(TESTER_GROUP, { shooterHoodDeg: c });
    }
  }, () => {
    lastHoodUserEdit = performance.now();
    if (!appState.simMode) robotWrite(TESTER_GROUP, { shooterHoodDeg: appState.setpoints.hoodDeg });
  });
  document.getElementById('inHoodDeg').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (!Number.isFinite(v)) return;
    lastHoodUserEdit = performance.now();
    const c = clampSoftLimit(v, appState.softLimits.hoodMin, appState.softLimits.hoodMax);
    appState.setpoints.hoodDeg = c;
    document.getElementById('slHoodDeg').value = c;
    updateSoftLimitBars();
    if (appState.simMode) {
      sim.setSetpoints({ hoodDeg: c });
    } else if (wsClient.ready && performance.now() - lastLiveHoodSend > 80) {
      lastLiveHoodSend = performance.now();
      robotWrite(TESTER_GROUP, { shooterHoodDeg: c });
    }
  });
  bindSliderPair('slTurretDeg', 'inTurretDeg', (v) => {
    lastTurretUserEdit = performance.now();
    const c = clampSoftLimit(v, appState.softLimits.turretMin, appState.softLimits.turretMax);
    appState.setpoints.turretDeg = c;
    document.getElementById('slTurretDeg').value = c;
    document.getElementById('inTurretDeg').value = c;
    const tuneInp = document.getElementById('inTurretTuneTarget');
    if (tuneInp) tuneInp.value = c;
    updateSoftLimitBars();
    if (appState.simMode) {
      sim.setTurretCommand({ targetDeg: c, enabled: true });
    } else if (wsClient.ready && performance.now() - lastLiveTurretSend > 80) {
      lastLiveTurretSend = performance.now();
      robotWrite(TESTER_GROUP, { turretDegrees: c, turretStop: false, turretEnable: true });
    }
  }, () => {
    lastTurretUserEdit = performance.now();
    if (!appState.simMode) {
      robotWrite(TESTER_GROUP, { turretDegrees: appState.setpoints.turretDeg, turretStop: false, turretEnable: true });
    }
  });
  document.getElementById('inTurretDeg').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (!Number.isFinite(v)) return;
    lastTurretUserEdit = performance.now();
    const c = clampSoftLimit(v, appState.softLimits.turretMin, appState.softLimits.turretMax);
    appState.setpoints.turretDeg = c;
    document.getElementById('slTurretDeg').value = c;
    const tuneInp = document.getElementById('inTurretTuneTarget');
    if (tuneInp) tuneInp.value = c;
    updateSoftLimitBars();
    if (appState.simMode) {
      sim.setTurretCommand({ targetDeg: c, enabled: true });
    } else if (wsClient.ready && performance.now() - lastLiveTurretSend > 80) {
      lastLiveTurretSend = performance.now();
      robotWrite(TESTER_GROUP, { turretDegrees: c, turretStop: false, turretEnable: true });
    }
  });
  bindSliderPair('slLiftIn', 'inLiftIn', (v) => {
    const c = clampSoftLimit(v, 0, appState.softLimits.liftMax);
    appState.setpoints.liftIn = c;
    document.getElementById('slLiftIn').value = c;
    document.getElementById('inLiftIn').value = c;
    updateSoftLimitBars();
  });

  document.getElementById('btnSendSetpoints').addEventListener('click', () => {
    if (!appState.simMode) {
      const power = parseFloat(document.getElementById('liveShooterPower').value);
      if (!Number.isFinite(power)) return showToast('Enter a valid motor power.',true);
      const values = {
        shooterRPM:targetRpm(),
        shooterHoodDeg:clampSoftLimit(appState.setpoints.hoodDeg,0,appState.softLimits.hoodMax),
        shooterPower:clampSoftLimit(power,-1,1),
        shooterOpenLoop:document.getElementById('liveShooterMode').value === 'POWER',
        shooterStop:false, shooterEnable:true
      };
      if (!robotWrite(TESTER_GROUP,values)) return;
      stepBase = null;
      if (!values.shooterOpenLoop) store.triggerStepTracker(rpmToTps(values.shooterRPM,appState.tpr,appState.gearRatio),store.latest.velAvg);
      appendLog('Shooter enable and targets sent to Panels.');
      return;
    }
    appState.shooterRunning = true;
    store.triggerStepTracker(appState.setpoints.targetVel, store.latest.velAvg);
    pushSetpointsToRobot(false);
    appendLog(`RUN SHOOTER: Target=${Math.round(appState.setpoints.targetVel)} tps, Hood=${appState.setpoints.hoodDeg}°, Turret=${appState.setpoints.turretDeg}°`);
  });
  document.getElementById('btnStopShooter').addEventListener('click', () => {
    if (!appState.simMode) {
      robotWrite(TESTER_GROUP,{shooterEnable:false,shooterStop:true});
      stepBase = null;
      return;
    }
    if (sim.autoTune) sim.abortRoutine(false);
    appState.shooterRunning = false;
    pushSetpointsToRobot(false);
    document.getElementById('transferStateBadge').textContent = 'IDLE';
    document.getElementById('transferStateBadge').className = 'badge neutral';
    appendLog('STOP SHOOTER sent.');
  });
  document.getElementById('btnRunTurret').addEventListener('click', () => {
    const raw = parseFloat(document.getElementById('inTurretDeg').value);
    const deg = Number.isFinite(raw) ? raw : appState.setpoints.turretDeg;
    commandTurretAngle(deg, true);
  });
  document.getElementById('btnStopTurret').addEventListener('click', () => {
    const raw = parseFloat(document.getElementById('inTurretDeg').value);
    const deg = Number.isFinite(raw) ? raw : appState.setpoints.turretDeg;
    commandTurretAngle(deg, false);
  });
  document.getElementById('btnRampInsert').addEventListener('click', () => robotWrite(MATCH_GROUP,{rampInsert:true}));
  document.getElementById('btnRampNormal').addEventListener('click', () => robotWrite(MATCH_GROUP,{rampInsert:false}));

  // Intake & Transfer
  bindSliderPair('slIntakePwr', 'inIntakePwr', (v) => {
    appState.setpoints.intakePower = clampSoftLimit(v,appState.simMode ? -1 : 0,1);
    if (!appState.simMode) {
      appState.setpoints.transferPower = appState.setpoints.intakePower;
      document.getElementById('slTransferPwr').value = appState.setpoints.transferPower;
      document.getElementById('inTransferPwr').value = appState.setpoints.transferPower;
    }
  }, () => {
    if (!appState.simMode) {
      robotWrite(INTAKE_GROUP,{DEFAULT_POWER:appState.setpoints.intakePower});
    }
  });
  bindSliderPair('slTransferPwr', 'inTransferPwr', (v) => {
    appState.setpoints.transferPower = clampSoftLimit(v,appState.simMode ? -1 : 0,1);
    if (!appState.simMode) {
      appState.setpoints.intakePower = appState.setpoints.transferPower;
      document.getElementById('slIntakePwr').value = appState.setpoints.intakePower;
      document.getElementById('inIntakePwr').value = appState.setpoints.intakePower;
    }
  }, () => {
    if (!appState.simMode) robotWrite(INTAKE_GROUP,{DEFAULT_POWER:appState.setpoints.transferPower});
  });
  document.getElementById('btnRunPrimTransfer').addEventListener('click', () => {
    if (!appState.simMode) {
      const power = appState.setpoints.intakePower;
      liveWrite([
        {group:INTAKE_GROUP,path:'DEFAULT_POWER',value:Math.abs(power)},
        {group:TESTER_GROUP,path:'intakeMode',value:'INTAKE'},
        {group:TESTER_GROUP,path:'intakeStop',value:false},
        {group:TESTER_GROUP,path:'intakeEnable',value:true}
      ]);
      return;
    }
    appState.shooterRunning = true;
    pushSetpointsToRobot(true);
    document.getElementById('transferStateBadge').textContent = 'FEEDING';
    document.getElementById('transferStateBadge').className = 'badge warn';
    if (appState.simMode) {
      const loaded = getLoadedPollenCount();
      if (loaded > 0 && store.evaluateShootInterlock(appState.maxRollRateDegPerSec).scorable) {
        sim.fireBurst(loaded);
      }
    }
    appendLog(`Run Primary + Transfer (Intake=${appState.setpoints.intakePower.toFixed(2)}, Transfer=${appState.setpoints.transferPower.toFixed(2)}).`);
  });
  document.getElementById('btnReverseUnjam').addEventListener('click', () => {
    if (!appState.simMode) {
      liveWrite([
        {group:INTAKE_GROUP,path:'DEFAULT_POWER',value:Math.abs(appState.setpoints.intakePower)},
        {group:TESTER_GROUP,path:'intakeMode',value:'OUTTAKE'},
        {group:TESTER_GROUP,path:'intakeStop',value:false},
        {group:TESTER_GROUP,path:'intakeEnable',value:true}
      ]);
      return;
    }
    sim.triggerEjectIntake();
    document.getElementById('transferStateBadge').textContent = 'REVERSE';
    document.getElementById('transferStateBadge').className = 'badge danger';
    appendLog('Reverse / Unjam pulse sent.');
  });
  document.getElementById('btnStopIntake').addEventListener('click', () => {
    robotWrite(TESTER_GROUP,{intakeEnable:false,intakeStop:true,intakeMode:'STOP'});
  });

  // PIDF & SysId Sub-Tab
  document.getElementById('selControlMode').addEventListener('change', (e) => {
    if (!appState.simMode) {
      liveWrite([
        {group:TESTER_GROUP,path:'shooterEnable',value:false},
        {group:ARISE_SHOOTER_GROUP,path:'controllerMode',value:e.target.value}
      ]);
      return;
    }
    appState.controlMode = e.target.value;
    updateControlModeFieldStates();
    markGainsDirty(true);
  });
  document.getElementById('chkVoltComp').addEventListener('change', (e) => {
    if (!appState.simMode) {
      robotWrite(ARISE_SHOOTER_GROUP,{voltageCompensation:e.target.checked});
      return;
    }
    appState.voltageComp = e.target.checked;
    updateControlModeFieldStates();
    markGainsDirty(true);
  });

  const gainPairs = [
    ['kS', 'KS'], ['kV', 'KV'], ['kA', 'KA'],
    ['kP', 'KP'], ['kI', 'KI'], ['kD', 'KD'],
    ['kF', 'KF'], ['iZone', 'IZone'], ['dAlpha', 'DAlpha']
  ];
  gainPairs.forEach(([key, suf]) => {
    bindSliderPair('sl' + suf, 'in' + suf, (v) => {
      appState.gains[key] = v;
      if (key === 'kV' && appState.controlMode === 'CUSTOM_SOFTWARE_PIDF') {
        appState.gains.kF = v;
        document.getElementById('inKF').value = gainText(v);
      }
      markGainsDirty(true);
    });
  });

  document.getElementById('btnApplyGains').addEventListener('click', () => applyGainsToRobot('Manual Apply'));
  document.getElementById('btnRollbackGains').addEventListener('click', rollbackGains);
  document.getElementById('btnApplyRecommended').addEventListener('click', applyRecommendedGains);
  document.getElementById('chkAutoApplyLive').addEventListener('change', e => {
    if (!appState.simMode) robotWrite(ARISE_SHOOTER_GROUP,{autoApplyRecommendation:e.target.checked});
  });
  document.getElementById('inTuneVoltage').addEventListener('change', e => {
    const voltage = parseFloat(e.target.value);
    if (!appState.simMode && Number.isFinite(voltage)) robotWrite(ARISE_SHOOTER_GROUP,{maxTuneVoltage:clampSoftLimit(voltage,2,10)});
  });

  // Subsystem Switcher (Shooter Tune vs Turret Tune) + Compact Header & Focus Graph
  document.getElementById('btnSubsysShooter').addEventListener('click', () => setTuneSubsystem('shooter'));
  document.getElementById('btnSubsysTurret').addEventListener('click', () => setTuneSubsystem('turret'));
  document.getElementById('btnCompactHeader').addEventListener('click', () => {
    setCompactHeader(!document.body.classList.contains('compact-header'));
  });
  document.getElementById('btnFocusGraph').addEventListener('click', () => {
    setFocusGraph(!document.body.classList.contains('focus-graph'));
  });
  document.getElementById('btnBannerAbortAutoTune').addEventListener('click', () => {
    if (autoTuner.active) autoTuner.abort('Aborted from live banner');
    if (turretAutoTuner.active) turretAutoTuner.abort('Aborted from live banner');
  });
  bindResizableDividers();

  // Close More/Export dropdowns automatically after clicking an action button
  document.querySelectorAll('.tb-dropdown .tb-menu-item').forEach(item => {
    item.addEventListener('click', () => {
      const dd = item.closest('details');
      if (dd) dd.open = false;
    });
  });

  // Shooter 1-Click Velocity Presets
  document.querySelectorAll('#shooterVelPresets .preset-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const tps = Number(btn.dataset.shooterPreset);
      if (!Number.isFinite(tps)) return;
      appState.setpoints.targetVel = tps;
      syncSetpointInputsFromState();
      if (appState.simMode && appState.shooterRunning) pushSetpointsToRobot(false);
    });
  });

  // Turret 1-Click Angle Presets & ±Flip
  document.querySelectorAll('#turretAnglePresets [data-turret-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const deg = clampSoftLimit(Number(btn.dataset.turretPreset), appState.softLimits.turretMin, appState.softLimits.turretMax);
      document.getElementById('inTurretTuneTarget').value = deg;
    });
  });
  document.getElementById('btnTurretFlipTarget').addEventListener('click', () => {
    const inp = document.getElementById('inTurretTuneTarget');
    const cur = Number(inp.value) || 0;
    const flipped = clampSoftLimit(cur === 0 ? 45 : -cur, appState.softLimits.turretMin, appState.softLimits.turretMax);
    inp.value = flipped;
  });

  // ±5% Fine-Adjust Nudge Buttons for Shooter & Turret 10-decimal PIDF
  document.querySelectorAll('[data-nudge-shooter]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.nudgeShooter;
      const dir = Number(btn.dataset.nudgeDir);
      const cur = Number(appState.gains[key]) || 0;
      const stepBase = cur > 0 ? cur * 0.05 : (key === 'kP' || key === 'kF' ? 0.0001 : 0.00002);
      const next = round10(Math.max(0, cur + dir * stepBase));
      appState.gains[key] = next;
      if (key === 'kF' && appState.controlMode === 'CUSTOM_SOFTWARE_PIDF') appState.gains.kV = next;
      if (key === 'kV' && appState.controlMode === 'CUSTOM_SOFTWARE_PIDF') appState.gains.kF = next;
      syncGainsUI();
      markGainsDirty(true);
    });
  });
  document.querySelectorAll('[data-nudge-turret]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.nudgeTurret;
      const dir = Number(btn.dataset.nudgeDir);
      const cur = Number(turretState.gains[key]) || 0;
      const stepBase = cur > 0 ? cur * 0.05 : 0.0005;
      turretState.gains[key] = round10(Math.max(0, cur + dir * stepBase));
      syncTurretGainsUI();
      markTurretGainsDirty(true);
    });
  });

  // Copy PIDF (Java) Buttons for Shooter & Turret
  const copyShooterJava = () => copyPidfToClipboard(
    formatShooterJavaPidf({ controlMode: appState.controlMode, gains: appState.gains, voltageComp: appState.voltageComp }),
    'Shooter PIDF (Java)'
  );
  const copyTurretJava = () => copyPidfToClipboard(
    formatTurretJavaPidf({ gains: turretState.gains, softLimits: { minDeg: appState.softLimits.turretMin, maxDeg: appState.softLimits.turretMax } }),
    'Turret PIDF (Java)'
  );
  document.getElementById('btnCopyShooterJava').addEventListener('click', copyShooterJava);
  document.getElementById('btnCopyShooterJavaAuto').addEventListener('click', copyShooterJava);
  document.getElementById('btnCopyTurretJava').addEventListener('click', copyTurretJava);
  document.getElementById('btnCopyTurretJavaAuto').addEventListener('click', copyTurretJava);

  // Turret PNG & CSV Export Parity
  document.getElementById('btnTurretQuickPng').addEventListener('click', exportTurretPng);
  document.getElementById('btnTurretQuickCsv').addEventListener('click', exportTurretCsv);

  // Turret Tune Graph Toolbar & Channel Controls
  document.getElementById('btnTurretGraphPause').addEventListener('click', toggleGraphPause);
  document.getElementById('btnTurretGraphClear').addEventListener('click', () => {
    store.clear();
    turretChart.resetZoom();
    appendLog('Turret telemetry buffer cleared.');
  });
  document.getElementById('btnTurretZero').addEventListener('click', () => {
    document.getElementById('inTurretTuneTarget').value = 0;
    commandTurretAngle(0, true);
    appendLog('[Turret] Commanded center (0°).');
  });
  document.querySelectorAll('[data-turret-win]').forEach(btn => {
    btn.addEventListener('click', () => {
      turretChart.windowSec = Number(btn.dataset.turretWin);
      document.querySelectorAll('[data-turret-win]').forEach(b => b.classList.toggle('active', b === btn));
      store.dirty = true;
    });
  });
  document.getElementById('chkTurretAutoZoom').addEventListener('change', (e) => {
    turretChart.autoZoom = e.target.checked;
    turretChart.resetZoom();
    store.dirty = true;
  });
  document.getElementById('chkTurretDarkGraph').addEventListener('change', (e) => {
    turretChart.keepDark = e.target.checked;
    store.dirty = true;
  });
  for (const [id, key] of [['chkTurChTarget','target'],['chkTurChActual','actual'],['chkTurChError','error'],['chkTurChPower','power']]) {
    document.getElementById(id).addEventListener('change', (e) => {
      turretChart.channels[key] = e.target.checked;
      store.dirty = true;
    });
  }

  // Turret Gains Sliders & Inputs
  for (const [key, suf] of [
    ['kP','TurretKP'],['kI','TurretKI'],['kD','TurretKD'],['kF','TurretKF'],
    ['ccwF','TurretCcwF'],['cwF','TurretCwF'],['tolerance','TurretTol']
  ]) {
    bindSliderPair('sl' + suf, 'in' + suf, (v) => {
      turretState.gains[key] = v;
      if (key === 'tolerance') turretChart.toleranceDeg = v;
      markTurretGainsDirty(true);
    });
  }
  document.getElementById('btnApplyTurretGains').addEventListener('click', () => {
    turretState.lastKnownGood = { ...(appState.simMode ? sim.turretGains : turretState.gains) };
    applyTurretGainsToRobot('Turret Manual Apply', false);
  });
  document.getElementById('btnRollbackTurretGains').addEventListener('click', rollbackTurretGains);
  document.getElementById('btnTurretTuneRollback').addEventListener('click', rollbackTurretGains);
  document.getElementById('btnTurretAutoRollback').addEventListener('click', rollbackTurretGains);
  document.getElementById('btnShooterTuneRollback').addEventListener('click', rollbackGains);
  document.getElementById('btnShooterAutoRollback').addEventListener('click', rollbackGains);

  // Turret Manual / Auto Tune Mode Selector & Actions
  document.getElementById('btnTurretModeManual').addEventListener('click', () => setTurretTuneMode('manual'));
  document.getElementById('btnTurretModeAuto').addEventListener('click', () => setTurretTuneMode('auto'));
  document.getElementById('chkApplyTurretKI').addEventListener('change', () => { turretManualSession.userTouchedKI = true; });
  document.getElementById('chkApplyTurretKD').addEventListener('change', () => { turretManualSession.userTouchedKD = true; });
  document.getElementById('btnTurretManualRun').addEventListener('click', startTurretManualSession);
  document.getElementById('btnTurretManualStop').addEventListener('click', () => stopTurretManualSession(true));
  document.getElementById('btnApplyTurretRec').addEventListener('click', applyTurretRecommendedGains);
  document.getElementById('btnTurretAutoRun').addEventListener('click', startTurretAutoTune);
  document.getElementById('btnTurretAutoAbort').addEventListener('click', () => turretAutoTuner.abort('Aborted by operator'));

  // Optional Tune kI / Tune kD checkboxes for Shooter & Turret Auto Tune
  const syncAutoOptBadges = () => {
    const sKI = !!document.getElementById('chkAutoTuneKI')?.checked;
    const sKD = !!document.getElementById('chkAutoTuneKD')?.checked;
    const tKI = !!document.getElementById('chkTurretAutoTuneKI')?.checked;
    const tKD = !!document.getElementById('chkTurretAutoTuneKD')?.checked;
    autoTuner.setOptionalGains({ tuneKI: sKI, tuneKD: sKD });
    turretAutoTuner.setOptionalGains({ tuneKI: tKI, tuneKD: tKD });
    const setTag = (id, on) => { const el = document.getElementById(id); if (el) el.textContent = on ? 'AUTO' : 'LOCKED'; };
    setTag('tagAutoKI', sKI);
    setTag('tagAutoKD', sKD);
    setTag('tagTurretAutoKI', tKI);
    setTag('tagTurretAutoKD', tKD);
  };
  for (const id of ['chkAutoTuneKI', 'chkAutoTuneKD', 'chkTurretAutoTuneKI', 'chkTurretAutoTuneKD']) {
    document.getElementById(id)?.addEventListener('change', syncAutoOptBadges);
  }
  syncAutoOptBadges();

  // Shooter Tune Mode Selector (Manual Tune vs Auto Tune) & Consecutive Ball Count (1–4)
  document.getElementById('btnModeManualTune').addEventListener('click', () => setShooterTuneMode('manual'));
  document.getElementById('btnModeAutoTune').addEventListener('click', () => setShooterTuneMode('auto'));
  document.querySelectorAll('#tuneBallSelector .tune-ball-btn').forEach(btn => {
    btn.addEventListener('click', () => setShooterTuneBallCount(Number(btn.dataset.tuneBalls)));
  });

  document.getElementById('inTuneTargetVel').addEventListener('change', e => {
    const val = Number(e.target.value);
    if (!Number.isFinite(val) || val < 0) return;
    appState.setpoints.targetVel = appState.unitMode === 'rpm'
      ? rpmToTps(val, appState.tpr, appState.gearRatio)
      : val;
    syncSetpointInputsFromState();
  });

  document.getElementById('chkApplyKI').addEventListener('change', () => { manualTuneSession.userTouchedKI = true; });
  document.getElementById('chkApplyKD').addEventListener('change', () => { manualTuneSession.userTouchedKD = true; });

  document.getElementById('btnManualTuneRun').addEventListener('click', startManualTuneSession);
  document.getElementById('btnManualTuneStop').addEventListener('click', () => stopManualTuneSession(true));
  document.getElementById('btnRunAutoTune').addEventListener('click', startAutonomousAutoTune);

  document.getElementById('btnRunSysId').addEventListener('click', () => {
    if (!appState.simMode) {
      robotWrite(TESTER_GROUP,{tuneCommand:'SYSID'});
      return;
    }
    appState.lastKnownGoodGains = { ...appState.gains };
    document.getElementById('btnRollbackGains').disabled = false;
    document.getElementById('btnAbortTune').disabled = false;
    document.getElementById('btnApplyRecommended').disabled = true;
    appState.shooterRunning = true;
    sim.startSysId();
    updateSimTuneControls(true);
  });

  document.getElementById('btnRunSafeStep').addEventListener('click', () => {
    if (!appState.simMode) {
      if (targetRpm() <= 0) return showToast('Select a nonzero shooter speed before step refinement.',true);
      robotWrite(TESTER_GROUP,{shooterRPM:targetRpm(),tuneCommand:'SAFE_STEP'});
      return;
    }
    appState.lastKnownGoodGains = { ...appState.gains };
    document.getElementById('btnRollbackGains').disabled = false;
    document.getElementById('btnAbortTune').disabled = false;
    document.getElementById('btnApplyRecommended').disabled = true;
    appState.shooterRunning = true;
    sim.startSafeStepTune(appState.setpoints.targetVel);
    updateSimTuneControls(true);
  });

  document.getElementById('btnAbortTune').addEventListener('click', () => {
    if (autoTuner.active) {
      autoTuner.abort('Aborted by operator');
      return;
    }
    if (!appState.simMode) {
      robotWrite(TESTER_GROUP,{tuneCommand:'ABORT'});
      return;
    }
    sim.abortRoutine(false);
    appState.shooterRunning = false;
    updateSimTuneControls(false);
  });

  // Hardware & Log Sub-Tab
  document.getElementById('selMotorPreset').addEventListener('change', (e) => {
    const p = MOTOR_PRESETS[e.target.value];
    if (p) {
      appState.tpr = p.tpr;
      document.getElementById('inMotorTpr').value = p.tpr;
      updateMotorGeometryUI();
    }
  });
  document.getElementById('inMotorTpr').addEventListener('change', (e) => {
    appState.tpr = Math.max(1, parseFloat(e.target.value) || 28);
    document.getElementById('selMotorPreset').value = 'custom';
    updateMotorGeometryUI();
  });
  document.getElementById('inGearRatio').addEventListener('change', (e) => {
    appState.gearRatio = Math.max(0.05, parseFloat(e.target.value) || 1.0);
    updateMotorGeometryUI();
  });
  document.getElementById('inRollRateThresh').addEventListener('change', (e) => {
    appState.maxRollRateDegPerSec = Math.max(2, parseFloat(e.target.value) || 18);
    if (!appState.simMode) robotWrite(MATCH_GROUP,{maxHiveRollRate:appState.maxRollRateDegPerSec});
  });

  const bindLimit = (id, key, minV, maxV) => {
    document.getElementById(id).addEventListener('change', (e) => {
      appState.softLimits[key] = clampSoftLimit(parseFloat(e.target.value) || 0, minV, maxV);
      if (!appState.simMode) {
        if (key === 'hoodMax') robotWrite(SHOOTER_GROUP,{MAX_RAISE_DEGREES:Math.min(18,appState.softLimits[key])});
        if (key === 'turretMin') robotWrite(TURRET_GROUP,{MIN_NEG_DEG:Math.max(-200,appState.softLimits[key])});
        if (key === 'turretMax') robotWrite(TURRET_GROUP,{MAX_POS_DEG:Math.min(300,appState.softLimits[key])});
      }
      syncSetpointInputsFromState();
    });
  };
  bindLimit('inHoodMin', 'hoodMin', 0, 85);
  bindLimit('inHoodMax', 'hoodMax', 5, 90);
  bindLimit('inLiftMax', 'liftMax', 1, 15);
  bindLimit('inTurretMin', 'turretMin', -360, 0);
  bindLimit('inTurretMax', 'turretMax', 0, 360);

  document.getElementById('inStallAmps').addEventListener('change', (e) => {
    appState.stallGuard.ampsThresh = Math.max(2, parseFloat(e.target.value) || 8.5);
    if (!appState.simMode) robotWrite(ARISE_SHOOTER_GROUP,{stallCurrentA:Math.min(12,appState.stallGuard.ampsThresh)});
  });
  document.getElementById('inStallMs').addEventListener('change', (e) => {
    appState.stallGuard.durationMs = Math.max(100, parseInt(e.target.value, 10) || 400);
    if (!appState.simMode) robotWrite(ARISE_SHOOTER_GROUP,{stallDurationMs:Math.min(1000,appState.stallGuard.durationMs)});
  });

  document.getElementById('btnScanHardware').addEventListener('click', () => {
    renderHardwareList();
    appendLog(appState.simMode ? 'Simulation hardware list.' :
      wsClient.telemetry?.hardware ? 'Robot hardware inventory received from the tester.' : 'Start the combined tester to read hardware inventory.');
  });
  document.getElementById('btnCopyJavaStub').addEventListener('click', () => {
    copyTextToClipboard(generateJavaWebSocketStub(), 'Copied AriseWebSocketServer.java stub!');
  });
  document.getElementById('btnClearLog').addEventListener('click', () => {
    document.getElementById('tuneLogBox').innerHTML = '';
  });

  // Page 2: LUT & Lead Events
  document.getElementById('btnCapturePose').addEventListener('click', () => {
    const dist = appState.simMode && store.latest.distM > 0.3 ? store.latest.distM : appState.lutTestDistM;
    const estTof = lutMgr.evaluate(dist).tofSec;
    const frame = !appState.simMode && wsClient.live ? wsClient.telemetry : null;
    lutMgr.addRow({
      distanceM: Number(dist.toFixed(2)),
      targetVel: Math.round(frame?.shooterActive && Number.isFinite(frame.targetVel) ? frame.targetVel : appState.setpoints.targetVel),
      hoodDeg: Number((frame?.shooterActive && Number.isFinite(frame.hoodDeg) ? frame.hoodDeg : appState.setpoints.hoodDeg).toFixed(1)),
      turretOffsetDeg: Number((frame?.turretActive && Number.isFinite(frame.turretTargetDeg) ? frame.turretTargetDeg : appState.setpoints.turretDeg).toFixed(1)),
      tofSec: Number(estTof.toFixed(2)),
      notes: appState.simMode ? 'Simulated pose' : 'Robot setpoints; verify flight time'
    });
    renderLutTable();
    renderLutCanvas();
    updateLeadCalculatorUI();
    showToast(`Captured pose @ ${dist.toFixed(2)} m`);
  });
  document.getElementById('btnUseLut').addEventListener('click', () => {
    if (appState.simMode) return;
    const shot = lutMgr.solveMovingShot(appState.lutTestDistM, appState.lead.vx,appState.lead.vy,appState.lead.omega);
    const rpm = clampSoftLimit(tpsToRpm(shot.targetVel,appState.tpr,appState.gearRatio),0,
      Math.min(4000,wsClient.getNumber(SHOOTER_GROUP,'MAX_RPM',4000)));
    if (robotWrite(TESTER_GROUP,{shooterRPM:rpm,shooterHoodDeg:clampSoftLimit(shot.hoodDeg,0,appState.softLimits.hoodMax),
      turretDegrees:clampSoftLimit(shot.turretLeadDeg,appState.softLimits.turretMin,appState.softLimits.turretMax)})) {
      showToast('Calculated setpoints sent to Panels');
    }
  });
  document.getElementById('btnAddLutRow').addEventListener('click', () => {
    const last = lutMgr.rows[lutMgr.rows.length - 1];
    lutMgr.addRow({
      distanceM: Number(((last?.distanceM || 2.0) + 0.5).toFixed(2)),
      targetVel: Math.round((last?.targetVel || 3000) + 250),
      hoodDeg: Number(((last?.hoodDeg || 40) + 3.0).toFixed(1)),
      turretOffsetDeg: 0,
      tofSec: Number(((last?.tofSec || 0.5) + 0.1).toFixed(2)),
      notes: 'New row'
    });
    renderLutTable();
    renderLutCanvas();
  });
  document.getElementById('btnResetLut').addEventListener('click', () => {
    lutMgr.resetDefaults();
    renderLutTable();
    renderLutCanvas();
    updateLeadCalculatorUI();
    showToast('Reset POLLEN LUT to defaults');
  });

  document.querySelectorAll('[data-interp]').forEach(btn => {
    btn.addEventListener('click', () => {
      lutMgr.interpMode = btn.dataset.interp;
      document.querySelectorAll('[data-interp]').forEach(b => b.classList.toggle('active', b === btn));
      renderLutCanvas();
      updateLeadCalculatorUI();
    });
  });

  document.getElementById('slLutTestDist').addEventListener('input', (e) => {
    appState.lutTestDistM = parseFloat(e.target.value) || 2.4;
    if (appState.simMode) sim.setSimulatedDistance(appState.lutTestDistM);
    renderLutCanvas();
    updateLeadCalculatorUI();
  });

  bindSliderPair('slLeadVx', 'inLeadVx', (v) => { appState.lead.vx = v; updateLeadCalculatorUI(); });
  bindSliderPair('slLeadVy', 'inLeadVy', (v) => { appState.lead.vy = v; updateLeadCalculatorUI(); });
  bindSliderPair('slLeadOmega', 'inLeadOmega', (v) => { appState.lead.omega = v; updateLeadCalculatorUI(); });
  document.getElementById('btnZeroChassisVel').addEventListener('click', () => {
    appState.lead = { vx: 0, vy: 0, omega: 0 };
    ['Vx', 'Vy', 'Omega'].forEach(k => {
      document.getElementById('slLead' + k).value = 0;
      document.getElementById('inLead' + k).value = 0;
    });
    updateLeadCalculatorUI();
  });

  document.getElementById('btnCopyLutJava').addEventListener('click', () => {
    copyTextToClipboard(lutMgr.generateJavaClass({ tpr: appState.tpr, gearRatio: appState.gearRatio }), 'Copied PollenShooterLUT.java!');
  });
  document.getElementById('btnDownloadLutJava').addEventListener('click', () => {
    downloadTextFile('PollenShooterLUT.java', lutMgr.generateJavaClass({ tpr: appState.tpr, gearRatio: appState.gearRatio }), 'text/x-java-source');
    showToast('Downloaded PollenShooterLUT.java');
  });

  // Page 3: Sessions & Portfolio
  document.getElementById('btnSaveSession').addEventListener('click', saveCurrentSession);
  const backupFile = document.getElementById('backupFile');
  document.getElementById('btnExportData').addEventListener('click', exportBackup);
  document.getElementById('btnImportData').addEventListener('click', () => { if (!importBlocked()) backupFile.click(); });
  backupFile.addEventListener('change', () => {
    const file = backupFile.files[0];
    if (file) readBackupFile(file).finally(() => { backupFile.value = ''; }); // Allow picking the same file again.
  });
  document.getElementById('btnBackupConfirm').addEventListener('click', confirmImport);
  document.getElementById('btnBackupClose').addEventListener('click', closeBackupPanel);
  // Another tab saved or imported: keep this tab from later overwriting it with old data.
  window.addEventListener('storage', e => {
    if (e.key === SESSIONS_KEY || Object.values(LUTS).some(l => l.key === e.key)) reloadSavedData();
  });
  document.getElementById('selCompareA').addEventListener('change', (e) => {
    appState.compareIdA = e.target.value;
    renderCompareView();
  });
  document.getElementById('selCompareB').addEventListener('change', (e) => {
    appState.compareIdB = e.target.value;
    renderCompareView();
  });
  document.getElementById('btnExportPortfolioPng').addEventListener('click', () => {
    exportPortfolioPng({
      title: document.getElementById('inExportTitle').value,
      style: document.getElementById('selExportStyle').value,
      scale: Number(document.getElementById('selExportScale').value),
      mode: 'live',
      store,
      windowSec: telemetryChart.windowSec,
      unitMode: appState.unitMode,
      meta: buildExportMetadata()
    });
    showToast('Exported Engineering Portfolio PNG');
  });
  document.getElementById('btnExportComparePng').addEventListener('click', () => {
    const sA = appState.sessions.find(x => x.id === appState.compareIdA);
    const sB = appState.sessions.find(x => x.id === appState.compareIdB);
    if (!sA || !sB) { showToast('Save and select two sessions first.', true); return; }
    exportPortfolioPng({
      title: `${document.getElementById('inExportTitle').value} (${sA.name} vs ${sB.name})`,
      style: document.getElementById('selExportStyle').value,
      scale: Number(document.getElementById('selExportScale').value),
      mode: 'compare',
      store,
      sessionA: sA,
      sessionB: sB,
      unitMode: appState.unitMode,
      meta: buildExportMetadata()
    });
    showToast('Exported A vs B Comparison PNG');
  });
  document.getElementById('btnExportSessionCsv').addEventListener('click', () => {
    const csv = store.exportCsv(buildExportMetadata());
    downloadTextFile(`ARISE39081_Session_${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv');
    showToast('Exported live ring buffer to CSV');
  });

  // Global Keyboard Shortcuts (disabled while typing inside inputs/textareas/selects)
  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;

    if (e.code === 'Space') {
      e.preventDefault();
      triggerEmergencyStop();
    } else if (e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      toggleGraphPause();
    } else if (e.key === 't' || e.key === 'T') {
      e.preventDefault();
      runManualStepTest();
    }
  });

  window.addEventListener('resize', () => {
    if (appState.activePage === 'tune') {
      telemetryChart.resize();
      store.dirty = true;
    } else if (appState.activePage === 'lut') {
      lutChart.resize();
      renderLutCanvas();
    } else if (appState.activePage === 'sessions') {
      compareChart.resize();
      renderCompareView();
    }
  });
}

function toggleGraphPause() {
  store.paused = !store.paused;
  const btn = document.getElementById('btnGraphPause');
  btn.textContent = store.paused ? 'Resume [P]' : 'Pause [P]';
  btn.classList.toggle('active-toggle', store.paused);
  const tbtn = document.getElementById('btnTurretGraphPause');
  if (tbtn) {
    tbtn.textContent = store.paused ? 'Resume' : 'Pause';
    tbtn.classList.toggle('active-toggle', store.paused);
  }
  store.dirty = true;
}

function runManualStepTest() {
  if (appState.simMode && sim.autoTune) return showToast('Auto tune is running.', true);
  if (!appState.simMode) {
    if (!wsClient.live || wsClient.telemetry.phase !== 'RUNNING' ||
        !wsClient.telemetry.shooterActive || wsClient.telemetry.shooterOpenLoop || wsClient.telemetry.tune?.active ||
        !wsClient.getBool(TESTER_GROUP,'masterEnable') || wsClient.getBool(TESTER_GROUP,'emergencyStop')) {
      return showToast('Enable the shooter in RPM mode before running a step test.',true);
    }
    if (stepBase === null) {
      stepBase = targetRpm();
      appState.stepTestHigh = true;
    }
    appState.stepTestHigh = !appState.stepTestHigh;
    const rpm = appState.stepTestHigh ? stepBase : Math.round(stepBase * 0.85);
    if (!robotWrite(TESTER_GROUP,{shooterRPM:rpm})) return;
    store.resetStepMetrics();
    store.triggerStepTracker(rpmToTps(rpm,appState.tpr,appState.gearRatio),store.latest.velAvg);
    appendLog('Live step target: ' + rpm + ' RPM.');
    return;
  }
  appState.stepTestHigh = !appState.stepTestHigh;
  const baseSpeed = Math.round(appState.setpoints.targetVel * 0.85);
  const nextTarget = appState.stepTestHigh ? appState.setpoints.targetVel : baseSpeed;
  appState.shooterRunning = true;
  store.resetStepMetrics();
  store.triggerStepTracker(nextTarget, store.latest.velAvg);

  sim.setSetpoints({ targetVel: nextTarget, enabled: true });
  appendLog(`Step Test [T] -> ${nextTarget} ticks/s`);
}

function updateMotorGeometryUI() {
  telemetryChart.tpr = appState.tpr;
  telemetryChart.gearRatio = appState.gearRatio;
  document.getElementById('gearInfoBadge').textContent = `${appState.tpr} TPR • ${appState.gearRatio}:1`;
  syncSetpointInputsFromState();
  renderLutTable();
  renderLutCanvas();
  updateLeadCalculatorUI();
  store.dirty = true;
}

// ============================================================================
// MAIN ANIMATION LOOP (DECOUPLED FROM WS RX • DIRTY-FLAG IDLE PAUSE)
// ============================================================================
function mainLoop(nowMs) {
  if (appState.simMode) {
    const frame = sim.step(nowMs);
    ingestTelemetryFrame(frame);
  }

  flushThrottledDOM(nowMs);

  // Dirty-flag guard: skip canvas redraws when completely idle
  const needsDraw = appState.activePage === 'tune' && (
    store.dirty ||
    telemetryChart.hoverActive ||
    turretChart.hoverActive ||
    appState.simMode ||
    wsClient.live
  );

  if (needsDraw) {
    const srcLbl = appState.simMode ? 'SIMULATION' : (wsClient.live ? 'LIVE PANELS' : 'WAITING FOR TESTER');
    if (activeTuneSubsystem === 'turret') {
      turretChart.resize();
      turretChart.render(store, srcLbl);
    } else {
      telemetryChart.resize();
      telemetryChart.render(store, srcLbl);
    }
    store.dirty = false;
  }

  requestAnimationFrame(mainLoop);
}

// ============================================================================
// BOOTSTRAP
// ============================================================================
function bootstrap() {
  // Restore persisted theme & keepGraphDark preference
  let savedTheme = 'dark';
  let keepDark = false;
  try {
    savedTheme = localStorage.getItem(THEME_KEY) || 'dark';
    const kd = localStorage.getItem(GRAPH_DARK_KEY);
    if (kd !== null) keepDark = kd === '1';
  } catch (_) { /* ignore */ }

  telemetryChart.keepDark = keepDark;
  document.getElementById('chkKeepGraphDark').checked = keepDark;
  let autoZoom = true;
  try {
    const az = localStorage.getItem(GRAPH_AUTO_ZOOM_KEY);
    if (az !== null) autoZoom = az === '1';
  } catch (_) { /* ignore */ }
  telemetryChart.autoZoom = autoZoom;
  document.getElementById('chkAutoZoom').checked = autoZoom;
  telemetryChart.onResize = () => { store.dirty = true; };
  turretChart.keepDark = keepDark;
  document.getElementById('chkTurretDarkGraph').checked = keepDark;
  turretChart.autoZoom = autoZoom;
  document.getElementById('chkTurretAutoZoom').checked = autoZoom;
  turretChart.onResize = () => { store.dirty = true; };
  syncTurretLimitsUI();
  syncTurretGainsUI();
  syncShooterPresetLabels();
  try {
    if (localStorage.getItem(COMPACT_HEADER_KEY) === '1') setCompactHeader(true);
    const sw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (sw) document.documentElement.style.setProperty('--sidebar-w', sw);
  } catch (_) {}
  updateTurretCompass(0, 0);
  let savedBalls = 0;
  try {
    const raw = localStorage.getItem(TUNE_BALLS_KEY);
    if (raw !== null) {
      const sb = Number(raw);
      if (sb >= 0 && sb <= 4) savedBalls = sb;
    }
  } catch (_) { /* ignore */ }
  setShooterTuneBallCount(savedBalls);
  applyTheme(savedTheme);

  document.getElementById('portfolioDateBadge').textContent = new Date().toISOString().slice(0, 10);

  initChannelStrip();
  renderMagazineSlots();
  updateControlModeFieldStates();
  syncGainsUI();
  syncSetpointInputsFromState();
  renderHardwareList();
  renderLutTable();
  loadSessionsFromStorage();
  renderSessionList();
  bindEvents();
  const params = new URLSearchParams(location.search);
  setAppMode(params.get('mode') === 'sim');
  let savedHub = DEFAULT_HUB_ADDRESS;
  try { savedHub = localStorage.getItem(HUB_ADDRESS_KEY) || savedHub; } catch (_) {}
  const hostedOnHub = location.port === '8001' && /^\/arise(?:\/|$)/.test(location.pathname);
  document.getElementById('wsHostInput').value = params.get('hub') || (hostedOnHub ? location.host : savedHub);
  if (!desktopHubAddress()) {
    document.getElementById('wsHostInput').value = DEFAULT_HUB_ADDRESS;
    desktopHubAddress();
  }
  if ((hostedOnHub || params.get('connect') === '1') && !appState.simMode) connectDesktopHub();

  telemetryChart.resize();
  renderLutCanvas();
  updateLeadCalculatorUI();
  renderCompareView();

  appendLog('Arise ready. Live characterization, firing and camera features use Combined Mechanism Testing.');
  requestAnimationFrame(mainLoop);
}

bootstrap();
