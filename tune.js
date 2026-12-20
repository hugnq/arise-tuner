// ============================================================================
// ARISE CONTROL (FTC BIOBUZZ 2026)
// MULTI-TAB ROUTING, HARDWARE DISCOVERY, HUB API, TUNE WORKSPACE & AUTO-TUNE
// ============================================================================

// --- 1. EXTENSIBLE MULTI-TAB & STANDALONE POP-OUT ARCHITECTURE ---
const WORKSPACE_SECTIONS = [
  { id: 'tune', label: 'TUNE', elementId: 'tuneWorkspace' },
  { id: 'map',  label: 'MAP / AUTO', elementId: 'mapWorkspace' }
];

let activeMainTab = 'tune';
let isStandaloneMode = false;

function renderMainTabs() {
  const container = document.getElementById('mainTabs');
  if (!container) return;
  container.innerHTML = '';
  WORKSPACE_SECTIONS.forEach(sec => {
    const group = document.createElement('div');
    group.className = 'tab-group' + (sec.id === activeMainTab ? ' active' : '');
    group.id = 'tabGroup_' + sec.id;

    const btn = document.createElement('button');
    btn.className = 'tab-main-btn';
    btn.id = 'mainTab_' + sec.id;
    btn.textContent = sec.label;
    btn.onclick = () => setMainTab(sec.id);

    const pop = document.createElement('button');
    pop.className = 'tab-pop-btn';
    pop.textContent = '↗';
    pop.title = `Open ${sec.label} in standalone window`;
    pop.onclick = (e) => {
      e.stopPropagation();
      openSectionPopout(sec.id);
    };

    group.appendChild(btn);
    group.appendChild(pop);
    container.appendChild(group);
  });
}

function openSectionPopout(sectionId) {
  const sec = WORKSPACE_SECTIONS.find(s => s.id === sectionId);
  if (!sec) return;
  const targetUrl = `${location.pathname}?view=${encodeURIComponent(sec.id)}&standalone=1`;
  window.open(targetUrl, '_blank');
}

function setMainTab(tabId, skipUrlSync = false) {
  const sec = WORKSPACE_SECTIONS.find(s => s.id === tabId) || WORKSPACE_SECTIONS[0];
  activeMainTab = sec.id;

  WORKSPACE_SECTIONS.forEach(s => {
    const el = document.getElementById(s.elementId);
    if (el) el.classList.toggle('active', s.id === sec.id);
    const grp = document.getElementById('tabGroup_' + s.id);
    if (grp) grp.classList.toggle('active', s.id === sec.id);
  });

  const mapViewTabs = document.getElementById('mapViewTabs');
  if (mapViewTabs) {
    mapViewTabs.style.display = sec.id === 'map' ? 'flex' : 'none';
  }

  document.title = `ARISE Control • ${sec.label}`;
  const hdrSub = document.getElementById('hdrSub');
  if (hdrSub && isStandaloneMode) {
    hdrSub.textContent = sec.label;
  }

  if (!isStandaloneMode && !skipUrlSync) {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('view', sec.id);
      url.searchParams.delete('standalone');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (_) {
      try {
        history.replaceState(null, '', `?view=${encodeURIComponent(sec.id)}`);
      } catch (__) { /* ignore on restricted origins */ }
    }
  }

  requestAnimationFrame(() => {
    if (sec.id === 'tune') resizeTuneCanvas();
    if (sec.id === 'map' && typeof resizeCanvas === 'function') resizeCanvas();
  });
}

function initRouting() {
  const params = new URLSearchParams(window.location.search);
  isStandaloneMode = params.get('standalone') === '1';
  if (isStandaloneMode) {
    document.body.classList.add('standalone-mode');
  }
  const reqView = params.get('view');
  const valid = WORKSPACE_SECTIONS.find(s => s.id === reqView);
  const initialTab = valid ? valid.id : 'tune';

  renderMainTabs();
  setMainTab(initialTab, true);
}

// --- 2. GLOBAL STATE, POLLING & STANDARDIZED CONTROL HUB API ---
let polling = true;
let pollInFlight = false;

let liveState = {
  connected: false,
  opModeActive: false,
  x: 56.0, y: 8.0, headingDeg: 180.0,
  busy: false, rpm: 0, hoodDeg: 0, turretDeg: 0,
  battery: 0, loopMs: 0, state: 'Disconnected',
  tuneTarget: 0, tuneActual: 0, tuneError: 0, tuneOutput: 0,
  autoTunePhase: 'Idle', autoTuneKu: null, autoTuneTu: null, autoTuneRec: null
};

let lastHubAutoTuneRecSig = '';

async function sendCmd(action, payload = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1200);
  try {
    const res = await fetch('/api/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...payload }),
      signal: ctrl.signal
    });
    const j = await res.json();
    const msg = `${action} → ${j.ok ? 'OK' : (j.error || 'ERR')}`;
    if (typeof logMsg === 'function') logMsg(msg);
    return j;
  } catch (_) {
    if (typeof logMsg === 'function') logMsg(`${action} FAILED (offline)`);
    return { ok: false, offline: true };
  } finally {
    clearTimeout(timer);
  }
}

function togglePolling() {
  polling = !polling;
  const btn = document.getElementById('btnPoll');
  if (btn) btn.textContent = 'Telemetry: ' + (polling ? 'ON' : 'OFF');
}

function updateHeaderConnStatus() {
  const dot = document.getElementById('connDot');
  const txt = document.getElementById('connText');
  if (!dot || !txt) return;
  if (liveState.connected) {
    dot.className = 'dot ok';
    txt.textContent = liveState.opModeActive ? 'Robot Connected' : 'Hub Connected (Idle)';
  } else if (tuneSimMode) {
    dot.className = 'dot sim';
    txt.textContent = 'Sim Mode (Offline)';
  } else {
    dot.className = 'dot err';
    txt.textContent = 'Robot Disconnected';
  }
}

function emergencyStopAll() {
  if (autoTune.running) abortAutoTune(true);
  setPrimaryRunningState(false);
  setTransferRunningState(false);
  stepTestHigh = false;
  simShotQueue = [];
  tuneSim.motorEnabled = false;
  tuneSim.target = 0;
  tuneSim.output = 0;
  tuneSim.activeStep = false;
  const stepLbl = document.getElementById('stepToggleLabel');
  if (stepLbl) stepLbl.textContent = 'Step: OFF';
  const devBadge = document.getElementById('devStatusBadge');
  if (devBadge) devBadge.textContent = 'STOPPED (E-STOP)';
  sendCmd('STOP_ALL');
  tuneLog('EMERGENCY STOP_ALL triggered!');
}

async function pollState() {
  if (polling && !pollInFlight) {
    pollInFlight = true;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 150);
    try {
      const res = await fetch('/api/state', { cache: 'no-store', signal: ctrl.signal });
      if (res.ok) {
        const d = await res.json();
        liveState = { ...liveState, ...d, connected: true };
        updateHeaderConnStatus();

        const loopStr = (d.loopMs ?? 0).toFixed(1);
        const battStr = (d.battery ?? 0).toFixed(2);
        const elLoop = document.getElementById('hdrLoop');
        const elBatt = document.getElementById('hdrBatt');
        if (elLoop) elLoop.textContent = loopStr;
        if (elBatt) elBatt.textContent = battStr;

        // Inspect /api/state for embedded hardware device lists
        const stateHw = extractHardwareLists(d);
        if (stateHw) {
          applyDiscoveredHardware(stateHw.motors, stateHw.servos, true, false);
        }

        // Notify MAP / AUTO workspace if loaded
        if (typeof onMapLiveStateUpdate === 'function') {
          onMapLiveStateUpdate(d, loopStr, battStr);
        }

        // Feed live telemetry into TUNE oscilloscope if not in Sim Mode
        if (!tuneSimMode) {
          const targetVal = d.tuneTarget ?? (parseFloat(document.getElementById('inTarget').value) || 0);
          const actualVal = d.tuneActual ?? d.rpm ?? 0;
          pushGraphSample({
            t: performance.now(),
            target: targetVal,
            actual: actualVal,
            error: d.tuneError ?? (targetVal - actualVal),
            output: (d.tuneOutput ?? 0) * 100,
            rpm: d.rpm ?? 0,
            turretDeg: d.turretDeg ?? 0,
            hoodDeg: d.hoodDeg ?? 0,
            battery: d.battery ?? 0,
            loopMs: d.loopMs ?? 0
          });

          // Reflect Control Hub Auto-Tune status if provided
          if (d.autoTunePhase) {
            const cls = d.autoTunePhase === 'Complete' ? 'done'
              : (d.autoTunePhase === 'Aborted' || d.autoTunePhase === 'Timeout' ? 'aborted'
              : (d.autoTunePhase === 'Idle' ? '' : 'running'));
            setAutoTunePhaseUI(d.autoTunePhase, cls);
          }
          if (typeof d.autoTuneKu === 'number') {
            document.getElementById('atKu').textContent = d.autoTuneKu.toFixed(5);
          }
          if (typeof d.autoTuneTu === 'number') {
            document.getElementById('atTu').textContent = d.autoTuneTu.toFixed(3) + ' s';
          }
          if (d.autoTuneRec && typeof d.autoTuneRec.kP === 'number') {
            const sig = JSON.stringify([d.autoTunePhase, d.autoTuneRec.kP, d.autoTuneRec.kI, d.autoTuneRec.kD, d.autoTuneRec.kF]);
            if (sig !== lastHubAutoTuneRecSig) {
              lastHubAutoTuneRecSig = sig;
              finishAutoTune(d.autoTuneKu ?? null, d.autoTuneTu ?? null, d.autoTuneRec, 'Control Hub Auto-Tune');
            }
          }
        }
      }
    } catch (_) {
      liveState.connected = false;
      updateHeaderConnStatus();
    } finally {
      clearTimeout(timer);
      pollInFlight = false;
    }
  }
  setTimeout(pollState, 60);
}

// --- 3. AUTOMATIC HARDWARE DISCOVERY (MOTORS & SERVOS) ---
const DEFAULT_HARDWARE_DEVICES = {
  motors: ['flywheelMotor', 'turretMotor', 'intakeMotor', 'transferMotor', 'liftMotor'],
  servos: ['turretServo', 'hoodServo', 'rampServo']
};

const DEVICE_DEFAULTS = {
  flywheelMotor: { deviceType: 'DcMotorEx_Velocity', targetVelocity: 3200, powerLimit: 0.85, powerTransfer: 0.80, transferMotorName: 'intakeMotor',   kP: 0.0018, kI: 0.0001, kD: 0.0002, kF: 0.00028 },
  turretMotor:   { deviceType: 'DcMotorEx_Velocity', targetVelocity: 1200, powerLimit: 0.65, powerTransfer: 0.80, transferMotorName: 'intakeMotor',   kP: 0.0040, kI: 0.0001, kD: 0.0004, kF: 0.00030 },
  intakeMotor:   { deviceType: 'DcMotorEx_Velocity', targetVelocity: 2400, powerLimit: 0.85, powerTransfer: 0.80, transferMotorName: 'transferMotor', kP: 0.0020, kI: 0.0001, kD: 0.0001, kF: 0.00030 },
  transferMotor: { deviceType: 'DcMotorEx_Velocity', targetVelocity: 2200, powerLimit: 0.80, powerTransfer: 0.80, transferMotorName: 'intakeMotor',   kP: 0.0020, kI: 0.0001, kD: 0.0001, kF: 0.00030 },
  liftMotor:     { deviceType: 'DcMotorEx_Position', targetVelocity: 1200, powerLimit: 0.75, powerTransfer: 0.80, transferMotorName: 'intakeMotor',   kP: 0.0080, kI: 0.0000, kD: 0.0006, kF: 0.05000 },
  turretServo:   { deviceType: 'CRServo',            targetVelocity: 90,   powerLimit: 0.70, powerTransfer: 0.80, transferMotorName: 'intakeMotor',   kP: 0.0150, kI: 0.0000, kD: 0.0012, kF: 0.00000 },
  hoodServo:     { deviceType: 'Servo',              targetVelocity: 35,   powerLimit: 0.80, powerTransfer: 0.80, transferMotorName: 'intakeMotor',   kP: 0.0200, kI: 0.0000, kD: 0.0010, kF: 0.00000 },
  rampServo:     { deviceType: 'Servo',              targetVelocity: 45,   powerLimit: 0.80, powerTransfer: 0.80, transferMotorName: 'intakeMotor',   kP: 0.0200, kI: 0.0000, kD: 0.0010, kF: 0.00000 }
};

let discoveredHardware = {
  motors: [...DEFAULT_HARDWARE_DEVICES.motors],
  servos: [...DEFAULT_HARDWARE_DEVICES.servos],
  online: false
};
let lastHardwareSig = '';

function cleanDeviceList(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  arr.forEach(item => {
    const s = typeof item === 'string' ? item.trim() : (item && typeof item.name === 'string' ? item.name.trim() : '');
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  });
  return out;
}

function extractHardwareLists(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const src = (obj.hardwareDevices && typeof obj.hardwareDevices === 'object' && !Array.isArray(obj.hardwareDevices))
    ? obj.hardwareDevices
    : obj;

  const hasMotors = Array.isArray(src.motors);
  const hasServos = Array.isArray(src.servos);
  if (!hasMotors && !hasServos) return null;

  const motors = cleanDeviceList(src.motors);
  const servos = cleanDeviceList(src.servos);
  if (motors.length === 0 && servos.length === 0) return null;
  return { motors, servos };
}

function buildDeviceSelectOptions(selectEl, motors, servos, preferredDefault) {
  if (!selectEl) return;
  const prevVal = selectEl.value;
  selectEl.innerHTML = '';

  if (motors.length > 0) {
    const ogM = document.createElement('optgroup');
    ogM.label = 'Motors';
    motors.forEach(name => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      ogM.appendChild(opt);
    });
    selectEl.appendChild(ogM);
  }

  if (servos.length > 0) {
    const ogS = document.createElement('optgroup');
    ogS.label = 'Servos';
    servos.forEach(name => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      ogS.appendChild(opt);
    });
    selectEl.appendChild(ogS);
  }

  const customOpt = document.createElement('option');
  customOpt.value = '__custom__';
  customOpt.textContent = 'Custom...';
  selectEl.appendChild(customOpt);

  const all = new Set([...motors, ...servos, '__custom__']);
  if (prevVal && all.has(prevVal)) {
    selectEl.value = prevVal;
  } else if (preferredDefault && all.has(preferredDefault)) {
    selectEl.value = preferredDefault;
  } else if (motors.length > 0) {
    selectEl.value = motors[0];
  } else if (servos.length > 0) {
    selectEl.value = servos[0];
  } else {
    selectEl.value = '__custom__';
  }
}

function applyDiscoveredHardware(motors, servos, isOnline, forceStatus = true) {
  const sig = `${isOnline ? '1' : '0'}|${motors.join(',')}|${servos.join(',')}`;
  const changed = sig !== lastHardwareSig;
  lastHardwareSig = sig;
  discoveredHardware = { motors: [...motors], servos: [...servos], online: isOnline };

  if (changed) {
    const primSel = document.getElementById('hwDeviceSelect');
    const transSel = document.getElementById('transferDeviceSelect');
    const preferredPrimary = motors.includes('flywheelMotor') ? 'flywheelMotor' : (motors[0] || servos[0] || '__custom__');
    const preferredTransfer = motors.includes('intakeMotor')
      ? 'intakeMotor'
      : (motors.includes('transferMotor') ? 'transferMotor' : (motors[0] || servos[0] || '__custom__'));

    buildDeviceSelectOptions(primSel, motors, servos, preferredPrimary);
    buildDeviceSelectOptions(transSel, motors, servos, preferredTransfer);
  }

  if (changed || forceStatus) {
    const statusEl = document.getElementById('hwStatusLine');
    if (statusEl) {
      if (isOnline) {
        statusEl.textContent = `Found ${motors.length} motor${motors.length === 1 ? '' : 's'}, ${servos.length} servo${servos.length === 1 ? '' : 's'}`;
        statusEl.classList.add('online');
      } else {
        statusEl.textContent = 'Offline — using BioBuzz 2026 defaults';
        statusEl.classList.remove('online');
      }
    }
  }
}

async function fetchHardwareDevices(manual = false) {
  const statusEl = document.getElementById('hwStatusLine');
  if (manual && statusEl) {
    statusEl.textContent = 'Scanning Control Hub (/api/hardware)...';
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 500);
  try {
    const res = await fetch('/api/hardware', { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const hw = extractHardwareLists(data);
    if (!hw) throw new Error('Invalid hardware payload');
    applyDiscoveredHardware(hw.motors, hw.servos, true, true);
    if (manual) {
      tuneLog(`Hardware scan OK: ${hw.motors.length} motors, ${hw.servos.length} servos.`);
    }
    return hw;
  } catch (_) {
    applyDiscoveredHardware(DEFAULT_HARDWARE_DEVICES.motors, DEFAULT_HARDWARE_DEVICES.servos, false, true);
    if (manual) {
      tuneLog('Hardware scan offline — loaded BioBuzz 2026 default devices.');
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function getPrimaryDeviceName() {
  const sel = document.getElementById('hwDeviceSelect');
  if (!sel) return 'flywheelMotor';
  if (sel.value === '__custom__') {
    const custom = document.getElementById('hwDeviceCustom');
    return (custom && custom.value.trim()) ? custom.value.trim() : 'customMotor';
  }
  return sel.value || 'flywheelMotor';
}

function getTransferDeviceName() {
  const sel = document.getElementById('transferDeviceSelect');
  if (!sel) return 'intakeMotor';
  if (sel.value === '__custom__') {
    const custom = document.getElementById('transferDeviceCustom');
    return (custom && custom.value.trim()) ? custom.value.trim() : 'transferMotor';
  }
  return sel.value || 'intakeMotor';
}

function setTransferDeviceSelection(name) {
  const sel = document.getElementById('transferDeviceSelect');
  const custom = document.getElementById('transferDeviceCustom');
  if (!sel || !name) return;
  const hasOpt = Array.from(sel.options).some(o => o.value === name);
  if (hasOpt) {
    sel.value = name;
    if (custom) custom.style.display = 'none';
  } else {
    sel.value = '__custom__';
    if (custom) {
      custom.style.display = 'block';
      custom.value = name;
    }
  }
}

// --- 4. BALL LOADOUT (0-4 BALLS) & LOCALSTORAGE PERSISTENCE ---
let selectedBallCount = 4;

function getLoadoutStorageKey(motorName, ballCount) {
  return `${motorName}__balls_${ballCount}`;
}

function getDefaultProfileForDevice(motorName, ballCount) {
  const base = DEVICE_DEFAULTS[motorName] || {
    deviceType: motorName.toLowerCase().includes('servo') ? 'Servo' : 'DcMotorEx_Velocity',
    targetVelocity: motorName.toLowerCase().includes('servo') ? 45 : 3000,
    powerLimit: 0.85,
    powerTransfer: 0.80,
    transferMotorName: 'intakeMotor',
    kP: 0.0020,
    kI: 0.0001,
    kD: 0.0002,
    kF: 0.00028
  };
  const velBump = (base.deviceType === 'DcMotorEx_Velocity' && motorName === 'flywheelMotor')
    ? (ballCount * 25)
    : 0;
  return {
    targetVelocity: base.targetVelocity + velBump,
    powerLimit: base.powerLimit,
    powerTransfer: base.powerTransfer,
    transferMotorName: base.transferMotorName,
    kP: base.kP,
    kI: base.kI,
    kD: base.kD,
    kF: base.kF
  };
}

function updateLoadoutProfileTag() {
  const tag = document.getElementById('loadoutProfileTag');
  if (!tag) return;
  const dev = getPrimaryDeviceName();
  tag.textContent = `${dev} • ${selectedBallCount} ${selectedBallCount === 1 ? 'ball' : 'balls'}`;
}

function saveCurrentLoadoutProfile() {
  const motorName = getPrimaryDeviceName();
  const key = getLoadoutStorageKey(motorName, selectedBallCount);
  const profile = {
    targetVelocity: parseFloat(document.getElementById('inTarget').value) || 0,
    powerLimit: clampNum(parseFloat(document.getElementById('inPowerLimit').value), 0, 1, 0.85),
    powerTransfer: clampNum(parseFloat(document.getElementById('inPowerTransfer').value), -1, 1, 0.80),
    transferMotorName: getTransferDeviceName(),
    kP: parseFloat(document.getElementById('inP').value) || 0,
    kI: parseFloat(document.getElementById('inI').value) || 0,
    kD: parseFloat(document.getElementById('inD').value) || 0,
    kF: parseFloat(document.getElementById('inF').value) || 0
  };
  try {
    localStorage.setItem(key, JSON.stringify(profile));
  } catch (_) { /* ignore storage quota/privacy errors */ }
  updateLoadoutProfileTag();
}

function loadLoadoutProfile(motorName, ballCount, silent = false) {
  const key = getLoadoutStorageKey(motorName, ballCount);
  let profile = null;
  let fromStorage = false;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      profile = JSON.parse(raw);
      fromStorage = true;
    }
  } catch (_) { /* ignore */ }

  if (!profile || typeof profile !== 'object') {
    profile = getDefaultProfileForDevice(motorName, ballCount);
  }

  setPidUI(
    Number(profile.kP ?? 0.0018),
    Number(profile.kI ?? 0.0001),
    Number(profile.kD ?? 0.0002),
    Number(profile.kF ?? 0.00028),
    Number(profile.targetVelocity ?? 3200)
  );
  setPowerLimitUI(clampNum(Number(profile.powerLimit), 0, 1, 0.85));
  setTransferPowerUI(clampNum(Number(profile.powerTransfer), -1, 1, 0.80));
  if (profile.transferMotorName) {
    setTransferDeviceSelection(profile.transferMotorName);
  }

  updateLoadoutProfileTag();
  if (!silent) {
    tuneLog(`Loaded ${fromStorage ? 'saved' : 'default'} profile: ${key} (Target=${profile.targetVelocity}, Lim=${Number(profile.powerLimit).toFixed(2)})`);
  }
}

function selectBallCount(count) {
  selectedBallCount = Math.max(0, Math.min(4, parseInt(count, 10) || 0));
  for (let i = 0; i <= 4; i++) {
    const btn = document.getElementById('ballBtn' + i);
    if (btn) btn.classList.toggle('active', i === selectedBallCount);
  }
  loadLoadoutProfile(getPrimaryDeviceName(), selectedBallCount);
}

function onPrimaryDeviceChange() {
  const sel = document.getElementById('hwDeviceSelect');
  const custom = document.getElementById('hwDeviceCustom');
  if (sel && custom) {
    custom.style.display = sel.value === '__custom__' ? 'block' : 'none';
  }
  const devName = getPrimaryDeviceName();
  const def = DEVICE_DEFAULTS[devName];
  if (def && def.deviceType) {
    document.getElementById('hwDeviceType').value = def.deviceType;
    onDeviceTypeChange(true);
  } else if (discoveredHardware.servos.includes(devName)) {
    document.getElementById('hwDeviceType').value = devName.toLowerCase().includes('turret') ? 'CRServo' : 'Servo';
    onDeviceTypeChange(true);
  }
  loadLoadoutProfile(devName, selectedBallCount);
}

function onPrimaryCustomChange() {
  loadLoadoutProfile(getPrimaryDeviceName(), selectedBallCount);
}

function onTransferDeviceChange() {
  const sel = document.getElementById('transferDeviceSelect');
  const custom = document.getElementById('transferDeviceCustom');
  if (sel && custom) {
    custom.style.display = sel.value === '__custom__' ? 'block' : 'none';
  }
  saveCurrentLoadoutProfile();
}

function onTransferCustomChange() {
  saveCurrentLoadoutProfile();
}

// --- 5. OSCILLOSCOPE, STEP METRICS, MOTOR & TRANSFER CONTROLS ---
const tuneCanvas = document.getElementById('tuneCanvas');
const tuneCtx = tuneCanvas.getContext('2d');

const CHANNELS = [
  { key: 'target',    label: 'Target Vel', color: '#60a5fa', enabled: true,  dashed: true,  unit: '' },
  { key: 'actual',    label: 'Actual Vel', color: '#4ade80', enabled: true,  dashed: false, unit: '' },
  { key: 'error',     label: 'Error',      color: '#f87171', enabled: false, dashed: false, unit: '' },
  { key: 'output',    label: 'Power×100',  color: '#fbbf24', enabled: false, dashed: false, unit: '%' },
  { key: 'rpm',       label: 'RPM',        color: '#c084fc', enabled: false, dashed: false, unit: '' },
  { key: 'turretDeg', label: 'Turret°',    color: '#2dd4bf', enabled: false, dashed: false, unit: '°' },
  { key: 'hoodDeg',   label: 'Hood°',      color: '#fb923c', enabled: false, dashed: false, unit: '°' },
  { key: 'battery',   label: 'Batt V',     color: '#a3e635', enabled: false, dashed: false, unit: 'V' },
  { key: 'loopMs',    label: 'Loop ms',    color: '#94a3b8', enabled: false, dashed: false, unit: 'ms' }
];

let graphPaused = false;
let graphWindowSec = 10;
let graphScaleMode = 'auto'; // 'auto' | 'fixed'
let graphYMin = 0;
let graphYMax = 4000;
let graphData = [];
const MAX_GRAPH_HISTORY_MS = 35000;

let tuneSimMode = false;
let stepTestHigh = false;
let primaryMotorRunning = false;
let transferMotorRunning = false;
let simShotQueue = []; // timestamps (ms) for sequential multi-ball velocity dips
let simShotTotal = 0;
let simShotFired = 0;

// Step-Response Metrics Tracker
const stepMetrics = {
  active: false,
  startTime: 0,
  initialVal: 0,
  targetVal: 0,
  delta: 0,
  t10: null,
  t90: null,
  peakVal: 0,
  lastOutsideTime: 0,
  riseMs: null,
  overshootPct: null,
  settleMs: null,
  sse: null
};

// Client-Side 2nd-Order Physics Simulator (Velocity / Position / Servo)
const tuneSim = {
  pos: 0,
  vel: 0,
  integral: 0,
  prevErr: 0,
  target: 0,
  output: 0,
  motorEnabled: false,
  lastTs: performance.now(),
  activeStep: false
};

// Auto-Tune State + Rollback Snapshot
let preAutoTuneSnapshot = null;

const autoTune = {
  running: false,
  method: 'ITERATIVE_AUTO_APPLY',
  startTime: 0,
  timeoutSec: 18,
  powerLimit: 0.85,
  minLim: -5000,
  maxLim: 5000,
  centerSetpoint: 3200,
  relayHigh: true,
  crossings: [],
  peaksHigh: [],
  peaksLow: [],
  cycleMax: -Infinity,
  cycleMin: Infinity,
  stepStartVal: 0,
  stepSamples: [],
  // Iterative Auto-Apply state
  iterCycle: 0,
  iterMaxCycles: 5,
  iterSubPhase: 'prep', // 'prep' | 'step'
  iterPhaseStartMs: 0,
  iterStepInitialVal: 0,
  iterStepPeak: 0,
  iterT10: null,
  iterT90: null,
  iterSseSamples: [],
  iterOutSamples: [],
  iterActualSamples: [],
  iterWorkGains: null,
  ku: null,
  tu: null,
  rec: null
};

function clampNum(val, min, max, fallback) {
  if (typeof val !== 'number' || !isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function tuneLog(msg) {
  const box = document.getElementById('tuneLogBox');
  if (!box) return;
  const t = new Date().toLocaleTimeString();
  box.innerHTML = `[${t}] ${msg}<br>` + box.innerHTML;
}

function setPrimaryRunningState(isRunning) {
  primaryMotorRunning = isRunning;
  const badge = document.getElementById('primaryStatusBadge');
  if (badge) {
    badge.textContent = isRunning ? 'RUNNING' : 'STOPPED';
    badge.className = 'status-badge ' + (isRunning ? 'on' : 'off');
  }
}

function setTransferRunningState(isRunning) {
  transferMotorRunning = isRunning;
  const badge = document.getElementById('transferStatusBadge');
  if (badge) {
    badge.textContent = isRunning ? 'RUNNING' : 'STOPPED';
    badge.className = 'status-badge ' + (isRunning ? 'on' : 'off');
  }
}

function initChannelBar() {
  const bar = document.getElementById('channelBar');
  if (!bar) return;
  bar.innerHTML = '';
  CHANNELS.forEach((ch, idx) => {
    const lbl = document.createElement('label');
    lbl.className = 'ch-item';
    lbl.innerHTML = `
      <input type="checkbox" ${ch.enabled ? 'checked' : ''} onchange="toggleChannel(${idx}, this.checked)" />
      <span class="ch-swatch" style="background:${ch.color}"></span>
      <span>${ch.label}</span>
      <span class="ch-val" id="chVal_${ch.key}">--</span>
    `;
    bar.appendChild(lbl);
  });
}

function toggleChannel(idx, checked) {
  CHANNELS[idx].enabled = checked;
}

function toggleGraphPause() {
  graphPaused = !graphPaused;
  const btn = document.getElementById('btnGraphPause');
  btn.textContent = graphPaused ? 'Resume' : 'Pause';
  btn.classList.toggle('primary', !graphPaused);
  btn.classList.toggle('warn', graphPaused);
}

function clearGraph() {
  graphData = [];
  simShotQueue = [];
  resetStepMetrics();
  tuneLog('Graph cleared.');
}

function setGraphWindow(sec) {
  graphWindowSec = sec;
  [5, 10, 30].forEach(s => document.getElementById('win' + s).classList.toggle('active', s === sec));
}

function setGraphScaleMode(mode) {
  graphScaleMode = mode;
  document.getElementById('scaleAuto').classList.toggle('active', mode === 'auto');
  document.getElementById('scaleFixed').classList.toggle('active', mode === 'fixed');
  document.getElementById('fixedYBox').style.display = mode === 'fixed' ? 'inline-flex' : 'none';
}

function updateFixedY() {
  const mn = parseFloat(document.getElementById('yMinInput').value);
  const mx = parseFloat(document.getElementById('yMaxInput').value);
  if (!isNaN(mn)) graphYMin = mn;
  if (!isNaN(mx) && mx > graphYMin) graphYMax = mx;
}

function toggleTuneSimMode() {
  tuneSimMode = !tuneSimMode;
  const btn = document.getElementById('btnSimMode');
  btn.textContent = 'Sim Mode: ' + (tuneSimMode ? 'ON' : 'OFF');
  btn.classList.toggle('active-toggle', tuneSimMode);

  const shootBtn = document.getElementById('btnSimShoot');
  if (shootBtn) shootBtn.style.display = tuneSimMode ? 'inline-block' : 'none';

  if (tuneSimMode) {
    tuneSim.lastTs = performance.now();
    tuneSim.integral = 0;
    tuneSim.prevErr = 0;
    tuneLog('Sim Mode ENABLED (2nd-order velocity + multi-ball physics active).');
  } else {
    simShotQueue = [];
    tuneLog('Sim Mode DISABLED (reading live /api/state).');
  }
  updateHeaderConnStatus();
}

function triggerSimShoot(waitForSpinup = false) {
  if (!tuneSimMode) {
    tuneLog('Enable Sim Mode first to run Sim Shoot.');
    return;
  }
  if (selectedBallCount <= 0) {
    tuneLog('[SIM] 0 balls loaded — select 1–4 balls to simulate shots.');
    return;
  }
  const cfg = getCurrentControlPayload();
  if (!tuneSim.motorEnabled || Math.abs(tuneSim.target) < 10) {
    tuneSim.motorEnabled = true;
    tuneSim.target = cfg.targetVelocity;
    setPrimaryRunningState(true);
    triggerStepTracker(cfg.targetVelocity, getSimActualValue());
  }

  const now = performance.now();
  const initialDelay = waitForSpinup ? 700 : 120;
  simShotQueue = [];
  simShotTotal = selectedBallCount;
  simShotFired = 0;
  for (let i = 0; i < selectedBallCount; i++) {
    simShotQueue.push(now + initialDelay + i * 240);
  }
  tuneLog(`[SIM] Sim Shoot queued: ${selectedBallCount} ball${selectedBallCount > 1 ? 's' : ''} (240ms spacing).`);
}

function onDeviceTypeChange(skipSave = false) {
  const type = document.getElementById('hwDeviceType').value;
  const slT = document.getElementById('slTarget');
  const inT = document.getElementById('inTarget');
  if (type === 'DcMotorEx_Velocity') {
    slT.min = -5000; slT.max = 5000; slT.step = 25; inT.step = 25;
  } else if (type === 'DcMotorEx_Position') {
    slT.min = -3000; slT.max = 3000; slT.step = 10; inT.step = 10;
  } else if (type === 'CRServo') {
    slT.min = -180; slT.max = 180; slT.step = 1; inT.step = 1;
  } else {
    slT.min = 0; slT.max = 180; slT.step = 1; inT.step = 1;
  }
  if (!skipSave) saveCurrentLoadoutProfile();
}

function setPidUI(p, i, d, f, target) {
  const setPair = (k, val) => {
    const sl = document.getElementById('sl' + k);
    const inp = document.getElementById('in' + k);
    if (!sl || !inp) return;
    if (val > parseFloat(sl.max)) sl.max = val * 1.5;
    if (val < parseFloat(sl.min)) sl.min = val < 0 ? val * 1.5 : 0;
    sl.value = val;
    inp.value = val;
  };
  setPair('P', p);
  setPair('I', i);
  setPair('D', d);
  setPair('F', f);
  if (target !== undefined) setPair('Target', target);
}

function setPowerLimitUI(val) {
  const v = clampNum(val, 0, 1, 0.85);
  document.getElementById('slPowerLimit').value = v;
  document.getElementById('inPowerLimit').value = v.toFixed(2);
}

function setTransferPowerUI(val) {
  const v = clampNum(val, -1, 1, 0.80);
  document.getElementById('slPowerTransfer').value = v;
  document.getElementById('inPowerTransfer').value = v.toFixed(2);
}

function syncPid(k, val, fromSlider) {
  const num = parseFloat(val);
  if (isNaN(num)) return;
  if (fromSlider) {
    document.getElementById('in' + k).value = num;
  } else {
    const sl = document.getElementById('sl' + k);
    if (num > parseFloat(sl.max)) sl.max = num * 1.5;
    if (num < parseFloat(sl.min)) sl.min = num < 0 ? num * 1.5 : 0;
    sl.value = num;
  }
  saveCurrentLoadoutProfile();
}

function syncPrimaryParam(k, val, fromSlider) {
  const num = parseFloat(val);
  if (isNaN(num)) return;
  if (k === 'PowerLimit') {
    const clamped = clampNum(num, 0, 1, 0.85);
    document.getElementById('slPowerLimit').value = clamped;
    document.getElementById('inPowerLimit').value = clamped.toFixed(2);
  } else {
    if (fromSlider) {
      document.getElementById('in' + k).value = num;
    } else {
      const sl = document.getElementById('sl' + k);
      if (num > parseFloat(sl.max)) sl.max = num * 1.5;
      if (num < parseFloat(sl.min)) sl.min = num < 0 ? num * 1.5 : 0;
      sl.value = num;
    }
    if (tuneSimMode && primaryMotorRunning && k === 'Target') {
      tuneSim.target = num;
    }
  }
  saveCurrentLoadoutProfile();
}

function syncTransferPower(val, fromSlider) {
  const num = parseFloat(val);
  if (isNaN(num)) return;
  const clamped = clampNum(num, -1, 1, 0.80);
  if (fromSlider) {
    document.getElementById('inPowerTransfer').value = clamped.toFixed(2);
  } else {
    document.getElementById('slPowerTransfer').value = clamped;
    document.getElementById('inPowerTransfer').value = clamped.toFixed(2);
  }
  saveCurrentLoadoutProfile();
}

function getCurrentControlPayload() {
  return {
    device: getPrimaryDeviceName(),
    deviceType: document.getElementById('hwDeviceType').value,
    targetVelocity: parseFloat(document.getElementById('inTarget').value) || 0,
    powerLimit: clampNum(parseFloat(document.getElementById('inPowerLimit').value), 0, 1, 0.85),
    kP: parseFloat(document.getElementById('inP').value) || 0,
    kI: parseFloat(document.getElementById('inI').value) || 0,
    kD: parseFloat(document.getElementById('inD').value) || 0,
    kF: parseFloat(document.getElementById('inF').value) || 0,
    ballCount: selectedBallCount
  };
}

function cmdRunMotor() {
  const payload = getCurrentControlPayload();
  saveCurrentLoadoutProfile();
  setPrimaryRunningState(true);
  stepTestHigh = true;
  document.getElementById('stepToggleLabel').textContent = `Target: ${payload.targetVelocity}`;
  document.getElementById('devStatusBadge').textContent = `Running (${payload.ballCount}b)`;

  const currentActual = tuneSimMode ? getSimActualValue() : (liveState.tuneActual ?? liveState.rpm ?? 0);
  triggerStepTracker(payload.targetVelocity, currentActual);

  if (tuneSimMode) {
    tuneSim.motorEnabled = true;
    tuneSim.target = payload.targetVelocity;
    tuneSim.integral = 0;
    tuneLog(`[SIM] RUN_MOTOR (${payload.device}): target=${payload.targetVelocity}, lim=${payload.powerLimit.toFixed(2)}, balls=${payload.ballCount}`);
  } else {
    tuneLog(`RUN_MOTOR (${payload.device}): target=${payload.targetVelocity}, lim=${payload.powerLimit.toFixed(2)}, balls=${payload.ballCount}`);
  }
  sendCmd('RUN_MOTOR', payload);
}

function cmdStopMotor() {
  const payload = getCurrentControlPayload();
  setPrimaryRunningState(false);
  stepTestHigh = false;
  simShotQueue = [];
  document.getElementById('stepToggleLabel').textContent = 'Step: OFF';
  document.getElementById('devStatusBadge').textContent = 'Stopped';

  if (tuneSimMode) {
    tuneSim.motorEnabled = false;
    tuneSim.target = 0;
    tuneSim.output = 0;
    tuneLog(`[SIM] STOP_MOTOR (${payload.device})`);
  } else {
    tuneLog(`STOP_MOTOR (${payload.device})`);
  }
  sendCmd('STOP_MOTOR', { device: payload.device, deviceType: payload.deviceType });
}

function cmdStepTest() {
  const payload = getCurrentControlPayload();
  saveCurrentLoadoutProfile();
  stepTestHigh = !stepTestHigh;
  const nextTarget = stepTestHigh ? payload.targetVelocity : 0;

  setPrimaryRunningState(stepTestHigh);
  document.getElementById('stepToggleLabel').textContent = stepTestHigh ? `Step: ${nextTarget}` : 'Step: 0';
  document.getElementById('devStatusBadge').textContent = `Step -> ${nextTarget}`;

  const currentActual = tuneSimMode ? getSimActualValue() : (liveState.tuneActual ?? liveState.rpm ?? 0);
  resetStepMetrics();
  triggerStepTracker(nextTarget, currentActual);

  if (tuneSimMode) {
    tuneSim.motorEnabled = stepTestHigh;
    tuneSim.target = nextTarget;
    tuneSim.integral = 0;
    tuneLog(`[SIM] STEP_TEST (${payload.device}) -> ${nextTarget} (${payload.ballCount} balls)`);
  } else {
    tuneLog(`STEP_TEST (${payload.device}) -> ${nextTarget}`);
  }
  sendCmd('STEP_TEST', { ...payload, targetVelocity: nextTarget });
}

function cmdApplyPidf(autoApplied = false) {
  const payload = getCurrentControlPayload();
  saveCurrentLoadoutProfile();
  if (tuneSimMode) {
    if (tuneSim.motorEnabled) {
      triggerStepTracker(payload.targetVelocity, getSimActualValue());
      tuneSim.target = payload.targetVelocity;
      tuneSim.integral = 0;
    }
    if (!autoApplied) {
      tuneLog(`[SIM] SET_PIDF (${payload.device}): P=${payload.kP} I=${payload.kI} D=${payload.kD} F=${payload.kF}`);
    }
  } else if (!autoApplied) {
    tuneLog(`SET_PIDF (${payload.device}): P=${payload.kP} I=${payload.kI} D=${payload.kD} F=${payload.kF}`);
  }
  sendCmd('SET_PIDF', { ...payload, autoApplied: Boolean(autoApplied) });
  document.getElementById('devStatusBadge').textContent = autoApplied ? 'PIDF Auto-Applied' : 'PIDF Applied';
}

function cmdRunTransfer() {
  const transferDevice = getTransferDeviceName();
  const powerTransfer = clampNum(parseFloat(document.getElementById('inPowerTransfer').value), -1, 1, 0.80);
  saveCurrentLoadoutProfile();
  setTransferRunningState(true);
  sendCmd('SET_TRANSFER', { transferDevice, powerTransfer, ballCount: selectedBallCount });
  tuneLog(`SET_TRANSFER (${transferDevice}): power=${powerTransfer.toFixed(2)}, balls=${selectedBallCount}`);
}

function cmdStopTransfer() {
  const transferDevice = getTransferDeviceName();
  setTransferRunningState(false);
  sendCmd('STOP_TRANSFER', { transferDevice });
  tuneLog(`STOP_TRANSFER (${transferDevice})`);
}

function cmdRunPrimaryAndTransfer() {
  cmdRunMotor();
  cmdRunTransfer();
  if (tuneSimMode && selectedBallCount > 0) {
    triggerSimShoot(true);
  }
}

// --- 6. STEP-RESPONSE METRICS CALCULATOR ---
function resetStepMetrics() {
  stepMetrics.active = false;
  stepMetrics.riseMs = null;
  stepMetrics.overshootPct = null;
  stepMetrics.settleMs = null;
  stepMetrics.sse = null;
  renderStepMetrics();
}

function triggerStepTracker(newTarget, currentActual) {
  const delta = newTarget - currentActual;
  if (Math.abs(delta) < 1e-3) return;
  const now = performance.now();
  stepMetrics.active = true;
  stepMetrics.startTime = now;
  stepMetrics.initialVal = currentActual;
  stepMetrics.targetVal = newTarget;
  stepMetrics.delta = delta;
  stepMetrics.t10 = null;
  stepMetrics.t90 = null;
  stepMetrics.peakVal = currentActual;
  stepMetrics.lastOutsideTime = now;
  stepMetrics.riseMs = null;
  stepMetrics.overshootPct = 0;
  stepMetrics.settleMs = null;
  stepMetrics.sse = delta;
  renderStepMetrics();
}

function updateStepMetrics(nowMs, targetVal, actualVal) {
  if (!stepMetrics.active) {
    if (Math.abs(targetVal - stepMetrics.targetVal) > 0.5) {
      triggerStepTracker(targetVal, actualVal);
    }
    return;
  }
  if (Math.abs(targetVal - stepMetrics.targetVal) > 0.5) {
    triggerStepTracker(targetVal, actualVal);
    return;
  }

  const d = stepMetrics.delta;
  const progress = (actualVal - stepMetrics.initialVal) / d;

  if (stepMetrics.t10 === null && progress >= 0.1) stepMetrics.t10 = nowMs;
  if (stepMetrics.t90 === null && progress >= 0.9) {
    stepMetrics.t90 = nowMs;
    if (stepMetrics.t10 !== null) stepMetrics.riseMs = Math.max(0, stepMetrics.t90 - stepMetrics.t10);
  }

  if ((d > 0 && actualVal > stepMetrics.peakVal) || (d < 0 && actualVal < stepMetrics.peakVal)) {
    stepMetrics.peakVal = actualVal;
  }
  const over = ((stepMetrics.peakVal - stepMetrics.targetVal) / d) * 100;
  stepMetrics.overshootPct = Math.max(0, over);

  const tol = Math.max(0.02 * Math.abs(d), 0.5);
  if (Math.abs(actualVal - stepMetrics.targetVal) > tol) {
    stepMetrics.lastOutsideTime = nowMs;
    stepMetrics.settleMs = null;
  } else if (nowMs - stepMetrics.lastOutsideTime >= 250 && stepMetrics.settleMs === null) {
    stepMetrics.settleMs = Math.max(0, stepMetrics.lastOutsideTime - stepMetrics.startTime);
  }

  stepMetrics.sse = stepMetrics.targetVal - actualVal;
  renderStepMetrics();
}

function renderStepMetrics() {
  const elR = document.getElementById('mRise');
  const elO = document.getElementById('mOver');
  const elS = document.getElementById('mSettle');
  const elE = document.getElementById('mSse');
  if (!elR) return;

  elR.textContent = stepMetrics.riseMs !== null ? `${Math.round(stepMetrics.riseMs)} ms` : '-- ms';
  elO.textContent = stepMetrics.overshootPct !== null ? `${stepMetrics.overshootPct.toFixed(1)} %` : '-- %';
  elO.className = 'v' + (stepMetrics.overshootPct > 20 ? ' danger' : (stepMetrics.overshootPct > 10 ? ' warn' : ''));
  elS.textContent = stepMetrics.settleMs !== null ? `${Math.round(stepMetrics.settleMs)} ms` : '-- ms';
  elE.textContent = stepMetrics.sse !== null ? stepMetrics.sse.toFixed(2) : '--';
}

// --- 7. LIVE AUTO-APPLY AUTO-TUNE & ROLLBACK ---
function isAutoApplyLive() {
  const el = document.getElementById('atAutoApply');
  return el ? el.checked : true;
}

function onAutoApplyToggle() {
  const btn = document.getElementById('btnApplyRec');
  if (!btn) return;
  btn.disabled = isAutoApplyLive() || !autoTune.rec;
}

function setAutoTunePhaseUI(text, cls) {
  const pill = document.getElementById('atPhasePill');
  if (!pill) return;
  pill.textContent = text;
  pill.className = 'phase-pill ' + (cls || '');
}

function updateRecDisplay(rec) {
  document.getElementById('recP').textContent = rec.kP.toFixed(5);
  document.getElementById('recI').textContent = rec.kI.toFixed(5);
  document.getElementById('recD').textContent = rec.kD.toFixed(5);
  document.getElementById('recF').textContent = rec.kF.toFixed(5);
}

function applyAutoTuneGainsLive(rec, sendRunMotor = true) {
  const cleanRec = {
    kP: Number(rec.kP.toFixed(5)),
    kI: Number(rec.kI.toFixed(5)),
    kD: Number(rec.kD.toFixed(5)),
    kF: Number(rec.kF.toFixed(5))
  };
  setPidUI(cleanRec.kP, cleanRec.kI, cleanRec.kD, cleanRec.kF);
  saveCurrentLoadoutProfile();

  const payload = getCurrentControlPayload();
  sendCmd('SET_PIDF', { ...payload, autoApplied: true });
  if (sendRunMotor) {
    setPrimaryRunningState(true);
    sendCmd('RUN_MOTOR', payload);
  }
  document.getElementById('devStatusBadge').textContent = 'Auto-Applied Live ✓';
}

function startAutoTune() {
  const cfg = getCurrentControlPayload();
  const method = document.getElementById('atMethod').value;
  const timeoutSec = Math.max(4, parseFloat(document.getElementById('atTimeout').value) || 18);
  const maxCycles = Math.max(2, Math.min(12, parseInt(document.getElementById('atMaxCycles').value, 10) || 5));
  const autoApplyLive = isAutoApplyLive();
  const isVel = cfg.deviceType === 'DcMotorEx_Velocity';

  // Capture rollback snapshot before modifying anything
  preAutoTuneSnapshot = {
    kP: cfg.kP,
    kI: cfg.kI,
    kD: cfg.kD,
    kF: cfg.kF,
    targetVelocity: cfg.targetVelocity,
    powerLimit: cfg.powerLimit
  };
  document.getElementById('btnAtRollback').disabled = false;

  const limSpan = isVel ? 5000 : (cfg.deviceType === 'DcMotorEx_Position' ? 3000 : 180);
  const targetVel = Math.abs(cfg.targetVelocity) > 1 ? cfg.targetVelocity : (isVel ? 3000 : 90);

  autoTune.running = true;
  autoTune.method = method;
  autoTune.startTime = performance.now();
  autoTune.timeoutSec = timeoutSec;
  autoTune.powerLimit = Math.max(0.1, Math.min(1.0, cfg.powerLimit));
  autoTune.minLim = cfg.deviceType === 'Servo' ? 0 : -limSpan;
  autoTune.maxLim = limSpan;
  autoTune.centerSetpoint = targetVel;
  autoTune.relayHigh = true;
  autoTune.crossings = [];
  autoTune.peaksHigh = [];
  autoTune.peaksLow = [];
  autoTune.cycleMax = -Infinity;
  autoTune.cycleMin = Infinity;
  autoTune.stepStartVal = getSimActualValue();
  autoTune.stepSamples = [];
  autoTune.ku = null;
  autoTune.tu = null;
  autoTune.rec = null;

  // Iterative Auto-Apply state
  autoTune.iterCycle = 1;
  autoTune.iterMaxCycles = maxCycles;
  autoTune.iterSubPhase = 'prep';
  autoTune.iterPhaseStartMs = performance.now();
  autoTune.iterStepInitialVal = getSimActualValue();
  autoTune.iterStepPeak = 0;
  autoTune.iterT10 = null;
  autoTune.iterT90 = null;
  autoTune.iterSseSamples = [];
  autoTune.iterOutSamples = [];
  autoTune.iterActualSamples = [];
  autoTune.iterWorkGains = {
    kP: cfg.kP > 0 ? cfg.kP : (isVel ? 0.0012 : 0.008),
    kI: cfg.kI >= 0 ? cfg.kI : 0,
    kD: cfg.kD >= 0 ? cfg.kD : (isVel ? 0.0001 : 0.0005),
    kF: cfg.kF >= 0 ? cfg.kF : (isVel ? 0.00018 : 0)
  };

  document.getElementById('atKu').textContent = '--';
  document.getElementById('atTu').textContent = '--';
  document.getElementById('btnApplyRec').disabled = true;
  ['P', 'I', 'D', 'F'].forEach(k => { document.getElementById('rec' + k).textContent = '--'; });

  const phaseLabel = method === 'ITERATIVE_AUTO_APPLY'
    ? `Cycle 1/${maxCycles}`
    : (method === 'RELAY_ZN' ? 'Relay Oscillation' : 'Step Sweep');
  setAutoTunePhaseUI(phaseLabel, 'running');
  document.getElementById('atDetailText').textContent = `Running ${method} on ${cfg.device}...`;
  setPrimaryRunningState(true);

  sendCmd('AUTO_TUNE_START', {
    device: cfg.device,
    deviceType: cfg.deviceType,
    method,
    powerLimit: autoTune.powerLimit,
    timeoutSec,
    targetVelocity: targetVel,
    ballCount: selectedBallCount,
    autoApplyLive
  });

  if (tuneSimMode) {
    tuneSim.motorEnabled = true;
    tuneSim.integral = 0;
    tuneSim.prevErr = 0;
    tuneSim.target = method === 'ITERATIVE_AUTO_APPLY' ? 0 : targetVel;
    tuneLog(`[SIM] Auto-Tune started (${method}) on ${cfg.device} • lim=${autoTune.powerLimit.toFixed(2)}, liveApply=${autoApplyLive ? 'ON' : 'OFF'}`);
  } else {
    tuneLog(`Auto-Tune started (${method}) on ${cfg.device} • lim=${autoTune.powerLimit.toFixed(2)}, liveApply=${autoApplyLive ? 'ON' : 'OFF'}`);
  }
}

function abortAutoTune(silent = false) {
  const cfg = getCurrentControlPayload();
  autoTune.running = false;
  setAutoTunePhaseUI('Aborted', 'aborted');
  document.getElementById('atDetailText').textContent = 'Auto-Tune aborted.';
  if (!silent) {
    sendCmd('AUTO_TUNE_STOP', { device: cfg.device });
    tuneLog(`Auto-Tune aborted (${cfg.device}).`);
  }
}

function rollbackAutoTune() {
  if (!preAutoTuneSnapshot) {
    tuneLog('No pre-Auto-Tune snapshot to rollback.');
    return;
  }
  if (autoTune.running) abortAutoTune(true);

  const s = preAutoTuneSnapshot;
  setPidUI(s.kP, s.kI, s.kD, s.kF, s.targetVelocity);
  setPowerLimitUI(s.powerLimit);
  saveCurrentLoadoutProfile();

  const payload = getCurrentControlPayload();
  sendCmd('SET_PIDF', { ...payload, autoApplied: false });

  if (tuneSimMode && tuneSim.motorEnabled) {
    tuneSim.target = s.targetVelocity;
    tuneSim.integral = 0;
  }
  setAutoTunePhaseUI('Rolled Back', '');
  document.getElementById('atDetailText').textContent = 'Restored pre-Auto-Tune values.';
  document.getElementById('devStatusBadge').textContent = 'Rolled Back';
  tuneLog(`↺ Rollback restored: kP=${s.kP}, kI=${s.kI}, kD=${s.kD}, kF=${s.kF}, target=${s.targetVelocity}, lim=${s.powerLimit.toFixed(2)}`);
}

function finishAutoTune(ku, tu, rec, detail, alreadyApplied = false) {
  autoTune.running = false;
  autoTune.ku = ku;
  autoTune.tu = tu;
  autoTune.rec = rec;

  setAutoTunePhaseUI('Complete', 'done');
  if (ku !== null && typeof ku === 'number') {
    document.getElementById('atKu').textContent = ku.toFixed(5);
  } else if (typeof ku === 'string') {
    document.getElementById('atKu').textContent = ku;
  }
  if (tu !== null && typeof tu === 'number') {
    document.getElementById('atTu').textContent = tu.toFixed(3) + ' s';
  } else if (typeof tu === 'string') {
    document.getElementById('atTu').textContent = tu;
  }
  updateRecDisplay(rec);

  if (isAutoApplyLive()) {
    if (!alreadyApplied) {
      applyAutoTuneGainsLive(rec, true);
    }
    document.getElementById('btnApplyRec').disabled = true;
    document.getElementById('atDetailText').textContent = `${detail || 'Done'} • Auto-Applied ✓`;
    tuneLog(`Auto-Tune Complete & Auto-Applied: kP=${rec.kP.toFixed(5)}, kI=${rec.kI.toFixed(5)}, kD=${rec.kD.toFixed(5)}, kF=${rec.kF.toFixed(5)}`);
  } else {
    document.getElementById('btnApplyRec').disabled = false;
    document.getElementById('atDetailText').textContent = `${detail || 'Done'} • Ready to Apply`;
    tuneLog(`Auto-Tune Complete (awaiting Apply): kP=${rec.kP.toFixed(5)}, kI=${rec.kI.toFixed(5)}, kD=${rec.kD.toFixed(5)}, kF=${rec.kF.toFixed(5)}`);
  }
}

function applyRecommendedPidf() {
  if (!autoTune.rec) return;
  const r = autoTune.rec;
  setPidUI(
    Number(r.kP.toFixed(5)),
    Number(r.kI.toFixed(5)),
    Number(r.kD.toFixed(5)),
    Number(r.kF.toFixed(5))
  );
  cmdApplyPidf(false);
  tuneLog('Applied Recommended PIDF gains manually.');
}

// --- 8. CLIENT-SIDE 2ND-ORDER PHYSICS SIMULATOR (WITH MULTI-BALL DROPS) ---
function getSimActualValue() {
  const type = document.getElementById('hwDeviceType').value;
  return type === 'DcMotorEx_Velocity' ? tuneSim.vel : tuneSim.pos;
}

function stepTuneSimulator(nowMs) {
  const dt = Math.min(0.05, Math.max(0.002, (nowMs - tuneSim.lastTs) / 1000));
  tuneSim.lastTs = nowMs;

  const cfg = getCurrentControlPayload();
  const isVel = cfg.deviceType === 'DcMotorEx_Velocity';
  const actual = isVel ? tuneSim.vel : tuneSim.pos;
  const pLim = Math.max(0.05, Math.min(1.0, cfg.powerLimit));
  let u = 0;

  // Multi-ball inertia & drag scaling (0..4 balls)
  const inertiaScale = 1 + selectedBallCount * 0.085;
  const dragScale = 1 + selectedBallCount * 0.025;

  // Sequential multi-ball shot drops (spaced 240ms apart)
  if (isVel && simShotQueue.length > 0 && nowMs >= simShotQueue[0]) {
    simShotQueue.shift();
    simShotFired++;
    const dropMag = Math.max(160, Math.abs(tuneSim.vel) * 0.145);
    const dir = tuneSim.vel >= 0 ? 1 : -1;
    tuneSim.vel -= dir * dropMag;
    tuneLog(`[SIM] Ball ${simShotFired}/${simShotTotal} fired (-${Math.round(dropMag)} RPM dip)`);
  }

  if (autoTune.running) {
    const elapsed = (nowMs - autoTune.startTime) / 1000;
    const atLim = autoTune.powerLimit;

    if (elapsed > autoTune.timeoutSec) {
      autoTune.running = false;
      setAutoTunePhaseUI('Timeout', 'aborted');
      document.getElementById('atDetailText').textContent = 'Auto-Tune timeout reached.';
      tuneLog('[SIM] Auto-Tune timed out.');
    } else if (autoTune.method === 'ITERATIVE_AUTO_APPLY') {
      const phaseElapsed = (nowMs - autoTune.iterPhaseStartMs) / 1000;
      const sp = autoTune.centerSetpoint;
      const g = autoTune.iterWorkGains;

      if (autoTune.iterSubPhase === 'prep') {
        const prepTarget = isVel ? sp * 0.2 : 0;
        tuneSim.target = prepTarget;
        const err = prepTarget - actual;
        u = clampNum(g.kP * err + g.kF * prepTarget, -atLim, atLim, 0);
        if (phaseElapsed >= 0.45) {
          autoTune.iterSubPhase = 'step';
          autoTune.iterPhaseStartMs = nowMs;
          autoTune.iterStepInitialVal = actual;
          autoTune.iterStepPeak = actual;
          autoTune.iterT10 = null;
          autoTune.iterT90 = null;
          autoTune.iterSseSamples = [];
          autoTune.iterOutSamples = [];
          autoTune.iterActualSamples = [];
          tuneSim.integral = 0;
          tuneSim.prevErr = sp - actual;
          tuneSim.target = sp;
          triggerStepTracker(sp, actual);
          setAutoTunePhaseUI(`Cycle ${autoTune.iterCycle}/${autoTune.iterMaxCycles}`, 'running');
        }
      } else {
        tuneSim.target = sp;
        const err = sp - actual;
        tuneSim.integral = Math.max(-2000, Math.min(2000, tuneSim.integral + err * dt));
        const deriv = (err - tuneSim.prevErr) / dt;
        tuneSim.prevErr = err;
        u = g.kP * err + g.kI * tuneSim.integral + g.kD * deriv + g.kF * sp;
        u = clampNum(u, -atLim, atLim, 0);

        const d = sp - autoTune.iterStepInitialVal;
        if (Math.abs(d) > 1e-3) {
          const prog = (actual - autoTune.iterStepInitialVal) / d;
          if (autoTune.iterT10 === null && prog >= 0.1) autoTune.iterT10 = nowMs;
          if (autoTune.iterT90 === null && prog >= 0.9) autoTune.iterT90 = nowMs;
          if ((d > 0 && actual > autoTune.iterStepPeak) || (d < 0 && actual < autoTune.iterStepPeak)) {
            autoTune.iterStepPeak = actual;
          }
        }
        if (phaseElapsed >= 1.15) {
          autoTune.iterSseSamples.push(err);
          autoTune.iterOutSamples.push(u);
          autoTune.iterActualSamples.push(actual);
        }

        if (phaseElapsed >= 1.65) {
          const dStep = Math.max(1e-3, Math.abs(sp - autoTune.iterStepInitialVal));
          const dir = sp >= autoTune.iterStepInitialVal ? 1 : -1;
          const osPct = Math.max(0, ((autoTune.iterStepPeak - sp) * dir / dStep) * 100);
          const riseMs = (autoTune.iterT10 !== null && autoTune.iterT90 !== null)
            ? Math.max(0, autoTune.iterT90 - autoTune.iterT10)
            : null;
          const avgSse = autoTune.iterSseSamples.length
            ? autoTune.iterSseSamples.reduce((a, b) => a + b, 0) / autoTune.iterSseSamples.length
            : (sp - actual);
          const avgU = autoTune.iterOutSamples.length
            ? autoTune.iterOutSamples.reduce((a, b) => a + b, 0) / autoTune.iterOutSamples.length
            : u;
          const avgAct = autoTune.iterActualSamples.length
            ? autoTune.iterActualSamples.reduce((a, b) => a + b, 0) / autoTune.iterActualSamples.length
            : actual;

          // Compute adjusted gains respecting powerLimit
          let nextP = g.kP;
          let nextI = g.kI;
          let nextD = g.kD;
          let nextF = g.kF;

          if (isVel && Math.abs(avgAct) > 25) {
            const estKf = Math.abs(avgU / avgAct);
            if (isFinite(estKf) && estKf > 0 && estKf < 0.05) {
              nextF = nextF * 0.35 + estKf * 0.65;
            }
            if (Math.abs(avgSse) > Math.max(10, Math.abs(sp) * 0.012)) {
              nextI = Math.min(0.004, nextI + Math.abs(avgSse / sp) * 0.00025 * atLim);
            } else if (osPct > 10) {
              nextI *= 0.75;
            }
          }

          if (osPct > 12) {
            nextP *= 0.78;
            nextD = Math.min(0.01, Math.max(nextD * 1.3, nextP * 0.08));
          } else if (osPct > 5) {
            nextP *= 0.89;
            nextD = Math.min(0.01, Math.max(nextD * 1.15, nextP * 0.05));
          } else if (osPct < 1.5 && (riseMs === null || riseMs > 360)) {
            nextP = Math.min(isVel ? 0.015 * atLim : 0.06 * atLim, nextP * 1.24);
          } else if (Math.abs(avgSse) > Math.max(15, Math.abs(sp) * 0.02)) {
            nextP = Math.min(isVel ? 0.015 * atLim : 0.06 * atLim, nextP * 1.12);
          }

          const newGains = {
            kP: Math.max(0.0001, nextP),
            kI: Math.max(0, nextI),
            kD: Math.max(0, nextD),
            kF: Math.max(0, nextF)
          };
          autoTune.iterWorkGains = newGains;
          autoTune.rec = newGains;

          const cycleStr = `C${autoTune.iterCycle}/${autoTune.iterMaxCycles}`;
          const metricStr = `OS ${osPct.toFixed(1)}% • SSE ${avgSse.toFixed(1)}`;
          document.getElementById('atKu').textContent = cycleStr;
          document.getElementById('atTu').textContent = metricStr;
          updateRecDisplay(newGains);

          const liveApply = isAutoApplyLive();
          if (liveApply) {
            applyAutoTuneGainsLive(newGains, true);
            document.getElementById('atDetailText').textContent = `${cycleStr}: ${metricStr} • Live Applied ✓`;
            tuneLog(`[SIM] Iterative ${cycleStr} (${metricStr}) -> Auto-Applied kP=${newGains.kP.toFixed(5)} kI=${newGains.kI.toFixed(5)} kD=${newGains.kD.toFixed(5)} kF=${newGains.kF.toFixed(5)}`);
          } else {
            document.getElementById('atDetailText').textContent = `${cycleStr}: ${metricStr}`;
            tuneLog(`[SIM] Iterative ${cycleStr} (${metricStr}) evaluated.`);
          }

          const converged = autoTune.iterCycle >= 2
            && osPct <= 4.5
            && Math.abs(avgSse) <= Math.max(12, Math.abs(sp) * 0.012);

          if (converged || autoTune.iterCycle >= autoTune.iterMaxCycles) {
            finishAutoTune(
              cycleStr,
              metricStr,
              newGains,
              converged ? `Converged at ${cycleStr}` : `Completed ${autoTune.iterMaxCycles} cycles`,
              liveApply
            );
          } else {
            autoTune.iterCycle++;
            autoTune.iterSubPhase = 'prep';
            autoTune.iterPhaseStartMs = nowMs;
          }
        }
      }
    } else if (autoTune.method === 'RELAY_ZN') {
      const sp = autoTune.centerSetpoint;
      tuneSim.target = sp;
      const hyst = Math.max(Math.abs(sp) * 0.015, 2.0);
      const prevRelay = autoTune.relayHigh;
      if (actual > sp + hyst) autoTune.relayHigh = false;
      if (actual < sp - hyst) autoTune.relayHigh = true;

      if (actual > autoTune.cycleMax) autoTune.cycleMax = actual;
      if (actual < autoTune.cycleMin) autoTune.cycleMin = actual;

      if (prevRelay !== autoTune.relayHigh) {
        autoTune.crossings.push(nowMs);
        if (!autoTune.relayHigh && isFinite(autoTune.cycleMax)) {
          autoTune.peaksHigh.push(autoTune.cycleMax);
          autoTune.cycleMax = -Infinity;
        }
        if (autoTune.relayHigh && isFinite(autoTune.cycleMin)) {
          autoTune.peaksLow.push(autoTune.cycleMin);
          autoTune.cycleMin = Infinity;
        }
      }

      const baseFeed = isVel ? (sp / 5400) : 0;
      const dRelay = atLim * 0.45;
      u = baseFeed + (autoTune.relayHigh ? dRelay : -dRelay);
      u = clampNum(u, -atLim, atLim, 0);

      if (autoTune.crossings.length >= 9 && autoTune.peaksHigh.length >= 3 && autoTune.peaksLow.length >= 3) {
        setAutoTunePhaseUI('Calculating Gains', 'running');
        const c = autoTune.crossings;
        const periods = [];
        for (let i = c.length - 1; i >= c.length - 4 && i >= 2; i--) {
          periods.push((c[i] - c[i - 2]) / 1000);
        }
        const tu = periods.reduce((a, b) => a + b, 0) / periods.length;
        const avgHi = autoTune.peaksHigh.slice(-3).reduce((a, b) => a + b, 0) / 3;
        const avgLo = autoTune.peaksLow.slice(-3).reduce((a, b) => a + b, 0) / 3;
        const amp = Math.max(1e-3, (avgHi - avgLo) / 2);
        const ku = (4 * dRelay) / (Math.PI * amp);
        const recP = 0.45 * ku;
        const recI = (0.54 * ku) / Math.max(0.05, tu) * 0.15;
        const recD = 0.075 * ku * tu;
        const recF = isVel ? (dragScale / 5400) : 0;
        finishAutoTune(ku, tu, { kP: recP, kI: recI, kD: recD, kF: recF }, 'Relay ZN complete');
      }
    } else {
      // STEP_SWEEP (Turret / Servo / Arm)
      const stepPower = atLim * 0.55;
      tuneSim.target = autoTune.centerSetpoint;
      u = elapsed < 2.2 ? stepPower : 0;
      autoTune.stepSamples.push({ t: elapsed, y: actual });
      if (elapsed >= 2.2) {
        setAutoTunePhaseUI('Calculating Gains', 'running');
        const y0 = autoTune.stepStartVal;
        const yEnd = actual;
        const dy = Math.max(1, Math.abs(yEnd - y0));
        const kPlant = dy / Math.max(0.05, stepPower);
        let tau = 0.25;
        for (const s of autoTune.stepSamples) {
          if (Math.abs(s.y - y0) >= 0.632 * dy) { tau = Math.max(0.05, s.t); break; }
        }
        const recP = (1.1 / kPlant) * (isVel ? 1.8 : 1.2);
        const recI = recP / Math.max(0.1, tau * 3.5);
        const recD = recP * tau * 0.18;
        const recF = isVel ? (stepPower / Math.max(1, yEnd)) : 0;
        finishAutoTune(1 / kPlant * 4, tau * 2.2, { kP: recP, kI: recI, kD: recD, kF: recF }, `Step Sweep (τ=${tau.toFixed(2)}s)`);
      }
    }
  } else if (tuneSim.motorEnabled) {
    const err = tuneSim.target - actual;
    tuneSim.integral = Math.max(-2000, Math.min(2000, tuneSim.integral + err * dt));
    const deriv = (err - tuneSim.prevErr) / dt;
    tuneSim.prevErr = err;
    u = cfg.kP * err + cfg.kI * tuneSim.integral + cfg.kD * deriv + cfg.kF * tuneSim.target;
    u = clampNum(u, -pLim, pLim, 0);
  } else {
    u = 0;
    tuneSim.integral = 0;
    tuneSim.prevErr = 0;
  }

  // 2nd-order plant integration with ball-loadout inertia & drag
  if (isVel) {
    const maxRpm = 5400 / dragScale;
    const responseRate = 6.5 / inertiaScale;
    const accel = (u * maxRpm - tuneSim.vel) * responseRate;
    tuneSim.vel += accel * dt;
    tuneSim.pos += (tuneSim.vel / 60) * dt;
  } else {
    const gain = (cfg.deviceType === 'DcMotorEx_Position' ? 6800 : 1200) / inertiaScale;
    const damp = (cfg.deviceType === 'DcMotorEx_Position' ? 7.5 : 10.5) * dragScale;
    const accel = u * gain - damp * tuneSim.vel;
    tuneSim.vel += accel * dt;
    tuneSim.pos += tuneSim.vel * dt;
  }

  if (autoTune.running) {
    if (isVel) tuneSim.vel = Math.max(autoTune.minLim, Math.min(autoTune.maxLim, tuneSim.vel));
    else tuneSim.pos = Math.max(autoTune.minLim, Math.min(autoTune.maxLim, tuneSim.pos));
  }

  tuneSim.output = u;
  const noisyActual = (isVel ? tuneSim.vel : tuneSim.pos) + (Math.random() - 0.5) * (isVel ? 6 : 0.35);

  return {
    t: nowMs,
    target: tuneSim.target,
    actual: noisyActual,
    error: tuneSim.target - noisyActual,
    output: u * 100,
    rpm: isVel ? noisyActual : liveState.rpm,
    turretDeg: cfg.deviceType === 'CRServo' ? noisyActual : liveState.turretDeg,
    hoodDeg: cfg.deviceType === 'Servo' ? noisyActual : liveState.hoodDeg,
    battery: 12.8 - Math.abs(u) * 0.45 + (Math.random() - 0.5) * 0.04,
    loopMs: 4.2 + Math.random() * 1.1
  };
}

function pushGraphSample(sample) {
  if (graphPaused) return;
  graphData.push(sample);
  const cutoff = sample.t - MAX_GRAPH_HISTORY_MS;
  while (graphData.length > 0 && graphData[0].t < cutoff) graphData.shift();

  CHANNELS.forEach(ch => {
    const el = document.getElementById('chVal_' + ch.key);
    if (el && sample[ch.key] !== undefined) {
      el.textContent = Number(sample[ch.key]).toFixed(ch.key === 'battery' || ch.key === 'loopMs' ? 2 : 1) + ch.unit;
    }
  });

  updateStepMetrics(sample.t, sample.target, sample.actual);
}

function resizeTuneCanvas() {
  const wrap = document.getElementById('graphWrap');
  if (!wrap || wrap.clientWidth < 10) return;
  const dpr = window.devicePixelRatio || 1;
  tuneCanvas.width = Math.round(wrap.clientWidth * dpr);
  tuneCanvas.height = Math.round(wrap.clientHeight * dpr);
  tuneCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function renderTuneGraph() {
  const w = tuneCanvas.clientWidth;
  const h = tuneCanvas.clientHeight;
  if (w < 10 || h < 10) return;

  tuneCtx.fillStyle = '#141a16';
  tuneCtx.fillRect(0, 0, w, h);

  const padL = 52, padR = 14, padT = 16, padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const now = graphData.length ? graphData[graphData.length - 1].t : performance.now();
  const winMs = graphWindowSec * 1000;
  const tMin = now - winMs;

  const visible = graphData.filter(d => d.t >= tMin);
  const activeChs = CHANNELS.filter(c => c.enabled);

  let yMin = graphYMin, yMax = graphYMax;
  if (graphScaleMode === 'auto') {
    let mn = Infinity, mx = -Infinity;
    for (const pt of visible) {
      for (const ch of activeChs) {
        const v = pt[ch.key];
        if (typeof v === 'number' && isFinite(v)) {
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
      }
    }
    if (!isFinite(mn) || !isFinite(mx)) {
      yMin = 0; yMax = 100;
    } else if (Math.abs(mx - mn) < 1e-3) {
      yMin = mn - 10; yMax = mx + 10;
    } else {
      const margin = (mx - mn) * 0.12;
      yMin = mn - margin;
      yMax = mx + margin;
    }
  }
  const ySpan = Math.max(1e-4, yMax - yMin);

  tuneCtx.strokeStyle = 'rgba(255,255,255,0.08)';
  tuneCtx.lineWidth = 1;
  tuneCtx.font = '10px ui-monospace, Consolas, monospace';
  tuneCtx.fillStyle = '#8fa393';
  tuneCtx.textAlign = 'right';
  tuneCtx.textBaseline = 'middle';

  const yTicks = 5;
  for (let i = 0; i <= yTicks; i++) {
    const frac = i / yTicks;
    const py = padT + plotH * frac;
    const val = yMax - frac * ySpan;
    tuneCtx.beginPath();
    tuneCtx.moveTo(padL, py);
    tuneCtx.lineTo(padL + plotW, py);
    tuneCtx.stroke();
    tuneCtx.fillText(Math.abs(val) >= 100 ? val.toFixed(0) : val.toFixed(1), padL - 6, py);
  }

  tuneCtx.textAlign = 'center';
  tuneCtx.textBaseline = 'top';
  const xTicks = 5;
  for (let i = 0; i <= xTicks; i++) {
    const frac = i / xTicks;
    const px = padL + plotW * frac;
    const secAgo = -((1 - frac) * graphWindowSec);
    tuneCtx.beginPath();
    tuneCtx.moveTo(px, padT);
    tuneCtx.lineTo(px, padT + plotH);
    tuneCtx.stroke();
    tuneCtx.fillText(secAgo === 0 ? '0s' : `${secAgo.toFixed(0)}s`, px, padT + plotH + 6);
  }

  if (yMin < 0 && yMax > 0) {
    const py0 = padT + ((yMax - 0) / ySpan) * plotH;
    tuneCtx.strokeStyle = 'rgba(255,255,255,0.22)';
    tuneCtx.beginPath();
    tuneCtx.moveTo(padL, py0);
    tuneCtx.lineTo(padL + plotW, py0);
    tuneCtx.stroke();
  }

  tuneCtx.save();
  tuneCtx.beginPath();
  tuneCtx.rect(padL, padT, plotW, plotH);
  tuneCtx.clip();

  for (const ch of activeChs) {
    if (visible.length < 2) continue;
    tuneCtx.strokeStyle = ch.color;
    tuneCtx.lineWidth = ch.key === 'actual' ? 2.2 : 1.7;
    tuneCtx.setLineDash(ch.dashed ? [6, 4] : []);
    tuneCtx.beginPath();
    let started = false;
    for (const pt of visible) {
      const v = pt[ch.key];
      if (typeof v !== 'number' || !isFinite(v)) continue;
      const px = padL + ((pt.t - tMin) / winMs) * plotW;
      const py = padT + ((yMax - v) / ySpan) * plotH;
      if (!started) { tuneCtx.moveTo(px, py); started = true; }
      else tuneCtx.lineTo(px, py);
    }
    tuneCtx.stroke();
  }
  tuneCtx.setLineDash([]);
  tuneCtx.restore();

  const overlay = document.getElementById('graphOverlay');
  if (overlay) {
    overlay.textContent = `${tuneSimMode ? 'SIM 2nd-Order' : 'Live Hub'} • ${getPrimaryDeviceName()} (${selectedBallCount}b) • ${visible.length} pts • ${graphWindowSec}s`;
  }
}

function tuneAnimLoop(ts) {
  if (tuneSimMode) {
    const sample = stepTuneSimulator(ts);
    pushGraphSample(sample);
    if (!liveState.connected) {
      document.getElementById('hdrLoop').textContent = sample.loopMs.toFixed(1);
      document.getElementById('hdrBatt').textContent = sample.battery.toFixed(2);
    }
  }
  if (activeMainTab === 'tune') {
    renderTuneGraph();
  }
  requestAnimationFrame(tuneAnimLoop);
}

function initTuneWorkspace() {
  initChannelBar();
  applyDiscoveredHardware(DEFAULT_HARDWARE_DEVICES.motors, DEFAULT_HARDWARE_DEVICES.servos, false, true);
  loadLoadoutProfile(getPrimaryDeviceName(), selectedBallCount, true);
  onDeviceTypeChange(true);
  onAutoApplyToggle();
  fetchHardwareDevices(false);
}

window.addEventListener('resize', () => {
  if (activeMainTab === 'tune') resizeTuneCanvas();
  if (activeMainTab === 'map' && typeof resizeCanvas === 'function') resizeCanvas();
});
