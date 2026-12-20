// ============================================================================
// MAP / AUTO TAB: BIOMAP, PEDRO VISUALIZER, DEBUG PANEL & APP BOOTSTRAP
// ============================================================================
let currentPresetKey = 'red_v6';
let viewMode = 'both';
let mapMode = 'sim';
let fieldRotDeg = 0; // 0 | 90 | 180 | 270
let selectedIdx = 0;
let dragging = null; // { kind: 'start'|'end'|'cp', idx, cpIdx }
let panelsLoaded = false;

let project = deepClone(STRATEGY_PRESETS[currentPresetKey].data);
let trail = [];

let simPlaying = false;
let simTimeSec = 0;
let simLastTs = 0;
let timelineCache = null;

const canvas = document.getElementById('fieldCanvas');
const ctx = canvas.getContext('2d');

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function logMsg(msg) {
  const box = document.getElementById('logBox');
  if (!box) return;
  const t = new Date().toLocaleTimeString();
  box.innerHTML = `[${t}] ${msg}<br>` + box.innerHTML;
}

function isMapWorkspaceActive() {
  const ws = document.getElementById('mapWorkspace');
  return activeMainTab === 'map' && ws && ws.classList.contains('active');
}

// ============================================================================
// MAP / AUTO (PRESETS, ROTATION, HEADING SYNC, BEZIER, FULL AUTO)
// ============================================================================
function initPresetDropdown() {
  const sel = document.getElementById('presetSelect');
  sel.innerHTML = '';
  Object.entries(STRATEGY_PRESETS).forEach(([key, item]) => {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = item.label;
    sel.appendChild(opt);
  });
  sel.value = currentPresetKey;
}

function loadPreset(key) {
  if (!STRATEGY_PRESETS[key]) return;
  currentPresetKey = key;
  project = deepClone(STRATEGY_PRESETS[key].data);
  selectedIdx = 0;
  simTimeSec = 0;
  simPlaying = false;
  document.getElementById('btnPlay').textContent = '▶';
  document.getElementById('simSlider').value = 0;

  document.getElementById('cmdPoseX').value = project.startPoint.x;
  document.getElementById('cmdPoseY').value = project.startPoint.y;
  document.getElementById('cmdPoseH').value = project.startPoint.headingDeg;
  if (project.robot) {
    document.getElementById('cfgLen').value = project.robot.rLength || 16;
    document.getElementById('cfgWid').value = project.robot.rWidth || 16;
  }

  rebuildTimeline();
  renderPathUI();
  drawField();
  logMsg(`Loaded preset: ${STRATEGY_PRESETS[key].label}`);
}

function resetCurrentPreset() {
  loadPreset(currentPresetKey);
}

function setView(v) {
  viewMode = v;
  const g = document.getElementById('mainGrid');
  g.className = v === 'map' ? 'only-map' : (v === 'debug' ? 'only-debug' : '');
  ['tabMap', 'tabBoth', 'tabDebug'].forEach(id => document.getElementById(id).classList.remove('active'));
  document.getElementById(v === 'map' ? 'tabMap' : (v === 'debug' ? 'tabDebug' : 'tabBoth')).classList.add('active');
  setTimeout(resizeCanvas, 20);
}

function setMode(m) {
  mapMode = m;
  document.getElementById('modeRobot').classList.toggle('active', m === 'robot');
  document.getElementById('modeSim').classList.toggle('active', m === 'sim');
  drawField();
}

function setFieldRotation(deg) {
  fieldRotDeg = deg;
  [0, 90, 180, 270].forEach(d => {
    document.getElementById('rot' + d).classList.toggle('active', d === deg);
  });
  document.getElementById('rotBadge').textContent = `View: ${deg}°`;
  drawField();
}

function getPanelsUrl() {
  const host = (location.hostname && location.hostname !== '' && location.protocol.startsWith('http'))
    ? location.hostname
    : '192.168.43.1';
  return `http://${host}:8001/`;
}

function selectSub(name) {
  ['pedro', 'shooter', 'intake', 'panels'].forEach(k => {
    document.getElementById('panel-' + k).style.display = (k === name) ? 'block' : 'none';
  });
  ['subPedro', 'subShooter', 'subIntake', 'subPanels'].forEach(id => document.getElementById(id).classList.remove('active'));
  const map = { pedro: 'subPedro', shooter: 'subShooter', intake: 'subIntake', panels: 'subPanels' };
  document.getElementById(map[name]).classList.add('active');
  if (name === 'panels' && !panelsLoaded) reloadPanelsFrame();
}

function reloadPanelsFrame() {
  panelsLoaded = true;
  document.getElementById('panelsFrame').src = getPanelsUrl();
}

function resizeCanvas() {
  if (!isMapWorkspaceActive()) return;
  const wrap = document.getElementById('canvasWrap');
  if (!wrap || wrap.clientWidth < 10 || wrap.clientHeight < 10) return;
  const s = Math.max(240, Math.min(wrap.clientWidth - 16, wrap.clientHeight - 16));
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = s + 'px';
  canvas.style.height = s + 'px';
  canvas.width = Math.round(s * dpr);
  canvas.height = Math.round(s * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawField();
}

// Rotation-aware coordinate transforms (exact inverses for 0°, 90°, 180°, 270°)
function toPx(xIn, yIn) {
  const s = canvas.clientWidth;
  const u0 = xIn / FIELD_IN;
  const v0 = (FIELD_IN - yIn) / FIELD_IN;
  let u = u0, v = v0;
  if (fieldRotDeg === 90)       { u = 1 - v0; v = u0; }
  else if (fieldRotDeg === 180) { u = 1 - u0; v = 1 - v0; }
  else if (fieldRotDeg === 270) { u = v0;     v = 1 - u0; }
  return { x: u * s, y: v * s };
}

function toIn(px, py) {
  const s = canvas.clientWidth;
  const u = px / s;
  const v = py / s;
  let u0 = u, v0 = v;
  if (fieldRotDeg === 90)       { u0 = v;     v0 = 1 - u; }
  else if (fieldRotDeg === 180) { u0 = 1 - u; v0 = 1 - v; }
  else if (fieldRotDeg === 270) { u0 = 1 - v; v0 = u; }
  return {
    x: Math.max(0, Math.min(FIELD_IN, u0 * FIELD_IN)),
    y: Math.max(0, Math.min(FIELD_IN, (1 - v0) * FIELD_IN))
  };
}

function getLineStart(idx) {
  return idx === 0 ? project.startPoint : project.lines[idx - 1].endPoint;
}

function getLineStartHeading(idx) {
  if (idx === 0) return project.startPoint.headingDeg ?? 0;
  const prev = project.lines[idx - 1];
  return prev.heading?.endDeg ?? prev.heading?.degrees ?? 0;
}

function evalBezier(pts, t) {
  let curr = pts.map(p => ({ x: p.x, y: p.y }));
  while (curr.length > 1) {
    const next = [];
    for (let i = 0; i < curr.length - 1; i++) {
      next.push({
        x: curr[i].x + (curr[i + 1].x - curr[i].x) * t,
        y: curr[i].y + (curr[i + 1].y - curr[i].y) * t
      });
    }
    curr = next;
  }
  return curr[0];
}

function getSegPoints(idx) {
  const p0 = getLineStart(idx);
  const l = project.lines[idx];
  const cps = Array.isArray(l.controlPoints) ? l.controlPoints : [];
  return [p0, ...cps, l.endPoint];
}

function segLength(idx) {
  const pts = getSegPoints(idx);
  let len = 0, prev = evalBezier(pts, 0);
  const steps = 60;
  for (let i = 1; i <= steps; i++) {
    const cur = evalBezier(pts, i / steps);
    len += Math.hypot(cur.x - prev.x, cur.y - prev.y);
    prev = cur;
  }
  return len;
}

function shortestAngleLerp(aDeg, bDeg, t) {
  let diff = ((bDeg - aDeg + 540) % 360) - 180;
  return aDeg + diff * t;
}

function estimateDriveSec(dist) {
  if (dist <= 0.01) return 0;
  const vmax = (project.robot?.forwardVelocity || 75) * 0.92;
  const acc = project.robot?.maxAcceleration || 50;
  const tAcc = vmax / acc;
  const dAcc = 0.5 * acc * tAcc * tAcc;
  if (dist >= 2 * dAcc) return 2 * tAcc + (dist - 2 * dAcc) / vmax;
  return 2 * Math.sqrt(dist / acc);
}

function rebuildTimeline() {
  const events = [];
  let tCursor = 0;
  let totalDist = 0;
  let totalWaitSec = 0;

  project.lines.forEach((l, i) => {
    const p0 = getLineStart(i);
    const h0 = l.heading?.startDeg ?? getLineStartHeading(i);
    const h1 = l.heading?.endDeg ?? l.heading?.degrees ?? h0;

    const wb = (l.waitBeforeMs || 0) / 1000;
    if (wb > 0) {
      events.push({
        type: 'wait', lineIdx: i, t0: tCursor, t1: tCursor + wb,
        pose: { x: p0.x, y: p0.y, headingDeg: h0 },
        label: l.waitBeforeName || `Wait before #${i + 1}`,
        distAtStart: totalDist
      });
      tCursor += wb;
      totalWaitSec += wb;
    }

    const dist = segLength(i);
    const dt = Math.max(0.15, estimateDriveSec(dist));
    events.push({
      type: 'drive', lineIdx: i, t0: tCursor, t1: tCursor + dt,
      pts: getSegPoints(i), hType: l.heading?.type || 'linear', h0, h1,
      label: l.name || `Path ${i + 1}`,
      distAtStart: totalDist, dist
    });
    tCursor += dt;
    totalDist += dist;

    const wa = (l.waitAfterMs || 0) / 1000;
    if (wa > 0) {
      events.push({
        type: 'wait', lineIdx: i, t0: tCursor, t1: tCursor + wa,
        pose: { x: l.endPoint.x, y: l.endPoint.y, headingDeg: h1 },
        label: l.waitAfterName || `Wait after #${i + 1}`,
        distAtStart: totalDist
      });
      tCursor += wa;
      totalWaitSec += wa;
    }
  });

  timelineCache = { events, totalTime: Math.max(0.01, tCursor), totalDist, totalWaitSec };
  const summaryEl = document.getElementById('presetSummary');
  if (summaryEl) {
    summaryEl.textContent = `${project.lines.length} chặng • ${totalDist.toFixed(1)} in • ~${tCursor.toFixed(1)}s (chờ ${totalWaitSec.toFixed(1)}s)`;
  }
}

function sampleSimulation(timeSec) {
  if (!timelineCache) rebuildTimeline();
  const { events, totalTime, totalDist } = timelineCache;
  if (!events.length) {
    return { x: project.startPoint.x, y: project.startPoint.y, headingDeg: project.startPoint.headingDeg, label: 'Start', totalTime, totalDist, dist: 0 };
  }
  const t = Math.max(0, Math.min(totalTime, timeSec));
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (t <= ev.t1 || i === events.length - 1) {
      if (ev.type === 'wait') {
        return { ...ev.pose, label: `⏳ ${ev.label}`, totalTime, totalDist, dist: ev.distAtStart };
      }
      const u = ev.t1 > ev.t0 ? Math.max(0, Math.min(1, (t - ev.t0) / (ev.t1 - ev.t0))) : 1;
      const s = u * u * (3 - 2 * u);
      const pt = evalBezier(ev.pts, s);
      let h = ev.h1;
      if (ev.hType === 'linear') {
        h = shortestAngleLerp(ev.h0, ev.h1, s);
      } else if (ev.hType === 'tangent') {
        const ptA = evalBezier(ev.pts, Math.max(0, s - 0.01));
        const ptB = evalBezier(ev.pts, Math.min(1, s + 0.01));
        h = Math.atan2(ptB.y - ptA.y, ptB.x - ptA.x) * 180 / Math.PI;
      }
      return { x: pt.x, y: pt.y, headingDeg: h, label: `🚗 ${ev.label}`, totalTime, totalDist, dist: ev.distAtStart + ev.dist * s };
    }
  }
  return { ...project.startPoint, label: 'Done', totalTime, totalDist, dist: totalDist };
}

function drawBiobuzzField() {
  const s = canvas.clientWidth;
  ctx.fillStyle = '#f8faf7';
  ctx.fillRect(0, 0, s, s);

  // 6x6 foam tiles (24 in each)
  ctx.strokeStyle = '#d3ddd0';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 6; i++) {
    const p = (i / 6) * s;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, s); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(s, p); ctx.stroke();
  }

  // Center alliance divider (rotates with field)
  const midA = toPx(72, 0), midB = toPx(72, 144);
  ctx.strokeStyle = '#b9c6b5';
  ctx.setLineDash([5, 5]);
  ctx.beginPath(); ctx.moveTo(midA.x, midA.y); ctx.lineTo(midB.x, midB.y); ctx.stroke();
  ctx.setLineDash([]);

  const drawBox = (x1, y1, x2, y2, stroke, fill) => {
    const a = toPx(x1, y2), b = toPx(x2, y1);
    const rx = Math.min(a.x, b.x), ry = Math.min(a.y, b.y);
    const rw = Math.abs(b.x - a.x), rh = Math.abs(b.y - a.y);
    ctx.fillStyle = fill;
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2.4;
    ctx.strokeRect(rx, ry, rw, rh);
  };

  // Red & Blue Park Zones
  drawBox(0, 96, 16, 120, '#d14343', 'rgba(209,67,67,0.08)');
  drawBox(128, 24, 144, 48, '#2f6db5', 'rgba(47,109,181,0.08)');

  // Center Hive cells
  drawBox(48, 52, 70, 68, '#d14343', 'rgba(209,67,67,0.16)');
  drawBox(48, 76, 70, 92, '#d14343', 'rgba(209,67,67,0.16)');
  drawBox(74, 52, 96, 68, '#2f6db5', 'rgba(47,109,181,0.16)');
  drawBox(74, 76, 96, 92, '#2f6db5', 'rgba(47,109,181,0.16)');
  drawBox(66, 68, 78, 76, '#c79a2b', 'rgba(230,185,60,0.35)');

  // Flower markers
  [[44, 141], [3, 45], [100, 3], [141, 99]].forEach(([fx, fy]) => {
    const p = toPx(fx, fy);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#f2c94c';
    ctx.fill();
    ctx.strokeStyle = '#6e5210';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  });
}

function drawRobot(x, y, headingDeg, color, dashed) {
  const len = parseFloat(document.getElementById('cfgLen').value) || 16;
  const wid = parseFloat(document.getElementById('cfgWid').value) || 16;
  const scale = canvas.clientWidth / FIELD_IN;
  const p = toPx(x, y);

  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate((-headingDeg + fieldRotDeg) * Math.PI / 180);
  const wPx = len * scale;
  const hPx = wid * scale;
  ctx.fillStyle = color + '33';
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.2;
  if (dashed) ctx.setLineDash([4, 3]);
  ctx.fillRect(-wPx / 2, -hPx / 2, wPx, hPx);
  ctx.strokeRect(-wPx / 2, -hPx / 2, wPx, hPx);
  ctx.setLineDash([]);

  // Front indicator (+x in robot frame)
  ctx.strokeStyle = '#1f2a22';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(wPx / 2, -hPx / 2 + 2);
  ctx.lineTo(wPx / 2, hPx / 2 - 2);
  ctx.stroke();

  // Heading arrow
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(wPx * 0.44, 0);
  ctx.stroke();
  ctx.restore();
}

function drawField() {
  if (!isMapWorkspaceActive() || !canvas.clientWidth) return;
  drawBiobuzzField();

  if (trail.length > 1) {
    ctx.strokeStyle = 'rgba(209, 67, 67, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    trail.forEach((pt, i) => {
      const p = toPx(pt.x, pt.y);
      if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();
  }

  project.lines.forEach((l, i) => {
    const pts = getSegPoints(i);
    const col = l.color || COLORS[i % COLORS.length];
    const isSel = (i === selectedIdx);

    ctx.strokeStyle = col;
    ctx.lineWidth = isSel ? 3.5 : 2.2;
    ctx.beginPath();
    const steps = 48;
    for (let k = 0; k <= steps; k++) {
      const pt = evalBezier(pts, k / steps);
      const px = toPx(pt.x, pt.y);
      if (k === 0) ctx.moveTo(px.x, px.y); else ctx.lineTo(px.x, px.y);
    }
    ctx.stroke();

    if (l.controlPoints && l.controlPoints.length) {
      ctx.strokeStyle = isSel ? 'rgba(0,0,0,0.35)' : 'rgba(0,0,0,0.16)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      pts.forEach((pt, idxP) => {
        const px = toPx(pt.x, pt.y);
        if (idxP === 0) ctx.moveTo(px.x, px.y); else ctx.lineTo(px.x, px.y);
      });
      ctx.stroke();
      ctx.setLineDash([]);

      l.controlPoints.forEach((cpIn) => {
        const cp = toPx(cpIn.x, cpIn.y);
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = col;
        ctx.lineWidth = isSel ? 2.4 : 1.7;
        ctx.beginPath();
        ctx.arc(cp.x, cp.y, isSel ? 5.5 : 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
    }

    const pEnd = toPx(l.endPoint.x, l.endPoint.y);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(pEnd.x, pEnd.y, isSel ? 6.5 : 5, 0, Math.PI * 2);
    ctx.fill();
  });

  const sp = toPx(project.startPoint.x, project.startPoint.y);
  ctx.fillStyle = '#2ea44f';
  ctx.beginPath(); ctx.arc(sp.x, sp.y, 6.5, 0, Math.PI * 2); ctx.fill();

  const sim = sampleSimulation(simTimeSec);
  document.getElementById('simInfo').textContent = `${simTimeSec.toFixed(1)}s / ${sim.totalTime.toFixed(1)}s • ${sim.dist.toFixed(0)} in`;
  document.getElementById('simBadge').textContent = `${sim.label}  (${sim.x.toFixed(1)}, ${sim.y.toFixed(1)} @ ${((sim.headingDeg % 360) + 360) % 360 | 0}°)`;

  if (mapMode === 'sim') {
    drawRobot(sim.x, sim.y, sim.headingDeg, '#3d7a46', false);
  } else {
    drawRobot(liveState.x, liveState.y, liveState.headingDeg, '#d14343', false);
    if (simTimeSec > 0) drawRobot(sim.x, sim.y, sim.headingDeg, '#3d7a46', true);
  }
}

// Drag start, endpoints, and ALL control points (works at any rotation via toPx/toIn)
canvas.addEventListener('mousedown', (e) => {
  if (!isMapWorkspaceActive()) return;
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const hit = (pt) => Math.hypot(toPx(pt.x, pt.y).x - mx, toPx(pt.x, pt.y).y - my) < 11;

  const sel = project.lines[selectedIdx];
  if (sel && sel.controlPoints) {
    for (let c = 0; c < sel.controlPoints.length; c++) {
      if (hit(sel.controlPoints[c])) { dragging = { kind: 'cp', idx: selectedIdx, cpIdx: c }; return; }
    }
  }
  if (hit(project.startPoint)) { dragging = { kind: 'start' }; return; }
  for (let i = 0; i < project.lines.length; i++) {
    const l = project.lines[i];
    if (l.controlPoints) {
      for (let c = 0; c < l.controlPoints.length; c++) {
        if (hit(l.controlPoints[c])) {
          selectedIdx = i; dragging = { kind: 'cp', idx: i, cpIdx: c }; renderPathUI(); return;
        }
      }
    }
    if (hit(l.endPoint)) {
      selectedIdx = i; dragging = { kind: 'end', idx: i }; renderPathUI(); return;
    }
  }
});

window.addEventListener('mousemove', (e) => {
  if (!dragging || !isMapWorkspaceActive()) return;
  const rect = canvas.getBoundingClientRect();
  const pt = toIn(e.clientX - rect.left, e.clientY - rect.top);
  pt.x = Math.round(pt.x * 100) / 100;
  pt.y = Math.round(pt.y * 100) / 100;
  if (dragging.kind === 'start') {
    project.startPoint.x = pt.x; project.startPoint.y = pt.y;
  } else if (dragging.kind === 'end') {
    project.lines[dragging.idx].endPoint = pt;
  } else if (dragging.kind === 'cp') {
    project.lines[dragging.idx].controlPoints[dragging.cpIdx] = pt;
  }
  rebuildTimeline();
  renderPathUI();
  drawField();
});

window.addEventListener('mouseup', () => { dragging = null; });

function renderPathUI() {
  document.getElementById('pathCount').textContent = project.lines.length;
  document.getElementById('edStartX').value = project.startPoint.x;
  document.getElementById('edStartY').value = project.startPoint.y;
  document.getElementById('edStartH').value = project.startPoint.headingDeg;

  const list = document.getElementById('pathList');
  list.innerHTML = '';
  project.lines.forEach((l, i) => {
    const div = document.createElement('div');
    div.className = 'path-item' + (i === selectedIdx ? ' active' : '');
    div.onclick = () => { selectedIdx = i; renderPathUI(); drawField(); };
    const cpCount = l.controlPoints ? l.controlPoints.length : 0;
    const tag = cpCount === 0 ? 'line' : (cpCount === 1 ? 'quad' : `cubic(${cpCount})`);
    div.innerHTML = `<span class="swatch" style="background:${l.color || COLORS[i % COLORS.length]}"></span>
                     <span class="path-name" title="${l.name || ''}">${l.name || ('Line ' + (i + 1))}</span>
                     <span style="font-size:10px;color:var(--muted)">${tag}</span>`;
    list.appendChild(div);
  });

  const cur = project.lines[selectedIdx];
  document.getElementById('lineEditorCard').style.display = cur ? 'block' : 'none';
  if (cur) {
    document.getElementById('edName').value = cur.name || '';
    document.getElementById('edEndX').value = cur.endPoint.x;
    document.getElementById('edEndY').value = cur.endPoint.y;
    document.getElementById('edEndH').value = cur.heading?.endDeg ?? cur.heading?.degrees ?? 0;
    document.getElementById('edHType').value = cur.heading?.type || 'linear';
    document.getElementById('edWaitBefore').value = cur.waitBeforeMs || 0;
    document.getElementById('edWaitAfter').value = cur.waitAfterMs || 0;

    const cpList = document.getElementById('cpList');
    cpList.innerHTML = '';
    const cps = cur.controlPoints || [];
    if (!cps.length) {
      cpList.innerHTML = '<div style="font-size:11px;color:var(--muted);">Đường thẳng (0 CP)</div>';
    } else {
      cps.forEach((cp, ci) => {
        const row = document.createElement('div');
        row.className = 'cp-row';
        row.innerHTML = `
          <label class="field">CP${ci + 1} X<input type="number" step="0.5" value="${cp.x}" onchange="updateCp(${ci}, 'x', this.value)" /></label>
          <label class="field">CP${ci + 1} Y<input type="number" step="0.5" value="${cp.y}" onchange="updateCp(${ci}, 'y', this.value)" /></label>
          <button class="btn sm danger" onclick="removeCp(${ci})">×</button>
        `;
        cpList.appendChild(row);
      });
    }
  }
}

function updateCp(ci, axis, val) {
  const cur = project.lines[selectedIdx];
  if (!cur || !cur.controlPoints[ci]) return;
  cur.controlPoints[ci][axis] = parseFloat(val) || 0;
  rebuildTimeline();
  drawField();
}

function addControlPoint() {
  const cur = project.lines[selectedIdx];
  if (!cur) return;
  if (!Array.isArray(cur.controlPoints)) cur.controlPoints = [];
  const p0 = getLineStart(selectedIdx);
  const p1 = cur.endPoint;
  cur.controlPoints.push({
    x: Math.round(((p0.x + p1.x) / 2) * 100) / 100,
    y: Math.round(((p0.y + p1.y) / 2) * 100) / 100
  });
  rebuildTimeline(); renderPathUI(); drawField();
}

function removeCp(ci) {
  const cur = project.lines[selectedIdx];
  if (!cur || !cur.controlPoints) return;
  cur.controlPoints.splice(ci, 1);
  rebuildTimeline(); renderPathUI(); drawField();
}

function updateStartFromUI() {
  project.startPoint.x = parseFloat(document.getElementById('edStartX').value) || 0;
  project.startPoint.y = parseFloat(document.getElementById('edStartY').value) || 0;
  project.startPoint.headingDeg = parseFloat(document.getElementById('edStartH').value) || 0;
  if (project.lines.length > 0) {
    project.lines[0].heading = {
      ...(project.lines[0].heading || {}),
      startDeg: project.startPoint.headingDeg
    };
  }
  rebuildTimeline();
  drawField();
}

function updateLineFromUI() {
  const cur = project.lines[selectedIdx];
  if (!cur) return;
  cur.name = document.getElementById('edName').value;
  cur.endPoint.x = parseFloat(document.getElementById('edEndX').value) || 0;
  cur.endPoint.y = parseFloat(document.getElementById('edEndY').value) || 0;
  const h = parseFloat(document.getElementById('edEndH').value) || 0;
  const t = document.getElementById('edHType').value;
  cur.heading = {
    ...(cur.heading || {}),
    type: t,
    startDeg: cur.heading?.startDeg ?? getLineStartHeading(selectedIdx),
    endDeg: h,
    degrees: h
  };
  if (selectedIdx + 1 < project.lines.length) {
    const nextLine = project.lines[selectedIdx + 1];
    nextLine.heading = {
      ...(nextLine.heading || {}),
      startDeg: h
    };
  }
  cur.waitBeforeMs = parseInt(document.getElementById('edWaitBefore').value, 10) || 0;
  cur.waitAfterMs = parseInt(document.getElementById('edWaitAfter').value, 10) || 0;
  rebuildTimeline();
  renderPathUI();
  drawField();
}

function addPathPoint() {
  const prev = project.lines.length ? project.lines[project.lines.length - 1].endPoint : project.startPoint;
  const prevH = getLineStartHeading(project.lines.length);
  const i = project.lines.length;
  project.lines.push({
    id: 'line-' + Date.now(),
    name: `Path ${i + 1}`,
    color: COLORS[i % COLORS.length],
    endPoint: { x: Math.min(132, Math.max(12, prev.x + 15)), y: Math.min(132, Math.max(12, prev.y + 15)) },
    controlPoints: [],
    waitBeforeMs: 0, waitAfterMs: 0,
    waitBeforeName: '', waitAfterName: '',
    heading: { type: 'linear', startDeg: prevH, endDeg: prevH, degrees: prevH }
  });
  selectedIdx = i;
  rebuildTimeline(); renderPathUI(); drawField();
}

function deleteSelectedLine() {
  if (!project.lines.length) return;
  project.lines.splice(selectedIdx, 1);
  if (selectedIdx < project.lines.length) {
    const prevH = getLineStartHeading(selectedIdx);
    project.lines[selectedIdx].heading = {
      ...(project.lines[selectedIdx].heading || {}),
      startDeg: prevH
    };
  }
  selectedIdx = Math.max(0, Math.min(selectedIdx, project.lines.length - 1));
  rebuildTimeline(); renderPathUI(); drawField();
}

function clearTrail() {
  trail = [];
  drawField();
}

function importPedroJson(ev) {
  const file = ev.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!data.startPoint || !Array.isArray(data.lines)) throw new Error('Sai định dạng Pedro JSON v2.0.0');
      const customKey = 'custom_' + Date.now();
      STRATEGY_PRESETS[customKey] = { label: `Imported: ${file.name}`, filename: file.name, data };
      initPresetDropdown();
      loadPreset(customKey);
      document.getElementById('presetSelect').value = customKey;
    } catch (err) {
      alert('Không đọc được JSON: ' + err.message);
    }
  };
  reader.readAsText(file);
}

function exportPedroJson() {
  const out = {
    version: '2.0.0',
    timestamp: new Date().toISOString(),
    startPoint: project.startPoint,
    lines: project.lines.map((l, i) => ({
      kind: 'atomic',
      id: l.id || ('line-' + i),
      endPoint: l.endPoint,
      controlPoints: l.controlPoints || [],
      heading: {
        type: l.heading?.type || 'linear',
        reverse: false,
        degrees: l.heading?.degrees ?? l.heading?.endDeg ?? 0,
        startDeg: l.heading?.startDeg ?? getLineStartHeading(i),
        endDeg: l.heading?.endDeg ?? 0,
        piecewiseHeading: {
          segments: [{
            startProgress: 0,
            endProgress: 1,
            interpolationType: 'linear',
            reversed: false,
            parameters: { startDeg: 0, endDeg: 0 }
          }]
        }
      },
      color: l.color || COLORS[i % COLORS.length],
      locked: false,
      waitBeforeMs: l.waitBeforeMs || 0,
      waitAfterMs: l.waitAfterMs || 0,
      waitBeforeName: l.waitBeforeName || '',
      waitAfterName: l.waitAfterName || '',
      name: l.name || ('Line ' + (i + 1))
    })),
    shapes: [],
    sequence: project.lines.map((l, i) => ({ kind: 'path', lineId: l.id || ('line-' + i) })),
    fieldPoints: [],
    robot: project.robot || {
      forwardVelocity: 75,
      strafeVelocity: 65,
      aVelocity: 3.141592653589793,
      kFriction: 0.1,
      rLength: 16,
      rWidth: 16,
      safetyMargin: 1,
      maxAcceleration: 50,
      maxDeceleration: 50
    },
    activePaths: []
  };
  const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = STRATEGY_PRESETS[currentPresetKey]?.filename || 'ArisePath_Pedro.pp.json';
  a.click();
}

function toggleSimPlay() {
  if (!timelineCache) rebuildTimeline();
  simPlaying = !simPlaying;
  document.getElementById('btnPlay').textContent = simPlaying ? '⏸' : '▶';
  if (simPlaying) {
    if (simTimeSec >= timelineCache.totalTime) simTimeSec = 0;
    simLastTs = performance.now();
    requestAnimationFrame(stepSim);
  }
}

function resetSim() {
  simPlaying = false;
  simTimeSec = 0;
  document.getElementById('btnPlay').textContent = '▶';
  document.getElementById('simSlider').value = 0;
  drawField();
}

function stepSim(ts) {
  if (!simPlaying) return;
  const dt = (ts - simLastTs) / 1000;
  simLastTs = ts;
  simTimeSec = Math.min(timelineCache.totalTime, simTimeSec + dt);
  document.getElementById('simSlider').value = Math.round((simTimeSec / timelineCache.totalTime) * 1000);
  drawField();
  if (simTimeSec < timelineCache.totalTime) {
    requestAnimationFrame(stepSim);
  } else {
    simPlaying = false;
    document.getElementById('btnPlay').textContent = '▶';
  }
}

function onScrub(val) {
  if (!timelineCache) rebuildTimeline();
  simTimeSec = (parseInt(val, 10) / 1000) * timelineCache.totalTime;
  drawField();
}

// ============================================================================
// MAP / DEBUG COMMANDS & TELEMETRY HOOK
// ============================================================================
function syncStartPoseToRobot() {
  sendCmd('SET_POSE', {
    x: project.startPoint.x,
    y: project.startPoint.y,
    headingDeg: project.startPoint.headingDeg
  });
}

function cmdSetPose() {
  sendCmd('SET_POSE', {
    x: parseFloat(document.getElementById('cmdPoseX').value) || 0,
    y: parseFloat(document.getElementById('cmdPoseY').value) || 0,
    headingDeg: parseFloat(document.getElementById('cmdPoseH').value) || 0
  });
}

function cmdFollowPath() {
  const cpx = document.getElementById('cmdCpX').value;
  const cpy = document.getElementById('cmdCpY').value;
  const controlPoints = (cpx !== '' && cpy !== '') ? [{ x: parseFloat(cpx), y: parseFloat(cpy) }] : [];
  const payload = {
    targetX: parseFloat(document.getElementById('cmdTarX').value) || 0,
    targetY: parseFloat(document.getElementById('cmdTarY').value) || 0,
    targetHeadingDeg: parseFloat(document.getElementById('cmdTarH').value) || 0,
    headingMode: document.getElementById('cmdHMode').value,
    controlPoints
  };
  if (controlPoints.length) {
    payload.hasControl = true;
    payload.controlX = controlPoints[0].x;
    payload.controlY = controlPoints[0].y;
  }
  sendCmd('FOLLOW_PATH', payload);
}

function sendSelectedPathToRobot() {
  const cur = project.lines[selectedIdx];
  if (!cur) return;
  const cps = Array.isArray(cur.controlPoints) ? cur.controlPoints : [];
  const payload = {
    targetX: cur.endPoint.x,
    targetY: cur.endPoint.y,
    targetHeadingDeg: cur.heading?.endDeg ?? cur.heading?.degrees ?? 0,
    headingMode: cur.heading?.type === 'constant' ? 'constant' : 'linear',
    controlPoints: cps
  };
  if (cps.length) {
    payload.hasControl = true;
    payload.controlX = cps[0].x;
    payload.controlY = cps[0].y;
  }
  sendCmd('FOLLOW_PATH', payload);
}

function sendFullAutoToRobot() {
  const linesPayload = project.lines.map((l, i) => ({
    id: l.id || ('line-' + i),
    name: l.name || ('Path ' + (i + 1)),
    endPoint: { x: l.endPoint.x, y: l.endPoint.y },
    controlPoints: Array.isArray(l.controlPoints) ? l.controlPoints.map(cp => ({ x: cp.x, y: cp.y })) : [],
    heading: {
      type: l.heading?.type || 'linear',
      startDeg: l.heading?.startDeg ?? getLineStartHeading(i),
      endDeg: l.heading?.endDeg ?? l.heading?.degrees ?? 0,
      degrees: l.heading?.degrees ?? l.heading?.endDeg ?? 0
    },
    waitBeforeMs: l.waitBeforeMs || 0,
    waitAfterMs: l.waitAfterMs || 0,
    waitBeforeName: l.waitBeforeName || '',
    waitAfterName: l.waitAfterName || ''
  }));

  sendCmd('RUN_FULL_AUTO', {
    preset: currentPresetKey,
    startPoint: {
      x: project.startPoint.x,
      y: project.startPoint.y,
      headingDeg: project.startPoint.headingDeg
    },
    lines: linesPayload,
    robot: project.robot || {}
  });
}

function cmdApplyShooter() {
  sendCmd('SET_SHOOTER', {
    rpm: parseFloat(document.getElementById('cmdRpm').value) || 0,
    hoodDeg: parseFloat(document.getElementById('cmdHood').value) || 0,
    turretDeg: parseFloat(document.getElementById('cmdTurret').value) || 0
  });
}

function onMapLiveStateUpdate(d, loopStr, battStr) {
  const metaEl = document.getElementById('metaInfo');
  if (metaEl) metaEl.textContent = `Loop ${loopStr} ms • Battery ${battStr} V`;

  document.getElementById('stX').textContent = (d.x ?? 0).toFixed(1);
  document.getElementById('stY').textContent = (d.y ?? 0).toFixed(1);
  document.getElementById('stH').textContent = (d.headingDeg ?? 0).toFixed(1) + '°';
  document.getElementById('stBusy').textContent = d.busy ? 'Following' : 'Idle';
  document.getElementById('stRpm').textContent = Math.round(d.rpm ?? 0);
  document.getElementById('stTurret').textContent = (d.turretDeg ?? 0).toFixed(1) + '°';
  document.getElementById('stHood').textContent = (d.hoodDeg ?? 0).toFixed(1) + '°';
  document.getElementById('stState').textContent = d.state || '-';

  const last = trail[trail.length - 1];
  if (!last || Math.hypot(last.x - liveState.x, last.y - liveState.y) > 0.5) {
    trail.push({ x: liveState.x, y: liveState.y });
    if (trail.length > 350) trail.shift();
  }
  if (isMapWorkspaceActive() && mapMode === 'robot') {
    drawField();
  }
}

// ============================================================================
// BOOTSTRAP (PRESETS -> TUNE -> MAP)
// ============================================================================
document.getElementById('panelsExtLink').href = getPanelsUrl();
initPresetDropdown();
loadPreset(currentPresetKey);
initTuneWorkspace();
initRouting();
pollState();
requestAnimationFrame(tuneAnimLoop);
