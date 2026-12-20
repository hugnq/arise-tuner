import {connectPanels} from './protocol.js?v=25';

export const TESTER_GROUP = 'CombinedMechanismTesting';
export const SHOOTER_GROUP = 'SFShooterConfig';
export const INTAKE_GROUP = 'IntakeTransferConfig';
export const TURRET_GROUP = 'TurretConfig';
export const ARISE_SHOOTER_GROUP = 'AriseShooterConfig';
export const MATCH_GROUP = 'AriseMatchConfig';
export const OPMODE_PLUGIN = 'com.bylazar.opmodecontrol';
/** Must match frame.put("version", …) in the robot's CombinedMechanismTesting. */
export const TELEMETRY_VERSION = 1;

export function validConfigValue(field, value) {
  if (field.possibleValues) return field.possibleValues.includes(value);
  if (field.type === 'BOOLEAN') return value === 'true' || value === 'false';
  if (field.type === 'STRING') return true;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
      !Number.isFinite(Number(value))) return false;
  switch (field.type) {
    case 'DOUBLE': return true;
    case 'FLOAT': return Number.isFinite(Math.fround(Number(value)));
    case 'INT': return /^-?\d+$/.test(value) && +value >= -2147483648 && +value <= 2147483647;
    case 'LONG': return /^-?\d+$/.test(value) && BigInt.asIntN(64, BigInt(value)) === BigInt(value);
    default: return false;
  }
}

/** One native Panels connection for all Arise tabs and controls. */
export class PanelsBridge {
  constructor() {
    this.status = 'OFFLINE';
    this.groups = {};
    this.byId = new Map();
    this.byPath = new Map();
    this.listeners = new Set();
    this.leaseActive = false;
    this.session = 0;
    this.sequence = 0;
    this.lastPulseEcho = 0;
    this.heartbeat = undefined;
    this.lastError = '';
    this.telemetry = null;
    this.telemetryAt = 0;
    this.versionMismatch = null; // {received, expected} while the hub sends unsupported telemetry
    this.opModes = [];
    this.activeOpMode = null;
    this.opModePending = null;
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(type, data) {
    for (const listener of this.listeners) listener(type, data);
  }

  /** Pass null to clear. Emits only when the mismatch actually changes. */
  setVersionMismatch(received) {
    if ((this.versionMismatch?.received ?? null) === received) return;
    this.versionMismatch = received === null ? null : {received, expected:String(TELEMETRY_VERSION)};
    this.emit('version', this.versionMismatch);
  }

  setStatus(status, detail = '') {
    this.status = status;
    this.emit('status', detail);
  }

  get ready() {
    return this.status === 'ONLINE';
  }

  get live() {
    return this.ready && this.telemetry && performance.now() - this.telemetryAt < 1800;
  }

  getField(group, path) {
    return this.byPath.get(group + '.' + path);
  }

  get(group, path) {
    return this.getField(group, path)?.value;
  }

  getBool(group, path) {
    return this.get(group, path) === 'true';
  }

  getNumber(group, path, fallback = NaN) {
    const raw = this.get(group, path);
    if (raw == null || raw === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }

  connect(host = location.host) {
    try {
      const url = new URL(/^https?:\/\//i.test(host) ? host : 'http://' + host);
      if (!url.hostname || url.username || url.password) throw Error('Invalid Control Hub address');
    } catch {
      this.lastError = 'Enter a valid Control Hub address.';
      this.setStatus('OFFLINE',this.lastError);
      return;
    }
    if (this.close) this.disconnect();
    this.setStatus('CONNECTING', 'Connecting to Panels');
    this.close = connectPanels(
      (packet, send, retry, sendMessage) => this.receive(packet, send, retry, sendMessage),
      () => {
        this.resetLink();
        this.setStatus('STALE', 'Reconnecting to Panels');
      },
      host
    );
  }

  disconnect() {
    this.stopOwnership();
    this.close?.();
    this.close = null;
    this.resetLink();
    this.setStatus('OFFLINE', 'Disconnected');
  }

  resetLink() {
    this.releaseLease();
    this.setVersionMismatch(null);
    this.session = 0;
    this.send = null;
    this.telemetry = null;
    this.telemetryAt = 0;
    this.opModes = [];
    this.activeOpMode = null;
    this.sendMessage = null;
    clearTimeout(this.opModeTimer);
    this.opModePending = null;
    this.emit('opmode');
  }

  index(groups) {
    this.groups = groups;
    this.byId.clear();
    this.byPath.clear();
    const register = (group, path, field) => {
      if (field.customValues?.length) {
        for (const child of field.customValues) register(group, path + '.' + child.fieldName, child);
      } else {
        field.value = String(field.value);
        this.byId.set(field.id, field);
        this.byPath.set(group + '.' + path, field);
      }
    };
    for (const [group, fields] of Object.entries(groups)) {
      if (Array.isArray(fields)) for (const field of fields) register(group, field.fieldName, field);
    }
  }

  receive(packet, send, retry, sendMessage) {
    const {pluginID, messageID, data} = packet;
    if (pluginID === OPMODE_PLUGIN) {
      this.sendMessage = sendMessage;
      if (messageID === 'opModesList' && Array.isArray(data?.opModes)) {
        this.opModes = data.opModes.filter(mode => typeof mode.name === 'string' && mode.name);
        this.emit('opmode');
      } else if (messageID === 'activeOpMode' && ['STOPPED','INIT','RUNNING'].includes(data?.status)) {
        const changed = this.activeOpMode?.status !== data.status || this.activeOpMode?.opMode?.name !== data.opMode?.name;
        this.activeOpMode = data;
        if (data.status === 'STOPPED') { this.releaseLease(); this.telemetry = null; this.telemetryAt = 0; }
        else if (changed && data.status === 'INIT') { this.telemetry = null; this.telemetryAt = 0; }
        if (this.opModePending === data.status) {
          clearTimeout(this.opModeTimer);
          this.opModePending = null;
        }
        this.emit('opmode');
      }
      return;
    }
    if (messageID === 'configurables' && data && typeof data === 'object' && !Array.isArray(data)) {
      this.configPlugin = pluginID;
      this.send = send;
      this.retry = retry;
      if (!this.session) {
        this.session = 1 + Math.floor(Math.random() * 32767);
        this.sequence = 0;
      }
      this.index(data);
      if (!this.getBool(TESTER_GROUP, 'masterEnable')) this.releaseLease();
      this.setStatus('ONLINE', 'Panels configuration connected');
      this.emit('config', this.groups);
    } else if (messageID === 'newConfigurables' && pluginID === this.configPlugin && Array.isArray(data)) {
      const changes = [];
      for (const change of data) {
        const field = this.byId.get(change.id);
        if (!field) continue;
        field.value = String(change.newValueString);
        changes.push(field);
        if (field === this.getField(TESTER_GROUP, 'ariseHeartbeat') && this.leaseActive) {
          if (Math.floor(Number(field.value) / 65536) === this.session) this.lastPulseEcho = performance.now();
          else this.releaseLease();
        }
        if ((field === this.getField(TESTER_GROUP, 'masterEnable') && field.value === 'false') ||
            (field === this.getField(TESTER_GROUP, 'emergencyStop') && field.value === 'true')) {
          this.releaseLease();
        }
      }
      this.emit('changes', changes);
    } else if (messageID === 'telemetryPacket' && Array.isArray(data)) {
      if (data.some(line => typeof line === 'string' && line.startsWith('Master: '))) this.emit('lines', data);
    } else if (messageID === 'ariseTelemetry') {
      if (data?.version !== TELEMETRY_VERSION) {
        this.setVersionMismatch(data?.version == null ? 'none' : JSON.stringify(data.version).slice(0, 40));
        return;
      }
      this.setVersionMismatch(null);
      this.telemetry = data;
      this.telemetryAt = performance.now();
      this.emit('telemetry', data);
    }
  }

  controlOpMode(action, name) {
    const state = this.activeOpMode?.status;
    if (!this.sendMessage || !state || (this.opModePending && action !== 'stopActiveOpMode')) return false;
    const valid = action === 'initOpMode' ? state === 'STOPPED' && this.opModes.some(mode => mode.name === name)
      : action === 'startActiveOpMode' ? state === 'INIT'
      : action === 'stopActiveOpMode' && (state !== 'STOPPED' || this.opModePending === 'INIT');
    if (!valid) return false;
    if (!this.sendMessage(OPMODE_PLUGIN, action, action === 'initOpMode' ? name : null)) return false;
    this.opModePending = {initOpMode:'INIT',startActiveOpMode:'RUNNING',stopActiveOpMode:'STOPPED'}[action];
    clearTimeout(this.opModeTimer);
    this.opModeTimer = setTimeout(() => {
      this.opModePending = null;
      this.emit('opmode', 'No lifecycle confirmation received. Check robot connection.');
    }, 4000);
    this.emit('opmode');
    return true;
  }

  releaseLease() {
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    this.leaseActive = false;
    this.lastPulseEcho = 0;
  }

  stopOwnership() {
    // Switching to simulation only disables a live master this browser acquired.
    if (this.leaseActive) this.writeGroup(TESTER_GROUP, {masterEnable:false});
    this.releaseLease();
  }

  nextPulse() {
    const field = this.getField(TESTER_GROUP, 'ariseHeartbeat');
    return {id:field.id, newValueString:String(this.session * 65536 + (++this.sequence & 65535))};
  }

  startLease() {
    this.leaseActive = true;
    const started = performance.now();
    this.heartbeat = setInterval(() => {
      if (performance.now() - (this.lastPulseEcho || started) > 2000) {
        this.releaseLease();
        this.retry?.();
        return;
      }
      if (!this.getField(TESTER_GROUP, 'ariseHeartbeat') ||
          !this.send?.(this.configPlugin, [this.nextPulse()])) this.releaseLease();
    }, 400);
  }

  isStop(field, value) {
    const stops = ['emergencyStop','shooterStop','intakeStop','turretStop'];
    const enables = ['masterEnable','shooterEnable','intakeEnable','turretEnable'];
    return (value === 'true' && stops.some(name => field === this.getField(TESTER_GROUP, name))) ||
      (value === 'false' && enables.some(name => field === this.getField(TESTER_GROUP, name)));
  }

  writeGroup(group, values) {
    return this.writeBatch(Object.entries(values).map(([path, value]) => ({group,path,value})));
  }

  writeBatch(updates) {
    return this.writeFields(updates.map(({group,path,value}) => ({field:this.getField(group,path),value})));
  }

  writeId(id, value) {
    return this.writeFields([{field:this.byId.get(id),value}]);
  }

  writeFields(updates) {
    this.lastError = '';
    if (!this.ready || !this.send) {
      this.lastError = 'Connect to Panels first.';
      return false;
    }
    const changes = [];
    for (const {field, value} of updates) {
      if (!field || !validConfigValue(field, String(value))) {
        this.lastError = field ? 'Invalid value for ' + field.fieldName : 'Configuration field unavailable.';
        return false;
      }
      changes.push({id:field.id,newValueString:String(value)});
    }
    const master = this.getField(TESTER_GROUP, 'masterEnable');
    const emergency = this.getField(TESTER_GROUP, 'emergencyStop');
    const masterOn = master?.value === 'true';
    const activatingMaster = updates.some(({field,value}) => field === master && String(value) === 'true');
    const stoppingMaster = updates.some(({field,value}) =>
      (field === master && String(value) === 'false') || (field === emergency && String(value) === 'true'));
    if (!this.leaseActive && !stoppingMaster && this.getField(TESTER_GROUP, 'ariseHeartbeat') &&
        (activatingMaster || (masterOn && updates.some(({field,value}) => !this.isStop(field,String(value)))))) {
      this.startLease();
      changes.unshift(this.nextPulse());
    }
    const accepted = this.send(this.configPlugin, changes);
    if (!accepted || stoppingMaster) this.releaseLease();
    if (!accepted) this.lastError = 'Panels connection lost.';
    return accepted;
  }
}
