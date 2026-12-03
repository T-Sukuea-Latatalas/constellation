export const STORAGE_KEY = 'caeligraph_archive_v1';
export const SIZE_VALUES = [5.2, 3.6, 2.3];
export const COLOR_VALUES = ['#f2f6ff', '#9ec5ff', '#ffe7ba', '#ffb88c'];
export const GREEK_BAYER = ['α', 'β', 'γ', 'δ', 'ε', 'ζ', 'η', 'θ', 'ι', 'κ', 'λ', 'μ'];

export const EXPORT_PRESETS = {
  '4:3': { w: 1600, h: 1200 },
  '4:5': { w: 1200, h: 1500 },
  '9:16': { w: 1080, h: 1920 }
};

export const VIDEO_EXPORT_PRESETS = {
  '9:16': { w: 720, h: 1280 },
  '4:3': { w: 1280, h: 960 },
  '16:9': { w: 1280, h: 720 }
};

export const LONG_PRESS_MS = 420;
export const DRAG_THRESHOLD_PX = 10;
export const ERASER_MOVE_THRESHOLD_PX = 4;
export const ERASER_RADIUS_PX = 22;
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4.0;

export function getDefaultSkyConfig() {
  return {
    seasonMonth: new Date().getMonth() + 1,
    time: '21:00',
    altitude: 55,
    rotation: 0
  };
}

function deterministicHash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function normalizeRotationDeg(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  let deg = ((n % 360) + 360) % 360;
  if (deg > 180) deg -= 360;
  return Math.max(-180, Math.min(180, Math.round(deg)));
}

export function normalizeSkyConfig(rawSky, fallbackSeedStr = '') {
  const def = getDefaultSkyConfig();
  if (rawSky && typeof rawSky === 'object') {
    const m = Math.max(1, Math.min(12, Math.round(Number(rawSky.seasonMonth) || def.seasonMonth)));
    const timeStr = typeof rawSky.time === 'string' && /^\d{2}:\d{2}$/.test(rawSky.time)
      ? rawSky.time
      : def.time;
    const alt = Math.max(15, Math.min(85, Math.round(Number(rawSky.altitude ?? def.altitude))));
    const rot = rawSky.rotation !== undefined
      ? normalizeRotationDeg(rawSky.rotation)
      : 0;
    return {
      seasonMonth: m,
      time: timeStr,
      altitude: alt,
      rotation: rot
    };
  }

  if (fallbackSeedStr) {
    const h = deterministicHash(fallbackSeedStr);
    const hourNum = 19 + (h % 5); // 19..23
    return {
      seasonMonth: def.seasonMonth,
      time: `${String(hourNum).padStart(2, '0')}:00`,
      altitude: 25 + ((h >>> 4) % 51), // 25..75
      rotation: 0
    };
  }

  return def;
}

const initialSky = getDefaultSkyConfig();

export const state = {
  width: window.innerWidth || 1024,
  height: window.innerHeight || 768,
  dpr: 1,

  viewZoom: 1,
  viewPanNx: 0,
  viewPanNy: 0,

  mode: 'connect', // 'connect' | 'erase' | 'pan'
  showGrid: true,
  lineStyle: 'solid',
  exportKind: 'image', // 'image' | 'video'
  exportRatio: '4:3',
  videoRatio: '9:16',

  name: '',
  story: '',
  skySeasonMonth: initialSky.seasonMonth,
  skyTime: initialSky.time,
  skyAltitude: initialSky.altitude,
  skyRotation: initialSky.rotation,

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
  pointerPos: { x: (window.innerWidth || 1024) / 2, y: (window.innerHeight || 768) / 2 },
  didMove: false,

  selectedStar: null,
  toggledSameStarInDown: false,
  hoveredStar: null,

  erasePhase: 'idle', // 'idle' | 'pending' | 'eraser' | 'cancelled'
  longPressTimer: null,
  hitLineAtDown: null,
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
  isVideoGenerating: false,
  videoAbortController: null,

  currentPreviewBlob: null,
  currentPreviewUrl: null,
  currentVideoBlob: null,
  currentVideoUrl: null,
  currentVideoRatioCache: null,
  frame: 0,

  playback: {
    active: false,
    startTime: 0,
    starDelay: 150,
    starFade: 360,
    lineDur: 340,
    captionFade: 750,
    holdEnd: 1350,
    starOrderMap: new Map(),
    lineSchedule: [],
    tLinesStart: 360,
    tLinesEnd: 360,
    tCaptionStart: 540,
    totalDur: 2600
  }
};

export function hexToRgba(hex, alpha) {
  if (typeof hex !== 'string' || !hex.startsWith('#')) {
    return `rgba(242, 246, 255, ${alpha})`;
  }
  const clean = hex.replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map(c => c + c).join('')
    : clean;
  const num = parseInt(full, 16);
  if (!Number.isFinite(num)) return `rgba(242, 246, 255, ${alpha})`;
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
  return Math.max(1, Math.min(w || 1, h || 1));
}

export function toScreen(nx, ny, w = state.width, h = state.height, s = getScale(w, h)) {
  const safeS = Math.max(1, s || 1);
  return { x: w / 2 + nx * safeS, y: h / 2 + ny * safeS };
}

export function toNorm(sx, sy, w = state.width, h = state.height, s = getScale(w, h)) {
  const safeS = Math.max(1, s || 1);
  return { nx: (sx - w / 2) / safeS, ny: (sy - h / 2) / safeS };
}

export function viewToScreen(nx, ny, w = state.width, h = state.height, baseScale = getScale(w, h)) {
  const s = Math.max(1, (baseScale || 1) * (state.viewZoom || 1));
  return {
    x: w / 2 + (nx - state.viewPanNx) * s,
    y: h / 2 + (ny - state.viewPanNy) * s
  };
}

export function screenToViewNorm(sx, sy, w = state.width, h = state.height, baseScale = getScale(w, h)) {
  const s = Math.max(1, (baseScale || 1) * (state.viewZoom || 1));
  return {
    nx: (sx - w / 2) / s + state.viewPanNx,
    ny: (sy - h / 2) / s + state.viewPanNy
  };
}

export function resetViewCamera() {
  state.viewZoom = 1;
  state.viewPanNx = 0;
  state.viewPanNy = 0;
}

export function clampViewPan() {
  const limit = 1.5;
  if (!Number.isFinite(state.viewPanNx)) state.viewPanNx = 0;
  if (!Number.isFinite(state.viewPanNy)) state.viewPanNy = 0;
  state.viewPanNx = Math.max(-limit, Math.min(limit, state.viewPanNx));
  state.viewPanNy = Math.max(-limit, Math.min(limit, state.viewPanNy));
}

export function setZoomAroundScreenPoint(nextZoom, sx, sy) {
  if (!Number.isFinite(nextZoom)) return;
  const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
  const baseScale = getScale();
  if (!Number.isFinite(baseScale) || baseScale <= 0) return;

  const worldBefore = screenToViewNorm(sx, sy, state.width, state.height, baseScale);
  state.viewZoom = clamped;
  const sAfter = Math.max(1, baseScale * clamped);
  state.viewPanNx = worldBefore.nx - (sx - state.width / 2) / sAfter;
  state.viewPanNy = worldBefore.ny - (sy - state.height / 2) / sAfter;
  clampViewPan();
}

export function calcCelestialCoord(nx, ny) {
  const safeNx = Number.isFinite(nx) ? nx : 0;
  const safeNy = Number.isFinite(ny) ? ny : 0;
  const raRatio = Math.max(0, Math.min(0.999, (safeNx + 0.85) / 1.7));
  const raTotalMin = Math.floor(raRatio * 24 * 60);
  const raH = String(Math.floor(raTotalMin / 60)).padStart(2, '0');
  const raM = String(raTotalMin % 60).padStart(2, '0');

  const decDegTotal = Math.max(-89, Math.min(89, Math.round(-safeNy * 90)));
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
    skySeasonMonth: state.skySeasonMonth,
    skyTime: state.skyTime,
    skyAltitude: state.skyAltitude,
    skyRotation: state.skyRotation,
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
    state.isExportModalOpen ||
    state.isVideoGenerating
  );
}

export function undo() {
  if (state.isViewMode || isModalActive() || state.historyStack.length === 0) return false;
  const prev = state.historyStack.pop();
  state.stars = prev.stars;
  state.lines = prev.lines;
  if (prev.name !== undefined) state.name = prev.name;
  if (prev.story !== undefined) state.story = prev.story;
  if (prev.skySeasonMonth !== undefined) state.skySeasonMonth = prev.skySeasonMonth;
  if (prev.skyTime !== undefined) state.skyTime = prev.skyTime;
  if (prev.skyAltitude !== undefined) state.skyAltitude = prev.skyAltitude;
  if (prev.skyRotation !== undefined) state.skyRotation = prev.skyRotation;
  if (prev.savedId !== undefined) state.currentSavedId = prev.savedId;
  clearTransientStates();
  return true;
}

export function findStarAt(sx, sy, threshold = 24) {
  let hit = null;
  let minD = threshold;
  for (const s of state.stars) {
    const p = viewToScreen(s.nx, s.ny);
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
    const p1 = viewToScreen(s1.nx, s1.ny);
    const p2 = viewToScreen(s2.nx, s2.ny);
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

export function deleteSingleLinePair(fromId, toId) {
  const idx = state.lines.findIndex(
    l => (l.from === fromId && l.to === toId) || (l.from === toId && l.to === fromId)
  );
  if (idx === -1) return false;
  saveHistory();
  state.lines.splice(idx, 1);
  return true;
}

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
    const p1 = viewToScreen(s1.nx, s1.ny);
    const p2 = viewToScreen(s2.nx, s2.ny);
    const d = segmentToSegmentDist(fromPos, toPos, p1, p2);
    if (d <= ERASER_RADIUS_PX) {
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
