import {
  state,
  LONG_PRESS_MS,
  DRAG_THRESHOLD_PX,
  ERASER_MOVE_THRESHOLD_PX,
  MIN_ZOOM,
  MAX_ZOOM,
  calcCelestialCoord,
  initBgStars,
  pushSnapshot,
  saveHistory,
  undo as performUndo,
  clearLongPressTimer,
  clearTransientStates,
  isModalActive,
  findStarAt,
  findLineAt,
  connectStars,
  deleteSingleLinePair,
  eraseLinesAlongStroke,
  easeOutCubic,
  getScale,
  screenToViewNorm,
  resetViewCamera,
  clampViewPan,
  setZoomAroundScreenPoint,
  cloneState,
  getDefaultSkyConfig
} from './state.js';
import {
  generateStarsFromSeed,
  buildChartShareUrl,
  loadFromUrlHash
} from './cipher.js';
import { isMp4ExportAvailable } from './mp4.js';
import {
  getPlaybackMetrics,
  renderToContext,
  generatePlateBlob,
  generateMp4VideoBlob,
  startPlayback,
  stopPlayback
} from './renderer.js';
import {
  readArchiveList,
  saveCurrentChartToArchive,
  renderArchiveList
} from './archive.js';
import {
  initTheater,
  openTheater,
  closeTheater,
  resizeTheater
} from './theater.js';

const canvas = document.getElementById('skyCanvas');
const ctx = canvas.getContext('2d');

const dock = document.getElementById('dock');
const scatterBtn = document.getElementById('scatterBtn');
const marginNote = document.getElementById('marginNote');
const nameInput = document.getElementById('constellationName');
const storyInput = document.getElementById('constellationStory');
const chartSeasonMonth = document.getElementById('chartSeasonMonth');
const chartTimeInput = document.getElementById('chartTimeInput');
const chartAltitudeInput = document.getElementById('chartAltitudeInput');
const chartAltitudeVal = document.getElementById('chartAltitudeVal');
const chartRotationInput = document.getElementById('chartRotationInput');
const chartRotationVal = document.getElementById('chartRotationVal');

const plateCaption = document.getElementById('plateCaption');
const captionTitle = document.getElementById('captionTitle');
const captionStory = document.getElementById('captionStory');
const coordRA = document.getElementById('coordRA');
const coordDec = document.getElementById('coordDec');
const starCountEl = document.getElementById('starCount');
const lineCountEl = document.getElementById('lineCount');
const undoBtn = document.getElementById('undoBtn');
const clearBtn = document.getElementById('clearBtn');

const zoomOutBtn = document.getElementById('zoomOutBtn');
const zoomResetBtn = document.getElementById('zoomResetBtn');
const zoomInBtn = document.getElementById('zoomInBtn');

const recordBtn = document.getElementById('recordBtn');
const recordBackdrop = document.getElementById('recordBackdrop');
const recordPopover = document.getElementById('recordPopover');
const closeRecordBtn = document.getElementById('closeRecordBtn');

const menuToggleBtn = document.getElementById('menuToggleBtn');
const navBackdrop = document.getElementById('navBackdrop');
const navDrawer = document.getElementById('navDrawer');
const navStudioBtn = document.getElementById('navStudioBtn');
const navArchiveBtn = document.getElementById('navArchiveBtn');
const navTheaterBtn = document.getElementById('navTheaterBtn');
const archiveCountBadge = document.getElementById('archiveCountBadge');

const archiveOverlay = document.getElementById('archiveOverlay');
const archiveContainer = document.getElementById('archiveContainer');

const theaterOverlay = document.getElementById('theaterOverlay');
const theaterCanvas = document.getElementById('theaterCanvas');
const theaterEmpty = document.getElementById('theaterEmpty');

const saveArchiveBtn = document.getElementById('saveArchiveBtn');
const saveBtnLabel = document.getElementById('saveBtnLabel');

const cipherBackdrop = document.getElementById('cipherBackdrop');
const cipherPopover = document.getElementById('cipherPopover');
const cipherInput = document.getElementById('cipherInput');

const exportModalBackdrop = document.getElementById('exportModalBackdrop');
const exportPreviewImg = document.getElementById('exportPreviewImg');
const exportPreviewVideo = document.getElementById('exportPreviewVideo');
const exportPreviewError = document.getElementById('exportPreviewError');
const exportPreviewHint = document.getElementById('exportPreviewHint');
const ratioToggle = document.getElementById('ratioToggle');
const videoRatioToggle = document.getElementById('videoRatioToggle');
const downloadPlateBtn = document.getElementById('downloadPlateBtn');
const downloadPlateLabel = document.getElementById('downloadPlateLabel');

const videoLoadingBackdrop = document.getElementById('videoLoadingBackdrop');
const videoLoadingStatus = document.getElementById('videoLoadingStatus');
const videoLoadingBar = document.getElementById('videoLoadingBar');
const videoLoadingPercent = document.getElementById('videoLoadingPercent');
const videoLoadingRatio = document.getElementById('videoLoadingRatio');
const cancelVideoGenBtn = document.getElementById('cancelVideoGenBtn');

const replayBtn = document.getElementById('replayBtn');
const replayLabel = document.getElementById('replayLabel');
const replayIcon = document.getElementById('replayIcon');
const recordVideoBtn = document.getElementById('recordVideoBtn');

initTheater(theaterOverlay, theaterCanvas, theaterEmpty);

isMp4ExportAvailable().then(supported => {
  if (!supported) {
    recordVideoBtn.style.display = 'none';
  }
});

// iPadOS / iOS Safari の UI 上ピンチ等によるページ全体拡大を徹底抑止
const blockBrowserGesture = e => e.preventDefault();
document.addEventListener('gesturestart', blockBrowserGesture, { passive: false });
document.addEventListener('gesturechange', blockBrowserGesture, { passive: false });
document.addEventListener('gestureend', blockBrowserGesture, { passive: false });

document.addEventListener('touchstart', e => {
  if (e.touches && e.touches.length > 1) {
    e.preventDefault();
  }
}, { passive: false });

document.addEventListener('touchmove', e => {
  if (e.touches && e.touches.length > 1) {
    e.preventDefault();
  }
}, { passive: false });

const activeTouches = new Map();
let pinchSession = null;
let isPanningDrag = false;
let canBlankPan = false;
let panPrevPos = { x: 0, y: 0 };

function dismissMarginNote() {
  if (state.marginNoteDismissed) return;
  state.marginNoteDismissed = true;
  marginNote.classList.add('hidden');
}

function syncDockMetric() {
  const dockRect = dock.getBoundingClientRect();
  if (dockRect.height === 0) return;
  const orbBottom = Math.max(0, state.height - dockRect.top) + 10;
  document.documentElement.style.setProperty('--orb-bottom', `${orbBottom}px`);

  const orbRect = scatterBtn.getBoundingClientRect();
  const topBound = orbRect.height > 0 ? Math.min(dockRect.top, orbRect.top) : dockRect.top;
  const offset = Math.max(0, state.height - topBound) + 16;
  document.documentElement.style.setProperty('--dock-offset', `${offset}px`);
}

function updateZoomUI() {
  zoomResetBtn.textContent = `${Math.round((state.viewZoom || 1) * 100)}%`;
}

function resize() {
  if (state.isEditingText || state.isVideoGenerating) return;
  const rect = canvas.getBoundingClientRect();
  const fallbackW = window.innerWidth || document.documentElement.clientWidth || 1024;
  const fallbackH = window.innerHeight || document.documentElement.clientHeight || 768;
  state.width = Math.max(1, rect.width || fallbackW);
  state.height = Math.max(1, rect.height || fallbackH);
  state.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.max(2, Math.round(state.width * state.dpr) & ~1);
  canvas.height = Math.max(2, Math.round(state.height * state.dpr) & ~1);
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

  if (state.bgStars.length === 0) {
    initBgStars();
  }
  updateTelemetry();
  requestAnimationFrame(syncDockMetric);
}

function updateTelemetry() {
  const norm = screenToViewNorm(state.pointerPos.x, state.pointerPos.y);
  const coord = calcCelestialCoord(norm.nx, norm.ny);
  coordRA.textContent = coord.ra;
  coordDec.textContent = coord.dec;
  starCountEl.textContent = state.stars.length;
  lineCountEl.textContent = state.lines.length;
  clearBtn.disabled = state.lines.length === 0;
  undoBtn.disabled = state.historyStack.length === 0;
}

function updateCaption() {
  const t = nameInput.value.trim();
  const s = storyInput.value.trim();
  if (!t && !s) {
    plateCaption.classList.add('empty');
    captionTitle.textContent = state.isViewMode ? '' : '銘板に名を授ける';
    captionStory.textContent = '';
  } else {
    plateCaption.classList.remove('empty');
    captionTitle.textContent = t;
    captionStory.textContent = s;
  }
}

function setGridVisible(visible) {
  state.showGrid = visible;
  document.querySelectorAll('#gridToggle .seg-btn').forEach(b => {
    b.classList.toggle('active', (b.dataset.val === 'on') === visible);
  });
}

function setLineStyleValue(styleVal) {
  state.lineStyle = styleVal;
  document.querySelectorAll('#lineStyleToggle .seg-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.val === styleVal);
  });
}

function formatRotationLabel(deg) {
  return deg > 0 ? `+${deg}°` : `${deg}°`;
}

function syncAllUiFromState() {
  nameInput.value = state.name;
  storyInput.value = state.story;
  chartSeasonMonth.value = String(state.skySeasonMonth);
  chartTimeInput.value = state.skyTime;
  chartAltitudeInput.value = String(state.skyAltitude);
  chartAltitudeVal.textContent = `${state.skyAltitude}°`;
  chartRotationInput.value = String(state.skyRotation);
  chartRotationVal.textContent = formatRotationLabel(state.skyRotation);
  setGridVisible(state.showGrid);
  setLineStyleValue(state.lineStyle);
  updateCaption();
  updateTelemetry();
  updateZoomUI();
}

function updateArchiveBadge(count = readArchiveList().length) {
  archiveCountBadge.textContent = String(count);
}

function updateCursor(isTouch) {
  if (state.isViewMode || isTouch || isModalActive()) {
    canvas.style.cursor = 'default';
    return;
  }
  if (isPanningDrag) {
    canvas.style.cursor = 'grabbing';
    return;
  }
  if (state.mode === 'pan') {
    canvas.style.cursor = 'grab';
    return;
  }
  if (state.mode === 'connect') {
    canvas.style.cursor = state.hoveredStar ? 'pointer' : 'crosshair';
  } else if (state.mode === 'erase') {
    if (state.erasePhase === 'eraser') {
      canvas.style.cursor = 'none';
    } else {
      canvas.style.cursor = state.hoveredLineIndex !== -1 ? 'pointer' : 'default';
    }
  }
}

function setMode(nextMode) {
  if (state.isViewMode) return;
  state.mode = nextMode;
  isPanningDrag = false;
  canBlankPan = false;
  clearTransientStates();
  document.querySelectorAll('[data-mode]').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === nextMode);
  });
  updateCursor(state.lastPointerType !== 'mouse');
}

function clientToCanvas(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return { x: clientX - rect.left, y: clientY - rect.top };
}

function beginPinchFromTouches() {
  clearTransientStates();
  isPanningDrag = false;
  canBlankPan = false;
  const pts = [...activeTouches.values()];
  if (pts.length < 2) return;
  const dx = pts[1].x - pts[0].x;
  const dy = pts[1].y - pts[0].y;
  pinchSession = {
    prevDist: Math.max(10, Math.hypot(dx, dy)),
    prevMidX: (pts[0].x + pts[1].x) / 2,
    prevMidY: (pts[0].y + pts[1].y) / 2
  };
}

// --- ズームコントロール ＆ ホイール ---
zoomInBtn.addEventListener('click', () => {
  if (state.isViewMode || isModalActive()) return;
  dismissMarginNote();
  setZoomAroundScreenPoint(state.viewZoom * 1.25, state.width / 2, state.height / 2);
  updateZoomUI();
  updateTelemetry();
});

zoomOutBtn.addEventListener('click', () => {
  if (state.isViewMode || isModalActive()) return;
  dismissMarginNote();
  setZoomAroundScreenPoint(state.viewZoom / 1.25, state.width / 2, state.height / 2);
  updateZoomUI();
  updateTelemetry();
});

zoomResetBtn.addEventListener('click', () => {
  if (state.isViewMode || isModalActive()) return;
  dismissMarginNote();
  resetViewCamera();
  updateZoomUI();
  updateTelemetry();
});

canvas.addEventListener('wheel', e => {
  if (state.isViewMode || isModalActive()) return;
  e.preventDefault();
  dismissMarginNote();
  const pos = clientToCanvas(e.clientX, e.clientY);
  const factor = Math.exp(-e.deltaY * 0.0014);
  const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, state.viewZoom * factor));
  setZoomAroundScreenPoint(nextZoom, pos.x, pos.y);
  updateZoomUI();
  updateTelemetry();
}, { passive: false });

// --- Pointer Events ---
canvas.addEventListener('pointerdown', e => {
  if (state.isViewMode || isModalActive()) return;

  const isTouch = (e.pointerType || 'mouse') !== 'mouse';
  const pos = clientToCanvas(e.clientX, e.clientY);

  if (isTouch) {
    e.preventDefault();
    activeTouches.set(e.pointerId, pos);
    if (activeTouches.size >= 2) {
      beginPinchFromTouches();
      updateCursor(true);
      return;
    }
    if (pinchSession) return;
  } else {
    if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      isPanningDrag = true;
      canBlankPan = false;
      panPrevPos = { x: pos.x, y: pos.y };
      clearTransientStates();
      state.activePointerId = e.pointerId;
      updateCursor(false);
      return;
    }
    if (e.button !== 0) return;
  }

  if (state.activePointerId !== null) return;

  e.preventDefault();
  dismissMarginNote();

  state.activePointerId = e.pointerId;
  state.lastPointerType = e.pointerType || 'mouse';
  state.isPointerDown = true;
  state.isPointerInside = true;
  state.didMove = false;
  canBlankPan = false;

  state.downPos = { x: pos.x, y: pos.y };
  state.prevPos = { x: pos.x, y: pos.y };
  state.pointerPos = { x: pos.x, y: pos.y };
  updateTelemetry();

  if (state.mode === 'pan') {
    isPanningDrag = true;
    panPrevPos = { x: pos.x, y: pos.y };
    state.selectedStar = null;
    updateCursor(isTouch);
    return;
  }

  const touchStarThreshold = isTouch ? 28 : 22;
  const lineHitThreshold = isTouch ? 20 : 14;

  if (state.mode === 'connect') {
    const hit = findStarAt(pos.x, pos.y, touchStarThreshold);
    state.toggledSameStarInDown = false;
    if (hit) {
      if (state.selectedStar && state.selectedStar.id === hit.id) {
        state.toggledSameStarInDown = true;
      } else if (state.selectedStar && state.selectedStar.id !== hit.id) {
        connectStars(state.selectedStar, hit);
        state.selectedStar = null;
        updateTelemetry();
      } else {
        state.selectedStar = hit;
      }
    } else {
      state.selectedStar = null;
      canBlankPan = true;
      panPrevPos = { x: pos.x, y: pos.y };
    }
  } else if (state.mode === 'erase') {
    state.erasePhase = 'pending';
    const hitIdx = findLineAt(pos.x, pos.y, lineHitThreshold);
    state.hitLineAtDown = hitIdx !== -1 ? { ...state.lines[hitIdx] } : null;
    state.eraseSnapshot = null;
    state.eraseDidMove = false;
    state.eraseDidDelete = false;

    clearLongPressTimer();
    const capturedPointerId = e.pointerId;
    state.longPressTimer = setTimeout(() => {
      state.longPressTimer = null;
      if (!state.isPointerDown || state.activePointerId !== capturedPointerId || pinchSession) return;
      if (state.mode !== 'erase' || state.erasePhase !== 'pending' || state.isViewMode || isModalActive()) return;

      state.erasePhase = 'eraser';
      state.eraserStartPos = { x: state.pointerPos.x, y: state.pointerPos.y };
      state.eraseSnapshot = cloneState();
      state.eraseDidMove = false;
      state.eraseDidDelete = false;
      state.hitLineAtDown = null;
      state.hoveredLineIndex = -1;
      updateCursor(state.lastPointerType !== 'mouse');
    }, LONG_PRESS_MS);
  }

  updateCursor(isTouch);
});

window.addEventListener('pointermove', e => {
  if (state.isViewMode || isModalActive()) {
    state.hoveredStar = null;
    state.hoveredLineIndex = -1;
    return;
  }

  const isTouch = (e.pointerType || 'mouse') !== 'mouse';
  const pos = clientToCanvas(e.clientX, e.clientY);

  if (isTouch && activeTouches.has(e.pointerId)) {
    activeTouches.set(e.pointerId, pos);
    if (pinchSession && activeTouches.size >= 2) {
      const pts = [...activeTouches.values()];
      const dx = pts[1].x - pts[0].x;
      const dy = pts[1].y - pts[0].y;
      const curDist = Math.max(10, Math.hypot(dx, dy));
      const curMidX = (pts[0].x + pts[1].x) / 2;
      const curMidY = (pts[0].y + pts[1].y) / 2;

      const s = Math.max(1, getScale() * state.viewZoom);
      state.viewPanNx -= (curMidX - pinchSession.prevMidX) / s;
      state.viewPanNy -= (curMidY - pinchSession.prevMidY) / s;
      clampViewPan();

      const nextZoom = state.viewZoom * (curDist / pinchSession.prevDist);
      setZoomAroundScreenPoint(nextZoom, curMidX, curMidY);

      pinchSession.prevDist = curDist;
      pinchSession.prevMidX = curMidX;
      pinchSession.prevMidY = curMidY;
      updateZoomUI();
      updateTelemetry();
      return;
    }
    if (pinchSession) return;
  }

  if (isPanningDrag && e.pointerId === state.activePointerId) {
    const s = Math.max(1, getScale() * state.viewZoom);
    state.viewPanNx -= (pos.x - panPrevPos.x) / s;
    state.viewPanNy -= (pos.y - panPrevPos.y) / s;
    clampViewPan();
    panPrevPos = { x: pos.x, y: pos.y };
    state.pointerPos = { x: pos.x, y: pos.y };
    updateTelemetry();
    updateCursor(isTouch);
    return;
  }

  if (isTouch && (!state.isPointerDown || e.pointerId !== state.activePointerId)) {
    return;
  }
  if (state.isPointerDown && e.pointerId !== state.activePointerId) {
    return;
  }

  state.lastPointerType = e.pointerType || 'mouse';

  if (state.isPointerDown && Math.hypot(pos.x - state.downPos.x, pos.y - state.downPos.y) > DRAG_THRESHOLD_PX) {
    state.didMove = true;
    if (canBlankPan && !isPanningDrag) {
      isPanningDrag = true;
      const s = Math.max(1, getScale() * state.viewZoom);
      state.viewPanNx -= (pos.x - panPrevPos.x) / s;
      state.viewPanNy -= (pos.y - panPrevPos.y) / s;
      clampViewPan();
      panPrevPos = { x: pos.x, y: pos.y };
      state.pointerPos = { x: pos.x, y: pos.y };
      updateTelemetry();
      updateCursor(isTouch);
      return;
    }
  }

  state.prevPos = { x: state.pointerPos.x, y: state.pointerPos.y };
  state.pointerPos = { x: pos.x, y: pos.y };
  updateTelemetry();

  if (!state.isPointerDown) {
    if (isTouch) {
      state.hoveredStar = null;
      state.hoveredLineIndex = -1;
    } else if (state.mode === 'connect') {
      state.hoveredStar = findStarAt(pos.x, pos.y, 22);
      state.hoveredLineIndex = -1;
    } else if (state.mode === 'erase') {
      state.hoveredStar = null;
      state.hoveredLineIndex = findLineAt(pos.x, pos.y, 14);
    } else {
      state.hoveredStar = null;
      state.hoveredLineIndex = -1;
    }
    updateCursor(isTouch);
    return;
  }

  if (state.mode === 'connect') {
    state.hoveredStar = isTouch ? null : findStarAt(pos.x, pos.y, 26);
    state.hoveredLineIndex = -1;
  } else if (state.mode === 'erase') {
    state.hoveredStar = null;
    state.hoveredLineIndex = -1;

    if (state.erasePhase === 'pending') {
      const movedFromDown = Math.hypot(pos.x - state.downPos.x, pos.y - state.downPos.y);
      if (movedFromDown >= DRAG_THRESHOLD_PX) {
        clearLongPressTimer();
        state.erasePhase = 'cancelled';
        state.hitLineAtDown = null;
      }
    } else if (state.erasePhase === 'eraser') {
      if (!state.eraseDidMove) {
        const movedSinceEraserStart = Math.hypot(
          pos.x - state.eraserStartPos.x,
          pos.y - state.eraserStartPos.y
        );
        if (movedSinceEraserStart >= ERASER_MOVE_THRESHOLD_PX) {
          state.eraseDidMove = true;
          if (eraseLinesAlongStroke(state.eraserStartPos, pos)) {
            updateTelemetry();
          }
        }
      } else {
        if (eraseLinesAlongStroke(state.prevPos, pos)) {
          updateTelemetry();
        }
      }
    }
  }

  updateCursor(isTouch);
});

function finishPointer(e, isCancel) {
  const isTouch = (e.pointerType || 'mouse') !== 'mouse';

  if (isTouch) {
    activeTouches.delete(e.pointerId);
    if (pinchSession) {
      if (activeTouches.size >= 2) {
        beginPinchFromTouches();
      } else if (activeTouches.size === 0) {
        pinchSession = null;
      }
      return;
    }
  }

  if (isPanningDrag && e.pointerId === state.activePointerId) {
    isPanningDrag = false;
    canBlankPan = false;
    state.activePointerId = null;
    state.isPointerDown = false;
    state.didMove = false;
    updateCursor(isTouch);
    return;
  }

  if (!state.isPointerDown || e.pointerId !== state.activePointerId) return;

  clearLongPressTimer();
  canBlankPan = false;

  const pos = clientToCanvas(e.clientX, e.clientY);
  state.pointerPos = { x: pos.x, y: pos.y };

  const curMode = state.mode;
  const didMove = state.didMove;
  const selStar = state.selectedStar;
  const toggledSame = state.toggledSameStarInDown;
  const ePhase = state.erasePhase;
  const downLineHit = state.hitLineAtDown;
  const didEraserMove = state.eraseDidMove;
  const didEraserDelete = state.eraseDidDelete;
  const eraserSnap = state.eraseSnapshot;

  state.activePointerId = null;
  state.isPointerDown = false;
  state.didMove = false;
  state.toggledSameStarInDown = false;
  state.erasePhase = 'idle';
  state.hitLineAtDown = null;
  state.eraseSnapshot = null;
  state.eraseDidMove = false;
  state.eraseDidDelete = false;

  if (!state.isViewMode && !isModalActive() && !isCancel) {
    if (curMode === 'connect') {
      if (didMove && selStar) {
        const target = findStarAt(pos.x, pos.y, isTouch ? 30 : 26);
        if (target && target.id !== selStar.id) {
          connectStars(selStar, target);
          updateTelemetry();
        }
        state.selectedStar = null;
      } else if (!didMove && toggledSame) {
        state.selectedStar = null;
      }
    } else if (curMode === 'erase') {
      if (ePhase === 'pending') {
        if (downLineHit && deleteSingleLinePair(downLineHit.from, downLineHit.to)) {
          updateTelemetry();
        }
      } else if (ePhase === 'eraser') {
        if (didEraserMove && didEraserDelete && eraserSnap) {
          pushSnapshot(eraserSnap);
          updateTelemetry();
        }
      }
    }
  } else if (isCancel) {
    state.selectedStar = null;
  }

  if (isTouch) {
    state.hoveredStar = null;
    state.hoveredLineIndex = -1;
    state.isPointerInside = false;
  } else if (!state.isViewMode && !isModalActive()) {
    if (state.mode === 'connect') {
      state.hoveredStar = findStarAt(pos.x, pos.y, 22);
      state.hoveredLineIndex = -1;
    } else if (state.mode === 'erase') {
      state.hoveredStar = null;
      state.hoveredLineIndex = findLineAt(pos.x, pos.y, 14);
    }
  }

  updateCursor(isTouch);
}

window.addEventListener('pointerup', e => finishPointer(e, false));
window.addEventListener('pointercancel', e => finishPointer(e, true));
window.addEventListener('blur', () => {
  activeTouches.clear();
  pinchSession = null;
  isPanningDrag = false;
  canBlankPan = false;
  clearTransientStates();
  state.isPointerInside = false;
  updateCursor(state.lastPointerType !== 'mouse');
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    activeTouches.clear();
    pinchSession = null;
    isPanningDrag = false;
    canBlankPan = false;
    clearTransientStates();
    state.isPointerInside = false;
  }
});

canvas.addEventListener('pointerenter', e => {
  if (e.pointerType === 'mouse') state.isPointerInside = true;
});
canvas.addEventListener('pointerleave', e => {
  if (e.pointerType === 'mouse') {
    state.isPointerInside = false;
    if (!state.isPointerDown) {
      state.hoveredStar = null;
      state.hoveredLineIndex = -1;
    }
  }
});
canvas.addEventListener('contextmenu', e => e.preventDefault());

// --- 観測再生・MP4書き出し制御 ---
function updatePlaybackControlsUI() {
  replayLabel.textContent = state.playback.active ? '停止' : '観測再生';
  replayIcon.innerHTML = state.playback.active
    ? '<rect x="4" y="4" width="8" height="8"/>'
    : '<path d="M5 3.5l7 4.5-7 4.5z"/>';
  recordVideoBtn.disabled = state.isVideoGenerating;
  replayBtn.disabled = state.isVideoGenerating;
}

const playbackCallbacks = {
  onUpdateUI: updatePlaybackControlsUI,
  onCaptionOpacityHide: () => { plateCaption.style.opacity = '0'; },
  onCaptionOpacityReset: () => { plateCaption.style.opacity = ''; }
};

replayBtn.addEventListener('click', () => {
  if (state.isVideoGenerating) return;
  if (state.playback.active) stopPlayback(false, playbackCallbacks);
  else startPlayback(playbackCallbacks);
});

function triggerBlobDownload(blobUrl, filename) {
  const link = document.createElement('a');
  link.download = filename;
  link.href = blobUrl;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

async function runMp4Generation(ratioKey) {
  if (state.isVideoGenerating) return null;

  if (state.playback.active) {
    stopPlayback(false, playbackCallbacks);
  }

  const controller = new AbortController();
  state.isVideoGenerating = true;
  state.videoAbortController = controller;
  updatePlaybackControlsUI();

  videoLoadingBar.style.width = '0%';
  videoLoadingPercent.textContent = '0%';
  videoLoadingRatio.textContent = `${ratioKey} MP4`;
  videoLoadingStatus.textContent = '天球のフレームを準備しています…';
  videoLoadingBackdrop.classList.add('open');

  try {
    const blob = await generateMp4VideoBlob(ratioKey, {
      signal: controller.signal,
      onProgress: (ratio, stage) => {
        const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
        videoLoadingBar.style.width = `${pct}%`;
        videoLoadingPercent.textContent = `${pct}%`;
        if (stage === 'preparing') {
          videoLoadingStatus.textContent = '天球のフレームを準備しています…';
        } else if (stage === 'encoding') {
          videoLoadingStatus.textContent = 'フレームをMP4へ変換しています…';
        } else if (stage === 'muxing') {
          videoLoadingStatus.textContent = 'MP4コンテナを仕上げています…';
        } else if (stage === 'done') {
          videoLoadingStatus.textContent = 'MP4動画が完成しました';
        }
      }
    });
    return blob;
  } finally {
    state.isVideoGenerating = false;
    state.videoAbortController = null;
    videoLoadingBackdrop.classList.remove('open');
    updatePlaybackControlsUI();
  }
}

cancelVideoGenBtn.addEventListener('click', () => {
  if (state.videoAbortController) {
    state.videoAbortController.abort();
  }
});

recordVideoBtn.addEventListener('click', async () => {
  if (state.isVideoGenerating) return;
  try {
    const ratioKey = state.videoRatio || '9:16';
    const blob = await runMp4Generation(ratioKey);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const slug = (state.name.trim() || 'caeligraph_motion').replace(/[\\/:*?"<>|]/g, '_');
    triggerBlobDownload(url, `${slug}_${ratioKey.replace(':', 'x')}.mp4`);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    console.warn('MP4 generation failed:', err);
    window.alert('お使いのブラウザではMP4動画の書き出しに対応していません。Chrome / Edge / Safari 等の最新ブラウザでお試しください。');
  }
});

// --- 統一画面遷移（ハンバーガーメニュー経由） ---
function syncNavActiveItem(screen) {
  navStudioBtn.classList.toggle('active', screen === 'studio');
  navArchiveBtn.classList.toggle('active', screen === 'archive');
  navTheaterBtn.classList.toggle('active', screen === 'theater');
}

function openNavMenu() {
  if (state.isViewMode || state.isVideoGenerating) return;
  dismissMarginNote();
  clearTransientStates();
  closeRecordPopover();
  closeCipherPopover();
  closeExportModal();
  state.isNavMenuOpen = true;
  navBackdrop.classList.add('open');
  navDrawer.classList.add('open');
  menuToggleBtn.setAttribute('aria-expanded', 'true');
  const currentScreen = state.isArchiveOpen ? 'archive' : (state.isTheaterOpen ? 'theater' : 'studio');
  syncNavActiveItem(currentScreen);
  updateArchiveBadge();
}

function closeNavMenu() {
  state.isNavMenuOpen = false;
  navBackdrop.classList.remove('open');
  navDrawer.classList.remove('open');
  menuToggleBtn.setAttribute('aria-expanded', 'false');
}

function refreshArchiveOverlay() {
  renderArchiveList(archiveContainer, {
    onBadgeUpdate: updateArchiveBadge,
    onEdit: () => {
      syncAllUiFromState();
      switchScreen('studio');
      if (state.isViewMode) toggleViewMode(false);
      setMode('connect');
    },
    onView: () => {
      syncAllUiFromState();
      switchScreen('studio');
      toggleViewMode(true);
    },
    onExport: () => {
      syncAllUiFromState();
      switchScreen('studio');
      if (state.isViewMode) toggleViewMode(false);
      openExportModal();
    }
  });
}

function switchScreen(target) {
  closeNavMenu();
  closeRecordPopover();
  closeCipherPopover();
  closeExportModal();
  clearTransientStates();

  if (target !== 'archive' && state.isArchiveOpen) {
    state.isArchiveOpen = false;
    archiveOverlay.classList.remove('open');
  }

  if (target !== 'theater' && state.isTheaterOpen) {
    closeTheater();
  }

  if (target === 'archive') {
    state.isArchiveOpen = true;
    archiveOverlay.classList.add('open');
    refreshArchiveOverlay();
  } else if (target === 'theater') {
    openTheater();
  }

  syncNavActiveItem(target);
  updateCursor(state.lastPointerType !== 'mouse');
}

menuToggleBtn.addEventListener('click', () => {
  if (state.isNavMenuOpen) closeNavMenu();
  else openNavMenu();
});
navBackdrop.addEventListener('click', closeNavMenu);
navStudioBtn.addEventListener('click', () => switchScreen('studio'));
navArchiveBtn.addEventListener('click', () => switchScreen('archive'));
navTheaterBtn.addEventListener('click', () => switchScreen('theater'));

saveArchiveBtn.addEventListener('click', () => {
  dismissMarginNote();
  if (saveCurrentChartToArchive(updateArchiveBadge)) {
    saveBtnLabel.textContent = '記録しました';
    saveArchiveBtn.classList.add('save-flash');
    clearTimeout(saveArchiveBtn._timer);
    saveArchiveBtn._timer = setTimeout(() => {
      saveBtnLabel.textContent = '保存';
      saveArchiveBtn.classList.remove('save-flash');
    }, 1800);
  }
});

// --- ツール・記録・言霊・補助・設定イベント ---
document.querySelectorAll('[data-mode]').forEach(btn => {
  btn.addEventListener('click', () => {
    dismissMarginNote();
    setMode(btn.dataset.mode);
  });
});

function openRecordPopover(focusTitle = false) {
  if (state.isViewMode || state.isVideoGenerating) return;
  dismissMarginNote();
  clearTransientStates();
  closeNavMenu();
  closeCipherPopover();
  state.isRecordOpen = true;
  recordBackdrop.classList.add('open');
  recordPopover.classList.add('open');
  recordBtn.classList.add('active');
  if (focusTitle) {
    setTimeout(() => nameInput.focus(), 50);
  }
}

function closeRecordPopover() {
  state.isRecordOpen = false;
  recordBackdrop.classList.remove('open');
  recordPopover.classList.remove('open');
  recordBtn.classList.remove('active');
  nameInput.blur();
  storyInput.blur();
  chartTimeInput.blur();
}

recordBtn.addEventListener('click', () => {
  if (state.isRecordOpen) closeRecordPopover();
  else openRecordPopover(false);
});
closeRecordBtn.addEventListener('click', closeRecordPopover);
recordBackdrop.addEventListener('click', closeRecordPopover);

function openCipherPopover() {
  if (state.isViewMode || state.isVideoGenerating) return;
  dismissMarginNote();
  clearTransientStates();
  closeNavMenu();
  closeRecordPopover();
  state.isCipherOpen = true;
  cipherInput.value = '';
  cipherBackdrop.classList.add('open');
  cipherPopover.classList.add('open');
  setTimeout(() => cipherInput.focus(), 40);
}

function closeCipherPopover() {
  state.isCipherOpen = false;
  cipherBackdrop.classList.remove('open');
  cipherPopover.classList.remove('open');
  cipherInput.value = '';
  cipherInput.blur();
}

scatterBtn.addEventListener('click', openCipherPopover);
document.getElementById('closeCipherBtn').addEventListener('click', closeCipherPopover);
cipherBackdrop.addEventListener('click', closeCipherPopover);

document.getElementById('summonCipherBtn').addEventListener('click', () => {
  const val = cipherInput.value.trim();
  if (!val) {
    cipherInput.focus();
    return;
  }
  if (generateStarsFromSeed(val)) {
    syncAllUiFromState();
    setMode('connect');
  }
  closeCipherPopover();
});

cipherInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    document.getElementById('summonCipherBtn').click();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeCipherPopover();
  }
});

document.getElementById('randomScatterBtn').addEventListener('click', () => {
  const randomSeed = `RND-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  if (generateStarsFromSeed(randomSeed)) {
    syncAllUiFromState();
    setMode('connect');
  }
  closeCipherPopover();
});

undoBtn.addEventListener('click', () => {
  if (performUndo()) {
    syncAllUiFromState();
  }
});

clearBtn.addEventListener('click', () => {
  if (state.isViewMode || state.lines.length === 0) return;
  dismissMarginNote();
  saveHistory();
  state.lines = [];
  clearTransientStates();
  updateTelemetry();
});

document.querySelectorAll('#gridToggle .seg-btn').forEach(btn => {
  btn.addEventListener('click', () => setGridVisible(btn.dataset.val === 'on'));
});

document.querySelectorAll('#lineStyleToggle .seg-btn').forEach(btn => {
  btn.addEventListener('click', () => setLineStyleValue(btn.dataset.val));
});

nameInput.addEventListener('input', () => {
  state.name = nameInput.value;
  updateCaption();
});

storyInput.addEventListener('input', () => {
  state.story = storyInput.value;
  updateCaption();
});

chartSeasonMonth.addEventListener('change', () => {
  state.skySeasonMonth = Math.max(1, Math.min(12, Number(chartSeasonMonth.value) || 1));
});

const onChartTimeChange = () => {
  if (/^\d{2}:\d{2}$/.test(chartTimeInput.value)) {
    state.skyTime = chartTimeInput.value;
  }
};
chartTimeInput.addEventListener('input', onChartTimeChange);
chartTimeInput.addEventListener('change', onChartTimeChange);

chartAltitudeInput.addEventListener('input', () => {
  const alt = Math.max(15, Math.min(85, Number(chartAltitudeInput.value) || 55));
  state.skyAltitude = alt;
  chartAltitudeVal.textContent = `${alt}°`;
});

chartRotationInput.addEventListener('input', () => {
  const rot = Math.max(-180, Math.min(180, Math.round(Number(chartRotationInput.value) || 0)));
  state.skyRotation = rot;
  chartRotationVal.textContent = formatRotationLabel(rot);
});

plateCaption.addEventListener('click', () => {
  if (state.isViewMode || isModalActive()) return;
  openRecordPopover(true);
});

plateCaption.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    plateCaption.click();
  }
});

[nameInput, storyInput, cipherInput].forEach(el => {
  el.addEventListener('focus', () => {
    state.isEditingText = true;
    document.body.classList.add('editing-text');
  });
  el.addEventListener('blur', () => {
    state.isEditingText = false;
    document.body.classList.remove('editing-text');
    window.scrollTo(0, 0);
    setTimeout(resize, 120);
  });
});

[chartTimeInput, chartSeasonMonth].forEach(el => {
  el.addEventListener('blur', () => window.scrollTo(0, 0));
});

function toggleViewMode(force) {
  const next = force !== undefined ? force : !state.isViewMode;
  state.isViewMode = next;
  document.body.classList.toggle('view-mode', state.isViewMode);

  if (state.isViewMode) {
    dismissMarginNote();
    closeNavMenu();
    closeRecordPopover();
    closeCipherPopover();
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    clearTransientStates();
    state.isPointerInside = false;
  } else {
    stopPlayback(false, playbackCallbacks);
  }
  updateCaption();
  updateCursor(state.lastPointerType !== 'mouse');
}

document.getElementById('viewBtn').addEventListener('click', () => toggleViewMode(true));
document.getElementById('exitViewBtn').addEventListener('click', () => toggleViewMode(false));

// --- 書き出しプレビュー＆共有モーダル ---
function revokeExportUrls() {
  if (state.currentPreviewUrl) {
    URL.revokeObjectURL(state.currentPreviewUrl);
    state.currentPreviewUrl = null;
  }
  state.currentPreviewBlob = null;

  if (state.currentVideoUrl) {
    URL.revokeObjectURL(state.currentVideoUrl);
    state.currentVideoUrl = null;
  }
  state.currentVideoBlob = null;
  state.currentVideoRatioCache = null;
}

function syncExportModalUI() {
  const isVideo = state.exportKind === 'video';

  document.querySelectorAll('#exportKindToggle .seg-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.kind === state.exportKind);
  });

  ratioToggle.style.display = isVideo ? 'none' : 'flex';
  videoRatioToggle.style.display = isVideo ? 'flex' : 'none';

  document.querySelectorAll('#ratioToggle .seg-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.ratio === state.exportRatio);
  });
  document.querySelectorAll('#videoRatioToggle .seg-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.ratio === state.videoRatio);
  });

  downloadPlateLabel.textContent = isVideo ? '動画を保存 (MP4)' : '画像を保存';
  exportPreviewHint.textContent = isVideo
    ? 'MP4形式で生成されました（再生・保存・SNS共有できます）'
    : '画像は長押し／右クリックからも保存できます';
}

function showPreviewError(msg) {
  exportPreviewImg.style.display = 'none';
  exportPreviewVideo.pause();
  exportPreviewVideo.style.display = 'none';
  exportPreviewError.textContent = msg;
  exportPreviewError.style.display = 'block';
  downloadPlateBtn.disabled = true;
}

function refreshExportPreview() {
  exportPreviewError.style.display = 'none';
  exportPreviewVideo.pause();
  exportPreviewVideo.style.display = 'none';
  exportPreviewImg.style.display = 'block';
  downloadPlateBtn.disabled = false;

  generatePlateBlob(state.exportRatio, blob => {
    if (!blob || !state.isExportModalOpen || state.exportKind !== 'image') return;
    if (state.currentPreviewUrl) URL.revokeObjectURL(state.currentPreviewUrl);
    state.currentPreviewBlob = blob;
    state.currentPreviewUrl = URL.createObjectURL(blob);
    exportPreviewImg.src = state.currentPreviewUrl;
  });
}

async function refreshVideoPreview() {
  const ratioKey = state.videoRatio || '9:16';

  if (state.currentVideoUrl && state.currentVideoRatioCache === ratioKey) {
    exportPreviewError.style.display = 'none';
    exportPreviewImg.style.display = 'none';
    exportPreviewVideo.style.display = 'block';
    exportPreviewVideo.src = state.currentVideoUrl;
    exportPreviewVideo.play().catch(() => {});
    downloadPlateBtn.disabled = false;
    return;
  }

  exportPreviewImg.style.display = 'none';
  exportPreviewVideo.pause();
  exportPreviewVideo.style.display = 'none';
  exportPreviewError.style.display = 'none';
  downloadPlateBtn.disabled = true;

  try {
    const blob = await runMp4Generation(ratioKey);
    if (!blob || !state.isExportModalOpen || state.exportKind !== 'video') return;
    if (state.currentVideoUrl) URL.revokeObjectURL(state.currentVideoUrl);
    state.currentVideoBlob = blob;
    state.currentVideoUrl = URL.createObjectURL(blob);
    state.currentVideoRatioCache = ratioKey;

    exportPreviewError.style.display = 'none';
    exportPreviewImg.style.display = 'none';
    exportPreviewVideo.style.display = 'block';
    exportPreviewVideo.src = state.currentVideoUrl;
    exportPreviewVideo.play().catch(() => {});
    downloadPlateBtn.disabled = false;
  } catch (err) {
    if (!state.isExportModalOpen || state.exportKind !== 'video') return;
    if (err && err.name === 'AbortError') {
      showPreviewError('動画の変換を中断しました。上の比率ボタンから再度生成できます。');
      return;
    }
    console.warn('Video preview generation failed:', err);
    showPreviewError('お使いのブラウザはMP4動画の書き出しに対応していません。Chrome / Edge / Safari 等の最新ブラウザでお試しください。');
  }
}

function openExportModal() {
  if (state.isVideoGenerating) return;
  dismissMarginNote();
  clearTransientStates();
  closeNavMenu();
  closeRecordPopover();
  closeCipherPopover();
  revokeExportUrls();

  state.isExportModalOpen = true;
  exportModalBackdrop.classList.add('open');
  syncExportModalUI();

  if (state.exportKind === 'video') {
    refreshVideoPreview();
  } else {
    refreshExportPreview();
  }
}

function closeExportModal() {
  if (state.isVideoGenerating) return;
  state.isExportModalOpen = false;
  exportModalBackdrop.classList.remove('open');
  exportPreviewImg.removeAttribute('src');
  exportPreviewVideo.pause();
  exportPreviewVideo.removeAttribute('src');
  exportPreviewVideo.load();
  exportPreviewError.style.display = 'none';
  downloadPlateBtn.disabled = false;
  revokeExportUrls();
}

document.getElementById('exportBtn').addEventListener('click', openExportModal);
document.getElementById('closeExportModalBtn').addEventListener('click', closeExportModal);
exportModalBackdrop.addEventListener('click', e => {
  if (e.target === exportModalBackdrop) closeExportModal();
});

document.querySelectorAll('#exportKindToggle .seg-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (state.isVideoGenerating) return;
    const nextKind = btn.dataset.kind;
    if (nextKind === state.exportKind) return;
    state.exportKind = nextKind;
    syncExportModalUI();
    if (state.exportKind === 'video') {
      refreshVideoPreview();
    } else {
      refreshExportPreview();
    }
  });
});

document.querySelectorAll('#ratioToggle .seg-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    state.exportRatio = btn.dataset.ratio;
    syncExportModalUI();
    refreshExportPreview();
  });
});

document.querySelectorAll('#videoRatioToggle .seg-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (state.isVideoGenerating) return;
    state.videoRatio = btn.dataset.ratio;
    syncExportModalUI();
    refreshVideoPreview();
  });
});

downloadPlateBtn.addEventListener('click', () => {
  if (state.exportKind === 'video') {
    if (!state.currentVideoUrl) return;
    const slug = (state.name.trim() || 'caeligraph_motion').replace(/[\\/:*?"<>|]/g, '_');
    triggerBlobDownload(state.currentVideoUrl, `${slug}_${state.videoRatio.replace(':', 'x')}.mp4`);
    return;
  }

  if (!state.currentPreviewUrl) return;
  const slug = (state.name.trim() || 'caeligraph_chart').replace(/[\\/:*?"<>|]/g, '_');
  triggerBlobDownload(state.currentPreviewUrl, `${slug}_${state.exportRatio.replace(':', 'x')}.png`);
});

const nativeShareBtn = document.getElementById('nativeShareBtn');
const nativeShareLabel = document.getElementById('nativeShareLabel');
nativeShareBtn.addEventListener('click', async () => {
  const title = state.name.trim() || 'CAELIGRAPH — 天球製図室';
  const shareUrl = buildChartShareUrl(false);
  const text = `${title}\n#天球製図室 #Caeligraph #この星を繋いで`;

  if (navigator.share) {
    try {
      const slug = title.replace(/[\\/:*?"<>|]/g, '_');
      if (state.exportKind === 'video' && state.currentVideoBlob && navigator.canShare) {
        const videoFile = new File([state.currentVideoBlob], `${slug}.mp4`, { type: 'video/mp4' });
        if (navigator.canShare({ files: [videoFile] })) {
          await navigator.share({ title, text, files: [videoFile] });
          return;
        }
      } else if (state.exportKind === 'image' && state.currentPreviewBlob && navigator.canShare) {
        const imgFile = new File([state.currentPreviewBlob], `${slug}.png`, { type: 'image/png' });
        if (navigator.canShare({ files: [imgFile] })) {
          await navigator.share({ title, text, files: [imgFile], url: shareUrl });
          return;
        }
      }
      await navigator.share({ title, text, url: shareUrl });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }

  copyTextWithFeedback(shareUrl, nativeShareLabel, 'SNSへ共有 / 送る', 'URLを複写しました');
});

async function copyTextWithFeedback(text, labelEl, origText, doneText) {
  let copied = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch (_) {}

  if (!copied) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      copied = document.execCommand('copy');
    } catch (_) {}
    document.body.removeChild(ta);
  }

  if (copied) {
    labelEl.textContent = doneText;
    clearTimeout(labelEl._timer);
    labelEl._timer = setTimeout(() => {
      labelEl.textContent = origText;
    }, 1800);
  }
}

const copyChartUrlBtn = document.getElementById('copyChartUrlBtn');
const copyChartUrlLabel = document.getElementById('copyChartUrlLabel');
copyChartUrlBtn.addEventListener('click', () => {
  const url = buildChartShareUrl(false);
  copyTextWithFeedback(url, copyChartUrlLabel, '星図URLをコピー', '複写しました');
});

const copyChallengeUrlBtn = document.getElementById('copyChallengeUrlBtn');
const copyChallengeUrlLabel = document.getElementById('copyChallengeUrlLabel');
copyChallengeUrlBtn.addEventListener('click', () => {
  const url = buildChartShareUrl(true);
  copyTextWithFeedback(url, copyChallengeUrlLabel, 'お題URLをコピー（線なし）', 'お題を複写しました');
});

// --- キーボードショートカット ---
window.addEventListener('keydown', e => {
  if (state.isVideoGenerating) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (state.videoAbortController) state.videoAbortController.abort();
    }
    return;
  }

  if (state.isExportModalOpen) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeExportModal();
    }
    return;
  }

  if (state.isCipherOpen) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeCipherPopover();
    }
    return;
  }

  if (state.isRecordOpen) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeRecordPopover();
    }
    return;
  }

  if (state.isNavMenuOpen) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeNavMenu();
    }
    return;
  }

  if (state.isArchiveOpen || state.isTheaterOpen) {
    return;
  }

  if (document.activeElement === nameInput || document.activeElement === storyInput) return;

  if (state.isViewMode) {
    if (e.key.toLowerCase() === 'h' || e.key === 'Escape') {
      toggleViewMode(false);
    }
    return;
  }

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (performUndo()) {
      syncAllUiFromState();
    }
  } else if (e.key === '1') {
    dismissMarginNote();
    setMode('connect');
  } else if (e.key === '2') {
    dismissMarginNote();
    setMode('erase');
  } else if (e.key === '3') {
    dismissMarginNote();
    setMode('pan');
  } else if (e.key.toLowerCase() === 'h') {
    toggleViewMode(true);
  } else if (e.key === '0') {
    resetViewCamera();
    updateZoomUI();
    updateTelemetry();
  } else if (e.key === 'Escape') {
    clearTransientStates();
    updateCursor(state.lastPointerType !== 'mouse');
  }
});

// --- 初期化 ＆ メインループ ---
function initInitialChart() {
  state.stars = [];
  state.lines = [];
  state.nextId = 1;
  state.currentSavedId = null;
  resetViewCamera();

  const initialStars = [
    { nx: -0.22, ny: -0.05, size: 3.6, color: '#9ec5ff' },
    { nx: -0.09, ny: -0.08, size: 3.6, color: '#f2f6ff' },
    { nx:  0.03, ny: -0.02, size: 5.2, color: '#f2f6ff' },
    { nx:  0.00, ny:  0.14, size: 3.6, color: '#ffe7ba' },
    { nx:  0.14, ny: -0.13, size: 3.6, color: '#f2f6ff' },
    { nx:  0.25, ny: -0.19, size: 5.2, color: '#ffe7ba' }
  ];
  initialStars.forEach(s => state.stars.push({ id: state.nextId++, ...s }));
  state.lines = [
    { from: 1, to: 2 },
    { from: 2, to: 3 },
    { from: 3, to: 4 },
    { from: 3, to: 5 }
  ];
  const defSky = getDefaultSkyConfig();
  state.isolatedGuideMode = 'isolated';
  state.name = '白鳥の片翼';
  state.story = '真夜中、観測窓の隅で最後の一星が結ばれるのを待っている。';
  state.skySeasonMonth = defSky.seasonMonth;
  state.skyTime = defSky.time;
  state.skyAltitude = defSky.altitude;
  state.skyRotation = defSky.rotation;
  syncAllUiFromState();
  setMode('connect');
}

function applyHashLoadResult() {
  const res = loadFromUrlHash();
  if (!res.loaded) return false;

  switchScreen('studio');
  syncAllUiFromState();
  if (!res.isChallenge) {
    dismissMarginNote();
    toggleViewMode(true);
  } else {
    toggleViewMode(false);
    setMode('connect');
    marginNote.textContent = 'この星群に線を結び、あなただけの星座を編み上げてください';
    state.marginNoteDismissed = false;
    marginNote.classList.remove('hidden');
  }
  return true;
}

function loop() {
  state.frame++;

  if (!state.isArchiveOpen && !state.isTheaterOpen && !state.isVideoGenerating) {
    if (state.width <= 0 || state.height <= 0 || canvas.width <= 0 || canvas.height <= 0) {
      resize();
    }
    if (state.bgStars.length === 0) {
      initBgStars();
    }

    if (state.playback.active) {
      const pb = getPlaybackMetrics(performance.now());
      const capAlpha = easeOutCubic((pb.elapsed - pb.tCaptionStart) / state.playback.captionFade);
      plateCaption.style.opacity = String(capAlpha);
      if (pb.elapsed >= pb.totalDur) {
        stopPlayback(true, playbackCallbacks);
      }
    }

    renderToContext(ctx, state.width, state.height, getScale(), state.frame, false);
  }

  requestAnimationFrame(loop);
}

if (window.ResizeObserver) {
  new ResizeObserver(syncDockMetric).observe(dock);
  new ResizeObserver(syncDockMetric).observe(scatterBtn);
}
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(syncDockMetric);
}

window.addEventListener('resize', () => {
  resize();
  if (state.isArchiveOpen) refreshArchiveOverlay();
  if (state.isTheaterOpen) resizeTheater();
});
window.addEventListener('orientationchange', () => {
  setTimeout(() => {
    resize();
    if (state.isTheaterOpen) resizeTheater();
  }, 150);
});
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => {
    resize();
    if (state.isTheaterOpen) resizeTheater();
  });
}
window.addEventListener('hashchange', () => {
  applyHashLoadResult();
});

resize();
updateArchiveBadge();
state.pointerPos = { x: state.width / 2, y: state.height / 2 };
if (!applyHashLoadResult()) {
  initInitialChart();
}
loop();
