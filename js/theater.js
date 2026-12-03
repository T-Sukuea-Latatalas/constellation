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
let renderedHits = [];
let hoveredConstellationId = null;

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

// 赤道座標 (RA, Dec) + 地方恒星時 -> 地平座標 (alt, az) と時角
function raDecToAltAz(raDeg, decDeg, lstDeg) {
  const decRad = decDeg * DEG2RAD;
  const hourAngleRad = (lstDeg - raDeg) * DEG2RAD;
  const sinDec = Math.sin(decRad);
  const cosDec = Math.cos(decRad);
  const cosH = Math.cos(hourAngleRad);
  const sinH = Math.sin(hourAngleRad);

  const sinAlt = clamp(SIN_PHI * sinDec + COS_PHI * cosDec * cosH, -1, 1);
  const altRad = Math.asin(sinAlt);

  const y = -cosDec * sinH;
  const x = COS_PHI * sinDec - SIN_PHI * cosDec * cosH;
  const azDeg = ((Math.atan2(y, x) * RAD2DEG) % 360 + 360) % 360;

  return {
    altDeg: altRad * RAD2DEG,
    azDeg,
    hourAngleRad
  };
}

function initDeterministicCelestialBackdrop() {
  const rng = mulberry32(0x4341454c);
  const tints = ['#ffffff', '#dce8ff', '#fff0db', '#cfd9eb'];

  bgSkyStars = [];
  for (let i = 0; i < 360; i++) {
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
      sizeRatio: 0.12 + rng() * 0.10,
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
    const birthDoy = MONTH_MID_DOY[sky.seasonMonth] ?? 14;
    const birthHour = parseTimeStrToHourFloat(sky.time);
    // 設定された季節・時刻にちょうど南中（時角 H=0）になる赤経と、設定高度で南中する赤緯
    const raDeg = calcLstDeg(birthDoy, birthHour);
    const decDeg = sky.altitude - (90 - OBSERVER_LAT_DEG);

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
      raDeg,
      decDeg
    });
  }

  preparedConstellations = prepared;
  if (emptyEl) {
    emptyEl.style.display = prepared.length === 0 ? 'flex' : 'none';
  }
}

function getSouthSkyMetrics() {
  const isMobile = tWidth <= 640;
  const zenithY = isMobile ? 62 : 70;
  let horizonY = tHeight - (isMobile ? 132 : 114);
  if (hudEl) {
    const rect = hudEl.getBoundingClientRect();
    if (rect.height > 0 && rect.top > 0) {
      horizonY = Math.max(zenithY + 140, rect.top - 26);
    }
  }
  const sidePad = isMobile ? 22 : 44;
  const usableHalfW = Math.max(120, tWidth * 0.5 - sidePad);
  const skyHeight = Math.max(120, horizonY - zenithY);
  return {
    cx: tWidth * 0.5,
    zenithY,
    horizonY,
    usableHalfW,
    skyHeight
  };
}

function projectSouthSky(altDeg, azDeg, view) {
  const altRad = altDeg * DEG2RAD;
  const azRad = azDeg * DEG2RAD;
  const xSky = -Math.cos(altRad) * Math.sin(azRad); // 東(-1) .. 南(0) .. 西(+1)
  const zSky = -Math.cos(altRad) * Math.cos(azRad); // 南側(>0) / 北側(<0)
  return {
    x: view.cx + xSky * view.usableHalfW,
    y: view.horizonY - (altDeg / 90) * view.skyHeight,
    zSky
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
  const view = getSouthSkyMetrics();

  // 夜空背景グラデーション
  const bg = tCtx.createLinearGradient(0, 0, 0, view.horizonY);
  bg.addColorStop(0, '#04060b');
  bg.addColorStop(0.55, '#090e1a');
  bg.addColorStop(1, '#101829');
  tCtx.fillStyle = bg;
  tCtx.fillRect(0, 0, tWidth, tHeight);

  // 地平線より上の空をクリッピングしてガイド・背景星・天の川を描画
  tCtx.save();
  tCtx.beginPath();
  tCtx.rect(0, 0, tWidth, view.horizonY);
  tCtx.clip();

  // 天の川帯（南の空側）
  for (const d of milkyWayDust) {
    const posAltAz = raDecToAltAz(d.raDeg, d.decDeg, curLstDeg);
    if (posAltAz.altDeg < -6) continue;
    const p = projectSouthSky(posAltAz.altDeg, posAltAz.azDeg, view);
    if (p.zSky < -0.1) continue;
    const r = Math.min(tWidth, view.skyHeight) * d.sizeRatio;
    const g = tCtx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
    g.addColorStop(0, `rgba(140, 178, 238, ${d.alpha})`);
    g.addColorStop(1, 'rgba(140, 178, 238, 0)');
    tCtx.fillStyle = g;
    tCtx.beginPath();
    tCtx.arc(p.x, p.y, r, 0, Math.PI * 2);
    tCtx.fill();
  }

  // 高度 30° / 60° ガイド弧＆真南子午線ガイド
  tCtx.strokeStyle = 'rgba(180, 200, 235, 0.045)';
  tCtx.lineWidth = 0.85;
  for (const alt of [30, 60]) {
    const y = view.horizonY - (alt / 90) * view.skyHeight;
    tCtx.beginPath();
    tCtx.moveTo(0, y);
    tCtx.lineTo(tWidth, y);
    tCtx.stroke();
  }
  tCtx.strokeStyle = 'rgba(212, 180, 131, 0.06)';
  tCtx.setLineDash([4, 6]);
  tCtx.beginPath();
  tCtx.moveTo(view.cx, view.zenithY);
  tCtx.lineTo(view.cx, view.horizonY);
  tCtx.stroke();
  tCtx.setLineDash([]);

  // 背景星（南の空側のみ）
  for (const s of bgSkyStars) {
    const posAltAz = raDecToAltAz(s.raDeg, s.decDeg, curLstDeg);
    if (posAltAz.altDeg <= 0) continue;
    const p = projectSouthSky(posAltAz.altDeg, posAltAz.azDeg, view);
    if (p.zSky < -0.05) continue;
    const altFade = posAltAz.altDeg < 8 ? posAltAz.altDeg / 8 : 1;
    const azFade = p.zSky < 0.08 ? clamp((p.zSky + 0.05) / 0.13, 0, 1) : 1;
    const twinkle = Math.sin(twinkleTime * s.twinkleSpeed + s.phase) * 0.14;
    tCtx.globalAlpha = Math.max(0.03, Math.min(0.82, (s.alpha + twinkle) * altFade * azFade));
    tCtx.fillStyle = s.tint;
    tCtx.beginPath();
    tCtx.arc(p.x, p.y, s.r, 0, Math.PI * 2);
    tCtx.fill();
  }
  tCtx.globalAlpha = 1;
  tCtx.restore();

  // 地平線の下の静謐なシルエット
  tCtx.fillStyle = '#040509';
  tCtx.fillRect(0, view.horizonY, tWidth, tHeight - view.horizonY);

  // 地平線ライン＆方位目盛 (E / SE / S / SW / W)
  tCtx.save();
  tCtx.strokeStyle = 'rgba(212, 180, 131, 0.32)';
  tCtx.lineWidth = 1;
  tCtx.beginPath();
  tCtx.moveTo(0, view.horizonY);
  tCtx.lineTo(tWidth, view.horizonY);
  tCtx.stroke();

  const azMarks = [
    { az: 90, label: 'E' },
    { az: 135, label: 'SE' },
    { az: 180, label: 'S' },
    { az: 225, label: 'SW' },
    { az: 270, label: 'W' }
  ];
  tCtx.font = '500 10px "IBM Plex Mono", sans-serif';
  tCtx.textAlign = 'center';
  tCtx.textBaseline = 'top';
  for (const m of azMarks) {
    const p = projectSouthSky(0, m.az, view);
    tCtx.strokeStyle = m.az === 180 ? 'rgba(212, 180, 131, 0.55)' : 'rgba(212, 180, 131, 0.25)';
    tCtx.beginPath();
    tCtx.moveTo(p.x, view.horizonY - 3);
    tCtx.lineTo(p.x, view.horizonY + 3);
    tCtx.stroke();

    tCtx.fillStyle = m.az === 180 ? 'rgba(212, 180, 131, 0.85)' : 'rgba(138, 147, 166, 0.65)';
    tCtx.fillText(m.label, p.x, view.horizonY + 6);
  }
  tCtx.restore();

  // 保存された各星座の南天描画
  let visibleCount = 0;
  const nextHits = [];
  const targetRadius = Math.max(24, Math.min(64, Math.min(tWidth, view.skyHeight) * 0.14));

  for (const item of preparedConstellations) {
    const posAltAz = raDecToAltAz(item.raDeg, item.decDeg, curLstDeg);
    if (posAltAz.altDeg < -3) continue;

    const curPos = projectSouthSky(Math.max(0, posAltAz.altDeg), posAltAz.azDeg, view);
    if (curPos.zSky < -0.06) continue;

    visibleCount++;
    const altFade = posAltAz.altDeg < 6
      ? clamp((posAltAz.altDeg + 3) / 9, 0.08, 1)
      : 1;
    const azFade = curPos.zSky < 0.12
      ? clamp((curPos.zSky + 0.06) / 0.18, 0.08, 1)
      : 1;
    const visAlpha = altFade * azFade;

    const isHovered = item.id === hoveredConstellationId;
    const scale = targetRadius / item.normRadius;
    const starSizeMul = Math.max(0.50, Math.min(0.95, scale / 360));

    // パララクティック角（南中時は0°になり、ユーザー指定の回転角ぴったりになる）
    const decRad = item.decDeg * DEG2RAD;
    const hRad = posAltAz.hourAngleRad;
    const parallacticRad = Math.atan2(
      COS_PHI * Math.sin(hRad),
      SIN_PHI * Math.cos(decRad) - COS_PHI * Math.sin(decRad) * Math.cos(hRad)
    );
    const totalAngleRad = item.sky.rotation * DEG2RAD + parallacticRad;
    const cosA = Math.cos(totalAngleRad);
    const sinA = Math.sin(totalAngleRad);

    const starPosMap = new Map();
    const starPoints = [];
    let minStarScreenY = curPos.y;
    let maxStarScreenY = curPos.y;

    for (const s of item.stars) {
      const dx = (s.nx - item.centerNx) * scale;
      const dy = (s.ny - item.centerNy) * scale;
      const p = {
        x: curPos.x + dx * cosA - dy * sinA,
        y: curPos.y + dx * sinA + dy * cosA
      };
      starPosMap.set(s.id, p);
      starPoints.push(p);
      if (p.y < minStarScreenY) minStarScreenY = p.y;
      if (p.y > maxStarScreenY) maxStarScreenY = p.y;
    }

    nextHits.push({
      id: item.id,
      cx: curPos.x,
      cy: curPos.y,
      hitRadius: Math.max(32, targetRadius + 14),
      starPoints
    });

    tCtx.save();
    tCtx.globalAlpha = visAlpha;

    // 星座線
    tCtx.lineWidth = isHovered ? 1.35 : 0.95;
    tCtx.strokeStyle = isHovered
      ? 'rgba(236, 224, 198, 0.85)'
      : 'rgba(220, 228, 242, 0.56)';
    if (item.lineStyle === 'dashed') {
      tCtx.setLineDash([3.5, 4]);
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

      const r = s.size * starSizeMul * (isHovered ? 1.12 : 1);
      const haloR = r * 4.0;
      const halo = tCtx.createRadialGradient(p.x, p.y, 0, p.x, p.y, haloR);
      halo.addColorStop(0, hexToRgba(s.color, 1));
      halo.addColorStop(0.22, hexToRgba(s.color, isHovered ? 0.52 : 0.4));
      halo.addColorStop(0.55, hexToRgba(s.color, 0.08));
      halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      tCtx.fillStyle = halo;
      tCtx.beginPath();
      tCtx.arc(p.x, p.y, haloR, 0, Math.PI * 2);
      tCtx.fill();

      if (s.size >= 4.5) {
        const sp = r * 2.2;
        tCtx.strokeStyle = hexToRgba(s.color, isHovered ? 0.48 : 0.34);
        tCtx.lineWidth = 0.75;
        tCtx.beginPath();
        tCtx.moveTo(p.x - sp, p.y); tCtx.lineTo(p.x + sp, p.y);
        tCtx.moveTo(p.x, p.y - sp); tCtx.lineTo(p.x, p.y + sp);
        tCtx.stroke();
      }

      tCtx.fillStyle = '#ffffff';
      tCtx.beginPath();
      tCtx.arc(p.x, p.y, r * 0.55, 0, Math.PI * 2);
      tCtx.fill();
    }

    // カーソル（またはタップ）が合っている星座のみ名前を表示
    if (isHovered) {
      const fontSize = Math.max(11, Math.min(13.5, targetRadius * 0.24));
      tCtx.font = `400 ${fontSize}px "Shippori Mincho", serif`;
      tCtx.fillStyle = 'rgba(212, 180, 131, 0.94)';
      tCtx.textAlign = 'center';

      const belowY = maxStarScreenY + 12;
      if (belowY <= view.horizonY - 20) {
        tCtx.textBaseline = 'top';
        tCtx.fillText(item.name.split('').join(' '), curPos.x, belowY);
      } else {
        tCtx.textBaseline = 'bottom';
        tCtx.fillText(item.name.split('').join(' '), curPos.x, Math.max(view.zenithY + 18, minStarScreenY - 10));
      }
    }

    tCtx.restore();
  }

  renderedHits = nextHits;

  if (hoveredConstellationId && !nextHits.some(h => h.id === hoveredConstellationId)) {
    hoveredConstellationId = null;
  }

  if (visibleInfoEl) {
    visibleInfoEl.textContent = `${OBSERVER_LAT_DEG}°N SOUTH SKY · VISIBLE ${visibleCount} / ${preparedConstellations.length} · ${viewDateStr} ${formatHourFloatToHHMM(viewHourFloat)}`;
  }
}

function findHitConstellationAt(sx, sy) {
  let bestId = null;
  let bestDist = Infinity;

  for (const h of renderedHits) {
    const centerDist = Math.hypot(sx - h.cx, sy - h.cy);
    let minStarDist = Infinity;
    for (const pt of h.starPoints) {
      const d = Math.hypot(sx - pt.x, sy - pt.y);
      if (d < minStarDist) minStarDist = d;
    }

    const hit = minStarDist <= 28 || centerDist <= h.hitRadius;
    if (hit) {
      const score = Math.min(centerDist, minStarDist);
      if (score < bestDist) {
        bestDist = score;
        bestId = h.id;
      }
    }
  }
  return bestId;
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

  const getCanvasPos = e => {
    const rect = canvasEl.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  canvasEl.addEventListener('pointermove', e => {
    if (!state.isTheaterOpen || (e.pointerType || 'mouse') !== 'mouse') return;
    const pos = getCanvasPos(e);
    const hitId = findHitConstellationAt(pos.x, pos.y);
    hoveredConstellationId = hitId;
    canvasEl.style.cursor = hitId ? 'pointer' : 'default';
  });

  canvasEl.addEventListener('pointerleave', e => {
    if ((e.pointerType || 'mouse') === 'mouse') {
      hoveredConstellationId = null;
      canvasEl.style.cursor = 'default';
    }
  });

  canvasEl.addEventListener('pointerdown', e => {
    if (!state.isTheaterOpen) return;
    const pos = getCanvasPos(e);
    const hitId = findHitConstellationAt(pos.x, pos.y);
    hoveredConstellationId = hitId;
    if ((e.pointerType || 'mouse') === 'mouse') {
      canvasEl.style.cursor = hitId ? 'pointer' : 'default';
    }
  });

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
  hoveredConstellationId = null;
  renderedHits = [];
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
  hoveredConstellationId = null;
  renderedHits = [];
  overlayEl.classList.remove('open');
  preparedConstellations = [];
  tWidth = 0;
  tHeight = 0;
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}
