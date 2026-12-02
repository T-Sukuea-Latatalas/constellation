import {
  state,
  SIZE_VALUES,
  COLOR_VALUES,
  clearUrlHash,
  saveHistory,
  clearTransientStates,
  resetViewCamera,
  getDefaultSkyConfig,
  normalizeSkyConfig
} from './state.js';

export function fnv1aBytes(str) {
  const bytes = new TextEncoder().encode(str);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    let t = (a += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function decodeRecordStarsAndLines(rawStars, rawLines) {
  const parsedStars = [];
  const idxToId = [];
  let localNextId = 1;

  for (const item of rawStars) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const nx = Number(item[0]);
    const ny = Number(item[1]);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) continue;

    let size = 3.6;
    if (item[2] !== undefined) {
      const val2 = Number(item[2]);
      if (SIZE_VALUES.includes(val2)) size = val2;
      else size = SIZE_VALUES[Math.min(SIZE_VALUES.length - 1, Math.max(0, Math.round(val2) || 0))];
    }

    let color = '#f2f6ff';
    if (typeof item[3] === 'string' && item[3].startsWith('#')) {
      color = item[3];
    } else if (item[3] !== undefined) {
      const idx3 = Math.min(COLOR_VALUES.length - 1, Math.max(0, Number(item[3]) || 0));
      color = COLOR_VALUES[idx3];
    }

    const st = {
      id: localNextId++,
      nx: Math.max(-1.5, Math.min(1.5, nx)),
      ny: Math.max(-1.5, Math.min(1.5, ny)),
      size,
      color
    };
    idxToId.push(st.id);
    parsedStars.push(st);
  }

  const parsedLines = [];
  if (Array.isArray(rawLines)) {
    const seen = new Set();
    for (const pair of rawLines) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const idA = idxToId[pair[0]];
      const idB = idxToId[pair[1]];
      if (idA === undefined || idB === undefined || idA === idB) continue;
      const key = idA < idB ? `${idA}_${idB}` : `${idB}_${idA}`;
      if (!seen.has(key)) {
        seen.add(key);
        parsedLines.push({ from: idA, to: idB });
      }
    }
  }

  return { parsedStars, parsedLines, localNextId };
}

export function generateStarsFromSeed(seedString) {
  const cleanSeed = seedString.trim();
  if (!cleanSeed) return false;

  clearUrlHash();
  saveHistory();
  const rng = mulberry32(fnv1aBytes(cleanSeed));
  const count = 7 + Math.floor(rng() * 7);
  const generated = [];
  const minDist = 0.088;

  for (let i = 0; i < count; i++) {
    let nx = 0;
    let ny = 0;
    let placed = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      const rx = (rng() + rng() - 1) * 0.34;
      const ry = (rng() + rng() - 1) * 0.27 - 0.02;
      const tooClose = generated.some(g => Math.hypot(g.nx - rx, g.ny - ry) < minDist);
      if (!tooClose) {
        nx = rx;
        ny = ry;
        placed = true;
        break;
      }
    }
    if (!placed) {
      nx = (rng() - 0.5) * 0.58;
      ny = (rng() - 0.5) * 0.44 - 0.02;
    }

    let size = 3.6;
    if (i === 0 || rng() < 0.18) size = 5.2;
    else if (rng() < 0.45) size = 2.3;

    const color = COLOR_VALUES[Math.floor(rng() * COLOR_VALUES.length)];
    generated.push({
      id: state.nextId++,
      nx,
      ny,
      size,
      color
    });
  }

  const defSky = getDefaultSkyConfig();
  state.stars = generated;
  state.lines = [];
  state.currentSavedId = null;
  state.isolatedGuideMode = 'challenge';
  state.name = '';
  state.story = '';
  state.skySeasonMonth = defSky.seasonMonth;
  state.skyTime = defSky.time;
  state.skyAltitude = defSky.altitude;
  state.skyDirection = defSky.direction;
  resetViewCamera();
  clearTransientStates();
  return true;
}

export function encodeBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeBase64Url(b64) {
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function buildChartShareUrl(isChallenge = false) {
  const idToIdx = new Map(state.stars.map((s, idx) => [s.id, idx]));
  const payload = {
    v: 1,
    n: state.name.trim(),
    s: state.story.trim(),
    g: state.showGrid ? 1 : 0,
    ls: state.lineStyle === 'dashed' ? 1 : 0,
    ch: isChallenge ? 1 : 0,
    sky: [
      state.skySeasonMonth,
      state.skyTime,
      state.skyAltitude,
      state.skyDirection
    ],
    st: state.stars.map(s => [
      Math.round(s.nx * 10000) / 10000,
      Math.round(s.ny * 10000) / 10000,
      Math.max(0, SIZE_VALUES.indexOf(s.size)),
      Math.max(0, COLOR_VALUES.indexOf(s.color))
    ]),
    ln: isChallenge
      ? []
      : state.lines
          .map(l => [idToIdx.get(l.from), idToIdx.get(l.to)])
          .filter(p => p[0] !== undefined && p[1] !== undefined)
  };
  const encoded = encodeBase64Url(JSON.stringify(payload));
  const base = window.location.href.split('#')[0];
  return `${base}#chart=${encoded}`;
}

export function loadFromUrlHash() {
  const hash = window.location.hash || '';
  if (!hash || !hash.startsWith('#chart=')) return { loaded: false, isChallenge: false };

  try {
    const jsonStr = decodeBase64Url(hash.slice(7));
    const data = JSON.parse(jsonStr);
    if (!data || !Array.isArray(data.st) || data.st.length === 0) {
      return { loaded: false, isChallenge: false };
    }

    const isChallenge = data.ch === 1;
    const { parsedStars, parsedLines, localNextId } = decodeRecordStarsAndLines(
      data.st,
      isChallenge ? [] : data.ln
    );
    if (parsedStars.length === 0) {
      return { loaded: false, isChallenge: false };
    }

    let rawSky = null;
    if (Array.isArray(data.sky) && data.sky.length >= 4) {
      rawSky = {
        seasonMonth: data.sky[0],
        time: data.sky[1],
        altitude: data.sky[2],
        direction: data.sky[3]
      };
    } else if (data.sky && typeof data.sky === 'object') {
      rawSky = data.sky;
    }
    const sky = normalizeSkyConfig(rawSky);

    state.stars = parsedStars;
    state.lines = parsedLines;
    state.nextId = localNextId;
    state.historyStack = [];
    state.currentSavedId = null;
    state.name = typeof data.n === 'string' ? data.n.slice(0, 28) : '';
    state.story = typeof data.s === 'string' ? data.s : '';
    state.skySeasonMonth = sky.seasonMonth;
    state.skyTime = sky.time;
    state.skyAltitude = sky.altitude;
    state.skyDirection = sky.direction;
    state.showGrid = data.g !== 0;
    state.lineStyle = data.ls === 1 ? 'dashed' : 'solid';
    resetViewCamera();
    clearTransientStates();

    const openAsView = !isChallenge && state.lines.length > 0;
    state.isolatedGuideMode = openAsView ? 'none' : 'challenge';
    return { loaded: true, isChallenge: !openAsView };
  } catch (err) {
    console.warn('Invalid URL hash ignored:', err);
    return { loaded: false, isChallenge: false };
  }
}
