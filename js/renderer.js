import {
  state,
  GREEK_BAYER,
  EXPORT_PRESETS,
  VIDEO_EXPORT_PRESETS,
  ERASER_RADIUS_PX,
  hexToRgba,
  easeOutCubic,
  easeInOutCubic,
  toScreen,
  viewToScreen,
  calcCelestialCoord,
  isModalActive,
  getSortedStarsForBayer
} from './state.js';
import { decodeRecordStarsAndLines } from './cipher.js';
import {
  findSupportedH264Config,
  getSupportedMp4RecorderMime,
  createMp4FromCanvasFrames
} from './mp4.js';

export function wrapLines(c, text, maxWidth, maxLines = 4) {
  const result = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let current = '';
    for (const ch of paragraph) {
      const test = current + ch;
      if (c.measureText(test).width > maxWidth && current.length > 0) {
        result.push(current);
        current = ch;
      } else {
        current = test;
      }
    }
    result.push(current);
  }
  return result.filter((_, idx, arr) => idx < maxLines && (arr[idx] !== '' || arr.length === 1));
}

export function drawCelestialGrid(c, w, h, scale, isExport = false, ignoreCamera = false) {
  if (!state.showGrid && !isExport) return;

  const useFixedCenter = isExport || ignoreCamera;
  const camScale = Math.max(1, useFixedCenter ? scale : scale * (state.viewZoom || 1));
  const cx = useFixedCenter ? w / 2 : w / 2 - state.viewPanNx * camScale;
  const cy = useFixedCenter ? h / 2 : h / 2 - state.viewPanNy * camScale;
  const maxR = Math.hypot(w, h) * 0.9;

  c.save();
  if (state.showGrid) {
    c.strokeStyle = 'rgba(180, 200, 235, 0.045)';
    c.lineWidth = isExport ? 1.2 : 1;

    const rings = [0.2, 0.4, 0.65, 0.95];
    for (const rFactor of rings) {
      const r = camScale * rFactor;
      if (r > 0 && Number.isFinite(r)) {
        c.beginPath();
        c.arc(cx, cy, r, 0, Math.PI * 2);
        c.stroke();
      }
    }

    for (let i = 0; i < 12; i++) {
      const angle = (i * Math.PI) / 6;
      c.beginPath();
      c.moveTo(cx + Math.cos(angle) * (camScale * 0.08), cy + Math.sin(angle) * (camScale * 0.08));
      c.lineTo(cx + Math.cos(angle) * maxR, cy + Math.sin(angle) * maxR);
      c.stroke();
    }
  }

  if (isExport) {
    const m = w < 1150 ? 40 : 36;
    c.strokeStyle = 'rgba(212, 180, 131, 0.28)';
    c.lineWidth = 1.2;
    c.strokeRect(m, m, w - m * 2, h - m * 2);

    const tick = 10;
    c.strokeStyle = 'rgba(212, 180, 131, 0.68)';
    c.beginPath();
    c.moveTo(m, m + tick); c.lineTo(m, m); c.lineTo(m + tick, m);
    c.moveTo(w - m - tick, m); c.lineTo(w - m, m); c.lineTo(w - m, m + tick);
    c.moveTo(m, h - m - tick); c.lineTo(m, h - m); c.lineTo(m + tick, h - m);
    c.moveTo(w - m - tick, h - m); c.lineTo(w - m, h - m); c.lineTo(w - m, h - m - tick);
    c.stroke();
  }
  c.restore();
}

export function drawSingleStar(c, p, size, color, highlightColor = null, alpha = 1, pulseScale = 1) {
  if (alpha <= 0.005 || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
  const safeSize = Math.max(0.5, size || 2.3);
  c.save();
  c.globalAlpha *= alpha;
  const haloR = Math.max(1, safeSize * 4.2 * pulseScale);
  const halo = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, haloR);
  halo.addColorStop(0, hexToRgba(color, 1));
  halo.addColorStop(0.18, hexToRgba(color, 0.42));
  halo.addColorStop(0.5, hexToRgba(color, 0.08));
  halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
  c.fillStyle = halo;
  c.beginPath();
  c.arc(p.x, p.y, haloR, 0, Math.PI * 2);
  c.fill();

  if (safeSize >= 4.5) {
    const sp = safeSize * 2.5 * pulseScale;
    c.strokeStyle = hexToRgba(color, 0.34);
    c.lineWidth = 0.75;
    c.beginPath();
    c.moveTo(p.x - sp, p.y); c.lineTo(p.x + sp, p.y);
    c.moveTo(p.x, p.y - sp); c.lineTo(p.x, p.y + sp);
    c.stroke();
  }

  c.fillStyle = '#ffffff';
  c.beginPath();
  c.arc(p.x, p.y, safeSize * 0.52, 0, Math.PI * 2);
  c.fill();

  if (highlightColor) {
    const r = safeSize + 8;
    c.strokeStyle = highlightColor;
    c.lineWidth = 1;
    c.beginPath();
    c.arc(p.x, p.y, r, 0, Math.PI * 2);
    c.stroke();
  }
  c.restore();
}

function computeScheduleForViewport(w, h, mapPointFn) {
  const pb = state.playback;
  const starScreenPos = new Map();
  for (const s of state.stars) {
    starScreenPos.set(s.id, mapPointFn(s.nx, s.ny));
  }

  const leftSortedStars = [...state.stars].sort((a, b) => {
    const pa = starScreenPos.get(a.id);
    const pbPos = starScreenPos.get(b.id);
    if (Math.abs(pa.x - pbPos.x) > 0.5) return pa.x - pbPos.x;
    return pa.y - pbPos.y;
  });

  const starOrderMap = new Map();
  leftSortedStars.forEach((s, idx) => starOrderMap.set(s.id, idx));

  const tQuiet = 360;
  const tStarsEnd = tQuiet + Math.max(0, state.stars.length - 1) * pb.starDelay + pb.starFade;
  const tLinesStart = state.stars.length > 0 ? tStarsEnd + 160 : tQuiet;

  const adj = new Map();
  for (const l of state.lines) {
    if (!adj.has(l.from)) adj.set(l.from, []);
    if (!adj.has(l.to)) adj.set(l.to, []);
    adj.get(l.from).push(l.to);
    adj.get(l.to).push(l.from);
  }

  // 星の位置から全体の重心を算出（フォールバック用に画面中央）
  let sumAllX = 0;
  let sumAllY = 0;
  let allCount = 0;
  for (const id of adj.keys()) {
    const p = starScreenPos.get(id);
    if (p) {
      sumAllX += p.x;
      sumAllY += p.y;
      allCount++;
    }
  }
  const globalCx = allCount > 0 ? sumAllX / allCount : w / 2;
  const globalCy = allCount > 0 ? sumAllY / allCount : h / 2;

  const distToGlobalCenter = id => {
    const p = starScreenPos.get(id);
    return p ? Math.hypot(p.x - globalCx, p.y - globalCy) : Infinity;
  };

  // 連結成分を抽出し、それぞれの星群の位置から中央（重心）を算出する
  const compVisited = new Set();
  const components = [];
  const connectedStarIds = [...adj.keys()].sort((a, b) => distToGlobalCenter(a) - distToGlobalCenter(b));

  for (const seedId of connectedStarIds) {
    if (compVisited.has(seedId)) continue;
    const compNodes = [];
    const stack = [seedId];
    compVisited.add(seedId);

    while (stack.length > 0) {
      const cur = stack.pop();
      compNodes.push(cur);
      for (const nb of adj.get(cur) || []) {
        if (!compVisited.has(nb)) {
          compVisited.add(nb);
          stack.push(nb);
        }
      }
    }

    let compSumX = 0;
    let compSumY = 0;
    let compCount = 0;
    for (const cid of compNodes) {
      const p = starScreenPos.get(cid);
      if (p) {
        compSumX += p.x;
        compSumY += p.y;
        compCount++;
      }
    }
    const compCx = compCount > 0 ? compSumX / compCount : globalCx;
    const compCy = compCount > 0 ? compSumY / compCount : globalCy;

    components.push({
      nodes: compNodes,
      cx: compCx,
      cy: compCy,
      distGlobal: Math.hypot(compCx - globalCx, compCy - globalCy)
    });
  }

  components.sort((a, b) => a.distGlobal - b.distGlobal);

  const edgeKey = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  const processedEdges = new Set();
  const visitedNodes = new Set();
  const lineSchedule = [];

  let componentBaseTime = tLinesStart;
  const depthStep = pb.lineDur * 0.72;
  const siblingStep = 65;

  for (const comp of components) {
    const distToCompCenter = id => {
      const p = starScreenPos.get(id);
      return p ? Math.hypot(p.x - comp.cx, p.y - comp.cy) : Infinity;
    };

    // 星群の中央（重心）に最も近い星を起点とする
    const sortedCompNodes = [...comp.nodes].sort((a, b) => distToCompCenter(a) - distToCompCenter(b));
    const startId = sortedCompNodes[0];
    if (startId === undefined || visitedNodes.has(startId)) continue;

    for (const cid of comp.nodes) {
      const neighbors = adj.get(cid);
      if (neighbors) {
        neighbors.sort((idA, idB) => distToCompCenter(idA) - distToCompCenter(idB));
      }
    }

    const queue = [{ id: startId, depth: 0 }];
    visitedNodes.add(startId);
    let maxComponentEnd = componentBaseTime;

    while (queue.length > 0) {
      const { id: u, depth } = queue.shift();
      const neighbors = adj.get(u) || [];
      let siblingIdx = 0;

      for (const v of neighbors) {
        const key = edgeKey(u, v);
        if (processedEdges.has(key)) continue;
        processedEdges.add(key);

        const startMs = componentBaseTime + depth * depthStep + siblingIdx * siblingStep;
        const endMs = startMs + pb.lineDur;
        if (endMs > maxComponentEnd) maxComponentEnd = endMs;

        lineSchedule.push({
          fromId: u,
          toId: v,
          startMs
        });
        siblingIdx++;

        if (!visitedNodes.has(v)) {
          visitedNodes.add(v);
          queue.push({ id: v, depth: depth + 1 });
        }
      }
    }

    componentBaseTime = maxComponentEnd + 120;
  }

  const tLinesEnd = lineSchedule.reduce((mx, item) => Math.max(mx, item.startMs + pb.lineDur), tLinesStart);
  const tCaptionStart = tLinesEnd + 200;
  const tCaptionEnd = tCaptionStart + pb.captionFade;
  const totalDur = tCaptionEnd + pb.holdEnd;

  return {
    starOrderMap,
    lineSchedule,
    tLinesStart,
    tLinesEnd,
    tCaptionStart,
    totalDur
  };
}

function buildPlaybackSchedule() {
  const pb = state.playback;
  const w = Math.max(1, state.width || 1);
  const h = Math.max(1, state.height || 1);
  const baseScale = Math.max(1, Math.min(w, h));
  const computed = computeScheduleForViewport(w, h, (nx, ny) => viewToScreen(nx, ny, w, h, baseScale));

  pb.starOrderMap = computed.starOrderMap;
  pb.lineSchedule = computed.lineSchedule;
  pb.tLinesStart = computed.tLinesStart;
  pb.tLinesEnd = computed.tLinesEnd;
  pb.tCaptionStart = computed.tCaptionStart;
  pb.totalDur = computed.totalDur;
}

export function getPlaybackMetrics(nowMs) {
  const pb = state.playback;
  return {
    elapsed: Math.max(0, nowMs - pb.startTime),
    tQuiet: 360,
    tLinesStart: pb.tLinesStart,
    tLinesEnd: pb.tLinesEnd,
    tCaptionStart: pb.tCaptionStart,
    totalDur: pb.totalDur
  };
}

export function renderToContext(c, w, h, scale, time, isExport = false) {
  if (!c || w <= 0 || h <= 0) return;

  c.clearRect(0, 0, w, h);

  const gradR = Math.max(10, Math.max(w, h) * 0.8);
  const bg = c.createRadialGradient(
    w * 0.5, h * 0.45, 0,
    w * 0.5, h * 0.5, gradR
  );
  bg.addColorStop(0, '#0c1220');
  bg.addColorStop(0.65, '#070a12');
  bg.addColorStop(1, '#040508');
  c.fillStyle = bg;
  c.fillRect(0, 0, w, h);

  drawCelestialGrid(c, w, h, scale, isExport);

  const bgStarScale = isExport ? 1.25 : 1;
  for (const s of state.bgStars) {
    const twinkle = Math.sin(time * s.speed + s.phase) * 0.14;
    c.globalAlpha = Math.max(0.04, Math.min(0.8, s.alpha + twinkle));
    c.fillStyle = s.tint;
    c.beginPath();
    c.arc(s.u * w, s.v * h, s.r * bgStarScale, 0, Math.PI * 2);
    c.fill();
  }
  c.globalAlpha = 1;

  const isPlaying = !isExport && state.playback.active;
  const pb = state.playback;
  const elapsed = isPlaying ? Math.max(0, performance.now() - pb.startTime) : 0;

  const starMap = new Map(state.stars.map(s => [s.id, s]));
  const mapPoint = (nx, ny) => (isExport
    ? toScreen(nx, ny, w, h, scale)
    : viewToScreen(nx, ny, w, h, scale));
  const sizeMul = isExport ? Math.max(0.85, Math.min(1.4, scale / 900)) : 1;

  // 星座線
  c.save();
  if (state.lineStyle === 'dashed') {
    c.setLineDash(isExport ? [6, 7] : [4, 5]);
  }

  if (isPlaying) {
    for (const item of pb.lineSchedule) {
      const s1 = starMap.get(item.fromId);
      const s2 = starMap.get(item.toId);
      if (!s1 || !s2) continue;

      const lineProgress = easeInOutCubic((elapsed - item.startMs) / pb.lineDur);
      if (lineProgress <= 0) continue;

      const p1 = mapPoint(s1.nx, s1.ny);
      const p2 = mapPoint(s2.nx, s2.ny);
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const dist = Math.hypot(dx, dy);

      const gap1 = s1.size * sizeMul + 6.5 * sizeMul;
      const gap2 = s2.size * sizeMul + 6.5 * sizeMul;

      if (dist > gap1 + gap2) {
        const ux = dx / dist;
        const uy = dy / dist;
        const startX = p1.x + ux * gap1;
        const startY = p1.y + uy * gap1;
        const endX = p2.x - ux * gap2;
        const endY = p2.y - uy * gap2;
        const curX = startX + (endX - startX) * lineProgress;
        const curY = startY + (endY - startY) * lineProgress;

        c.lineWidth = 1.15;
        c.strokeStyle = 'rgba(220, 228, 242, 0.58)';
        c.beginPath();
        c.moveTo(startX, startY);
        c.lineTo(curX, curY);
        c.stroke();
      }
    }
  } else {
    for (let i = 0; i < state.lines.length; i++) {
      const l = state.lines[i];
      const s1 = starMap.get(l.from);
      const s2 = starMap.get(l.to);
      if (!s1 || !s2) continue;

      const p1 = mapPoint(s1.nx, s1.ny);
      const p2 = mapPoint(s2.nx, s2.ny);
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const dist = Math.hypot(dx, dy);

      const gap1 = s1.size * sizeMul + 6.5 * sizeMul;
      const gap2 = s2.size * sizeMul + 6.5 * sizeMul;

      if (dist > gap1 + gap2) {
        const ux = dx / dist;
        const uy = dy / dist;
        const startX = p1.x + ux * gap1;
        const startY = p1.y + uy * gap1;
        const endX = p2.x - ux * gap2;
        const endY = p2.y - uy * gap2;

        const isHoveredEraseLine = !isExport && !state.isViewMode && !isModalActive() &&
          state.mode === 'erase' && !state.isPointerDown && state.hoveredLineIndex === i;

        c.lineWidth = isHoveredEraseLine ? 2.1 : (isExport ? 1.45 : 1.15);
        c.strokeStyle = isHoveredEraseLine ? 'rgba(217, 124, 124, 0.92)' : 'rgba(220, 228, 242, 0.58)';

        c.beginPath();
        c.moveTo(startX, startY);
        c.lineTo(endX, endY);
        c.stroke();
      }
    }
  }

  if (!isExport && !state.isViewMode && !isModalActive() && state.mode === 'connect' && state.selectedStar && state.isPointerDown) {
    const p1 = mapPoint(state.selectedStar.nx, state.selectedStar.ny);
    c.setLineDash([3, 4]);
    c.lineWidth = 1.15;
    c.strokeStyle = 'rgba(212, 180, 131, 0.72)';
    c.beginPath();
    c.moveTo(p1.x, p1.y);
    c.lineTo(state.pointerPos.x, state.pointerPos.y);
    c.stroke();
  }
  c.restore();

  // 孤立星パルス誘導用の接続セット
  let connectedIds = null;
  let challengePrimaryId = null;
  if (!isExport && !state.isViewMode && !isModalActive() && state.isolatedGuideMode !== 'none' && state.mode === 'connect') {
    connectedIds = new Set();
    state.lines.forEach(l => {
      connectedIds.add(l.from);
      connectedIds.add(l.to);
    });
    if (state.isolatedGuideMode === 'challenge' && state.stars.length > 0 && state.lines.length === 0) {
      challengePrimaryId = getSortedStarsForBayer()[0].id;
    }
  }

  // バイエル符号マップ（書き出し時のみ）
  let bayerById = null;
  let sortedForExport = null;
  if (isExport) {
    sortedForExport = getSortedStarsForBayer();
    bayerById = new Map();
    sortedForExport.forEach((st, idx) => {
      if (idx < GREEK_BAYER.length) {
        bayerById.set(st.id, GREEK_BAYER[idx]);
      }
    });
  }

  // 恒星描画
  for (let i = 0; i < state.stars.length; i++) {
    const s = state.stars[i];
    const p = mapPoint(s.nx, s.ny);

    let starAlpha = 1;
    let pulseScale = 1;
    if (isPlaying) {
      const orderIdx = pb.starOrderMap.has(s.id) ? pb.starOrderMap.get(s.id) : i;
      const stStart = 360 + orderIdx * pb.starDelay;
      const raw = (elapsed - stStart) / pb.starFade;
      if (raw <= 0) continue;
      const eased = easeOutCubic(raw);
      starAlpha = eased;
      pulseScale = raw < 1 ? (0.4 + Math.sin(eased * Math.PI) * 0.65 + eased * 0.6) : 1;
    }

    let highlight = null;
    if (!isExport && !state.isViewMode && !isModalActive() && state.mode === 'connect') {
      if (state.selectedStar && state.selectedStar.id === s.id) {
        highlight = '#d4b483';
      } else if (state.hoveredStar && state.hoveredStar.id === s.id) {
        highlight = 'rgba(255, 255, 255, 0.45)';
      }
    }

    drawSingleStar(c, p, s.size * sizeMul, s.color, highlight, starAlpha, pulseScale);

    if (connectedIds) {
      const shouldPulse = state.isolatedGuideMode === 'isolated'
        ? !connectedIds.has(s.id)
        : (s.id === challengePrimaryId);
      if (shouldPulse && (!state.selectedStar || state.selectedStar.id !== s.id)) {
        const wave = (Math.sin(time * 0.055) + 1) * 0.5;
        c.save();
        c.strokeStyle = `rgba(212, 180, 131, ${0.18 + wave * 0.44})`;
        c.lineWidth = 1;
        c.beginPath();
        c.arc(p.x, p.y, s.size + 8 + wave * 6, 0, Math.PI * 2);
        c.stroke();
        c.restore();
      }
    }

    if (isExport && bayerById && bayerById.has(s.id)) {
      const sym = bayerById.get(s.id);
      const starR = s.size * sizeMul;
      c.save();
      c.font = '400 13px "Shippori Mincho", serif';
      c.fillStyle = 'rgba(212, 180, 131, 0.72)';
      c.textAlign = 'left';
      c.textBaseline = 'top';
      c.fillText(sym, p.x + starR + 5, p.y + starR + 2);
      c.restore();
    }
  }

  // 削除モード：長押しによる一時的消しゴム範囲表示
  if (
    !isExport &&
    !state.isViewMode &&
    !isModalActive() &&
    state.mode === 'erase' &&
    state.isPointerDown &&
    state.erasePhase === 'eraser'
  ) {
    c.save();
    c.strokeStyle = state.eraseDidMove ? 'rgba(217, 124, 124, 0.85)' : 'rgba(217, 124, 124, 0.55)';
    c.fillStyle = state.eraseDidMove ? 'rgba(217, 124, 124, 0.09)' : 'rgba(217, 124, 124, 0.04)';
    c.lineWidth = 1.2;
    c.setLineDash([4, 4]);
    c.beginPath();
    c.arc(state.pointerPos.x, state.pointerPos.y, ERASER_RADIUS_PX, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.restore();
  }

  // 書き出し時のヘッダーメタ・タイトル銘板・Colophon
  if (isExport) {
    const m = w < 1150 ? 40 : 36;
    const title = state.name.trim();
    const story = state.story.trim();
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '.');
    const primaryCoord = sortedForExport && sortedForExport.length > 0
      ? calcCelestialCoord(sortedForExport[0].nx, sortedForExport[0].ny)
      : { ra: '00h 00m', dec: '+00° 00\'' };

    c.save();
    c.font = '400 12px "IBM Plex Mono", monospace';
    c.fillStyle = 'rgba(212, 180, 131, 0.78)';
    c.textAlign = 'left';
    c.fillText(`CAELIGRAPH  /  ${today}  /  ${state.stars.length} STARS`, m + 20, m + 30);

    c.font = '400 11px "IBM Plex Mono", monospace';
    c.fillStyle = 'rgba(138, 147, 166, 0.72)';
    c.fillText(`α  ${primaryCoord.ra}   ${primaryCoord.dec}`, m + 20, m + 49);

    const maxTextWidth = Math.min(740, w - m * 2 - 72);
    let storyLines = [];
    if (story) {
      c.font = '400 15px "Noto Sans JP", sans-serif';
      storyLines = wrapLines(c, story, maxTextWidth, 4);
    }

    const lineH = 24;
    const bottomBase = h - m - 34;
    const storyBlockH = storyLines.length * lineH;

    c.textAlign = 'center';
    if (title) {
      const titleY = bottomBase - storyBlockH - (storyLines.length > 0 ? 18 : 0);
      c.font = '400 30px "Shippori Mincho", serif';
      c.fillStyle = '#eceff4';
      c.fillText(title.split('').join(' '), w / 2, titleY);
    }

    if (storyLines.length > 0) {
      c.font = '400 15px "Noto Sans JP", sans-serif';
      c.fillStyle = 'rgba(180, 190, 208, 0.85)';
      storyLines.forEach((line, idx) => {
        const y = bottomBase - (storyLines.length - 1 - idx) * lineH;
        c.fillText(line, w / 2, y);
      });
    }

    c.font = '400 10px "IBM Plex Mono", "Noto Sans JP", monospace';
    c.fillStyle = 'rgba(212, 180, 131, 0.54)';
    c.textAlign = 'right';
    c.fillText('PLATE BY CAELIGRAPH — 天球製図室', w - m, h - m + 18);

    c.restore();
  }
}

export function renderArchiveThumbnail(thumbCanvas, record) {
  const rect = thumbCanvas.getBoundingClientRect();
  const w = Math.max(240, Math.round(rect.width) || 268);
  const h = Math.max(180, Math.round(rect.height) || 201);
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  thumbCanvas.width = Math.round(w * ratio);
  thumbCanvas.height = Math.round(h * ratio);

  const tc = thumbCanvas.getContext('2d');
  tc.setTransform(ratio, 0, 0, ratio, 0, 0);

  const bg = tc.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
  bg.addColorStop(0, '#0c1220');
  bg.addColorStop(0.7, '#060911');
  bg.addColorStop(1, '#040508');
  tc.fillStyle = bg;
  tc.fillRect(0, 0, w, h);

  if (record.showGrid !== false) {
    tc.save();
    tc.strokeStyle = 'rgba(180, 200, 235, 0.05)';
    tc.lineWidth = 0.75;
    tc.beginPath();
    tc.arc(w / 2, h / 2, h * 0.34, 0, Math.PI * 2);
    tc.stroke();
    tc.restore();
  }

  const { parsedStars, parsedLines } = decodeRecordStarsAndLines(record.stars, record.lines);
  if (parsedStars.length === 0) return;

  const availX = w / 2 - 22;
  const availY = h / 2 - 20;
  let sc = h * 0.96;
  for (const s of parsedStars) {
    if (Math.abs(s.nx) > 1e-5) sc = Math.min(sc, availX / Math.abs(s.nx));
    if (Math.abs(s.ny) > 1e-5) sc = Math.min(sc, availY / Math.abs(s.ny));
  }
  sc = Math.max(40, sc);

  const starMap = new Map(parsedStars.map(s => [s.id, s]));
  const sizeMul = 0.65;

  tc.save();
  tc.lineWidth = 1;
  tc.strokeStyle = 'rgba(220, 228, 242, 0.56)';
  if (record.lineStyle === 'dashed') {
    tc.setLineDash([3, 3.5]);
  }
  for (const l of parsedLines) {
    const s1 = starMap.get(l.from);
    const s2 = starMap.get(l.to);
    if (!s1 || !s2) continue;
    const x1 = w / 2 + s1.nx * sc;
    const y1 = h / 2 + s1.ny * sc;
    const x2 = w / 2 + s2.nx * sc;
    const y2 = h / 2 + s2.ny * sc;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    const g1 = s1.size * sizeMul + 3.5;
    const g2 = s2.size * sizeMul + 3.5;
    if (dist > g1 + g2) {
      const ux = dx / dist;
      const uy = dy / dist;
      tc.beginPath();
      tc.moveTo(x1 + ux * g1, y1 + uy * g1);
      tc.lineTo(x2 - ux * g2, y2 - uy * g2);
      tc.stroke();
    }
  }
  tc.restore();

  for (const s of parsedStars) {
    const px = w / 2 + s.nx * sc;
    const py = h / 2 + s.ny * sc;
    const r = s.size * sizeMul;
    const haloR = r * 4;
    const halo = tc.createRadialGradient(px, py, 0, px, py, haloR);
    halo.addColorStop(0, hexToRgba(s.color, 1));
    halo.addColorStop(0.25, hexToRgba(s.color, 0.35));
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    tc.fillStyle = halo;
    tc.beginPath();
    tc.arc(px, py, haloR, 0, Math.PI * 2);
    tc.fill();

    tc.fillStyle = '#ffffff';
    tc.beginPath();
    tc.arc(px, py, r * 0.55, 0, Math.PI * 2);
    tc.fill();
  }
}

export function generatePlateBlob(ratioKey, callback) {
  const preset = EXPORT_PRESETS[ratioKey] || EXPORT_PRESETS['4:3'];
  const expW = preset.w;
  const expH = preset.h;
  const offCanvas = document.createElement('canvas');
  offCanvas.width = expW;
  offCanvas.height = expH;
  const offCtx = offCanvas.getContext('2d');

  const m = expW < 1150 ? 40 : 36;
  const title = state.name.trim();
  const story = state.story.trim();
  const maxTextWidth = Math.min(740, expW - m * 2 - 72);
  let captionHeight = 0;
  if (story) {
    offCtx.font = '400 15px "Noto Sans JP", sans-serif';
    captionHeight += wrapLines(offCtx, story, maxTextWidth, 4).length * 24;
  }
  if (title) {
    captionHeight += (story ? 18 : 0) + 34;
  }

  const safeTop = m + 80;
  const safeBottom = expH - m - 34 - captionHeight - (captionHeight > 0 ? 48 : 24);
  const availX = expW / 2 - (m + 66);
  const availUp = expH / 2 - safeTop;
  const availDown = Math.max(120, safeBottom - expH / 2);

  let exportScale = Math.min(expW, expH) * (expH > expW ? 0.96 : 1.0);
  for (const s of state.stars) {
    if (Math.abs(s.nx) > 1e-5) {
      exportScale = Math.min(exportScale, availX / Math.abs(s.nx));
    }
    if (s.ny < -1e-5) {
      exportScale = Math.min(exportScale, availUp / (-s.ny));
    } else if (s.ny > 1e-5) {
      exportScale = Math.min(exportScale, availDown / s.ny);
    }
  }
  exportScale = Math.max(240, exportScale);

  renderToContext(offCtx, expW, expH, exportScale, state.frame, true);

  if (offCanvas.toBlob) {
    offCanvas.toBlob(blob => {
      offCanvas.width = 0;
      offCanvas.height = 0;
      callback(blob);
    }, 'image/png');
  } else {
    const dataUrl = offCanvas.toDataURL('image/png');
    offCanvas.width = 0;
    offCanvas.height = 0;
    fetch(dataUrl).then(r => r.blob()).then(callback).catch(() => callback(null));
  }
}

function renderVideoFrame(c, vidW, vidH, videoScale, elapsed, schedule, frameTimeStep, title, story, storyLines, titleFontSize, storyFontSize, lineH) {
  const pb = state.playback;
  c.clearRect(0, 0, vidW, vidH);

  const gradR = Math.max(10, Math.max(vidW, vidH) * 0.8);
  const bg = c.createRadialGradient(
    vidW * 0.5, vidH * 0.45, 0,
    vidW * 0.5, vidH * 0.5, gradR
  );
  bg.addColorStop(0, '#0c1220');
  bg.addColorStop(0.65, '#070a12');
  bg.addColorStop(1, '#040508');
  c.fillStyle = bg;
  c.fillRect(0, 0, vidW, vidH);

  drawCelestialGrid(c, vidW, vidH, videoScale, false, true);

  const bgStarScale = Math.max(0.9, Math.min(1.25, Math.min(vidW, vidH) / 720));
  for (const s of state.bgStars) {
    const twinkle = Math.sin(frameTimeStep * s.speed + s.phase) * 0.14;
    c.globalAlpha = Math.max(0.04, Math.min(0.8, s.alpha + twinkle));
    c.fillStyle = s.tint;
    c.beginPath();
    c.arc(s.u * vidW, s.v * vidH, s.r * bgStarScale, 0, Math.PI * 2);
    c.fill();
  }
  c.globalAlpha = 1;

  const starMap = new Map(state.stars.map(s => [s.id, s]));
  const mapPoint = (nx, ny) => toScreen(nx, ny, vidW, vidH, videoScale);
  const sizeMul = Math.max(0.82, Math.min(1.22, videoScale / 760));

  // 星座線
  c.save();
  c.lineWidth = Math.max(1.15, sizeMul * 1.25);
  c.strokeStyle = 'rgba(220, 228, 242, 0.58)';
  if (state.lineStyle === 'dashed') {
    c.setLineDash([4.5 * sizeMul, 5.5 * sizeMul]);
  }

  for (const item of schedule.lineSchedule) {
    const s1 = starMap.get(item.fromId);
    const s2 = starMap.get(item.toId);
    if (!s1 || !s2) continue;

    const lineProgress = easeInOutCubic((elapsed - item.startMs) / pb.lineDur);
    if (lineProgress <= 0) continue;

    const p1 = mapPoint(s1.nx, s1.ny);
    const p2 = mapPoint(s2.nx, s2.ny);
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const dist = Math.hypot(dx, dy);

    const gap1 = s1.size * sizeMul + 6.5 * sizeMul;
    const gap2 = s2.size * sizeMul + 6.5 * sizeMul;

    if (dist > gap1 + gap2) {
      const ux = dx / dist;
      const uy = dy / dist;
      const startX = p1.x + ux * gap1;
      const startY = p1.y + uy * gap1;
      const endX = p2.x - ux * gap2;
      const endY = p2.y - uy * gap2;
      const curX = startX + (endX - startX) * lineProgress;
      const curY = startY + (endY - startY) * lineProgress;

      c.beginPath();
      c.moveTo(startX, startY);
      c.lineTo(curX, curY);
      c.stroke();
    }
  }
  c.restore();

  // 恒星
  for (let i = 0; i < state.stars.length; i++) {
    const s = state.stars[i];
    const orderIdx = schedule.starOrderMap.has(s.id) ? schedule.starOrderMap.get(s.id) : i;
    const stStart = 360 + orderIdx * pb.starDelay;
    const raw = (elapsed - stStart) / pb.starFade;
    if (raw <= 0) continue;
    const eased = easeOutCubic(raw);
    const pulseScale = raw < 1 ? (0.4 + Math.sin(eased * Math.PI) * 0.65 + eased * 0.6) : 1;
    const p = mapPoint(s.nx, s.ny);
    drawSingleStar(c, p, s.size * sizeMul, s.color, null, eased, pulseScale);
  }

  // 銘板（タイトル＋覚え書き）
  const capAlpha = easeOutCubic((elapsed - schedule.tCaptionStart) / pb.captionFade);
  if (capAlpha > 0.01 && (title || storyLines.length > 0)) {
    c.save();
    c.globalAlpha = capAlpha;
    c.textAlign = 'center';
    const bottomBase = vidH - Math.max(40, vidH * 0.055);
    const storyH = storyLines.length * lineH;

    if (title) {
      const titleY = bottomBase - storyH - (storyLines.length > 0 ? 16 : 0);
      c.font = `400 ${titleFontSize}px "Shippori Mincho", serif`;
      c.fillStyle = 'rgba(236, 239, 244, 0.94)';
      c.fillText(title.split('').join(' '), vidW / 2, titleY);
    }

    if (storyLines.length > 0) {
      c.font = `400 ${storyFontSize}px "Noto Sans JP", sans-serif`;
      c.fillStyle = 'rgba(168, 178, 198, 0.84)';
      storyLines.forEach((line, idx) => {
        c.fillText(line, vidW / 2, bottomBase - (storyLines.length - 1 - idx) * lineH);
      });
    }
    c.restore();
  }

  // 右下控えめな透かし
  c.save();
  c.font = '400 10px "IBM Plex Mono", monospace';
  c.fillStyle = 'rgba(212, 180, 131, 0.36)';
  c.textAlign = 'right';
  c.fillText('CAELIGRAPH', vidW - 22, vidH - 18);
  c.restore();
}

async function generateMp4ViaMediaRecorderFallback({
  vidW,
  vidH,
  totalDur,
  fps,
  renderAtElapsed,
  onProgress,
  signal
}) {
  const mp4Mime = getSupportedMp4RecorderMime();
  if (!mp4Mime) {
    throw new Error('UNSUPPORTED_MP4');
  }

  const offCanvas = document.createElement('canvas');
  offCanvas.width = vidW;
  offCanvas.height = vidH;
  const offCtx = offCanvas.getContext('2d', { alpha: false });
  if (typeof offCanvas.captureStream !== 'function') {
    offCanvas.width = 0;
    offCanvas.height = 0;
    throw new Error('UNSUPPORTED_MP4');
  }

  renderAtElapsed(offCtx, 0, 0);

  return new Promise((resolve, reject) => {
    const stream = offCanvas.captureStream(fps);
    const chunks = [];
    let mr;

    try {
      mr = new MediaRecorder(stream, {
        mimeType: mp4Mime,
        videoBitsPerSecond: 4_000_000
      });
    } catch (_) {
      try {
        mr = new MediaRecorder(stream, { mimeType: mp4Mime });
      } catch (err) {
        stream.getTracks().forEach(t => t.stop());
        offCanvas.width = 0;
        offCanvas.height = 0;
        reject(err);
        return;
      }
    }

    let rafId = null;
    let aborted = false;
    const startMs = performance.now();

    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      stream.getTracks().forEach(t => t.stop());
      offCanvas.width = 0;
      offCanvas.height = 0;
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      aborted = true;
      if (mr.state !== 'inactive') {
        try { mr.stop(); } catch (_) {}
      }
    };

    if (signal) {
      if (signal.aborted) {
        cleanup();
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    mr.ondataavailable = ev => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    mr.onerror = ev => {
      cleanup();
      reject(ev.error || new Error('MediaRecorder MP4 error'));
    };

    mr.onstop = () => {
      cleanup();
      if (aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const blob = new Blob(chunks, { type: 'video/mp4' });
      if (blob.size === 0) {
        reject(new Error('MP4_EMPTY_STREAM'));
        return;
      }
      if (onProgress) onProgress(1, 'done');
      resolve(blob);
    };

    mr.start();

    const step = () => {
      if (aborted) return;
      const elapsed = performance.now() - startMs;
      const clampedElapsed = Math.min(totalDur, elapsed);
      const frameStep = (clampedElapsed / 1000) * 60;
      renderAtElapsed(offCtx, clampedElapsed, frameStep);

      if (onProgress) {
        onProgress(Math.min(0.98, clampedElapsed / totalDur), 'encoding');
      }

      if (elapsed >= totalDur) {
        setTimeout(() => {
          if (!aborted && mr.state !== 'inactive') mr.stop();
        }, 120);
        return;
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
  });
}

export async function generateMp4VideoBlob(ratioKey = '9:16', { onProgress, signal } = {}) {
  const preset = VIDEO_EXPORT_PRESETS[ratioKey] || VIDEO_EXPORT_PRESETS['9:16'];
  const vidW = preset.w;
  const vidH = preset.h;
  const fps = 30;

  // テキスト折り返しとスケール事前算出
  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = 16;
  measureCanvas.height = 16;
  const mCtx = measureCanvas.getContext('2d');

  const title = state.name.trim();
  const story = state.story.trim();
  const titleFontSize = Math.round(Math.max(20, Math.min(28, vidW * 0.032)));
  const storyFontSize = Math.round(Math.max(12, Math.min(15, vidW * 0.02)));
  const lineH = Math.round(storyFontSize * 1.6);
  const maxCapW = Math.min(680, vidW * 0.84);

  let storyLines = [];
  if (story) {
    mCtx.font = `400 ${storyFontSize}px "Noto Sans JP", sans-serif`;
    storyLines = wrapLines(mCtx, story, maxCapW, 3);
  }

  let captionHeight = storyLines.length * lineH;
  if (title) {
    captionHeight += (storyLines.length > 0 ? 16 : 0) + titleFontSize + 6;
  }

  measureCanvas.width = 0;
  measureCanvas.height = 0;

  const topPad = Math.max(54, vidH * 0.08);
  const bottomPad = Math.max(40, vidH * 0.055);
  const safeBottom = vidH - bottomPad - captionHeight - (captionHeight > 0 ? 44 : 20);
  const availX = vidW / 2 - Math.max(48, vidW * 0.075);
  const availUp = vidH / 2 - topPad;
  const availDown = Math.max(80, safeBottom - vidH / 2);

  let videoScale = Math.min(vidW, vidH) * (vidH > vidW ? 0.94 : 0.98);
  for (const s of state.stars) {
    if (Math.abs(s.nx) > 1e-5) {
      videoScale = Math.min(videoScale, availX / Math.abs(s.nx));
    }
    if (s.ny < -1e-5) {
      videoScale = Math.min(videoScale, availUp / (-s.ny));
    } else if (s.ny > 1e-5) {
      videoScale = Math.min(videoScale, availDown / s.ny);
    }
  }
  videoScale = Math.max(140, videoScale);

  const schedule = computeScheduleForViewport(vidW, vidH, (nx, ny) => toScreen(nx, ny, vidW, vidH, videoScale));
  const totalFrames = Math.max(30, Math.ceil((schedule.totalDur / 1000) * fps));

  const renderAtElapsed = (ctx2d, elapsedMs, frameTimeStep) => {
    renderVideoFrame(
      ctx2d,
      vidW,
      vidH,
      videoScale,
      elapsedMs,
      schedule,
      frameTimeStep,
      title,
      story,
      storyLines,
      titleFontSize,
      storyFontSize,
      lineH
    );
  };

  if (onProgress) onProgress(0, 'preparing');

  const h264Config = await findSupportedH264Config(vidW, vidH, fps, 4_000_000);
  if (h264Config) {
    return createMp4FromCanvasFrames({
      width: vidW,
      height: vidH,
      fps,
      totalFrames,
      renderFrame: (ctx2d, frameIdx) => {
        const elapsedMs = (frameIdx / fps) * 1000;
        const frameTimeStep = frameIdx * 2;
        renderAtElapsed(ctx2d, elapsedMs, frameTimeStep);
      },
      onProgress,
      signal
    });
  }

  return generateMp4ViaMediaRecorderFallback({
    vidW,
    vidH,
    totalDur: schedule.totalDur,
    fps,
    renderAtElapsed,
    onProgress,
    signal
  });
}

export function stopPlayback(completedNormally = false, callbacks = {}) {
  const { onUpdateUI, onCaptionOpacityReset } = callbacks;
  if (!state.playback.active) return;

  state.playback.active = false;
  if (onCaptionOpacityReset) onCaptionOpacityReset();
  if (onUpdateUI) onUpdateUI();
}

export function startPlayback(callbacks = {}) {
  const { onUpdateUI, onCaptionOpacityHide } = callbacks;
  if (state.playback.active) {
    stopPlayback(false, callbacks);
  }

  buildPlaybackSchedule();
  state.playback.active = true;
  state.playback.startTime = performance.now();
  if (onCaptionOpacityHide) onCaptionOpacityHide();
  if (onUpdateUI) onUpdateUI();
}
