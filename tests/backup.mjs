import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

/** localStorage stand-in with an optional size limit. */
class FakeStorage {
  constructor(entries = {}, limit = Infinity) { this.map = new Map(Object.entries(entries)); this.limit = limit; this.writes = 0; }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  removeItem(key) { this.map.delete(key); }
  setItem(key, value) {
    this.writes++;
    let size = key.length + value.length;
    for (const [k, v] of this.map) if (k !== key) size += k.length + v.length;
    if (size > this.limit) { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; }
    this.map.set(key, value);
  }
  dump() { return Object.fromEntries(this.map); }
  size() { return [...this.map].reduce((n, [k, v]) => n + k.length + v.length, 0); }
}
let sockets = 0;
global.WebSocket = class { constructor() { sockets++; } };
global.fetch = () => { throw new Error('Backup must not use the network'); };
global.localStorage = new FakeStorage();

const {BACKUP_FORMAT, BACKUP_VERSION, SESSIONS_KEY, LUTS, createBackup, parseBackup, planImport, applyImport} = await import('../js/backup.js');
const {ShooterLUTManager} = await import('../js/lut.js');
const ROBOT = LUTS.robot.key, SIM = LUTS.simulation.key;

// These names are what existing installs already use. Changing one strands saved data.
assert.equal(SESSIONS_KEY, 'arise39081_biobuzz_sessions_v1');
assert.equal(ROBOT, 'arise39081_robot_lut_v1');
assert.equal(SIM, 'arise39081_biobuzz_pollen_lut_v1');

// Shape written by saveCurrentSession() before this feature existed.
const session = (n, extra = {}) => ({
  id:'sess_' + (1790000000000 + n), name:'Tune ' + n, date:'2026-12-20', gamePiece:'POLLEN', source:'ROBOT',
  controlMode:'BANGBANG_PIDF', voltageComp:true, tpr:28, gearRatio:1, battV:12.5,
  gains:{kP:0.00008227054525,kI:0,kD:0.00002879469,kF:0.0002042095,kS:0,kV:0,kA:0,iZone:0,dAlpha:0},
  kpis:{riseMs:310,overPct:1.2,settleMs:null,sseTps:4.1,burstDropTps:null,burstRecMs:null,fourBallSec:null},
  trace:[[0,3300,0],[0.05,null,812.4]], ...extra
});
const row = (distanceM, targetVel, notes = '') => ({gamePiece:'POLLEN',distanceM,targetVel,hoodDeg:8,turretOffsetDeg:0.5,tofSec:0.5,notes});
const robotRows = [row(1, 1000, 'close'), row(3, 1400)];
const full = () => new FakeStorage({
  [SESSIONS_KEY]:JSON.stringify([session(2), session(1)]), [ROBOT]:JSON.stringify(robotRows),
  [SIM]:JSON.stringify([row(1, 2000), row(2, 2500)]), arise39081_theme_v3:'light', arise39081_desktop_hub_v1:'10.0.0.5:8001'
});
const exported = storage => JSON.stringify(createBackup(storage).backup);

// Round trip; the source is only read and preferences stay behind.
const source = full();
const file = exported(source);
assert.equal(source.writes, 0);
assert.ok(!/theme|10\.0\.0\.5/.test(file));
const target = new FakeStorage({arise39081_theme_v3:'dark'});
let report = applyImport(parseBackup(file), target);
assert.deepEqual(report, {added:['Tune 2','Tune 1'],copied:[],skipped:[],luts:{robot:'added',simulation:'added'}});
assert.equal(exported(target).replace(/"exportedAt":"[^"]*"/, ''), file.replace(/"exportedAt":"[^"]*"/, ''));
assert.deepEqual(JSON.parse(target.getItem(SESSIONS_KEY)), [session(2), session(1)]);
assert.equal(target.getItem('arise39081_theme_v3'), 'dark');
global.localStorage = target;
assert.deepEqual(new ShooterLUTManager({storageKey:ROBOT}).rows, robotRows, 'The dashboard loads the imported LUT');

// The same file again changes nothing.
target.writes = 0;
report = applyImport(parseBackup(file), target);
assert.equal(report.skipped.length, 2);
assert.deepEqual(report.luts, {robot:'same',simulation:'same'});
assert.equal(target.writes, 0);

// Nothing saved exports cleanly, and defaults are not presented as the user's data.
const empty = createBackup(new FakeStorage()).backup;
assert.deepEqual([empty.sessions, empty.luts], [[], {robot:null,simulation:null}]);
assert.deepEqual(planImport(parseBackup(JSON.stringify(empty)), full()).writes, []);

// Conflicts: saved data wins, clashes become copies, and repeating the import is harmless.
const mine = new FakeStorage({[SESSIONS_KEY]:JSON.stringify([session(1, {name:'Mine'}), session(9)]), [ROBOT]:JSON.stringify([row(1, 1111), row(2, 1222)])});
const myRobot = mine.getItem(ROBOT);
report = applyImport(parseBackup(file), mine);
assert.deepEqual([report.added, report.copied], [['Tune 2'], ['Tune 1 (imported)']]);
assert.deepEqual(report.luts, {robot:'kept',simulation:'added'});
assert.equal(mine.getItem(ROBOT), myRobot);
let merged = JSON.parse(mine.getItem(SESSIONS_KEY));
assert.deepEqual(merged.map(s => s.name), ['Mine','Tune 9','Tune 2','Tune 1 (imported)']);
assert.equal(new Set(merged.map(s => s.id)).size, 4);
report = applyImport(parseBackup(file), mine);
assert.deepEqual([report.added.length, report.copied.length, report.skipped.length], [0, 0, 2]);
report = applyImport(parseBackup(file), mine, ['robot']);
assert.equal(report.luts.robot, 'replaced');
assert.deepEqual(JSON.parse(mine.getItem(ROBOT)), robotRows);
// Duplicates inside one file.
report = planImport(parseBackup(JSON.stringify({...JSON.parse(file),sessions:[session(5),session(5),session(5,{name:'Other'})]})), new FakeStorage()).report;
assert.deepEqual([report.added.length, report.copied.length, report.skipped.length], [1, 1, 1]);

// Bad files are refused before anything is written.
const base = JSON.parse(file);
const withSession = extra => ({...base,sessions:[session(1),session(2,extra)]});
const withRow = extra => ({...base,luts:{robot:[row(1,1),{...row(2,2),...extra}],simulation:null}});
for (const [bad, message] of [
  ['', /not valid JSON/], ['{"a":', /not valid JSON/], ['null', /not an ARISE/], ['[]', /not an ARISE/], ['{}', /not an ARISE/],
  [{...base,format:'other'}, /not an ARISE/], [{...base,version:2}, /version 2 is not supported/], [{...base,version:'1'}, /not supported/],
  [{format:BACKUP_FORMAT,luts:{},sessions:[]}, /version none/],
  [{...base,sessions:{}}, /sessions: expected a list/], [{...base,luts:[]}, /luts: expected/], [{...base,luts:{robot:'x'}}, /luts.robot/],
  [{...base,luts:{robot:[row(1,1)]}}, /at least 2 rows/], [withRow({targetVel:'1000'}), /targetVel: expected a number/],
  [withRow({notes:5}), /notes: expected text/], [withSession({id:'x" onclick="alert(1)'}), /not a valid id/],
  [withSession({date:'<img src=x>'}), /date/], [withSession({gains:{kP:'<b>1</b>'}}), /gains.kP: expected a number/],
  [withSession({gains:null}), /gains/], [withSession({kpis:[]}), /kpis/], [withSession({controlMode:'EVIL'}), /controlMode/],
  [withSession({voltageComp:'yes'}), /voltageComp/], [withSession({name:' '}), /name/], [withSession({trace:[[1,2]]}), /trace/],
  [{...base,sessions:[null]}, /sessions\[0\]/]
]) assert.throws(() => parseBackup(typeof bad === 'string' ? bad : JSON.stringify(bad)), message);

// Unknown and prototype keys are dropped; text survives unchanged and is escaped when rendered.
const odd = parseBackup(JSON.stringify(withSession({name:'<img src=x onerror=alert(1)>',extra:1})).replace('"extra":1', '"__proto__":{"x":1}'));
assert.equal(odd.sessions[1].name, '<img src=x onerror=alert(1)>');
assert.equal(odd.sessions[1].x, undefined);

// Storage full at the first, second or third write: every key is exactly as before.
const big = JSON.parse(file);
for (let i = 10; i < 30; i++) big.sessions.push(session(i));
const before = {[SESSIONS_KEY]:JSON.stringify([session(1)]), [ROBOT]:JSON.stringify([row(1, 1), row(2, 2)]), other:'x'};
const all = new FakeStorage(before);
applyImport(parseBackup(JSON.stringify(big)), all, ['robot']);
let failedAt = new Set();
for (let limit = new FakeStorage(before).size(); limit < all.size(); limit += 25) {
  const small = new FakeStorage(before, limit);
  assert.throws(() => applyImport(parseBackup(JSON.stringify(big)), small, ['robot']), /storage is full.*unchanged/);
  assert.deepEqual(small.dump(), before);
  failedAt.add(small.writes);
}
assert.ok(failedAt.size >= 2, 'Exercises failures after some writes succeeded');

// Unreadable saved data is never overwritten, and export says what it left out.
const corrupt = new FakeStorage({[SESSIONS_KEY]:'{oops', [ROBOT]:'nope'});
assert.throws(() => applyImport(parseBackup(file), corrupt), /left untouched/);
assert.equal(corrupt.writes, 0);
assert.equal(createBackup(corrupt).warnings.length, 2);
const partly = new FakeStorage({[SESSIONS_KEY]:JSON.stringify([session(1), {id:'x',name:'Broken'}])});
const partial = createBackup(partly, [session(3), session(1)]);
assert.match(partial.warnings[0], /Broken/);
assert.deepEqual(partial.backup.sessions.map(s => s.name), ['Tune 3','Tune 1'], 'Includes a snapshot that storage had no room for');
parseBackup(JSON.stringify(partial.backup));

// No robot traffic: no socket, no network, and no import path to the Panels bridge.
assert.equal(sockets, 0);
assert.deepEqual(readFileSync(new URL('../js/backup.js', import.meta.url), 'utf8').match(/from '[^'?]+/g), ["from './lut.js"]);
assert.ok(!/\bimport /.test(readFileSync(new URL('../js/lut.js', import.meta.url), 'utf8')));
assert.equal(BACKUP_VERSION, 1);
console.log('Passed: backup round trip, repeat import, conflicts, bad files, storage full, unreadable data, and no robot traffic.');
