import { state, hexToRgba, normalizeSkyConfig } from './state.js';
import { decodeRecordStarsAndLines, mulberry32 } from './cipher.js';
import { readArchiveList } from './archive.js';

const OBSERVER_LAT_DEG = 35;
const OBSERVER_LAT_RAD = (OBSERVER_LAT_DEG * Math.PI) / 180;
const SIN_PHI = Math.sin(OBSERVER_LAT_RAD);
const COS_PHI = Math.cos(OBSERVER_LAT_RAD);
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const CONSTELLATION_ANGULAR_RADIUS_RAD = 10.5 * DEG2RAD;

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
let hoursPerSec = 0.5; // デフォルト: 30分/s
let showTheaterLines = true;
let lastUiSyncTime = -1;

let preparedConstellations = [];
let bgSkyStars = [];
let milkyWayDust = [];
let renderedHits = [];
let hoveredConstellationId = null;

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerpRgb(c1, c2, t) {
  const k = clamp(t, 0, 1);
  return [
    Math.round(c1[0] + (c2[0] - c1[0]) * k),
    Math.round(c1[1] + (c2[1] - c1[1]) * k),
    Math.round(c1[2] + (c2[2] - c1[2]) * k)
  ];
}

function rgbCss(c, alpha = 1) {
  return alpha >= 0.999
    ? `rgb(${c[0]}, ${c[1]}, ${c[2]})`
    : `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha})`;
}

function formatDateYMD(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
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

function setToCurrentTime() {
  const now = new Date();
  viewDateStr = formatDateYMD(now);
  viewHourFloat = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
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
  return formatDateYMD(dt);
}

// 春分(doy≈80)の00:00を基準とした地方恒星時(度)
function calcLstDeg(doy, hourFloat) {
  const raw = 180 + (doy - 80) * (360 / 365.2422) + hourFloat * 15;
  return ((raw % 360) + 360) % 360;
}

// 太陽高度(度)
function calcSunAltitudeDeg(doy, hourFloat) {
  const sunDecRad = (-23.44 * Math.cos(((2 * Math.PI) / 365.2422) * (doy + 10))) * DEG2RAD;
  const sunHourRad = (hourFloat - 12) * 15 * DEG2RAD;
  const sinAlt = clamp(
    SIN_PHI * Math.sin(sunDecRad) + COS_PHI * Math.cos(sunDecRad) * Math.cos(sunHourRad),
    -1,
    1
  );
  return Math.asin(sinAlt) * RAD2DEG;
}

// 赤道座標 (RA, Dec) + 地方恒星時 -> 地平座標 (alt, az)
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
    azDeg
  };
}

function initDeterministicCelestialBackdrop() {
  const rng = mulberry32(0x4341454c);
  const tints = ['#ffffff', '#dce8ff', '#fff0db', '#cfd9eb'];

  bgSkyStars = [];
  for (let i = 0; i < 380; i++) {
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

    // 星座中心の赤経・赤緯
    const centerRaDeg = calcLstDeg(birthDoy, birthHour);
    const centerDecDeg = sky.altitude - (90 - OBSERVER_LAT_DEG);
    const ra0 = centerRaDeg * DEG2RAD;
    const dec0 = centerDecDeg * DEG2RAD;

    // 球面上の接平面基底 (n0: 中心法線, eEast: 東(+α), eNorth: 北(+δ))
    const n0x = Math.cos(dec0) * Math.cos(ra0);
    const n0y = Math.cos(dec0) * Math.sin(ra0);
    const n0z = Math.sin(dec0);

    const eEx = -Math.sin(ra0);
    const eEy = Math.cos(ra0);
    const eEz = 0;

    const eNx = -Math.sin(dec0) * Math.cos(ra0);
    const eNy = -Math.sin(dec0) * Math.sin(ra0);
    const eNz = Math.cos(dec0);

    const rotRad = sky.rotation * DEG2RAD;
    const cosR = Math.cos(rotRad);
    const sinR = Math.sin(rotRad);

    // 星座内の星1つひとつに天球上の固有の赤経・赤緯を割り当てる
    const celestialStars = parsedStars.map(s => {
      const dx0 = (s.nx - centerNx) / normRadius;
      const dy0 = (s.ny - centerNy) / normRadius;
      const dx = dx0 * cosR - dy0 * sinR;
      const dy = dx0 * sinR + dy0 * cosR;

      // 画面右(+dx)=西(-eEast), 画面下(+dy)=南(-eNorth)
      const u = -dx * CONSTELLATION_ANGULAR_RADIUS_RAD;
      const v = -dy * CONSTELLATION_ANGULAR_RADIUS_RAD;

      const px = n0x + u * eEx + v * eNx;
      const py = n0y + u * eEy + v * eNy;
      const pz = n0z + u * eEz + v * eNz;
      const len = Math.hypot(px, py, pz) || 1;

      const decDeg = Math.asin(clamp(pz / len, -1, 1)) * RAD2DEG;
      const raDeg = ((Math.atan2(py, px) * RAD2DEG) % 360 + 360) % 360;

      return {
        id: s.id,
        size: s.size,
        color: s.color,
        raDeg,
        decDeg
      };
    });

    prepared.push({
      id: rec.id,
      name: (rec.name || '').trim() || '無名の星図',
      lineStyle: rec.lineStyle === 'dashed' ? 'dashed' : 'solid',
      stars: celestialStars,
      lines: parsedLines,
      centerRaDeg,
      centerDecDeg
    });
  }

  preparedConstellations = prepared;
  if (emptyEl) {
    emptyEl.style.display = prepared.length === 0 ? 'flex' : 'none';
  }
}

function getSouthSkyMetrics() {
  const isMobile = tWidth <= 640;
  const zenithY = isMobile ? 58 : 66;
  let horizonY = tHeight - (isMobile ? 168 : 148);
  if (hudEl) {
    const rect = hudEl.getBoundingClientRect();
    if (rect.height > 0 && rect.top > 0) {
      horizonY = Math.max(zenithY + 130, rect.top - 26);
    }
  }
  const sidePad = isMobile ? 16 : 36;
  const usableHalfW = Math.max(120, tWidth * 0.5 - sidePad);
  const skyHeight = Math.max(120, horizonY - zenithY);

  // 等角ステレオ投影のためのX/Y共通等方スケール
  const halfSpanUnits = tWidth < tHeight ? 1.15 : 2.05;
  const projScale = Math.min(usableHalfW / halfSpanUnits, skyHeight / 2.08);

  return {
    cx: tWidth * 0.5,
    zenithY,
    horizonY,
    skyHeight,
    projScale
  };
}

// 真南地平線中心の等角ステレオ投影（背景星も星座も角度・距離が一切歪まない）
function projectSouthSky(altDeg, azDeg, view) {
  const altRad = altDeg * DEG2RAD;
  const azRad = azDeg * DEG2RAD;
  const x3 = -Math.cos(altRad) * Math.sin(azRad);
  const y3 = Math.sin(altRad);
  const z3 = -Math.cos(altRad) * Math.cos(azRad);

  if (z3 <= -0.35) return null;

  const k = 2 / (1 + z3);
  const sx = k * x3;
  const sy = k * y3;

  return {
    x: view.cx + sx * view.projScale,
    y: view.horizonY - sy * view.projScale,
    z3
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
    viewHourFloat += dt * hoursPerSec;
    if (viewHourFloat >= 24) {
      const addDays = Math.floor(viewHourFloat / 24);
      viewHourFloat = viewHourFloat % 24;
      viewDateStr = addDaysToDateStr(viewDateStr, addDays);
    }
    if (twinkleTime - lastUiSyncTime > 0.15) {
      lastUiSyncTime = twinkleTime;
      syncHudInputs(false);
    }
  }

  const curDoy = dateStrToDoy(viewDateStr);
  const curLstDeg = calcLstDeg(curDoy, viewHourFloat);
  const sunAltDeg = calcSunAltitudeDeg(curDoy, viewHourFloat);
  const view = getSouthSkyMetrics();

  // 太陽高度に応じた昼・薄明・夜の明るさ・色調計算
  const dayFactor = smoothstep(-10, 6, sunAltDeg);
  const twilightFactor = (sunAltDeg > -14 && sunAltDeg < 8)
    ? Math.exp(-Math.pow((sunAltDeg + 3) / 5.2, 2))
    : 0;
  const starVisibility = smoothstep(2, -12, sunAltDeg);

  const skyTop = lerpRgb(
    lerpRgb([4, 6, 11], [27, 54, 92], dayFactor),
    [20, 28, 54],
    twilightFactor * 0.55
  );
  const skyMid = lerpRgb(
    lerpRgb([9, 14, 26], [46, 86, 133], dayFactor),
    [42, 44, 72],
    twilightFactor * 0.62
  );
  const skyHor = lerpRgb(
    lerpRgb([16, 24, 41], [97, 138, 181], dayFactor),
    [108, 76, 72],
    twilightFactor * 0.68
  );
  const groundCol = lerpRgb([4, 5, 9], [14, 20, 30], dayFactor);

  const bg = tCtx.createLinearGradient(0, 0, 0, view.horizonY);
  bg.addColorStop(0, rgbCss(skyTop));
  bg.addColorStop(0.55, rgbCss(skyMid));
  bg.addColorStop(1, rgbCss(skyHor));
  tCtx.fillStyle = bg;
  tCtx.fillRect(0, 0, tWidth, tHeight);

  // 地平線より上の空をクリッピングしてガイド・背景星・天の川・星座を描画
  tCtx.save();
  tCtx.beginPath();
  tCtx.rect(0, 0, tWidth, view.horizonY);
  tCtx.clip();

  // 天の川帯（夜の暗さに連動）
  if (starVisibility > 0.02) {
    for (const d of milkyWayDust) {
      const posAltAz = raDecToAltAz(d.raDeg, d.decDeg, curLstDeg);
      if (posAltAz.altDeg < -6) continue;
      const p = projectSouthSky(posAltAz.altDeg, posAltAz.azDeg, view);
      if (!p) continue;
      const r = view.projScale * d.sizeRatio * 1.4;
      const g = tCtx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, `rgba(140, 178, 238, ${d.alpha * starVisibility})`);
      g.addColorStop(1, 'rgba(140, 178, 238, 0)');
      tCtx.fillStyle = g;
      tCtx.beginPath();
      tCtx.arc(p.x, p.y, r, 0, Math.PI * 2);
      tCtx.fill();
    }
  }

  // 天球の高度 30° / 60° ガイド円弧（ステレオ投影と厳密一致）＆真南子午線
  const guideAlpha = 0.045 + 0.03 * dayFactor;
  tCtx.strokeStyle = `rgba(180, 200, 235, ${guideAlpha})`;
  tCtx.lineWidth = 0.85;
  for (const alt of [30, 60]) {
    tCtx.beginPath();
    let started = false;
    for (let az = 80; az <= 280; az += 5) {
      const p = projectSouthSky(alt, az, view);
      if (!p) continue;
      if (!started) {
        tCtx.moveTo(p.x, p.y);
        started = true;
      } else {
        tCtx.lineTo(p.x, p.y);
      }
    }
    tCtx.stroke();
  }

  tCtx.strokeStyle = `rgba(212, 180, 131, ${0.06 + 0.04 * dayFactor})`;
  tCtx.setLineDash([4, 6]);
  tCtx.beginPath();
  tCtx.moveTo(view.cx, view.zenithY);
  tCtx.lineTo(view.cx, view.horizonY);
  tCtx.stroke();
  tCtx.setLineDash([]);

  // 背景星（昼は空に溶け、夜に輝き出す）
  if (starVisibility > 0.02) {
    for (const s of bgSkyStars) {
      const posAltAz = raDecToAltAz(s.raDeg, s.decDeg, curLstDeg);
      if (posAltAz.altDeg <= 0) continue;
      const p = projectSouthSky(posAltAz.altDeg, posAltAz.azDeg, view);
      if (!p) continue;
      const altFade = posAltAz.altDeg < 8 ? posAltAz.altDeg / 8 : 1;
      const azFade = p.z3 < -0.15 ? clamp((p.z3 + 0.35) / 0.2, 0, 1) : 1;
      const twinkle = Math.sin(twinkleTime * s.twinkleSpeed + s.phase) * 0.14;
      tCtx.globalAlpha = Math.max(
        0.02,
        Math.min(0.84, (s.alpha + twinkle) * altFade * azFade * starVisibility)
      );
      tCtx.fillStyle = s.tint;
      tCtx.beginPath();
      tCtx.arc(p.x, p.y, s.r, 0, Math.PI * 2);
      tCtx.fill();
    }
    tCtx.globalAlpha = 1;
  }

  // 保存された各星座の天球描画（空のクリッピング内で星と線を描画）
  let visibleCount = 0;
  const nextHits = [];
  const labelCandidates = [];
  const starSizeMul = clamp(view.projScale / 260, 0.56, 1.0);

  for (const item of preparedConstellations) {
    const isHovered = item.id === hoveredConstellationId;
    const starPosMap = new Map();
    const starPoints = [];
    let anyAboveHorizon = false;
    let sumSx = 0;
    let sumSy = 0;
    let minStarY = Infinity;
    let maxStarY = -Infinity;

    for (const s of item.stars) {
      const posAltAz = raDecToAltAz(s.raDeg, s.decDeg, curLstDeg);
      const p = projectSouthSky(posAltAz.altDeg, posAltAz.azDeg, view);
      if (!p) continue;
      starPosMap.set(s.id, { ...p, altDeg: posAltAz.altDeg, star: s });
      if (posAltAz.altDeg >= -1.5 && p.x >= -60 && p.x <= tWidth + 60) {
        anyAboveHorizon = true;
      }
      starPoints.push(p);
      sumSx += p.x;
      sumSy += p.y;
      if (p.y < minStarY) minStarY = p.y;
      if (p.y > maxStarY) maxStarY = p.y;
    }

    if (!anyAboveHorizon || starPoints.length === 0) continue;

    visibleCount++;
    const avgX = sumSx / starPoints.length;
    const avgY = sumSy / starPoints.length;

    let maxHitR = 28;
    for (const pt of starPoints) {
      const d = Math.hypot(pt.x - avgX, pt.y - avgY);
      if (d > maxHitR) maxHitR = d;
    }

    nextHits.push({
      id: item.id,
      cx: avgX,
      cy: avgY,
      hitRadius: maxHitR + 18,
      starPoints
    });

    // 昼間は淡く透かし、夜はくっきり輝く（ホバー中はさらに強調）
    const baseVis = isHovered
      ? Math.max(0.86, 0.72 + 0.28 * starVisibility)
      : (0.34 + 0.66 * starVisibility);

    tCtx.save();
    tCtx.globalAlpha = baseVis;

    // 星座線（表示設定がオンのときのみ描画）
    if (showTheaterLines) {
      tCtx.lineWidth = isHovered ? 1.4 : 0.98;
      tCtx.strokeStyle = isHovered
        ? 'rgba(236, 224, 198, 0.88)'
        : 'rgba(220, 228, 242, 0.58)';
      if (item.lineStyle === 'dashed') {
        tCtx.setLineDash([3.5, 4]);
      } else {
        tCtx.setLineDash([]);
      }

      for (const l of item.lines) {
        const p1 = starPosMap.get(l.from);
        const p2 = starPosMap.get(l.to);
        if (!p1 || !p2) continue;

        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const dist = Math.hypot(dx, dy);
        const gap1 = p1.star.size * starSizeMul + 4;
        const gap2 = p2.star.size * starSizeMul + 4;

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
    }

    // 恒星
    for (const s of item.stars) {
      const p = starPosMap.get(s.id);
      if (!p || p.altDeg < -2) continue;

      const altFade = p.altDeg < 4 ? clamp((p.altDeg + 2) / 6, 0.1, 1) : 1;
      const r = s.size * starSizeMul * (isHovered ? 1.12 : 1);
      const haloR = r * 4.0;

      tCtx.save();
      tCtx.globalAlpha = baseVis * altFade;
      const halo = tCtx.createRadialGradient(p.x, p.y, 0, p.x, p.y, haloR);
      halo.addColorStop(0, hexToRgba(s.color, 1));
      halo.addColorStop(0.22, hexToRgba(s.color, isHovered ? 0.54 : 0.4));
      halo.addColorStop(0.55, hexToRgba(s.color, 0.08));
      halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      tCtx.fillStyle = halo;
      tCtx.beginPath();
      tCtx.arc(p.x, p.y, haloR, 0, Math.PI * 2);
      tCtx.fill();

      if (s.size >= 4.5) {
        const sp = r * 2.2;
        tCtx.strokeStyle = hexToRgba(s.color, isHovered ? 0.5 : 0.34);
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
      tCtx.restore();
    }

    tCtx.restore();

    if (isHovered) {
      labelCandidates.push({
        name: item.name,
        x: clamp(avgX, 60, tWidth - 60),
        minY: minStarY,
        maxY: maxStarY
      });
    }
  }

  tCtx.restore(); // 空クリッピング終了

  // 地平線の下の静謐なシルエット
  tCtx.fillStyle = rgbCss(groundCol);
  tCtx.fillRect(0, view.horizonY, tWidth, tHeight - view.horizonY);

  // 地平線ライン＆方位目盛 (E / SE / S / SW / W)
  tCtx.save();
  tCtx.strokeStyle = `rgba(212, 180, 131, ${0.32 + 0.14 * dayFactor})`;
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
    if (!p || p.x < 12 || p.x > tWidth - 12) continue;
    tCtx.strokeStyle = m.az === 180 ? 'rgba(212, 180, 131, 0.58)' : 'rgba(212, 180, 131, 0.28)';
    tCtx.beginPath();
    tCtx.moveTo(p.x, view.horizonY - 3);
    tCtx.lineTo(p.x, view.horizonY + 3);
    tCtx.stroke();

    tCtx.fillStyle = m.az === 180
      ? 'rgba(212, 180, 131, 0.90)'
      : `rgba(168, 178, 198, ${0.65 + 0.2 * dayFactor})`;
    tCtx.fillText(m.label, p.x, view.horizonY + 6);
  }
  tCtx.restore();

  // ホバーされている星座のみ名前を描画
  if (labelCandidates.length > 0) {
    tCtx.save();
    tCtx.font = '400 13px "Shippori Mincho", serif';
    tCtx.fillStyle = dayFactor > 0.5 ? 'rgba(236, 224, 198, 0.96)' : 'rgba(212, 180, 131, 0.94)';
    tCtx.textAlign = 'center';
    for (const lbl of labelCandidates) {
      const belowY = lbl.maxY + 12;
      if (belowY <= view.horizonY - 20) {
        tCtx.textBaseline = 'top';
        tCtx.fillText(lbl.name.split('').join(' '), lbl.x, belowY);
      } else {
        tCtx.textBaseline = 'bottom';
        tCtx.fillText(lbl.name.split('').join(' '), lbl.x, Math.max(view.zenithY + 20, lbl.minY - 10));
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
      setToCurrentTime();
      syncHudInputs(true);
    });
  }

  const speedButtons = document.querySelectorAll('#theaterSpeedToggle .seg-btn');
  speedButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const spd = Number(btn.dataset.speed);
      if (Number.isFinite(spd) && spd > 0) {
        hoursPerSec = spd;
        speedButtons.forEach(b => b.classList.toggle('active', b === btn));
      }
    });
  });

  const lineButtons = document.querySelectorAll('#theaterLinesToggle .seg-btn');
  lineButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      showTheaterLines = btn.dataset.lines === 'on';
      lineButtons.forEach(b => b.classList.toggle('active', b === btn));
    });
  });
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
  setToCurrentTime();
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
