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
  connectStars,
  deleteSingleStar,
  eraseStarsAlongStroke,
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
const marginNote = document.getElementById('marginNote');
const inspector = document.getElementById('inspector');
const inspectorToggle = document.getElementById('inspectorToggle');
const chevronIcon = document.getElementById('chevronIcon');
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
  if (dockRect.height === 0) return;
  const offset = Math.max(0, state.height - dockRect.top) + 18;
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

function updateCursor(isTouch) {
  if (state.isViewMode || isTouch || isModalActive()) {
    canvas.style.cursor = 'default';
    return;
  }
  if (state.pointerPhase === 'eraser') {
    canvas.style.cursor = 'none';
  } else if (state.pointerPhase === 'connecting' || state.hoveredStar) {
    canvas.style.cursor = 'pointer';
  } else {
    canvas.style.cursor = 'crosshair';
  }
}

function clientToCanvas(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return { x: clientX - rect.left, y: clientY - rect.top };
}

// --- Pointer Events（タップ削除 / ドラッグ結線 / 長押しドラッグ一時的消しゴム） ---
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
  state.pointerPhase = 'pending';
  state.downPos = { x: pos.x, y: pos.y };
  state.prevPos = { x: pos.x, y: pos.y };
  state.pointerPos = { x: pos.x, y: pos.y };
  state.hitStarAtDown = findStarAt(pos.x, pos.y, isTouch ? 28 : 22);
  state.selectedStar = null;
  state.eraseSnapshot = null;
  state.eraseDidMove = false;
  state.eraseDidDelete = false;
  updateTelemetry();

  // 長押し判定タイマー（420ms動かずに押し続けたら一時的消しゴムへ移行）
  clearLongPressTimer();
  const capturedPointerId = e.pointerId;
  state.longPressTimer = setTimeout(() => {
    state.longPressTimer = null;
    if (!state.isPointerDown || state.activePointerId !== capturedPointerId) return;
    if (state.pointerPhase !== 'pending' || state.isViewMode || isModalActive()) return;

    state.pointerPhase = 'eraser';
    state.eraserStartPos = { x: state.pointerPos.x, y: state.pointerPos.y };
    state.eraseSnapshot = cloneState();
    state.eraseDidMove = false;
    state.eraseDidDelete = false;
    state.hitStarAtDown = null;
    state.hoveredStar = null;
    updateCursor(state.lastPointerType !== 'mouse');
  }, LONG_PRESS_MS);

  updateCursor(isTouch);
});

window.addEventListener('pointermove', e => {
  if (state.isViewMode || isModalActive()) {
    state.hoveredStar = null;
    return;
  }

  // タッチ等、押下中以外のイベントや別の指は無視
  if (e.pointerType !== 'mouse' && (!state.isPointerDown || e.pointerId !== state.activePointerId)) {
    return;
  }
  if (state.isPointerDown && e.pointerId !== state.activePointerId) {
    return;
  }

  const pos = clientToCanvas(e.clientX, e.clientY);
  const isTouch = (e.pointerType || 'mouse') !== 'mouse';
  state.lastPointerType = e.pointerType || 'mouse';

  state.prevPos = { x: state.pointerPos.x, y: state.pointerPos.y };
  state.pointerPos = { x: pos.x, y: pos.y };
  updateTelemetry();

  if (!state.isPointerDown) {
    // 非押下時はマウスホバーのみ軽く反映（タッチは一切残さない）
    state.hoveredStar = isTouch ? null : findStarAt(pos.x, pos.y, 22);
    updateCursor(isTouch);
    return;
  }

  if (state.pointerPhase === 'pending') {
    const movedFromDown = Math.hypot(pos.x - state.downPos.x, pos.y - state.downPos.y);
    if (movedFromDown >= DRAG_THRESHOLD_PX) {
      clearLongPressTimer();
      if (state.hitStarAtDown) {
        state.pointerPhase = 'connecting';
        state.selectedStar = state.hitStarAtDown;
        state.hoveredStar = findStarAt(pos.x, pos.y, isTouch ? 30 : 24);
      } else {
        state.pointerPhase = 'empty-drag';
        state.hoveredStar = null;
      }
    }
  } else if (state.pointerPhase === 'connecting') {
    state.hoveredStar = findStarAt(pos.x, pos.y, isTouch ? 30 : 24);
  } else if (state.pointerPhase === 'eraser') {
    state.hoveredStar = null;
    if (!state.eraseDidMove) {
      const movedSinceEraserStart = Math.hypot(
        pos.x - state.eraserStartPos.x,
        pos.y - state.eraserStartPos.y
      );
      if (movedSinceEraserStart >= ERASER_MOVE_THRESHOLD_PX) {
        state.eraseDidMove = true;
        if (eraseStarsAlongStroke(state.eraserStartPos, pos)) {
          updateTelemetry();
        }
      }
    } else {
      if (eraseStarsAlongStroke(state.prevPos, pos)) {
        updateTelemetry();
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

  const phase = state.pointerPhase;
  const downHit = state.hitStarAtDown;
  const selStar = state.selectedStar;
  const didEraserMove = state.eraseDidMove;
  const didEraserDelete = state.eraseDidDelete;
  const eraserSnap = state.eraseSnapshot;

  // 先に状態をリセットし、離した後に一切判定が残らないようにする
  clearTransientStates();

  if (!state.isViewMode && !isModalActive() && !isCancel) {
    if (phase === 'pending') {
      // タップ：ヒットした星1つだけを接続線とともに削除
      if (downHit) {
        if (deleteSingleStar(downHit.id)) {
          updateTelemetry();
        }
      }
    } else if (phase === 'connecting' && selStar) {
      // ドラッグ結線：別の星の上で離した場合のみ結線
      const target = findStarAt(pos.x, pos.y, isTouch ? 30 : 26);
      if (target && target.id !== selStar.id) {
        if (connectStars(selStar, target)) {
          updateTelemetry();
        }
      }
    } else if (phase === 'eraser') {
      // 長押し＋ドラッグ：実際に動かして星が消えた時のみ1ストロークとして履歴を積む
      if (didEraserMove && didEraserDelete && eraserSnap) {
        pushSnapshot(eraserSnap);
        updateTelemetry();
      }
    }
  }

  if (isTouch) {
    state.isPointerInside = false;
  } else if (!state.isViewMode && !isModalActive()) {
    state.hoveredStar = findStarAt(pos.x, pos.y, 22);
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
    if (!state.isPointerDown) state.hoveredStar = null;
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

// --- 言霊・補助ツール・設定イベント ---
function openCipherPopover() {
  if (state.isViewMode) return;
  dismissMarginNote();
  clearTransientStates();
  closeNavMenu();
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

document.getElementById('scatterBtn').addEventListener('click', openCipherPopover);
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

function setCollapsed(collapsed) {
  inspector.classList.toggle('collapsed', collapsed);
  chevronIcon.style.transform = collapsed ? 'rotate(-90deg)' : 'rotate(0deg)';
}

inspectorToggle.addEventListener('click', () => {
  dismissMarginNote();
  setCollapsed(!inspector.classList.contains('collapsed'));
});

if (window.innerWidth <= 920 || window.innerHeight <= 680) {
  setCollapsed(true);
}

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
  dismissMarginNote();
  setCollapsed(false);
  setTimeout(() => {
    nameInput.focus();
  }, 60);
});

plateCaption.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    plateCaption.click();
  }
});

[nameInput, storyInput].forEach(el => {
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

cipherInput.addEventListener('focus', () => {
  state.isEditingText = true;
  document.body.classList.add('editing-cipher');
});
cipherInput.addEventListener('blur', () => {
  state.isEditingText = false;
  document.body.classList.remove('editing-cipher');
  window.scrollTo(0, 0);
  setTimeout(resize, 120);
});

function toggleViewMode(force) {
  const next = force !== undefined ? force : !state.isViewMode;
  state.isViewMode = next;
  document.body.classList.toggle('view-mode', state.isViewMode);

  if (state.isViewMode) {
    dismissMarginNote();
    closeNavMenu();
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
    marginNote.textContent = 'この星群をドラッグで結び、あなただけの星座を編み上げてください';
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
