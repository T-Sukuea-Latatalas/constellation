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

let pivotX = window.innerWidth / 2;
let pivotY = window.innerHeight / 2;
let preparedConstellations = [];
let theaterItems = [];
let bgStars = [];
let shootingStars = [];

// 天球の回転角速度（rad/sec）
const ANGULAR_SPEED = -0.042;

function initTheaterBackdropStars() {
  bgStars = [];
  const tints = ['#ffffff', '#dce8ff', '#fff0db', '#cfd9eb'];
  const specs = [
    { count: 190, speedMul: 0.55, minR: 0.25, maxR: 0.85, maxAlpha: 0.36 },
    { count: 100, speedMul: 0.82, minR: 0.60, maxR: 1.35, maxAlpha: 0.64 }
  ];

  for (const spec of specs) {
    for (let i = 0; i < spec.count; i++) {
      bgStars.push({
        distRatio: Math.sqrt(Math.random()),
        baseAngle: Math.random() * Math.PI * 2,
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

function getSafeMetrics() {
  const isMobile = tWidth <= 640;
  const safeTop = isMobile ? 64 : 74;
  const safeBottom = isMobile ? 28 : 34;
  const safeX = isMobile ? 16 : 28;
  const availH = Math.max(180, tHeight - safeTop - safeBottom);
  const availW = Math.max(180, tWidth - safeX * 2);

  const cx = tWidth / 2;
  const cy = safeTop + availH / 2;
  const availR = Math.max(70, Math.min(availW / 2, availH / 2));

  return { cx, cy, availR };
}

function computeTargetItemRadius(count, availR) {
  const packingFactor = count === 1 ? 0.30 : (count <= 3 ? 0.42 : 0.48);
  const areaPerItem = (Math.PI * availR * availR * packingFactor) / count;
  const idealRadius = Math.sqrt(areaPerItem / Math.PI);
  const maxItemRadius = availR * (count === 1 ? 0.48 : (count <= 3 ? 0.36 : 0.28));
  return Math.max(28, Math.min(maxItemRadius, idealRadius));
}

function computeBaseScale(src, availR, targetItemRadius) {
  return Math.min(availR * 0.95, (targetItemRadius * 0.72) / src.normRadius);
}

// 初回オープン時のみ重ならない基準比率位置(unitX, unitY)を決定する
function assignInitialUnitPositions(cx, cy, availR) {
  const count = preparedConstellations.length;
  if (count === 0) return;

  const targetItemRadius = computeTargetItemRadius(count, availR);
  const shrinkSteps = [1.0, 0.88, 0.76, 0.65, 0.54, 0.44];

  for (const shrink of shrinkSteps) {
    const gap = Math.max(10, availR * 0.045 * shrink);
    const placed = [];
    let failed = false;

    for (let i = 0; i < count; i++) {
      const src = preparedConstellations[i];
      const baseScale = computeBaseScale(src, availR, targetItemRadius);
      const scale = baseScale * shrink;
      const boundR = Math.max(24, src.normRadius * scale + 24 * shrink);
      const maxOrbitR = Math.max(0, availR - boundR);
      const minOrbitR = count === 1
        ? Math.min(maxOrbitR, availR * 0.32)
        : (count <= 3 ? Math.min(maxOrbitR, availR * 0.14) : 0);

      let found = false;
      let chosenX = cx;
      let chosenY = cy;

      for (let attempt = 0; attempt < 140; attempt++) {
        const r = minOrbitR + Math.sqrt(Math.random()) * Math.max(0, maxOrbitR - minOrbitR);
        const ang = Math.random() * Math.PI * 2;
        const px = cx + Math.cos(ang) * r;
        const py = cy + Math.sin(ang) * r;

        let overlaps = false;
        for (const other of placed) {
          if (Math.hypot(px - other.x, py - other.y) < boundR + other.boundR + gap) {
            overlaps = true;
            break;
          }
        }

        if (!overlaps) {
          chosenX = px;
          chosenY = py;
          found = true;
          break;
        }
      }

      if (!found) {
        failed = true;
        break;
      }

      placed.push({ x: chosenX, y: chosenY, boundR });
    }

    if (!failed) {
      for (let i = 0; i < count; i++) {
        preparedConstellations[i].unitX = (placed[i].x - cx) / availR;
        preparedConstellations[i].unitY = (placed[i].y - cy) / availR;
      }
      return;
    }
  }

  // 星座数が非常に多い場合のフォールバック（フィボナッチ螺旋＋緩和）
  const fallbackShrink = Math.max(0.32, Math.min(0.6, 2.2 / Math.sqrt(count)));
  const gap = Math.max(6, availR * 0.025 * fallbackShrink);
  const nodes = preparedConstellations.map((src, idx) => {
    const baseScale = computeBaseScale(src, availR, targetItemRadius);
    const scale = baseScale * fallbackShrink;
    const boundR = Math.max(22, src.normRadius * scale + 20 * fallbackShrink);
    const maxOrbitR = Math.max(0, availR - boundR);
    const r = Math.sqrt((idx + 0.5) / count) * maxOrbitR;
    const ang = idx * 2.3999632;
    return {
      boundR,
      maxOrbitR,
      x: cx + Math.cos(ang) * r,
      y: cy + Math.sin(ang) * r
    };
  });

  relaxNodes(nodes, cx, cy, gap);

  for (let i = 0; i < count; i++) {
    preparedConstellations[i].unitX = (nodes[i].x - cx) / availR;
    preparedConstellations[i].unitY = (nodes[i].y - cy) / availR;
  }
}

function relaxNodes(nodes, cx, cy, gap) {
  for (let iter = 0; iter < 48; iter++) {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        const minDist = a.boundR + b.boundR + gap;
        if (dist < minDist) {
          if (dist < 0.001) {
            dx = 1;
            dy = 0;
            dist = 1;
          }
          const push = (minDist - dist) * 0.52;
          const ux = dx / dist;
          const uy = dy / dist;
          a.x -= ux * push;
          a.y -= uy * push;
          b.x += ux * push;
          b.y += uy * push;
        }
      }
    }

    for (const node of nodes) {
      const dx = node.x - cx;
      const dy = node.y - cy;
      const d = Math.hypot(dx, dy);
      if (d > node.maxOrbitR && d > 0.001) {
        const s = node.maxOrbitR / d;
        node.x = cx + dx * s;
        node.y = cy + dy * s;
      }
    }
  }
}

function hasOverlap(nodes, gap) {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      if (Math.hypot(a.x - b.x, a.y - b.y) < a.boundR + b.boundR + gap) {
        return true;
      }
    }
  }
  return false;
}

// 既存の基準比率(unitX, unitY)を保ったまま現在の画面サイズに再レイアウト（荒ぶらない）
function layoutTheaterItems() {
  if (preparedConstellations.length === 0) {
    theaterItems = [];
    if (emptyEl) emptyEl.style.display = 'flex';
    return;
  }

  if (emptyEl) emptyEl.style.display = 'none';

  const { cx, cy, availR } = getSafeMetrics();
  pivotX = cx;
  pivotY = cy;

  if (preparedConstellations[0].unitX === undefined) {
    assignInitialUnitPositions(cx, cy, availR);
  }

  const count = preparedConstellations.length;
  const targetItemRadius = computeTargetItemRadius(count, availR);
  const shrinkSteps = [1.0, 0.88, 0.76, 0.65, 0.54, 0.44, 0.35];

  let chosenNodes = null;
  for (const shrink of shrinkSteps) {
    const gap = Math.max(8, availR * 0.04 * shrink);
    const candidates = preparedConstellations.map(src => {
      const baseScale = computeBaseScale(src, availR, targetItemRadius);
      const scale = baseScale * shrink;
      const boundR = Math.max(22, src.normRadius * scale + 22 * shrink);
      const maxOrbitR = Math.max(0, availR - boundR);

      let px = cx + src.unitX * availR;
      let py = cy + src.unitY * availR;
      const d = Math.hypot(px - cx, py - cy);
      if (d > maxOrbitR && d > 0.001) {
        const s = maxOrbitR / d;
        px = cx + (px - cx) * s;
        py = cy + (py - cy) * s;
      }

      return { src, scale, boundR, maxOrbitR, x: px, y: py };
    });

    if (!hasOverlap(candidates, gap)) {
      chosenNodes = candidates;
      break;
    }
  }

  // 最小サイズでも重なる極狭画面では、現在の基準位置から最小限だけ押し出し緩和
  if (!chosenNodes) {
    const shrink = 0.35;
    const gap = Math.max(4, availR * 0.02);
    chosenNodes = preparedConstellations.map(src => {
      const baseScale = computeBaseScale(src, availR, targetItemRadius);
      const scale = baseScale * shrink;
      const boundR = Math.max(18, src.normRadius * scale + 16 * shrink);
      const maxOrbitR = Math.max(0, availR - boundR);
      return {
        src,
        scale,
        boundR,
        maxOrbitR,
        x: cx + src.unitX * availR,
        y: cy + src.unitY * availR
      };
    });
    relaxNodes(chosenNodes, cx, cy, gap);
  }

  theaterItems = chosenNodes.map(n => ({
    ...n.src,
    scale: n.scale,
    boundR: n.boundR,
    orbitR: Math.hypot(n.x - cx, n.y - cy),
    baseAngle: Math.atan2(n.y - cy, n.x - cx)
  }));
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
      unitX: undefined,
      unitY: undefined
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
  if (!tCtx) return;

  elapsedTime += dt;

  // 背景夜空グラデーション
  const bg = tCtx.createRadialGradient(
    pivotX, pivotY, 0,
    pivotX, pivotY, Math.max(tWidth, tHeight) * 0.85
  );
  bg.addColorStop(0, '#0d1424');
  bg.addColorStop(0.58, '#070a12');
  bg.addColorStop(1, '#040508');
  tCtx.fillStyle = bg;
  tCtx.fillRect(0, 0, tWidth, tHeight);

  // 淡い天の川帯
  tCtx.save();
  tCtx.translate(pivotX, pivotY);
  tCtx.rotate(-0.32 + elapsedTime * ANGULAR_SPEED * 0.25);
  const milky = tCtx.createLinearGradient(0, -tHeight * 0.26, 0, tHeight * 0.26);
  milky.addColorStop(0, 'rgba(130, 170, 230, 0)');
  milky.addColorStop(0.5, 'rgba(130, 170, 230, 0.032)');
  milky.addColorStop(1, 'rgba(130, 170, 230, 0)');
  tCtx.fillStyle = milky;
  const diag = Math.hypot(tWidth, tHeight);
  tCtx.fillRect(-diag, -tHeight * 0.26, diag * 2, tHeight * 0.52);
  tCtx.restore();

  // 背景星も極を中心にゆっくり円状回転＆瞬き
  const maxDiagR = Math.hypot(tWidth, tHeight) * 0.62;
  for (const s of bgStars) {
    const r = s.distRatio * maxDiagR;
    const ang = s.baseAngle + elapsedTime * ANGULAR_SPEED * s.speedMul;
    const sx = pivotX + Math.cos(ang) * r;
    const sy = pivotY + Math.sin(ang) * r;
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

  // 全星座が天の極を中心に同じ角速度で回転（位置だけでなく星座の角度・向きも天球と共に回転）
  const angleDelta = elapsedTime * ANGULAR_SPEED;
  const cosA = Math.cos(angleDelta);
  const sinA = Math.sin(angleDelta);

  for (const item of theaterItems) {
    const curAng = item.baseAngle + angleDelta;
    const curX = pivotX + Math.cos(curAng) * item.orbitR;
    const curY = pivotY + Math.sin(curAng) * item.orbitR;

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

    // 星の描画（回転後の座標で描画）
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
  const nextW = Math.round(rect.width || window.innerWidth);
  const nextH = Math.round(rect.height || window.innerHeight);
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
  tWidth = Math.round(rect.width || window.innerWidth);
  tHeight = Math.round(rect.height || window.innerHeight);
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
