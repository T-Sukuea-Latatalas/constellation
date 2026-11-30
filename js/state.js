export const STORAGE_KEY = 'caeligraph_archive_v1';
export const SIZE_VALUES = [5.2, 3.6, 2.3];
export const COLOR_VALUES = ['#f2f6ff', '#9ec5ff', '#ffe7ba', '#ffb88c'];
export const GREEK_BAYER = ['α', 'β', 'γ', 'δ', 'ε', 'ζ', 'η', 'θ', 'ι', 'κ', 'λ', 'μ'];
export const EXPORT_PRESETS = {
  '4:3': { w: 1600, h: 1200 },
  '4:5': { w: 1200, h: 1500 },
  '9:16': { w: 1080, h: 1920 }
};

export const LONG_PRESS_MS = 420;
export const DRAG_THRESHOLD_PX = 10;
export const ERASER_MOVE_THRESHOLD_PX = 4;

export const state = {
  width: window.innerWidth,
  height: window.innerHeight,
  dpr: 1,

  mode: 'connect', // 'connect' | 'erase'
  eraserRadius: 22,
  showGrid: true,
  lineStyle: 'solid',
  exportRatio: '4:3',

  name: '',
  story: '',

  stars: [],
  lines: [],
  historyStack: [],
  nextId: 1,
  bgStars: [],
  currentSavedId: null,

  marginNoteDismissed: false,
  isolatedGuideMode: 'none', // 'none' | 'isolated' | 'challenge'

  activePointerId: null,
  lastPointerType: 'mouse',
  isPointerDown: false,
  isPointerInside: false,
  downPos: { x: 0, y: 0 },
  prevPos: { x: 0, y: 0 },
  pointerPos: { x: window.innerWidth / 2, y: window.innerHeight / 2 },
  didMove: false,

  // 結線モード用
  selectedStar: null,
  toggledSameStarInDown: false,
  hoveredStar: null,

  // 削除モード（タップ1本削除 / 長押し＋ドラッグ一時的線消しゴム）用
  erasePhase: 'idle', // 'idle' | 'pending' | 'eraser' | 'cancelled'
  longPressTimer: null,
  hitLineAtDown: null, // { from, to } | null
  hoveredLineIndex: -1,
  eraserStartPos: { x: 0, y: 0 },
  eraseSnapshot: null,
  eraseDidMove: false,
  eraseDidDelete: false,

  isEditingText: false,
  isViewMode: false,
  isNavMenuOpen: false,
  isArchiveOpen: false,
  isTheaterOpen: false,
  isRecordOpen: false,
  isCipherOpen: false,
  isExportModalOpen: false,

  currentPreviewBlob: null,
  currentPreviewUrl: null,
  frame: 0,

  playback: {
    active: false,
    startTime: 0,
    starDelay: 150,
    starFade: 360,
    lineDur: 320,
    captionFade: 750,
    holdEnd: 1350
  },

  recorderState: {
    recording: false,
    recorder: null,
    chunks: [],
    mimeType: '',
    ext: 'webm',
    canceled: false
  }
};

export function hexToRgba(hex, alpha) {
  const clean = hex.replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map(c => c + c).join('')
    : clean;
  const num = parseInt(full, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function easeOutCubic(t) {
  return 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
}

export function easeInOutCubic(t) {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function getScale(w = state.width, h = state.height) {
  return Math.min(w, h);
}

export function toScreen(nx, ny, w = state.width, h = state.height, s = getScale(w, h)) {
  return { x: w / 2 + nx * s, y: h / 2 + ny * s };
}

export function toNorm(sx, sy, w = state.width, h = state.height, s = getScale(w, h)) {
  return { nx: (sx - w / 2) / s, ny: (sy - h / 2) / s };
}

export function calcCelestialCoord(nx, ny) {
  const raRatio = Math.max(0, Math.min(0.999, (nx + 0.85) / 1.7));
  const raTotalMin = Math.floor(raRatio * 24 * 60);
  const raH = String(Math.floor(raTotalMin / 60)).padStart(2, '0');
  const raM = String(raTotalMin % 60).padStart(2, '0');

  const decDegTotal = Math.max(-89, Math.min(89, Math.round(-ny * 90)));
  const decSign = decDegTotal >= 0 ? '+' : '-';
  const decAbs = String(Math.abs(decDegTotal)).padStart(2, '0');
  return { ra: `${raH}h ${raM}m`, dec: `${decSign}${decAbs}° 00'` };
}

export function clearUrlHash() {
  if (window.location.hash) {
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (_) {
      window.location.hash = '';
    }
  }
}

export function initBgStars() {
  state.bgStars = [];
  const tints = ['#ffffff', '#dce8ff', '#fff0db', '#cfd9eb'];
  for (let i = 0; i < 280; i++) {
    state.bgStars.push({
      u: Math.random(),
      v: Math.random(),
      r: Math.random() * 1.1 + 0.25,
      alpha: Math.random() * 0.45 + 0.08,
      phase: Math.random() * Math.PI * 2,
      speed: Math.random() * 0.015 + 0.004,
      tint: tints[Math.floor(Math.random() * tints.length)]
    });
  }
}

export function cloneState() {
  return {
    stars: state.stars.map(s => ({ ...s })),
    lines: state.lines.map(l => ({ ...l })),
    name: state.name,
    story: state.story,
    savedId: state.currentSavedId
  };
}

export function pushSnapshot(snap) {
  state.historyStack.push(snap);
  if (state.historyStack.length > 50) state.historyStack.shift();
}

export function saveHistory() {
  pushSnapshot(cloneState());
}

export function clearLongPressTimer() {
  if (state.longPressTimer !== null) {
    clearTimeout(state.longPressTimer);
    state.longPressTimer = null;
  }
}

export function clearTransientStates() {
  clearLongPressTimer();
  state.activePointerId = null;
  state.isPointerDown = false;
  state.didMove = false;
  state.selectedStar = null;
  state.toggledSameStarInDown = false;
  state.hoveredStar = null;
  state.erasePhase = 'idle';
  state.hitLineAtDown = null;
  state.hoveredLineIndex = -1;
  state.eraseSnapshot = null;
  state.eraseDidMove = false;
  state.eraseDidDelete = false;
}

export function isModalActive() {
  return (
    state.isNavMenuOpen ||
    state.isArchiveOpen ||
    state.isTheaterOpen ||
    state.isRecordOpen ||
    state.isCipherOpen ||
    state.isExportModalOpen
  );
}

export function undo() {
  if (state.isViewMode || isModalActive() || state.historyStack.length === 0) return false;
  const prev = state.historyStack.pop();
  state.stars = prev.stars;
  state.lines = prev.lines;
  if (prev.name !== undefined) state.name = prev.name;
  if (prev.story !== undefined) state.story = prev.story;
  if (prev.savedId !== undefined) state.currentSavedId = prev.savedId;
  clearTransientStates();
  return true;
}

export function findStarAt(sx, sy, threshold = 24) {
  let hit = null;
  let minD = threshold;
  for (const s of state.stars) {
    const p = toScreen(s.nx, s.ny);
    const d = Math.hypot(p.x - sx, p.y - sy);
    if (d < minD) {
      minD = d;
      hit = s;
    }
  }
  return hit;
}

export function distToSegment(px, py, x1, y1, x2, y2) {
  const l2 = (x2 - x1) ** 2 + (y2 - y1) ** 2;
  if (l2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * (x2 - x1)), py - (y1 + t * (y2 - y1)));
}

export function segmentToSegmentDist(a, b, c, d) {
  const denom = (a.x - b.x) * (c.y - d.y) - (a.y - b.y) * (c.x - d.x);
  if (Math.abs(denom) > 1e-9) {
    const t = ((a.x - c.x) * (c.y - d.y) - (a.y - c.y) * (c.x - d.x)) / denom;
    const u = -((a.x - b.x) * (a.y - c.y) - (a.y - b.y) * (a.x - c.x)) / denom;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(
    distToSegment(a.x, a.y, c.x, c.y, d.x, d.y),
    distToSegment(b.x, b.y, c.x, c.y, d.x, d.y),
    distToSegment(c.x, c.y, a.x, a.y, b.x, b.y),
    distToSegment(d.x, d.y, a.x, a.y, b.x, b.y)
  );
}

export function findLineAt(sx, sy, threshold = 15) {
  const starMap = new Map(state.stars.map(s => [s.id, s]));
  let closestIdx = -1;
  let minDist = threshold;

  for (let i = 0; i < state.lines.length; i++) {
    const s1 = starMap.get(state.lines[i].from);
    const s2 = starMap.get(state.lines[i].to);
    if (!s1 || !s2) continue;
    const p1 = toScreen(s1.nx, s1.ny);
    const p2 = toScreen(s2.nx, s2.ny);
    const d = distToSegment(sx, sy, p1.x, p1.y, p2.x, p2.y);
    if (d < minDist) {
      minDist = d;
      closestIdx = i;
    }
  }
  return closestIdx;
}

export function lineExists(idA, idB, list = state.lines) {
  return list.some(
    l => (l.from === idA && l.to === idB) || (l.from === idB && l.to === idA)
  );
}

export function addLineUnique(idA, idB) {
  if (idA === idB) return false;
  if (!lineExists(idA, idB, state.lines)) {
    state.lines.push({ from: idA, to: idB });
    return true;
  }
  return false;
}

export function updateIsolatedGuideAfterLineChange() {
  if (state.isolatedGuideMode === 'challenge' && state.lines.length > 0) {
    state.isolatedGuideMode = 'none';
  } else if (state.isolatedGuideMode === 'isolated') {
    const connectedSet = new Set();
    state.lines.forEach(l => {
      connectedSet.add(l.from);
      connectedSet.add(l.to);
    });
    if (state.stars.every(st => connectedSet.has(st.id))) {
      state.isolatedGuideMode = 'none';
    }
  }
}

export function connectStars(s1, s2) {
  if (!s1 || !s2 || s1.id === s2.id) return false;
  if (lineExists(s1.id, s2.id)) return false;
  saveHistory();
  addLineUnique(s1.id, s2.id);
  updateIsolatedGuideAfterLineChange();
  return true;
}

// タップした結線1本だけを削除（星は残す・1回のUndo単位）
export function deleteSingleLinePair(fromId, toId) {
  const idx = state.lines.findIndex(
    l => (l.from === fromId && l.to === toId) || (l.from === toId && l.to === fromId)
  );
  if (idx === -1) return false;
  saveHistory();
  state.lines.splice(idx, 1);
  return true;
}

// 長押しドラッグ経路上の結線だけを連続削除（星は残す・履歴確定はpointerup時）
export function eraseLinesAlongStroke(fromPos, toPos) {
  const starMap = new Map(state.stars.map(s => [s.id, s]));
  const remainingLines = [];
  let changed = false;

  for (const l of state.lines) {
    const s1 = starMap.get(l.from);
    const s2 = starMap.get(l.to);
    if (!s1 || !s2) {
      changed = true;
      continue;
    }
    const p1 = toScreen(s1.nx, s1.ny);
    const p2 = toScreen(s2.nx, s2.ny);
    const d = segmentToSegmentDist(fromPos, toPos, p1, p2);
    if (d <= state.eraserRadius) {
      changed = true;
    } else {
      remainingLines.push(l);
    }
  }

  if (changed) {
    state.lines = remainingLines;
    state.eraseDidDelete = true;
  }
  return changed;
}

export function getSortedStarsForBayer() {
  return [...state.stars].sort((a, b) => {
    if (b.size !== a.size) return b.size - a.size;
    if (Math.abs(a.nx - b.nx) > 1e-4) return a.nx - b.nx;
    return a.ny - b.ny;
  });
}

export function formatArchiveDate(ts) {
  const d = new Date(ts || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}.${m}.${day} ${hh}:${mm}`;
}
