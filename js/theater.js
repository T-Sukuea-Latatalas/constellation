import { state, hexToRgba } from './state.js';
import { decodeRecordStarsAndLines } from './cipher.js';
import { readArchiveList } from './archive.js';

let overlayEl = null;
let canvasEl = null;
let emptyEl = null;
let tCtx = null;

let tWidth = window.innerWidth;
let tHeight = window.innerHeight;
let tDpr = 1;

let rafId = null;
let lastTimeMs = 0;
let elapsedTime = 0;
let totalLoopWidth = 0;
let theaterItems = [];
let bgLayers = [];
let shootingStars = [];

const FLOW_SPEED_PX = 24; // 1秒あたりの横移動速度(px)

function initTheaterBackdropStars() {
  bgLayers = [];
  const tints = ['#ffffff', '#dce8ff', '#fff0db', '#cfd9eb'];
  // 遠景と中景の2層パララックス
  const specs = [
    { count: 180, speedRatio: 0.14, minR: 0.25, maxR: 0.85, maxAlpha: 0.36 },
    { count: 90,  speedRatio: 0.30, minR: 0.60, maxR: 1.35, maxAlpha: 0.62 }
  ];

  for (const spec of specs) {
    for (let i = 0; i < spec.count; i++) {
      bgLayers.push({
        xRatio: Math.random(),
        yRatio: Math.random(),
        r: spec.minR + Math.random() * (spec.maxR - spec.minR),
        alpha: 0.08 + Math.random() * (spec.maxAlpha - 0.08),
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.7 + Math.random() * 1.4,
        speedRatio: spec.speedRatio,
        tint: tints[Math.floor(Math.random() * tints.length)]
      });
    }
  }
}

function buildTheaterItems(records) {
  const validRecords = records
    .filter(rec => rec && Array.isArray(rec.stars) && rec.stars.length > 0)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  if (validRecords.length === 0) {
    theaterItems = [];
    totalLoopWidth = tWidth;
    if (emptyEl) emptyEl.style.display = 'flex';
    return;
  }

  if (emptyEl) emptyEl.style.display = 'none';

  const isMobile = tWidth <= 640;
  const safeTop = (isMobile ? 64 : 74);
  const safeBottom = isMobile ? 48 : 54;
  const availH = Math.max(200, tHeight - safeTop - safeBottom);

  // 画面高さと星座数に応じてレーン(段)を決定
  let laneRatios = [0.46];
  if (validRecords.length >= 2 && availH >= 420) {
    laneRatios = isMobile ? [0.30, 0.68] : [0.32, 0.64];
  }
  if (validRecords.length >= 4 && availH >= 620 && !isMobile) {
    laneRatios = [0.24, 0.52, 0.78];
  }

  // 星座数・画面サイズに応じた目標ボックスサイズ
  const shortSide = Math.min(tWidth, availH);
  const sizeFactor = validRecords.length <= 2 ? 0.38 : (validRecords.length <= 5 ? 0.30 : 0.25);
  const targetBox = Math.max(110, Math.min(300, shortSide * sizeFactor));
  const gapX = Math.max(isMobile ? 76 : 110, tWidth * (validRecords.length <= 2 ? 0.22 : 0.13));

  const built = [];
  let cursorX = tWidth * 0.18;

  validRecords.forEach((rec, index) => {
    const { parsedStars, parsedLines } = decodeRecordStarsAndLines(rec.stars, rec.lines);
    if (parsedStars.length === 0) return;

    let minNx = Infinity, maxNx = -Infinity;
    let minNy = Infinity, maxNy = -Infinity;
    for (const s of parsedStars) {
      if (s.nx < minNx) minNx = s.nx;
      if (s.nx > maxNx) maxNx = s.nx;
      if (s.ny < minNy) minNy = s.ny;
      if (s.ny > maxNy) maxNy = s.ny;
    }

    const centerNx = (minNx + maxNx) / 2;
    const centerNy = (minNy + maxNy) / 2;
    const spanX = Math.max(0.16, maxNx - minNx);
    const spanY = Math.max(0.16, maxNy - minNy);
    const maxSpan = Math.max(spanX, spanY);

    const scale = Math.min(shortSide * 0.62, targetBox / maxSpan);
    const pxWidth = Math.max(96, spanX * scale + 52);
    const pxHeight = Math.max(76, spanY * scale + 56);
    const halfW = pxWidth / 2;

    const laneIdx = index % laneRatios.length;
    // 単調にならないよう控えめな縦ゆらぎを加える
    const jitterRatio = ((index * 37) % 11 - 5) * 0.012;
    const centerY = safeTop + availH * (laneRatios[laneIdx] + jitterRatio);

    // 2段以上ある場合は少し詰めて自然な散らばりにする
    const stepAdvance = laneRatios.length > 1
      ? Math.max(pxWidth * 0.68 + gapX * 0.72, 130)
      : (pxWidth + gapX);

    const centerX = cursorX + halfW;
    cursorX += stepAdvance;

    built.push({
      id: rec.id,
      name: (rec.name || '').trim() || '無名の星図',
      lineStyle: rec.lineStyle === 'dashed' ? 'dashed' : 'solid',
      stars: parsedStars,
      lines: parsedLines,
      centerNx,
      centerNy,
      scale,
      halfW,
      pxHeight,
      x: centerX,
      y: centerY,
      phase: index * 1.37
    });
  });

  if (built.length === 0) {
    theaterItems = [];
    totalLoopWidth = tWidth;
    if (emptyEl) emptyEl.style.display = 'flex';
    return;
  }

  // 全星座が左端を越えた後に重ならず反対側から戻るための総ループ幅を保証
  const lastItem = built[built.length - 1];
  const minSpanForScreen = tWidth + lastItem.halfW * 2 + 160;
  const contentSpan = (lastItem.x + lastItem.halfW) - (built[0].x - built[0].halfW) + gapX;
  totalLoopWidth = Math.max(minSpanForScreen, contentSpan);

  theaterItems = built;
}

function maybeSpawnShootingStar() {
  if (Math.random() < 0.004 && shootingStars.length < 1) {
    const startX = tWidth * (0.25 + Math.random() * 0.65);
    const startY = tHeight * (0.08 + Math.random() * 0.30);
    const angle = Math.PI * 0.76 + (Math.random() - 0.5) * 0.18;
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

function drawTheaterFrame(dt) {
  if (!tCtx) return;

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

  // 淡い天の川帯
  tCtx.save();
  tCtx.translate(tWidth / 2, tHeight / 2);
  tCtx.rotate(-0.32);
  const milky = tCtx.createLinearGradient(0, -tHeight * 0.24, 0, tHeight * 0.24);
  milky.addColorStop(0, 'rgba(130, 170, 230, 0)');
  milky.addColorStop(0.5, 'rgba(130, 170, 230, 0.035)');
  milky.addColorStop(1, 'rgba(130, 170, 230, 0)');
  tCtx.fillStyle = milky;
  tCtx.fillRect(-tWidth, -tHeight * 0.24, tWidth * 2, tHeight * 0.48);
  tCtx.restore();

  // 背景パララックス星
  for (const s of bgLayers) {
    s.xRatio -= (FLOW_SPEED_PX * s.speedRatio * dt) / Math.max(tWidth, 1);
    if (s.xRatio < 0) s.xRatio += 1;
    const twinkle = Math.sin(elapsedTime * s.twinkleSpeed + s.phase) * 0.14;
    tCtx.globalAlpha = Math.max(0.04, Math.min(0.82, s.alpha + twinkle));
    tCtx.fillStyle = s.tint;
    tCtx.beginPath();
    tCtx.arc(s.xRatio * tWidth, s.yRatio * tHeight, s.r, 0, Math.PI * 2);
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

  // 保存された星座のループ描画
  for (const item of theaterItems) {
    item.x -= FLOW_SPEED_PX * dt;
    if (item.x + item.halfW + 60 < 0) {
      item.x += totalLoopWidth;
    }

    // 画面外にある場合はスキップして描画負荷を抑える
    if (item.x - item.halfW - 60 > tWidth) continue;

    // 画面左右端での静かなフェードイン／フェードアウト
    const edgeMargin = Math.min(90, tWidth * 0.1);
    let edgeAlpha = 1;
    if (item.x < edgeMargin) {
      edgeAlpha = Math.max(0.15, (item.x + item.halfW) / (edgeMargin + item.halfW));
    } else if (item.x > tWidth - edgeMargin) {
      edgeAlpha = Math.max(0.15, (tWidth - item.x + item.halfW) / (edgeMargin + item.halfW));
    }

    const starMap = new Map(item.stars.map(s => [s.id, s]));
    const starSizeMul = Math.max(0.68, Math.min(1.05, item.scale / 480));
    const bobY = Math.sin(elapsedTime * 0.45 + item.phase) * 3;
    const baseY = item.y + bobY;

    tCtx.save();
    tCtx.globalAlpha = Math.max(0, Math.min(1, edgeAlpha));

    // 星座線
    tCtx.lineWidth = 1.05;
    tCtx.strokeStyle = 'rgba(220, 228, 242, 0.52)';
    if (item.lineStyle === 'dashed') {
      tCtx.setLineDash([3.5, 4.5]);
    } else {
      tCtx.setLineDash([]);
    }

    let maxStarScreenY = baseY;
    for (const l of item.lines) {
      const s1 = starMap.get(l.from);
      const s2 = starMap.get(l.to);
      if (!s1 || !s2) continue;

      const x1 = item.x + (s1.nx - item.centerNx) * item.scale;
      const y1 = baseY + (s1.ny - item.centerNy) * item.scale;
      const x2 = item.x + (s2.nx - item.centerNx) * item.scale;
      const y2 = baseY + (s2.ny - item.centerNy) * item.scale;

      const dx = x2 - x1;
      const dy = y2 - y1;
      const dist = Math.hypot(dx, dy);
      const gap1 = s1.size * starSizeMul + 5.5;
      const gap2 = s2.size * starSizeMul + 5.5;

      if (dist > gap1 + gap2) {
        const ux = dx / dist;
        const uy = dy / dist;
        tCtx.beginPath();
        tCtx.moveTo(x1 + ux * gap1, y1 + uy * gap1);
        tCtx.lineTo(x2 - ux * gap2, y2 - uy * gap2);
        tCtx.stroke();
      }
    }

    tCtx.setLineDash([]);

    // 星の描画（元の色・等級・形を維持）
    for (const s of item.stars) {
      const px = item.x + (s.nx - item.centerNx) * item.scale;
      const py = baseY + (s.ny - item.centerNy) * item.scale;
      if (py > maxStarScreenY) maxStarScreenY = py;

      const r = s.size * starSizeMul;
      const haloR = r * 4.0;
      const halo = tCtx.createRadialGradient(px, py, 0, px, py, haloR);
      halo.addColorStop(0, hexToRgba(s.color, 1));
      halo.addColorStop(0.2, hexToRgba(s.color, 0.4));
      halo.addColorStop(0.55, hexToRgba(s.color, 0.08));
      halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      tCtx.fillStyle = halo;
      tCtx.beginPath();
      tCtx.arc(px, py, haloR, 0, Math.PI * 2);
      tCtx.fill();

      if (s.size >= 4.5) {
        const sp = r * 2.3;
        tCtx.strokeStyle = hexToRgba(s.color, 0.32);
        tCtx.lineWidth = 0.7;
        tCtx.beginPath();
        tCtx.moveTo(px - sp, py); tCtx.lineTo(px + sp, py);
        tCtx.moveTo(px, py - sp); tCtx.lineTo(px, py + sp);
        tCtx.stroke();
      }

      tCtx.fillStyle = '#ffffff';
      tCtx.beginPath();
      tCtx.arc(px, py, r * 0.54, 0, Math.PI * 2);
      tCtx.fill();
    }

    // 星座名の刻印
    tCtx.font = '400 13px "Shippori Mincho", serif';
    tCtx.fillStyle = 'rgba(212, 180, 131, 0.80)';
    tCtx.textAlign = 'center';
    tCtx.textBaseline = 'top';
    tCtx.fillText(item.name.split('').join(' '), item.x, maxStarScreenY + 18);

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
  tWidth = rect.width || window.innerWidth;
  tHeight = rect.height || window.innerHeight;
  tDpr = Math.min(window.devicePixelRatio || 1, 2);
  canvasEl.width = Math.round(tWidth * tDpr);
  canvasEl.height = Math.round(tHeight * tDpr);
  tCtx.setTransform(tDpr, 0, 0, tDpr, 0, 0);

  buildTheaterItems(readArchiveList());
}

export function openTheater() {
  if (!overlayEl) return;
  state.isTheaterOpen = true;
  overlayEl.classList.add('open');
  shootingStars = [];
  resizeTheater();
  lastTimeMs = performance.now();
  if (rafId) cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(theaterLoop);
}

export function closeTheater() {
  if (!overlayEl) return;
  state.isTheaterOpen = false;
  overlayEl.classList.remove('open');
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}
