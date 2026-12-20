// Export / import of data saved in this browser. Storage only: this module must never
// import the Panels bridge or send anything to the robot.
import {LUT_STORAGE_KEY, ROBOT_LUT_STORAGE_KEY, normalizeLutRow} from './lut.js?v=26';

export const BACKUP_FORMAT = 'arise-dashboard-backup';
export const BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
export const SESSIONS_KEY = 'arise39081_biobuzz_sessions_v1';

/** Preferences, the hub address and layout stay out: they belong to one device. */
export const LUTS = {
  robot: {key: ROBOT_LUT_STORAGE_KEY, label: 'Robot LUT'},
  simulation: {key: LUT_STORAGE_KEY, label: 'Simulation LUT'}
};

const CONTROL_MODES = ['BANGBANG_PIDF', 'CUSTOM_SOFTWARE_PIDF', 'SDK_HARDWARE_PIDF'];
const GAINS = ['kP', 'kI', 'kD', 'kF', 'kS', 'kV', 'kA', 'iZone', 'dAlpha'];
const KPIS = ['riseMs', 'overPct', 'settleMs', 'sseTps', 'burstDropTps', 'burstRecMs', 'fourBallSec'];

// ---------------------------------------------------------------- validation
const fail = (where, what) => { throw new Error(`${where}: ${what}`); };
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const object = (v, where) => isObject(v) ? v : fail(where, 'expected an object');
const array = (v, where, max) => !Array.isArray(v) ? fail(where, 'expected a list')
  : v.length > max ? fail(where, `more than ${max} entries`) : v;
const number = (v, where) => typeof v === 'number' && Number.isFinite(v) ? v : fail(where, 'expected a number');
const optionalNumber = (v, where) => v == null ? null : number(v, where);
const text = (v, where, max) => typeof v !== 'string' ? fail(where, 'expected text')
  : v.length > max ? fail(where, `longer than ${max} characters`) : v;
const numbers = (v, where, keys) => {
  object(v, where);
  return Object.fromEntries(keys.map(k => [k, optionalNumber(v[k], `${where}.${k}`)]));
};

/** Returns a fresh object holding known fields only, in a fixed order. */
function checkSession(s, where) {
  object(s, where);
  if (!/^[\w-]{1,120}$/.test(text(s.id, where + '.id', 120))) fail(where + '.id', 'not a valid id');
  if (!text(s.name, where + '.name', 500).trim()) fail(where + '.name', 'is empty');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text(s.date, where + '.date', 10))) fail(where + '.date', 'expected YYYY-MM-DD');
  if (s.source != null && s.source !== 'ROBOT' && s.source !== 'SIM') fail(where + '.source', 'expected ROBOT or SIM');
  if (!CONTROL_MODES.includes(s.controlMode)) fail(where + '.controlMode', 'unknown mode');
  if (typeof s.voltageComp !== 'boolean') fail(where + '.voltageComp', 'expected true or false');
  return {
    id: s.id, name: s.name, date: s.date, gamePiece: 'POLLEN',
    source: s.source ?? null, controlMode: s.controlMode, voltageComp: s.voltageComp,
    tpr: optionalNumber(s.tpr, where + '.tpr'),
    gearRatio: optionalNumber(s.gearRatio, where + '.gearRatio'),
    battV: optionalNumber(s.battV, where + '.battV'),
    gains: numbers(s.gains, where + '.gains', GAINS),
    kpis: numbers(s.kpis, where + '.kpis', KPIS),
    trace: array(s.trace ?? [], where + '.trace', 5000).map((p, i) => {
      const at = `${where}.trace[${i}]`;
      if (array(p, at, 3).length !== 3) fail(at, 'expected 3 values');
      return [number(p[0], at), optionalNumber(p[1], at), number(p[2], at)];
    })
  };
}

function checkLut(rows, where) {
  if (array(rows, where, 1000).length < 2) fail(where, 'needs at least 2 rows');
  return rows.map((r, i) => {
    const at = `${where}[${i}]`;
    object(r, at);
    for (const k of ['distanceM', 'targetVel', 'hoodDeg', 'turretOffsetDeg', 'tofSec']) number(r[k], `${at}.${k}`);
    text(r.notes, at + '.notes', 2000);
    return normalizeLutRow(r);
  }).sort((a, b) => a.distanceM - b.distanceM);
}

/** Validates the whole file before anything else happens. Throws a readable Error. */
export function parseBackup(json) {
  let file;
  try { file = JSON.parse(json); } catch { throw new Error('This file is not valid JSON.'); }
  if (!isObject(file) || file.format !== BACKUP_FORMAT) throw new Error('This is not an ARISE dashboard backup file.');
  if (file.version !== BACKUP_VERSION) {
    throw new Error(`Backup version ${String(JSON.stringify(file.version) ?? 'none').slice(0, 40)} is not supported. This dashboard reads version ${BACKUP_VERSION}.`);
  }
  const luts = object(file.luts, 'luts');
  return {
    sessions: array(file.sessions, 'sessions', 5000).map((s, i) => checkSession(s, `sessions[${i}]`)),
    luts: Object.fromEntries(Object.keys(LUTS).map(name =>
      [name, luts[name] == null ? null : checkLut(luts[name], 'luts.' + name)]))
  };
}

// ---------------------------------------------------------------- reading storage
/** undefined = nothing saved, null = saved but unusable (the dashboard shows defaults). */
function readLut(storage, key) {
  const raw = storage.getItem(key);
  if (raw === null) return undefined;
  try { return checkLut(JSON.parse(raw).map(normalizeLutRow), key); } catch { return null; }
}

function readSessions(storage) {
  const raw = storage.getItem(SESSIONS_KEY);
  if (raw === null) return [];
  let list;
  try { list = JSON.parse(raw); } catch { /* reported below */ }
  if (!Array.isArray(list)) throw new Error('The snapshots already saved in this browser are unreadable, so they were left untouched.');
  return list;
}

/** openSessions: snapshots on screen, which may be missing from storage if it was full. */
export function createBackup(storage, openSessions = [], now = new Date()) {
  const warnings = [];
  let saved = [];
  try { saved = readSessions(storage); } catch { warnings.push('Saved snapshots are unreadable and were not exported.'); }
  const ids = new Set(saved.map(s => s?.id));
  const sessions = [];
  for (const s of [...openSessions.filter(s => !ids.has(s?.id)), ...saved]) {
    try { sessions.push(checkSession(s, 'snapshot')); }
    catch (e) { warnings.push(`Not exported: "${String(s?.name ?? 'unnamed').slice(0, 60)}" (${e.message}).`); }
  }
  const luts = {};
  for (const [name, {key, label}] of Object.entries(LUTS)) {
    const rows = readLut(storage, key);
    if (rows === null) warnings.push(`${label} is unreadable and was not exported.`);
    luts[name] = rows ?? null;
  }
  return {
    backup: {format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: now.toISOString(), luts, sessions},
    warnings
  };
}

// ---------------------------------------------------------------- merging
function hash(value) { // FNV-1a; crypto.subtle is unavailable on the hub's plain HTTP page.
  let h = 0x811c9dc5;
  for (const c of JSON.stringify(value)) h = Math.imul(h ^ c.codePointAt(0), 0x01000193) >>> 0;
  return h.toString(36);
}

function sameSession(a, b) {
  try { return JSON.stringify(checkSession(a, '')) === JSON.stringify(b); } catch { return false; }
}

/**
 * Works out the merged result without writing. Saved snapshots are never changed: a clashing
 * id is added as a copy. A LUT is one calibrated curve, so it is kept or replaced as a whole.
 */
export function planImport(backup, storage, replaceLuts = []) {
  const merged = [...readSessions(storage)];
  const byId = new Map(merged.map(s => [s?.id, s]));
  const report = {added: [], copied: [], skipped: [], luts: {}};
  const add = (s, list) => { merged.push(s); byId.set(s.id, s); report[list].push(s.name); };
  for (const s of backup.sessions) {
    if (!byId.has(s.id)) { add(s, 'added'); continue; }
    // A content-based id makes importing the same file twice harmless.
    const copyId = s.id.slice(0, 100) + '_' + hash(s);
    if (sameSession(byId.get(s.id), s) || byId.has(copyId)) report.skipped.push(s.name);
    else add({...s, id: copyId, name: s.name.slice(0, 480) + ' (imported)'}, 'copied');
  }
  const writes = [];
  if (report.added.length || report.copied.length) writes.push([SESSIONS_KEY, JSON.stringify(merged)]);
  for (const [name, {key}] of Object.entries(LUTS)) {
    const incoming = backup.luts[name];
    const current = readLut(storage, key);
    const next = JSON.stringify(incoming);
    const status = !incoming ? 'absent' : current === undefined ? 'added'
      : JSON.stringify(current) === next ? 'same' : replaceLuts.includes(name) ? 'replaced' : 'kept';
    report.luts[name] = status;
    if (status === 'added' || status === 'replaced') writes.push([key, next]);
  }
  return {writes, report};
}

/** All or nothing: if any write fails, earlier ones are put back. */
export function applyImport(backup, storage, replaceLuts = []) {
  const {writes, report} = planImport(backup, storage, replaceLuts);
  const previous = writes.map(([key]) => [key, storage.getItem(key)]);
  let done = 0;
  try {
    for (const [key, value] of writes) { storage.setItem(key, value); done++; }
  } catch (e) {
    try {
      const undo = previous.slice(0, done);
      for (const [key] of undo) storage.removeItem(key); // Free the space before restoring.
      for (const [key, value] of undo) if (value !== null) storage.setItem(key, value);
    } catch {
      throw new Error('Browser storage failed during the import and could not be restored. Do not close this page: click Export data now.');
    }
    const full = e?.name === 'QuotaExceededError' || e?.name === 'NS_ERROR_DOM_QUOTA_REACHED';
    throw new Error((full ? 'Browser storage is full.' : 'The browser refused to save the data.') + ' Nothing was imported and your existing data is unchanged.');
  }
  return report;
}
