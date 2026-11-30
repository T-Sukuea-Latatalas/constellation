import {
  state,
  LONG_PRESS_MS,
  DRAG_THRESHOLD_PX,
  ERASER_MOVE_THRESHOLD_PX,
  calcCelestialCoord,
  initBgStars,
  cloneState,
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
  toNorm
} from './state.js';
import {
  generateStarsFromSeed,
  buildChartShareUrl,
  loadFromUrlHash
} from './cipher.js';
import {
  getPlaybackMetrics,
  renderToContext,
  generatePlateBlob,
  getSupportedVideoMime,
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
const plateCaption = document.getElementById('plateCaption');
const captionTitle = document.getElementById('captionTitle');
const captionStory = document.getElementById('captionStory');
const coordRA = document.getElementById('coordRA');
const coordDec = document.getElementById('coordDec');
const starCountEl = document.getElementById('starCount');
const lineCountEl = document.getElementById('lineCount');
const undoBtn = document.getElementById('undoBtn');
const clearBtn = document.getElementById('clearBtn');
const eraserOptionsBar = document.getElementById('eraserOptionsBar');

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
const replayBtn = document.getElementById('replayBtn');
const replayLabel = document.getElementById('replayLabel');
const replayIcon = document.getElementById('replayIcon');
const recordVideoBtn = document.getElementById('recordVideoBtn');
const recordLabel = document.getElementById('recordLabel');

initTheater(theaterOverlay, theaterCanvas, theaterEmpty);

const videoCapable = getSupportedVideoMime(canvas);
if (videoCapable) {
  recordVideoBtn.style.display = 'inline-flex';
}

function dismissMarginNote() {
  if (state.marginNoteDismissed) return;
  state.marginNoteDismissed = true;
  marginNote.classList.add('hidden');
}

function syncDockMetric() {
  const dockRect = dock.getBoundingClientRect();
  const orbRect = scatterBtn.getBoundingClientRect();
  if (dockRect.height === 0) return;
  const topEdge = Math.min(dockRect.top, orbRect.top || dockRect.top);
  const offset = Math.max(0, state.height - topEdge) + 18;
  document.documentElement.style.setProperty('--dock-offset', `${offset}px`);
}

function resize() {
  if (state.isEditingText || state.recorderState.recording) return;
  const rect = canvas.getBoundingClientRect();
  state.width = rect.width || window.innerWidth;
  state.height = rect.height || window.innerHeight;
  state.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.round(state.width * state.dpr) & ~1;
  canvas.height = Math.round(state.height * state.dpr) & ~1;
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

  if (state.bgStars.length === 0) {
    initBgStars();
  }
  updateTelemetry();
  requestAnimationFrame(syncDockMetric);
}

function updateTelemetry() {
  const norm = toNorm(state.pointerPos.x, state.pointerPos.y);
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

function syncAllUiFromState() {
  nameInput.value = state.name;
  storyInput.value = state.story;
  setGridVisible(state.showGrid);
  setLineStyleValue(state.lineStyle);
  updateCaption();
  updateTelemetry();
}

function updateArchiveBadge(count = readArchiveList().length) {
  archiveCountBadge.textContent = String(count);
}

function syncOptionBarEmphasis() {
  eraserOptionsBar.classList.toggle('muted', state.mode !== 'erase');
}

function updateCursor(isTouch) {
  if (state.isViewMode || isTouch || isModalActive()) {
    canvas.style.cursor = 'default';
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
  clearTransientStates();
  document.querySelectorAll('[data-mode]').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === nextMode);
  });
  syncOptionBarEmphasis();
  updateCursor(state.lastPointerType !== 'mouse');
}

function clientToCanvas(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return { x: clientX - rect.left, y: clientY - rect.top };
}

// --- Pointer Events ---
canvas.addEventListener('pointerdown', e => {
  if (state.isViewMode || isModalActive()) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (state.activePointerId !== null) return;

  e.preventDefault();
  dismissMarginNote();

  const isTouch = (e.pointerType || 'mouse') !== 'mouse';
  const pos = clientToCanvas(e.clientX, e.clientY);

  state.activePointerId = e.pointerId;
  state.lastPointerType = e.pointerType || 'mouse';
  state.isPointerDown = true;
  state.isPointerInside = true;
  state.didMove = false;

  state.downPos = { x: pos.x, y: pos.y };
  state.prevPos = { x: pos.x, y: pos.y };
  state.pointerPos = { x: pos.x, y: pos.y };
  updateTelemetry();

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
    }
  } else if (state.mode === 'erase') {
    // タップ対象となる最も近い線1本を記録（星そのものは消さない）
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
      if (!state.isPointerDown || state.activePointerId !== capturedPointerId) return;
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

  if (e.pointerType !== 'mouse' && (!state.isPointerDown || e.pointerId !== state.activePointerId)) {
    return;
  }
  if (state.isPointerDown && e.pointerId !== state.activePointerId) {
    return;
  }

  const pos = clientToCanvas(e.clientX, e.clientY);
  const isTouch = (e.pointerType || 'mouse') !== 'mouse';
  state.lastPointerType = e.pointerType || 'mouse';

  if (state.isPointerDown && Math.hypot(pos.x - state.downPos.x, pos.y - state.downPos.y) > DRAG_THRESHOLD_PX) {
    state.didMove = true;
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
        // 長押し成立前にドラッグされた場合は誤削除防止のためキャンセル扱い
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
  if (!state.isPointerDown || e.pointerId !== state.activePointerId) return;

  clearLongPressTimer();

  const isTouch = (e.pointerType || 'mouse') !== 'mouse';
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
        // タップ：ヒットした線1本だけを削除（星は残す）
        if (downLineHit && deleteSingleLinePair(downLineHit.from, downLineHit.to)) {
          updateTelemetry();
        }
      } else if (ePhase === 'eraser') {
        // 長押し＋ドラッグ：実際に動かして線が消えた時のみ1ストロークとして履歴保存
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
  clearTransientStates();
  state.isPointerInside = false;
  updateCursor(state.lastPointerType !== 'mouse');
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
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

// --- 観測再生・動画制御 ---
function updatePlaybackControlsUI() {
  replayLabel.textContent = state.playback.active ? '停止' : '観測再生';
  replayIcon.innerHTML = state.playback.active
    ? '<rect x="4" y="4" width="8" height="8"/>'
    : '<path d="M5 3.5l7 4.5-7 4.5z"/>';
  recordVideoBtn.classList.toggle('recording', state.recorderState.recording);
  recordLabel.textContent = state.recorderState.recording ? '記録中…' : '動画保存';
  replayBtn.disabled = state.recorderState.recording;
}

const playbackCallbacks = {
  onUpdateUI: updatePlaybackControlsUI,
  onCaptionOpacityHide: () => { plateCaption.style.opacity = '0'; },
  onCaptionOpacityReset: () => { plateCaption.style.opacity = ''; }
};

replayBtn.addEventListener('click', () => {
  if (state.playback.active) stopPlayback(false, playbackCallbacks);
  else startPlayback(canvas, false, videoCapable, playbackCallbacks);
});

recordVideoBtn.addEventListener('click', () => {
  if (state.recorderState.recording) stopPlayback(false, playbackCallbacks);
  else startPlayback(canvas, true, videoCapable, playbackCallbacks);
});

// --- 統一画面遷移（ハンバーガーメニュー経由） ---
function syncNavActiveItem(screen) {
  navStudioBtn.classList.toggle('active', screen === 'studio');
  navArchiveBtn.classList.toggle('active', screen === 'archive');
  navTheaterBtn.classList.toggle('active', screen === 'theater');
}

function openNavMenu() {
  if (state.isViewMode) return;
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

document.querySelectorAll('#eraserGroup .eraser-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    dismissMarginNote();
    document.querySelectorAll('#eraserGroup .eraser-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.eraserRadius = parseFloat(btn.dataset.radius);
  });
});

// 製図の記録ポップオーバー（ツールバーの「記録」ボタン／銘板タップ）
function openRecordPopover(focusTitle = false) {
  if (state.isViewMode) return;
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
}

recordBtn.addEventListener('click', () => {
  if (state.isRecordOpen) closeRecordPopover();
  else openRecordPopover(false);
});
closeRecordBtn.addEventListener('click', closeRecordPopover);
recordBackdrop.addEventListener('click', closeRecordPopover);

function openCipherPopover() {
  if (state.isViewMode) return;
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
function refreshExportPreview() {
  generatePlateBlob(state.exportRatio, blob => {
    if (!blob) return;
    if (state.currentPreviewUrl) URL.revokeObjectURL(state.currentPreviewUrl);
    state.currentPreviewBlob = blob;
    state.currentPreviewUrl = URL.createObjectURL(blob);
    exportPreviewImg.src = state.currentPreviewUrl;
  });
}

function openExportModal() {
  dismissMarginNote();
  clearTransientStates();
  closeNavMenu();
  closeRecordPopover();
  closeCipherPopover();
  state.isExportModalOpen = true;
  exportModalBackdrop.classList.add('open');
  refreshExportPreview();
}

function closeExportModal() {
  state.isExportModalOpen = false;
  exportModalBackdrop.classList.remove('open');
  if (state.currentPreviewUrl) {
    URL.revokeObjectURL(state.currentPreviewUrl);
    state.currentPreviewUrl = null;
  }
  state.currentPreviewBlob = null;
  exportPreviewImg.removeAttribute('src');
}

document.getElementById('exportBtn').addEventListener('click', openExportModal);
document.getElementById('closeExportModalBtn').addEventListener('click', closeExportModal);
exportModalBackdrop.addEventListener('click', e => {
  if (e.target === exportModalBackdrop) closeExportModal();
});

document.querySelectorAll('#ratioToggle .seg-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#ratioToggle .seg-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.exportRatio = btn.dataset.ratio;
    refreshExportPreview();
  });
});

document.getElementById('downloadPlateBtn').addEventListener('click', () => {
  if (!state.currentPreviewUrl) return;
  const slug = (state.name.trim() || 'caeligraph_chart').replace(/[\\/:*?"<>|]/g, '_');
  const link = document.createElement('a');
  link.download = `${slug}_${state.exportRatio.replace(':', 'x')}.png`;
  link.href = state.currentPreviewUrl;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
});

const nativeShareBtn = document.getElementById('nativeShareBtn');
const nativeShareLabel = document.getElementById('nativeShareLabel');
nativeShareBtn.addEventListener('click', async () => {
  const title = state.name.trim() || 'CAELIGRAPH — 天球製図室';
  const shareUrl = buildChartShareUrl(false);
  const text = `${title}\n#天球製図室 #Caeligraph #この星を繋いで`;

  if (navigator.share) {
    try {
      if (state.currentPreviewBlob && navigator.canShare) {
        const slug = title.replace(/[\\/:*?"<>|]/g, '_');
        const file = new File([state.currentPreviewBlob], `${slug}.png`, { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ title, text, files: [file], url: shareUrl });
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
  } else if (e.key.toLowerCase() === 'h') {
    toggleViewMode(true);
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
  state.isolatedGuideMode = 'isolated';
  state.name = '白鳥の片翼';
  state.story = '真夜中、観測窓の隅で最後の一星が結ばれるのを待っている。';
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

  if (!state.isArchiveOpen && !state.isTheaterOpen) {
    if (state.playback.active) {
      const pb = getPlaybackMetrics(performance.now());
      if (!state.recorderState.recording) {
        const capAlpha = easeOutCubic((pb.elapsed - pb.tCaptionStart) / state.playback.captionFade);
        plateCaption.style.opacity = String(capAlpha);
      }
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
syncOptionBarEmphasis();
loop();
