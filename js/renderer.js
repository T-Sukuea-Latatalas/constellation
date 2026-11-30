import {
  state,
  GREEK_BAYER,
  EXPORT_PRESETS,
  hexToRgba,
  easeOutCubic,
  easeInOutCubic,
  toScreen,
  calcCelestialCoord,
  isModalActive,
  getSortedStarsForBayer
} from './state.js';
import { decodeRecordStarsAndLines } from './cipher.js';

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

export function drawCelestialGrid(c, w, h, scale, isExport = false) {
  if (!state.showGrid && !isExport) return;
  const cx = w / 2;
  const cy = h / 2;
  const maxR = Math.hypot(w, h) * 0.55;

  c.save();
  if (state.showGrid) {
    c.strokeStyle = 'rgba(180, 200, 235, 0.045)';
    c.lineWidth = isExport ? 1.2 : 1;

    const rings = [0.2, 0.4, 0.65, 0.95];
    for (const rFactor of rings) {
      c.beginPath();
      c.arc(cx, cy, scale * rFactor, 0, Math.PI * 2);
      c.stroke();
    }

    for (let i = 0; i < 12; i++) {
      const angle = (i * Math.PI) / 6;
      c.beginPath();
      c.moveTo(cx + Math.cos(angle) * (scale * 0.08), cy + Math.sin(angle) * (scale * 0.08));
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
  if (alpha <= 0.005) return;
  c.save();
  c.globalAlpha *= alpha;
  const haloR = size * 4.2 * pulseScale;
  const halo = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, haloR);
  halo.addColorStop(0, hexToRgba(color, 1));
  halo.addColorStop(0.18, hexToRgba(color, 0.42));
  halo.addColorStop(0.5, hexToRgba(color, 0.08));
  halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
  c.fillStyle = halo;
  c.beginPath();
  c.arc(p.x, p.y, haloR, 0, Math.PI * 2);
  c.fill();

  if (size >= 4.5) {
    const sp = size * 2.5 * pulseScale;
    c.strokeStyle = hexToRgba(color, 0.34);
    c.lineWidth = 0.75;
    c.beginPath();
    c.moveTo(p.x - sp, p.y); c.lineTo(p.x + sp, p.y);
    c.moveTo(p.x, p.y - sp); c.lineTo(p.x, p.y + sp);
    c.stroke();
  }

  c.fillStyle = '#ffffff';
  c.beginPath();
  c.arc(p.x, p.y, size * 0.52, 0, Math.PI * 2);
  c.fill();

  if (highlightColor) {
    const r = size + 8;
    c.strokeStyle = highlightColor;
    c.lineWidth = 1;
    c.beginPath();
    c.arc(p.x, p.y, r, 0, Math.PI * 2);
    c.stroke();
  }
  c.restore();
}

export function getPlaybackMetrics(nowMs) {
  const pb = state.playback;
  const elapsed = Math.max(0, nowMs - pb.startTime);
  const tQuiet = 360;
  const tStarsEnd = tQuiet + Math.max(0, state.stars.length - 1) * pb.starDelay + pb.starFade;
  const tLinesStart = state.stars.length > 0 ? tStarsEnd + 160 : tQuiet;
  const tLinesEnd = tLinesStart + state.lines.length * pb.lineDur;
  const tCaptionStart = tLinesEnd + 180;
  const tCaptionEnd = tCaptionStart + pb.captionFade;
  const totalDur = tCaptionEnd + pb.holdEnd;
  return {
    elapsed,
    tQuiet,
    tStarsEnd,
    tLinesStart,
    tLinesEnd,
    tCaptionStart,
    tCaptionEnd,
    totalDur
  };
}

export function renderToContext(c, w, h, scale, time, isExport = false) {
  c.clearRect(0, 0, w, h);

  const bg = c.createRadialGradient(
    w * 0.5, h * 0.45, 0,
    w * 0.5, h * 0.5, Math.max(w, h) * 0.8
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
  const pb = isPlaying ? getPlaybackMetrics(performance.now()) : null;

  const starMap = new Map(state.stars.map(s => [s.id, s]));
  const sizeMul = isExport ? Math.max(0.85, Math.min(1.4, scale / 900)) : 1;

  // 星座線
  c.save();
  if (state.lineStyle === 'dashed') {
    c.setLineDash(isExport ? [6, 7] : [4, 5]);
  }

  for (let i = 0; i < state.lines.length; i++) {
    const l = state.lines[i];
    const s1 = starMap.get(l.from);
    const s2 = starMap.get(l.to);
    if (!s1 || !s2) continue;

    let lineProgress = 1;
    if (isPlaying) {
      const lineStart = pb.tLinesStart + i * state.playback.lineDur;
      lineProgress = easeInOutCubic((pb.elapsed - lineStart) / state.playback.lineDur);
      if (lineProgress <= 0) continue;
    }

    const p1 = toScreen(s1.nx, s1.ny, w, h, scale);
    const p2 = toScreen(s2.nx, s2.ny, w, h, scale);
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

      const isHoveredEraseLine = !isExport && !state.isViewMode && !isModalActive() &&
        state.mode === 'erase' && !state.isPointerDown && state.hoveredLineIndex === i;

      c.lineWidth = isHoveredEraseLine ? 2.1 : (isExport ? 1.45 : 1.15);
      c.strokeStyle = isHoveredEraseLine ? 'rgba(217, 124, 124, 0.92)' : 'rgba(220, 228, 242, 0.58)';

      c.beginPath();
      c.moveTo(startX, startY);
      c.lineTo(curX, curY);
      c.stroke();
    }
  }

  if (!isExport && !state.isViewMode && !isModalActive() && state.mode === 'connect' && state.selectedStar && state.isPointerDown) {
    const p1 = toScreen(state.selectedStar.nx, state.selectedStar.ny, w, h, scale);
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
    const p = toScreen(s.nx, s.ny, w, h, scale);

    let starAlpha = 1;
    let pulseScale = 1;
    if (isPlaying) {
      const stStart = pb.tQuiet + i * state.playback.starDelay;
      const raw = (pb.elapsed - stStart) / state.playback.starFade;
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

  // 削除モード：長押しによる一時的消しゴム範囲表示（長押し成立中のみ表示し、離したら即消える）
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
    c.arc(state.pointerPos.x, state.pointerPos.y, state.eraserRadius, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.restore();
  }

  // 動画録画中のみCanvas内に銘板文字を焼き込む
  if (!isExport && state.recorderState.recording && isPlaying) {
    const capAlpha = easeOutCubic((pb.elapsed - pb.tCaptionStart) / state.playback.captionFade);
    if (capAlpha > 0.01) {
      const title = state.name.trim();
      const story = state.story.trim();
      c.save();
      c.globalAlpha = capAlpha;
      c.textAlign = 'center';
      const maxCapW = Math.min(560, w * 0.84);
      let storyLines = [];
      if (story) {
        c.font = `400 ${Math.max(11, Math.min(13, w * 0.018))}px "Noto Sans JP", sans-serif`;
        storyLines = wrapLines(c, story, maxCapW, 3);
      }
      const lineH = 20;
      const bottomBase = h - 38;
      const storyH = storyLines.length * lineH;
      if (title) {
        const titleY = bottomBase - storyH - (storyLines.length > 0 ? 14 : 0);
        c.font = `400 ${Math.max(18, Math.min(26, w * 0.026))}px "Shippori Mincho", serif`;
        c.fillStyle = 'rgba(236, 239, 244, 0.94)';
        c.fillText(title.split('').join(' '), w / 2, titleY);
      }
      if (storyLines.length > 0) {
        c.font = `400 ${Math.max(11, Math.min(13, w * 0.018))}px "Noto Sans JP", sans-serif`;
        c.fillStyle = 'rgba(168, 178, 198, 0.82)';
        storyLines.forEach((line, idx) => {
          c.fillText(line, w / 2, bottomBase - (storyLines.length - 1 - idx) * lineH);
        });
      }
      c.restore();
    }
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

export function getSupportedVideoMime(canvas) {
  if (typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
    return null;
  }
  const candidates = [
    { mime: 'video/mp4;codecs=avc1', ext: 'mp4' },
    { mime: 'video/mp4', ext: 'mp4' },
    { mime: 'video/webm;codecs=vp9', ext: 'webm' },
    { mime: 'video/webm;codecs=vp8', ext: 'webm' },
    { mime: 'video/webm', ext: 'webm' }
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mime)) return c;
  }
  return { mime: '', ext: 'webm' };
}

export function stopPlayback(completedNormally = false, callbacks = {}) {
  const { onUpdateUI, onCaptionOpacityReset } = callbacks;
  if (!state.playback.active && !state.recorderState.recording) return;
  state.playback.active = false;
  if (onCaptionOpacityReset) onCaptionOpacityReset();

  if (state.recorderState.recording && state.recorderState.recorder) {
    state.recorderState.canceled = !completedNormally;
    if (state.recorderState.recorder.state !== 'inactive') {
      state.recorderState.recorder.stop();
    }
  }
  if (onUpdateUI) onUpdateUI();
}

export function startPlayback(canvas, withRecording = false, videoCapable = null, callbacks = {}) {
  const { onUpdateUI, onCaptionOpacityHide, onCaptionOpacityReset } = callbacks;
  if (state.playback.active) stopPlayback(false, callbacks);

  state.playback.active = true;
  state.playback.startTime = performance.now();

  if (!withRecording) {
    if (onCaptionOpacityHide) onCaptionOpacityHide();
  } else if (videoCapable) {
    try {
      const stream = canvas.captureStream(30);
      const options = videoCapable.mime ? { mimeType: videoCapable.mime } : undefined;
      const mr = new MediaRecorder(stream, options);
      state.recorderState.chunks = [];
      state.recorderState.mimeType = videoCapable.mime || mr.mimeType || 'video/webm';
      state.recorderState.ext = videoCapable.ext;
      state.recorderState.recorder = mr;
      state.recorderState.recording = true;
      state.recorderState.canceled = false;

      document.body.classList.add('recording-video');

      mr.ondataavailable = ev => {
        if (ev.data && ev.data.size > 0) state.recorderState.chunks.push(ev.data);
      };
      mr.onstop = () => {
        const wasCanceled = state.recorderState.canceled;
        const chunks = state.recorderState.chunks;
        const mime = state.recorderState.mimeType;
        const ext = state.recorderState.ext;
        state.recorderState.recording = false;
        state.recorderState.recorder = null;
        state.recorderState.chunks = [];
        document.body.classList.remove('recording-video');
        if (onCaptionOpacityReset) onCaptionOpacityReset();
        if (onUpdateUI) onUpdateUI();

        if (!wasCanceled && chunks.length > 0) {
          const blob = new Blob(chunks, { type: mime });
          const url = URL.createObjectURL(blob);
          const slug = (state.name.trim() || 'caeligraph_motion').replace(/[\\/:*?"<>|]/g, '_');
          const a = document.createElement('a');
          a.download = `${slug}.${ext}`;
          a.href = url;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 1500);
        }
      };

      mr.start(100);
    } catch (err) {
      console.warn('MediaRecorder start failed:', err);
      state.recorderState.recording = false;
      document.body.classList.remove('recording-video');
    }
  }

  if (onUpdateUI) onUpdateUI();
}
