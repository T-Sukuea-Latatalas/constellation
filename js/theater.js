import { state, hexToRgba } from './state.js';
import { decodeRecordStarsAndLines } from './cipher.js';
import { readArchiveList } from './archive.js';

let overlayEl = null;
let canvasEl = null;
let emptyEl = null;
let tCtx = null;

let tWidth = 0;
let tHeight = 0;
let tDpr = 1;

let rafId = null;
let lastTimeMs = 0;
let elapsedTime = 0;

// 画面外の下方に置く大きな円の中心と軌道範囲
let pivotX = 0;
let pivotY = 0;
let rInner = 800;
let rOuter = 1200;
let loopAngleSpan = Math.PI * 0.6;
let angularSpeed = -0.02;

let preparedConstellations = [];
let theaterItems = [];
let bgStars = [];
let shootingStars = [];

const TARGET_ARC_SPEED_PX = 26; // 画面上での見かけの弧速度 (px/sec)

function initTheaterBackdropStars() {
  bgStars = [];
  const tints = ['#ffffff', '#dce8ff', '#fff0db', '#cfd9eb'];
  const specs = [
    { count: 210, speedMul: 0.45, minR: 0.25, maxR: 0.85, maxAlpha: 0.36 },
    { count: 110, speedMul: 0.72, minR: 0.60, maxR: 1.35, maxAlpha: 0.64 }
  ];

  for (const spec of specs) {
    for (let i = 0; i < spec.count; i++) {
      bgStars.push({
        radialRatio: Math.random(),
        phaseRatio: Math.random() - 0.5, // [-0.5, 0.5]
        r: spec.minR + Math.random() * (spec.maxR - spec.minR),
        alpha: 0.08 + Math.random() * (spec.maxAlpha - 0.08),
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.7 + Math.random() * 1.4,
        speedMul: spec.speedMul,
        tint: tints[Math.floor(Math.random() * tints.length)]
      });
    }
  }
}

// 画面外の回転中心と大円弧の幾何パラメータを計算
function getArcMetrics() {
  const isMobile = tWidth <= 640;
  const safeTop = isMobile ? 64 : 74;
  const safeBottom = isMobile ? 28 : 34;
  const availH = Math.max(180, tHeight - safeTop - safeBottom);

  // 回転中心は画面下端よりさらに大きく下の画面外
  const arcOffset = Math.max(tWidth, tHeight) * 0.95 + 160;
  const cx = tWidth * 0.5;
  const cy = tHeight + arcOffset;

  const inner = cy - (tHeight - safeBottom - 20);
  const outer = cy - (safeTop + 18);
  const mid = (inner + outer) * 0.5;
  const band = Math.max(80, outer - inner);

  return { cx, cy, inner, outer, mid, band, availH };
}

function calcVisibleHalfAngle(radius, boundR) {
  const halfSpanX = tWidth * 0.5 + boundR + 48;
  const sinVal = Math.min(0.94, halfSpanX / Math.max(radius, 1));
  return Math.asin(sinVal);
}

// 周期 angleSpan 上の2つの極座標点のユークリッド距離（折り返し境界を含めて最小距離を計算）
function wrappedArcDistance(rA, phiA, rB, phiB, span) {
  const rawD = Math.abs(phiA - phiB);
  const wrapD = Math.min(rawD, Math.max(0, span - rawD));
  const sinD = Math.sin(wrapD);
  const cosD = Math.cos(wrapD);
  return Math.hypot(rA * sinD, rA * cosD - rB);
}

function computeTargetItemRadius(count, availH) {
  const areaPerItem = (tWidth * availH * 0.34) / Math.max(count, 1);
  const idealR = Math.sqrt(areaPerItem / Math.PI);
  const maxR = Math.min(tWidth, availH) * (count === 1 ? 0.33 : (count <= 3 ? 0.26 : 0.21));
  return Math.max(24, Math.min(maxR, idealR));
}

function computeBaseScale(src, availH, targetItemRadius) {
  return Math.min(availH * 0.65, (targetItemRadius * 0.72) / src.normRadius);
}

// 初回オープン時のみ重ならない大円弧上の基準比率(radialRatio, phaseRatio)を決定
function assignInitialArcPositions(metrics) {
  const count = preparedConstellations.length;
  if (count === 0) return;

  const { inner, outer, mid, availH } = metrics;
  const targetItemRadius = computeTargetItemRadius(count, availH);
  const shrinkSteps = [1.0, 0.88, 0.76, 0.64, 0.52, 0.42];

  // 星座数が多い場合は全星座が重ならず並べるようループ角幅にゆとりを持たせる
  const spanMultipliers = count <= 4 ? [1.0, 1.35] : [1.0, 1.45, 2.0, 2.6];

  for (const spanMul of spanMultipliers) {
    for (const shrink of shrinkSteps) {
      const gap = Math.max(12, Math.min(tWidth, availH) * 0.04 * shrink);

      // 最大サイズから最小可視角幅を算出
      let maxVisHalf = 0.25;
      const tempDims = preparedConstellations.map(src => {
        const scale = computeBaseScale(src, availH, targetItemRadius) * shrink;
        const boundR = Math.max(24, src.normRadius * scale + 24 * shrink);
        const minR = inner + boundR;
        const maxR = outer - boundR;
        const safeMinR = minR <= maxR ? minR : mid;
        const safeMaxR = minR <= maxR ? maxR : mid;
        const vis = calcVisibleHalfAngle(safeMinR, boundR);
        if (vis > maxVisHalf) maxVisHalf = vis;
        return { scale, boundR, minR: safeMinR, maxR: safeMaxR };
      });

      const span = Math.min(Math.PI * 1.75, (maxVisHalf * 2 + 0.08) * spanMul);
      const placed = [];
      let failed = false;

      for (let i = 0; i < count; i++) {
        const d = tempDims[i];
        let found = false;
        let chosenR = mid;
        let chosenPhi = 0;

        for (let attempt = 0; attempt < 150; attempt++) {
          const radialRatio = d.maxR > d.minR ? Math.random() : 0.5;
          const r = d.minR + radialRatio * (d.maxR - d.minR);
          // 初回からいくつか画面内にも見えるよう全span上にランダム散布
          const phaseRatio = Math.random() - 0.5;
          const phi = phaseRatio * span;

          let overlaps = false;
          for (const other of placed) {
            if (wrappedArcDistance(r, phi, other.r, other.phi, span) < d.boundR + other.boundR + gap) {
              overlaps = true;
              break;
            }
          }

          if (!overlaps) {
            chosenR = r;
            chosenPhi = phi;
            found = true;
            break;
          }
        }

        if (!found) {
          failed = true;
          break;
        }

        placed.push({
          r: chosenR,
          phi: chosenPhi,
          boundR: d.boundR,
          radialRatio: d.maxR > d.minR ? (chosenR - d.minR) / (d.maxR - d.minR) : 0.5,
          phaseRatio: chosenPhi / span
        });
      }

      if (!failed) {
        for (let i = 0; i < count; i++) {
          preparedConstellations[i].radialRatio = placed[i].radialRatio;
          preparedConstellations[i].phaseRatio = placed[i].phaseRatio;
          preparedConstellations[i].preferredSpanMul = spanMul;
        }
        return;
      }
    }
  }

  // 極端に多数の場合のフォールバック：等間隔分散
  const fallbackSpan = Math.PI * 1.65;
  for (let i = 0; i < count; i++) {
    preparedConstellations[i].radialRatio = ((i * 0.6180339887) % 1);
    preparedConstellations[i].phaseRatio = (i / count) - 0.5;
    preparedConstellations[i].preferredSpanMul = fallbackSpan / Math.max(0.4, calcVisibleHalfAngle(mid, 40) * 2);
  }
}

function hasWrappedOverlap(nodes, span, gap) {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      if (wrappedArcDistance(a.r, a.phi, b.r, b.phi, span) < a.boundR + b.boundR + gap) {
        return true;
      }
    }
  }
  return false;
}

// 保持している(radialRatio, phaseRatio)を使って現在サイズへ安全に再配置（荒ぶらない）
function layoutTheaterItems() {
  if (preparedConstellations.length === 0) {
    theaterItems = [];
    if (emptyEl) emptyEl.style.display = 'flex';
    return;
  }

  if (emptyEl) emptyEl.style.display = 'none';

  const metrics = getArcMetrics();
  pivotX = metrics.cx;
  pivotY = metrics.cy;
  rInner = metrics.inner;
  rOuter = metrics.outer;
  angularSpeed = -TARGET_ARC_SPEED_PX / Math.max(metrics.mid, 1);

  if (preparedConstellations[0].radialRatio === undefined) {
    assignInitialArcPositions(metrics);
  }

  const count = preparedConstellations.length;
  const targetItemRadius = computeTargetItemRadius(count, metrics.availH);
  const spanMul = Math.max(1.0, preparedConstellations[0].preferredSpanMul || 1.0);
  const shrinkSteps = [1.0, 0.88, 0.76, 0.64, 0.52, 0.42, 0.34];

  let chosenNodes = null;
  let chosenSpan = Math.PI * 0.7;

  for (const shrink of shrinkSteps) {
    const gap = Math.max(8, Math.min(tWidth, metrics.availH) * 0.03 * shrink);
    let maxVisHalf = 0.25;

    const candidates = preparedConstellations.map(src => {
      const scale = computeBaseScale(src, metrics.availH, targetItemRadius) * shrink;
      const boundR = Math.max(20, src.normRadius * scale + 20 * shrink);
      const minR = rInner + boundR;
      const maxR = rOuter - boundR;
      const safeMinR = minR <= maxR ? minR : metrics.mid;
      const safeMaxR = minR <= maxR ? maxR : metrics.mid;
      const r = safeMinR + src.radialRatio * (safeMaxR - safeMinR);

      const vis = calcVisibleHalfAngle(r, boundR);
      if (vis > maxVisHalf) maxVisHalf = vis;
      return { src, scale, boundR, r };
    });

    const span = Math.min(Math.PI * 1.8, (maxVisHalf * 2 + 0.08) * spanMul);
    for (const c of candidates) {
      c.phi = c.src.phaseRatio * span;
    }

    if (!hasWrappedOverlap(candidates, span, gap)) {
      chosenNodes = candidates;
      chosenSpan = span;
      break;
    }
  }

  if (!chosenNodes) {
    const shrink = 0.34;
    let maxVisHalf = 0.25;
    chosenNodes = preparedConstellations.map(src => {
      const scale = computeBaseScale(src, metrics.availH, targetItemRadius) * shrink;
      const boundR = Math.max(18, src.normRadius * scale + 16 * shrink);
      const minR = rInner + boundR;
      const maxR = rOuter - boundR;
      const safeMinR = minR <= maxR ? minR : metrics.mid;
      const safeMaxR = minR <= maxR ? maxR : metrics.mid;
      const r = safeMinR + src.radialRatio * (safeMaxR - safeMinR);
      const vis = calcVisibleHalfAngle(r, boundR);
      if (vis > maxVisHalf) maxVisHalf = vis;
      return { src, scale, boundR, r };
    });
    chosenSpan = Math.min(Math.PI * 1.85, (maxVisHalf * 2 + 0.1) * Math.max(spanMul, 1.8));
    for (const c of chosenNodes) {
      c.phi = c.src.phaseRatio * chosenSpan;
    }
  }

  loopAngleSpan = chosenSpan;
  const halfSpan = loopAngleSpan * 0.5;
  const elapsedAngle = elapsedTime * angularSpeed;

  theaterItems = chosenNodes.map(n => {
    // リサイズ時も現在のアニメーション進行角度を連続的に引き継ぐ
    let curRel = n.phi + elapsedAngle;
    curRel = ((((curRel + halfSpan) % loopAngleSpan) + loopAngleSpan) % loopAngleSpan) - halfSpan;
    return {
      ...n.src,
      scale: n.scale,
      boundR: n.boundR,
      orbitR: n.r,
      relAngle: curRel
    };
  });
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

    prepared.push({
      id: rec.id,
      name: (rec.name || '').trim() || '無名の星図',
      lineStyle: rec.lineStyle === 'dashed' ? 'dashed' : 'solid',
      stars: parsedStars,
      lines: parsedLines,
      centerNx,
      centerNy,
      normRadius,
      radialRatio: undefined,
      phaseRatio: undefined,
      preferredSpanMul: 1.0
    });
  }

  preparedConstellations = prepared;
}

function maybeSpawnShootingStar() {
  if (Math.random() < 0.004 && shootingStars.length < 1) {
    const startX = tWidth * (0.20 + Math.random() * 0.68);
    const startY = tHeight * (0.08 + Math.random() * 0.30);
    const angle = Math.PI * 0.76 + (Math.random() - 0.5) * 0.22;
    const speed = 420 + Math.random() * 240;
    shootingStars.push({
      x: startX,
      y: startY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      len: 75 + Math.random() * 55,
      life: 1.0
    });
  }
}

function getRotatedStarPos(s, item, curX, curY, cosA, sinA) {
  const dx = (s.nx - item.centerNx) * item.scale;
  const dy = (s.ny - item.centerNy) * item.scale;
  return {
    x: curX + dx * cosA - dy * sinA,
    y: curY + dx * sinA + dy * cosA
  };
}

function drawTheaterFrame(dt) {
  if (!tCtx || tWidth <= 0 || tHeight <= 0) return;

  elapsedTime += dt;

  // 背景夜空グラデーション
  const bg = tCtx.createRadialGradient(
    tWidth * 0.5, tHeight * 0.45, 0,
    tWidth * 0.5, tHeight * 0.5, Math.max(tWidth, tHeight) * 0.85
  );
  bg.addColorStop(0, '#0d1424');
  bg.addColorStop(0.58, '#070a12');
  bg.addColorStop(1, '#040508');
  tCtx.fillStyle = bg;
  tCtx.fillRect(0, 0, tWidth, tHeight);

  // 淡い天の川帯（画面外中心の弧に沿ってゆっくり揺らぐ）
  tCtx.save();
  tCtx.translate(tWidth * 0.5, tHeight * 0.5);
  tCtx.rotate(-0.32 + Math.sin(elapsedTime * 0.03) * 0.04);
  const milky = tCtx.createLinearGradient(0, -tHeight * 0.26, 0, tHeight * 0.26);
  milky.addColorStop(0, 'rgba(130, 170, 230, 0)');
  milky.addColorStop(0.5, 'rgba(130, 170, 230, 0.032)');
  milky.addColorStop(1, 'rgba(130, 170, 230, 0)');
  tCtx.fillStyle = milky;
  const diag = Math.hypot(tWidth, tHeight);
  tCtx.fillRect(-diag, -tHeight * 0.26, diag * 2, tHeight * 0.52);
  tCtx.restore();

  // 背景星も画面外の同じ極を中心に大円弧を描いて流れ＆瞬く
  const bgRMin = Math.max(80, pivotY - tHeight - 80);
  const bgRMax = pivotY + 80;
  const bgHalfSector = Math.min(Math.PI * 0.48, Math.atan2(tWidth * 0.5 + 80, Math.max(120, pivotY - tHeight)) + 0.14);
  const bgSectorSpan = bgHalfSector * 2;

  for (const s of bgStars) {
    const r = Math.sqrt(bgRMin * bgRMin + s.radialRatio * (bgRMax * bgRMax - bgRMin * bgRMin));
    const phiOffset = (elapsedTime * angularSpeed * s.speedMul);
    const phi = ((((s.phaseRatio * bgSectorSpan + phiOffset + bgHalfSector) % bgSectorSpan) + bgSectorSpan) % bgSectorSpan) - bgHalfSector;
    const absAng = -Math.PI / 2 + phi;

    const sx = pivotX + Math.cos(absAng) * r;
    const sy = pivotY + Math.sin(absAng) * r;
    if (sx < -4 || sx > tWidth + 4 || sy < -4 || sy > tHeight + 4) continue;

    const twinkle = Math.sin(elapsedTime * s.twinkleSpeed + s.phase) * 0.14;
    tCtx.globalAlpha = Math.max(0.04, Math.min(0.82, s.alpha + twinkle));
    tCtx.fillStyle = s.tint;
    tCtx.beginPath();
    tCtx.arc(sx, sy, s.r, 0, Math.PI * 2);
    tCtx.fill();
  }
  tCtx.globalAlpha = 1;

  // 控えめな流れ星
  maybeSpawnShootingStar();
  for (let i = shootingStars.length - 1; i >= 0; i--) {
    const st = shootingStars[i];
    const normSpd = Math.hypot(st.vx, st.vy) || 1;
    const tailX = st.x - (st.vx / normSpd) * st.len;
    const tailY = st.y - (st.vy / normSpd) * st.len;
    const grad = tCtx.createLinearGradient(st.x, st.y, tailX, tailY);
    grad.addColorStop(0, `rgba(236, 244, 255, ${st.life * 0.7})`);
    grad.addColorStop(1, 'rgba(160, 200, 255, 0)');
    tCtx.save();
    tCtx.strokeStyle = grad;
    tCtx.lineWidth = 1.4;
    tCtx.beginPath();
    tCtx.moveTo(st.x, st.y);
    tCtx.lineTo(tailX, tailY);
    tCtx.stroke();
    tCtx.restore();

    st.x += st.vx * dt;
    st.y += st.vy * dt;
    st.life -= dt * 1.45;
    if (st.life <= 0) shootingStars.splice(i, 1);
  }

  // 星座の移動と角度回転（画面外の極を中心に大きな円の弧を描き、画面外から入り画面外へ抜けてループ）
  const halfSpan = loopAngleSpan * 0.5;
  const stepAngle = angularSpeed * dt;

  for (const item of theaterItems) {
    item.relAngle += stepAngle;
    if (item.relAngle < -halfSpan) {
      item.relAngle += loopAngleSpan;
    } else if (item.relAngle > halfSpan) {
      item.relAngle -= loopAngleSpan;
    }

    const absAng = -Math.PI / 2 + item.relAngle;
    const curX = pivotX + Math.cos(absAng) * item.orbitR;
    const curY = pivotY + Math.sin(absAng) * item.orbitR;

    // 完全に画面外にある間は描画スキップ
    if (
      curX + item.boundR + 30 < 0 ||
      curX - item.boundR - 30 > tWidth ||
      curY + item.boundR + 30 < 0 ||
      curY - item.boundR - 30 > tHeight
    ) {
      continue;
    }

    // 星座の向きも天球の大円弧に沿って回転（真上=0°、右=右傾き、左=左傾き）
    const cosA = Math.cos(item.relAngle);
    const sinA = Math.sin(item.relAngle);

    const starPosMap = new Map();
    let maxStarScreenY = curY;
    for (const s of item.stars) {
      const p = getRotatedStarPos(s, item, curX, curY, cosA, sinA);
      starPosMap.set(s.id, p);
      if (p.y > maxStarScreenY) maxStarScreenY = p.y;
    }

    const starSizeMul = Math.max(0.55, Math.min(1.0, item.scale / 460));

    tCtx.save();

    // 星座線
    tCtx.lineWidth = 1.0;
    tCtx.strokeStyle = 'rgba(220, 228, 242, 0.52)';
    if (item.lineStyle === 'dashed') {
      tCtx.setLineDash([3.5, 4.5]);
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
      const gap1 = s1.size * starSizeMul + 5;
      const gap2 = s2.size * starSizeMul + 5;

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
      const haloR = r * 4.0;
      const halo = tCtx.createRadialGradient(p.x, p.y, 0, p.x, p.y, haloR);
      halo.addColorStop(0, hexToRgba(s.color, 1));
      halo.addColorStop(0.2, hexToRgba(s.color, 0.4));
      halo.addColorStop(0.55, hexToRgba(s.color, 0.08));
      halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      tCtx.fillStyle = halo;
      tCtx.beginPath();
      tCtx.arc(p.x, p.y, haloR, 0, Math.PI * 2);
      tCtx.fill();

      if (s.size >= 4.5) {
        const sp = r * 2.2;
        tCtx.strokeStyle = hexToRgba(s.color, 0.32);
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

    // 星座名（読みやすさのため水平保持し、回転後の星の下端に追従）
    const fontSize = Math.max(10.5, Math.min(13, item.boundR * 0.19));
    tCtx.font = `400 ${fontSize}px "Shippori Mincho", serif`;
    tCtx.fillStyle = 'rgba(212, 180, 131, 0.80)';
    tCtx.textAlign = 'center';
    tCtx.textBaseline = 'top';
    tCtx.fillText(item.name.split('').join(' '), curX, maxStarScreenY + 12);

    tCtx.restore();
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
  initTheaterBackdropStars();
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

  const sizeChanged = nextW !== tWidth || nextH !== tHeight;
  tWidth = nextW;
  tHeight = nextH;
  tDpr = nextDpr;

  canvasEl.width = Math.round(tWidth * tDpr);
  canvasEl.height = Math.round(tHeight * tDpr);
  tCtx.setTransform(tDpr, 0, 0, tDpr, 0, 0);

  if (sizeChanged) {
    layoutTheaterItems();
  }
}

export function openTheater() {
  if (!overlayEl) return;
  state.isTheaterOpen = true;
  overlayEl.classList.add('open');
  shootingStars = [];
  elapsedTime = 0;

  buildPreparedConstellations(readArchiveList());

  const rect = overlayEl.getBoundingClientRect();
  tWidth = Math.max(1, Math.round(rect.width || window.innerWidth));
  tHeight = Math.max(1, Math.round(rect.height || window.innerHeight));
  tDpr = Math.min(window.devicePixelRatio || 1, 2);
  canvasEl.width = Math.round(tWidth * tDpr);
  canvasEl.height = Math.round(tHeight * tDpr);
  tCtx.setTransform(tDpr, 0, 0, tDpr, 0, 0);

  layoutTheaterItems();

  lastTimeMs = performance.now();
  if (rafId) cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(theaterLoop);
}

export function closeTheater() {
  if (!overlayEl) return;
  state.isTheaterOpen = false;
  overlayEl.classList.remove('open');
  preparedConstellations = [];
  theaterItems = [];
  tWidth = 0;
  tHeight = 0;
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}
