import { state, hexToRgba, normalizeSkyConfig } from './state.js';
import { decodeRecordStarsAndLines, mulberry32 } from './cipher.js';
import { readArchiveList } from './archive.js';

const OBSERVER_LAT_DEG = 35;
const OBSERVER_LAT_RAD = (OBSERVER_LAT_DEG * Math.PI) / 180;
const SIN_PHI = Math.sin(OBSERVER_LAT_RAD);
const COS_PHI = Math.cos(OBSERVER_LAT_RAD);
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

// 各月の15日相当の年初通算日数 (1..12)
const MONTH_MID_DOY = [0, 14, 45, 73, 104, 134, 165, 195, 226, 257, 287, 318, 348];

let overlayEl = null;
let canvasEl = null;
let emptyEl = null;
let dateInputEl = null;
let timeInputEl = null;
let playBtnEl = null;
let playIconEl = null;
let playLabelEl = null;
let resetBtnEl = null;
let visibleInfoEl = null;
let hudEl = null;
let tCtx = null;

let tWidth = 0;
let tHeight = 0;
let tDpr = 1;

let rafId = null;
let lastTimeMs = 0;
let twinkleTime = 0;

let viewDateStr = '';
let viewHourFloat = 21;
let isTimePlaying = false;
let lastUiSyncTime = -1;

let preparedConstellations = [];
let bgSkyStars = [];
let milkyWayDust = [];

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function getLocalTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatHourFloatToHHMM(hourFloat) {
  const norm = ((hourFloat % 24) + 24) % 24;
  const totalMin = Math.floor(norm * 60 + 0.0001) % (24 * 60);
  const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
  const mm = String(totalMin % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function parseTimeStrToHourFloat(timeStr) {
  if (typeof timeStr !== 'string' || !/^\d{2}:\d{2}$/.test(timeStr)) return 21;
  const [hh, mm] = timeStr.split(':').map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return 21;
  return clamp(hh, 0, 23) + clamp(mm, 0, 59) / 60;
}

function dateStrToDoy(dateStr) {
  if (typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const cur = new Date(y, m - 1, d);
    const jan1 = new Date(y, 0, 1);
    return Math.round((cur - jan1) / 86400000);
  }
  const now = new Date();
  const jan1 = new Date(now.getFullYear(), 0, 1);
  return Math.round((now - jan1) / 86400000);
}

function addDaysToDateStr(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  const ny = dt.getFullYear();
  const nm = String(dt.getMonth() + 1).padStart(2, '0');
  const nd = String(dt.getDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

// 春分(doy≈80)の00:00を基準とした地方恒星時(度)
function calcLstDeg(doy, hourFloat) {
  const raw = 180 + (doy - 80) * (360 / 365.2422) + hourFloat * 15;
  return ((raw % 360) + 360) % 360;
}

// 地平座標 (alt, az) + 地方恒星時 -> 赤道座標 (RA, Dec)
function altAzToRaDec(altDeg, azDeg, lstDeg) {
  const alt = altDeg * DEG2RAD;
  const az = azDeg * DEG2RAD;
  const sinAlt = Math.sin(alt);
  const cosAlt = Math.cos(alt);
  const cosAz = Math.cos(az);
  const sinAz = Math.sin(az);

  const sinDec = clamp(SIN_PHI * sinAlt + COS_PHI * cosAlt * cosAz, -1, 1);
  const decRad = Math.asin(sinDec);

  const y = -cosAlt * sinAz;
  const x = COS_PHI * sinAlt - SIN_PHI * cosAlt * cosAz;
  const hourAngleDeg = Math.atan2(y, x) * RAD2DEG;
  const raDeg = ((lstDeg - hourAngleDeg) % 360 + 360) % 360;

  return { raDeg, decDeg: decRad * RAD2DEG };
}

// 赤道座標 (RA, Dec) + 地方恒星時 -> 地平座標 (alt, az)
function raDecToAltAz(raDeg, decDeg, lstDeg) {
  const dec = decDeg * DEG2RAD;
  const hourAngleRad = (lstDeg - raDeg) * DEG2RAD;
  const sinDec = Math.sin(dec);
  const cosDec = Math.cos(dec);
  const cosH = Math.cos(hourAngleRad);
  const sinH = Math.sin(hourAngleRad);

  const sinAlt = clamp(SIN_PHI * sinDec + COS_PHI * cosDec * cosH, -1, 1);
  const altRad = Math.asin(sinAlt);

  const y = -cosDec * sinH;
  const x = COS_PHI * sinDec - SIN_PHI * cosDec * cosH;
  const azDeg = ((Math.atan2(y, x) * RAD2DEG) % 360 + 360) % 360;

  return { altDeg: altRad * RAD2DEG, azDeg };
}

function initDeterministicCelestialBackdrop() {
  const rng = mulberry32(0x4341454c);
  const tints = ['#ffffff', '#dce8ff', '#fff0db', '#cfd9eb'];

  bgSkyStars = [];
  for (let i = 0; i < 320; i++) {
    const raDeg = rng() * 360;
    const u = rng() * 2 - 1;
    const decDeg = Math.asin(u) * RAD2DEG;
    bgSkyStars.push({
      raDeg,
      decDeg,
      r: 0.35 + rng() * 1.15,
      alpha: 0.14 + rng() * 0.56,
      phase: rng() * Math.PI * 2,
      twinkleSpeed: 0.8 + rng() * 1.6,
      tint: tints[Math.floor(rng() * tints.length)]
    });
  }

  // 天の川帯（銀河赤道付近の固定座標帯）
  milkyWayDust = [];
  const galPoleRa = 192.86 * DEG2RAD;
  const galPoleDec = 27.13 * DEG2RAD;
  for (let i = 0; i < 64; i++) {
    const l = (i / 64) * Math.PI * 2 + (rng() - 0.5) * 0.08;
    const b = (rng() - 0.5) * 0.24;
    const sinDec = Math.sin(galPoleDec) * Math.sin(b) + Math.cos(galPoleDec) * Math.cos(b) * Math.sin(l);
    const decRad = Math.asin(clamp(sinDec, -1, 1));
    const y = Math.cos(b) * Math.cos(l);
    const x = Math.cos(galPoleDec) * Math.sin(b) - Math.sin(galPoleDec) * Math.cos(b) * Math.sin(l);
    const raDeg = (((galPoleRa + Math.atan2(y, x)) * RAD2DEG) % 360 + 360) % 360;
    milkyWayDust.push({
      raDeg,
      decDeg: decRad * RAD2DEG,
      sizeRatio: 0.10 + rng() * 0.10,
      alpha: 0.015 + rng() * 0.02
    });
  }
}

function buildPreparedConstellations(records) {
  const validRecords = records
    .filter(rec => rec && Array.isArray(rec.stars) && rec.stars.length > 0)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  const prepared = [];
  for (const rec of validRecords) {
    const { parsedStars, parsedLines } = decodeRecordStarsAndLines(rec.stars, rec.lines);
    if (parsedStars.length === 0) continue;

    let sumX = 0;
    let sumY = 0;
    for (const s of parsedStars) {
      sumX += s.nx;
      sumY += s.ny;
    }
    const centerNx = sumX / parsedStars.length;
    const centerNy = sumY / parsedStars.length;

    let maxDist = 0;
    for (const s of parsedStars) {
      const d = Math.hypot(s.nx - centerNx, s.ny - centerNy);
      if (d > maxDist) maxDist = d;
    }
    const normRadius = Math.max(0.08, maxDist);

    const sky = normalizeSkyConfig(rec.sky, rec.id);
    const birthDoy = MONTH_MID_DOY[sky.seasonMonth] ?? 15;
    const birthHour = parseTimeStrToHourFloat(sky.time);
    const birthLstDeg = calcLstDeg(birthDoy, birthHour);
    const eqCoord = altAzToRaDec(sky.altitude, sky.direction, birthLstDeg);

    prepared.push({
      id: rec.id,
      name: (rec.name || '').trim() || '無名の星図',
      lineStyle: rec.lineStyle === 'dashed' ? 'dashed' : 'solid',
      stars: parsedStars,
      lines: parsedLines,
      centerNx,
      centerNy,
      normRadius,
      sky,
      raDeg: eqCoord.raDeg,
      decDeg: eqCoord.decDeg
    });
  }

  preparedConstellations = prepared;
  if (emptyEl) {
    emptyEl.style.display = prepared.length === 0 ? 'flex' : 'none';
  }
}

function getDomeMetrics() {
  const isMobile = tWidth <= 640;
  const topMargin = isMobile ? 56 : 64;
  let bottomMargin = isMobile ? 124 : 108;
  if (hudEl) {
    const rect = hudEl.getBoundingClientRect();
    if (rect.height > 0 && rect.top > 0) {
      bottomMargin = Math.max(88, tHeight - rect.top + 16);
    }
  }
  const sideMargin = isMobile ? 18 : 30;
  const availW = Math.max(140, tWidth - sideMargin * 2);
  const availH = Math.max(140, tHeight - topMargin - bottomMargin);
  const radius = Math.min(availW, availH) * 0.5;
  const cx = tWidth * 0.5;
  const cy = topMargin + availH * 0.5;
  return { cx, cy, radius };
}

function projectAltAz(altDeg, azDeg, dome) {
  const rho = (90 - altDeg) / 90;
  const azRad = azDeg * DEG2RAD;
  return {
    x: dome.cx - dome.radius * rho * Math.sin(azRad),
    y: dome.cy - dome.radius * rho * Math.cos(azRad)
  };
}

function syncPlayButtonUI() {
  if (!playIconEl || !playLabelEl) return;
  playLabelEl.textContent = isTimePlaying ? '停止' : '時間進行';
  playIconEl.innerHTML = isTimePlaying
    ? '<rect x="4" y="4" width="8" height="8"/>'
    : '<path d="M5 3.5l7 4.5-7 4.5z"/>';
}

function syncHudInputs(forceAll = false) {
  if (dateInputEl && (forceAll || document.activeElement !== dateInputEl)) {
    dateInputEl.value = viewDateStr;
  }
  if (timeInputEl && (forceAll || document.activeElement !== timeInputEl)) {
    timeInputEl.value = formatHourFloatToHHMM(viewHourFloat);
  }
  syncPlayButtonUI();
}

function drawTheaterFrame(dt) {
  if (!tCtx || tWidth <= 0 || tHeight <= 0) return;

  twinkleTime += dt;

  if (isTimePlaying) {
    // 1秒あたり約20分（0.333時間）進行
    viewHourFloat += dt * 0.35;
    if (viewHourFloat >= 24) {
      const addDays = Math.floor(viewHourFloat / 24);
      viewHourFloat = viewHourFloat % 24;
      viewDateStr = addDaysToDateStr(viewDateStr, addDays);
    }
    if (twinkleTime - lastUiSyncTime > 0.25) {
      lastUiSyncTime = twinkleTime;
      syncHudInputs(false);
    }
  }

  const curDoy = dateStrToDoy(viewDateStr);
  const curLstDeg = calcLstDeg(curDoy, viewHourFloat);
  const dome = getDomeMetrics();

  // 背景夜空グラデーション
  const bg = tCtx.createRadialGradient(
    dome.cx, dome.cy, 0,
    dome.cx, dome.cy, Math.max(tWidth, tHeight) * 0.85
  );
  bg.addColorStop(0, '#0d1424');
  bg.addColorStop(0.58, '#070a12');
  bg.addColorStop(1, '#040508');
  tCtx.fillStyle = bg;
  tCtx.fillRect(0, 0, tWidth, tHeight);

  // 全天円盤のクリッピング領域内描画（背景星・天の川・天球グリッド）
  tCtx.save();
  tCtx.beginPath();
  tCtx.arc(dome.cx, dome.cy, dome.radius, 0, Math.PI * 2);
  tCtx.clip();

  // 淡い全天盤面の夜空濃淡
  const domeBg = tCtx.createRadialGradient(
    dome.cx, dome.cy, 0,
    dome.cx, dome.cy, dome.radius
  );
  domeBg.addColorStop(0, 'rgba(18, 28, 48, 0.42)');
  domeBg.addColorStop(0.75, 'rgba(9, 14, 24, 0.22)');
  domeBg.addColorStop(1, 'rgba(4, 6, 12, 0.45)');
  tCtx.fillStyle = domeBg;
  tCtx.fillRect(dome.cx - dome.radius, dome.cy - dome.radius, dome.radius * 2, dome.radius * 2);

  // 天の川帯
  for (const d of milkyWayDust) {
    const posAltAz = raDecToAltAz(d.raDeg, d.decDeg, curLstDeg);
    if (posAltAz.altDeg < -6) continue;
    const p = projectAltAz(posAltAz.altDeg, posAltAz.azDeg, dome);
    const r = dome.radius * d.sizeRatio;
    const g = tCtx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
    g.addColorStop(0, `rgba(140, 178, 238, ${d.alpha})`);
    g.addColorStop(1, 'rgba(140, 178, 238, 0)');
    tCtx.fillStyle = g;
    tCtx.beginPath();
    tCtx.arc(p.x, p.y, r, 0, Math.PI * 2);
    tCtx.fill();
  }

  // 高度 30° / 60° ガイド円と十字方位軸
  tCtx.strokeStyle = 'rgba(180, 200, 235, 0.06)';
  tCtx.lineWidth = 0.85;
  for (const alt of [30, 60]) {
    tCtx.beginPath();
    tCtx.arc(dome.cx, dome.cy, dome.radius * ((90 - alt) / 90), 0, Math.PI * 2);
    tCtx.stroke();
  }
  tCtx.beginPath();
  tCtx.moveTo(dome.cx - dome.radius, dome.cy);
  tCtx.lineTo(dome.cx + dome.radius, dome.cy);
  tCtx.moveTo(dome.cx, dome.cy - dome.radius);
  tCtx.lineTo(dome.cx, dome.cy + dome.radius);
  tCtx.stroke();

  // 背景星（決定論的座標・実日周運動）
  for (const s of bgSkyStars) {
    const posAltAz = raDecToAltAz(s.raDeg, s.decDeg, curLstDeg);
    if (posAltAz.altDeg <= 0) continue;
    const p = projectAltAz(posAltAz.altDeg, posAltAz.azDeg, dome);
    const altFade = posAltAz.altDeg < 8 ? posAltAz.altDeg / 8 : 1;
    const twinkle = Math.sin(twinkleTime * s.twinkleSpeed + s.phase) * 0.14;
    tCtx.globalAlpha = Math.max(0.03, Math.min(0.82, (s.alpha + twinkle) * altFade));
    tCtx.fillStyle = s.tint;
    tCtx.beginPath();
    tCtx.arc(p.x, p.y, s.r, 0, Math.PI * 2);
    tCtx.fill();
  }
  tCtx.globalAlpha = 1;

  // 天の北極（北極星位置）マーク
  const polePos = projectAltAz(OBSERVER_LAT_DEG, 0, dome);
  tCtx.fillStyle = 'rgba(212, 180, 131, 0.65)';
  tCtx.beginPath();
  tCtx.arc(polePos.x, polePos.y, 1.8, 0, Math.PI * 2);
  tCtx.fill();
  tCtx.strokeStyle = 'rgba(212, 180, 131, 0.25)';
  tCtx.lineWidth = 0.8;
  tCtx.beginPath();
  tCtx.arc(polePos.x, polePos.y, 5, 0, Math.PI * 2);
  tCtx.stroke();

  tCtx.restore();

  // 地平線リング（真鍮細線）と 4方位ラベル
  tCtx.save();
  tCtx.strokeStyle = 'rgba(212, 180, 131, 0.34)';
  tCtx.lineWidth = 1.1;
  tCtx.beginPath();
  tCtx.arc(dome.cx, dome.cy, dome.radius, 0, Math.PI * 2);
  tCtx.stroke();

  tCtx.font = '500 10px "IBM Plex Mono", sans-serif';
  tCtx.fillStyle = 'rgba(212, 180, 131, 0.72)';
  tCtx.textAlign = 'center';
  tCtx.textBaseline = 'middle';
  tCtx.fillText('N', dome.cx, dome.cy - dome.radius - 11);
  tCtx.fillText('S', dome.cx, dome.cy + dome.radius + 11);
  tCtx.fillText('E', dome.cx - dome.radius - 11, dome.cy);
  tCtx.fillText('W', dome.cx + dome.radius + 11, dome.cy);
  tCtx.restore();

  // 保存された各星座の天球連動描画
  let visibleCount = 0;
  const targetRadius = Math.max(20, Math.min(54, dome.radius * 0.165));

  for (const item of preparedConstellations) {
    const posAltAz = raDecToAltAz(item.raDeg, item.decDeg, curLstDeg);
    if (posAltAz.altDeg < -3) continue;

    visibleCount++;
    const visAlpha = posAltAz.altDeg < 6
      ? clamp((posAltAz.altDeg + 3) / 9, 0.08, 1)
      : 1;

    const curPos = projectAltAz(Math.max(0, posAltAz.altDeg), posAltAz.azDeg, dome);
    const scale = targetRadius / item.normRadius;
    const starSizeMul = Math.max(0.45, Math.min(0.86, scale / 380));

    // 天の北極方向が星座の上向きになる自然な姿勢角
    const angle = Math.atan2(polePos.x - curPos.x, -(polePos.y - curPos.y));
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    const starPosMap = new Map();
    let maxStarScreenY = curPos.y;
    for (const s of item.stars) {
      const dx = (s.nx - item.centerNx) * scale;
      const dy = (s.ny - item.centerNy) * scale;
      const p = {
        x: curPos.x + dx * cosA - dy * sinA,
        y: curPos.y + dx * sinA + dy * cosA
      };
      starPosMap.set(s.id, p);
      if (p.y > maxStarScreenY) maxStarScreenY = p.y;
    }

    tCtx.save();
    tCtx.globalAlpha = visAlpha;

    // 星座線
    tCtx.lineWidth = 0.95;
    tCtx.strokeStyle = 'rgba(220, 228, 242, 0.56)';
    if (item.lineStyle === 'dashed') {
      tCtx.setLineDash([3, 3.5]);
    } else {
      tCtx.setLineDash([]);
    }

    const starObjMap = new Map(item.stars.map(s => [s.id, s]));
    for (const l of item.lines) {
      const s1 = starObjMap.get(l.from);
      const s2 = starObjMap.get(l.to);
      const p1 = starPosMap.get(l.from);
      const p2 = starPosMap.get(l.to);
      if (!s1 || !s2 || !p1 || !p2) continue;

      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const dist = Math.hypot(dx, dy);
      const gap1 = s1.size * starSizeMul + 4;
      const gap2 = s2.size * starSizeMul + 4;

      if (dist > gap1 + gap2) {
        const ux = dx / dist;
        const uy = dy / dist;
        tCtx.beginPath();
        tCtx.moveTo(p1.x + ux * gap1, p1.y + uy * gap1);
        tCtx.lineTo(p2.x - ux * gap2, p2.y - uy * gap2);
        tCtx.stroke();
      }
    }

    tCtx.setLineDash([]);

    // 星の描画
    for (const s of item.stars) {
      const p = starPosMap.get(s.id);
      if (!p) continue;

      const r = s.size * starSizeMul;
      const haloR = r * 3.8;
      const halo = tCtx.createRadialGradient(p.x, p.y, 0, p.x, p.y, haloR);
      halo.addColorStop(0, hexToRgba(s.color, 1));
      halo.addColorStop(0.22, hexToRgba(s.color, 0.4));
      halo.addColorStop(0.55, hexToRgba(s.color, 0.08));
      halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      tCtx.fillStyle = halo;
      tCtx.beginPath();
      tCtx.arc(p.x, p.y, haloR, 0, Math.PI * 2);
      tCtx.fill();

      if (s.size >= 4.5) {
        const sp = r * 2.1;
        tCtx.strokeStyle = hexToRgba(s.color, 0.34);
        tCtx.lineWidth = 0.7;
        tCtx.beginPath();
        tCtx.moveTo(p.x - sp, p.y); tCtx.lineTo(p.x + sp, p.y);
        tCtx.moveTo(p.x, p.y - sp); tCtx.lineTo(p.x, p.y + sp);
        tCtx.stroke();
      }

      tCtx.fillStyle = '#ffffff';
      tCtx.beginPath();
      tCtx.arc(p.x, p.y, r * 0.54, 0, Math.PI * 2);
      tCtx.fill();
    }

    // 星座名（水平保持）
    const fontSize = Math.max(10, Math.min(12.5, targetRadius * 0.25));
    tCtx.font = `400 ${fontSize}px "Shippori Mincho", serif`;
    tCtx.fillStyle = 'rgba(212, 180, 131, 0.85)';
    tCtx.textAlign = 'center';
    tCtx.textBaseline = 'top';
    tCtx.fillText(item.name.split('').join(' '), curPos.x, maxStarScreenY + 8);

    tCtx.restore();
  }

  if (visibleInfoEl) {
    visibleInfoEl.textContent = `${OBSERVER_LAT_DEG}°N · VISIBLE ${visibleCount} / ${preparedConstellations.length} · ${viewDateStr} ${formatHourFloatToHHMM(viewHourFloat)}`;
  }
}

function theaterLoop(nowMs) {
  if (!state.isTheaterOpen) return;
  const dt = lastTimeMs ? Math.min(0.05, (nowMs - lastTimeMs) / 1000) : 0.016;
  lastTimeMs = nowMs;

  drawTheaterFrame(dt);
  rafId = requestAnimationFrame(theaterLoop);
}

export function initTheater(overlay, canvas, empty) {
  overlayEl = overlay;
  canvasEl = canvas;
  emptyEl = empty;
  tCtx = canvasEl.getContext('2d');

  hudEl = document.getElementById('theaterHud');
  dateInputEl = document.getElementById('theaterDateInput');
  timeInputEl = document.getElementById('theaterTimeInput');
  playBtnEl = document.getElementById('theaterPlayBtn');
  playIconEl = document.getElementById('theaterPlayIcon');
  playLabelEl = document.getElementById('theaterPlayLabel');
  resetBtnEl = document.getElementById('theaterResetBtn');
  visibleInfoEl = document.getElementById('theaterVisibleInfo');

  initDeterministicCelestialBackdrop();

  if (dateInputEl) {
    const onDateChange = () => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateInputEl.value)) {
        viewDateStr = dateInputEl.value;
      }
    };
    dateInputEl.addEventListener('change', onDateChange);
    dateInputEl.addEventListener('input', onDateChange);
  }

  if (timeInputEl) {
    const onTimeChange = () => {
      if (/^\d{2}:\d{2}$/.test(timeInputEl.value)) {
        viewHourFloat = parseTimeStrToHourFloat(timeInputEl.value);
      }
    };
    timeInputEl.addEventListener('change', onTimeChange);
    timeInputEl.addEventListener('input', onTimeChange);
  }

  if (playBtnEl) {
    playBtnEl.addEventListener('click', () => {
      isTimePlaying = !isTimePlaying;
      syncPlayButtonUI();
    });
  }

  if (resetBtnEl) {
    resetBtnEl.addEventListener('click', () => {
      isTimePlaying = false;
      viewDateStr = getLocalTodayStr();
      viewHourFloat = 21;
      syncHudInputs(true);
    });
  }
}

export function resizeTheater() {
  if (!overlayEl || !canvasEl || !state.isTheaterOpen) return;
  const rect = overlayEl.getBoundingClientRect();
  const nextW = Math.max(1, Math.round(rect.width || window.innerWidth));
  const nextH = Math.max(1, Math.round(rect.height || window.innerHeight));
  const nextDpr = Math.min(window.devicePixelRatio || 1, 2);

  if (nextW === tWidth && nextH === tHeight && nextDpr === tDpr) {
    return;
  }

  tWidth = nextW;
  tHeight = nextH;
  tDpr = nextDpr;

  canvasEl.width = Math.round(tWidth * tDpr);
  canvasEl.height = Math.round(tHeight * tDpr);
  tCtx.setTransform(tDpr, 0, 0, tDpr, 0, 0);
}

export function openTheater() {
  if (!overlayEl) return;
  state.isTheaterOpen = true;
  overlayEl.classList.add('open');

  twinkleTime = 0;
  isTimePlaying = false;
  lastUiSyncTime = -1;
  viewDateStr = getLocalTodayStr();
  viewHourFloat = 21;
  syncHudInputs(true);

  buildPreparedConstellations(readArchiveList());

  const rect = overlayEl.getBoundingClientRect();
  tWidth = Math.max(1, Math.round(rect.width || window.innerWidth));
  tHeight = Math.max(1, Math.round(rect.height || window.innerHeight));
  tDpr = Math.min(window.devicePixelRatio || 1, 2);
  canvasEl.width = Math.round(tWidth * tDpr);
  canvasEl.height = Math.round(tHeight * tDpr);
  tCtx.setTransform(tDpr, 0, 0, tDpr, 0, 0);

  lastTimeMs = performance.now();
  if (rafId) cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(theaterLoop);
}

export function closeTheater() {
  if (!overlayEl) return;
  state.isTheaterOpen = false;
  isTimePlaying = false;
  overlayEl.classList.remove('open');
  preparedConstellations = [];
  tWidth = 0;
  tHeight = 0;
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}
