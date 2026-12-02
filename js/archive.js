import {
  state,
  STORAGE_KEY,
  SIZE_VALUES,
  COLOR_VALUES,
  clearUrlHash,
  clearTransientStates,
  resetViewCamera,
  formatArchiveDate,
  normalizeSkyConfig
} from './state.js';
import { decodeRecordStarsAndLines } from './cipher.js';
import { renderArchiveThumbnail } from './renderer.js';

export function readArchiveList() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(r => r && typeof r.id === 'string' && Array.isArray(r.stars));
  } catch (_) {
    return [];
  }
}

export function writeArchiveList(list, onBadgeUpdate) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    if (onBadgeUpdate) onBadgeUpdate(list.length);
    return true;
  } catch (err) {
    console.warn('localStorage write failed:', err);
    return false;
  }
}

export function saveCurrentChartToArchive(onBadgeUpdate) {
  if (state.isViewMode || state.stars.length === 0) return false;
  const list = readArchiveList();
  const idToIdx = new Map(state.stars.map((s, idx) => [s.id, idx]));
  const now = Date.now();
  const sky = normalizeSkyConfig({
    seasonMonth: state.skySeasonMonth,
    time: state.skyTime,
    altitude: state.skyAltitude,
    direction: state.skyDirection
  });

  const recordPayload = {
    id: state.currentSavedId || `chart_${now}_${Math.random().toString(36).slice(2, 7)}`,
    name: state.name.trim(),
    story: state.story.trim(),
    sky,
    stars: state.stars.map(s => [
      Math.round(s.nx * 10000) / 10000,
      Math.round(s.ny * 10000) / 10000,
      Math.max(0, SIZE_VALUES.indexOf(s.size)),
      Math.max(0, COLOR_VALUES.indexOf(s.color))
    ]),
    lines: state.lines
      .map(l => [idToIdx.get(l.from), idToIdx.get(l.to)])
      .filter(p => p[0] !== undefined && p[1] !== undefined),
    showGrid: state.showGrid,
    lineStyle: state.lineStyle,
    updatedAt: now
  };

  const existingIdx = state.currentSavedId
    ? list.findIndex(item => item.id === state.currentSavedId)
    : -1;

  if (existingIdx !== -1) {
    list[existingIdx] = recordPayload;
  } else {
    list.unshift(recordPayload);
  }

  if (writeArchiveList(list, onBadgeUpdate)) {
    state.currentSavedId = recordPayload.id;
    return true;
  }
  return false;
}

export function loadArchiveRecord(record) {
  clearUrlHash();
  const { parsedStars, parsedLines, localNextId } = decodeRecordStarsAndLines(record.stars, record.lines);
  const sky = normalizeSkyConfig(record.sky, record.id);

  state.stars = parsedStars;
  state.lines = parsedLines;
  state.nextId = localNextId;
  state.historyStack = [];
  state.currentSavedId = record.id;
  state.isolatedGuideMode = 'none';
  state.name = typeof record.name === 'string' ? record.name : '';
  state.story = typeof record.story === 'string' ? record.story : '';
  state.skySeasonMonth = sky.seasonMonth;
  state.skyTime = sky.time;
  state.skyAltitude = sky.altitude;
  state.skyDirection = sky.direction;
  state.showGrid = record.showGrid !== false;
  state.lineStyle = record.lineStyle === 'dashed' ? 'dashed' : 'solid';
  resetViewCamera();
  clearTransientStates();
}

export function renderArchiveList(archiveContainer, callbacks = {}) {
  const { onEdit, onView, onExport, onBadgeUpdate } = callbacks;
  const list = readArchiveList().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  archiveContainer.innerHTML = '';

  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'archive-empty';
    empty.innerHTML = `
      <p>書庫に収められた星図はまだありません</p>
      <p class="archive-empty-hint">左上のメニューから編集画面へ進み、星図を保存できます</p>
    `;
    archiveContainer.appendChild(empty);
    return;
  }

  const grid = document.createElement('div');
  grid.className = 'archive-grid';

  for (const rec of list) {
    const card = document.createElement('article');
    card.className = 'archive-card';

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'archive-thumb-wrap';
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.className = 'archive-thumb-canvas';
    thumbWrap.appendChild(thumbCanvas);

    const body = document.createElement('div');
    body.className = 'archive-card-body';

    const titleEl = document.createElement('h3');
    titleEl.className = rec.name ? 'archive-card-name' : 'archive-card-name unnamed';
    titleEl.textContent = rec.name || '無名の星図';

    const storyEl = document.createElement('p');
    storyEl.className = 'archive-card-story';
    storyEl.textContent = rec.story || '観測記録なし';

    const metaEl = document.createElement('div');
    metaEl.className = 'archive-card-meta';
    const stCount = Array.isArray(rec.stars) ? rec.stars.length : 0;
    const lnCount = Array.isArray(rec.lines) ? rec.lines.length : 0;
    metaEl.innerHTML = `<span>${stCount} STARS · ${lnCount} SEGMENTS</span><span>${formatArchiveDate(rec.updatedAt)}</span>`;

    body.appendChild(titleEl);
    body.appendChild(storyEl);
    body.appendChild(metaEl);

    const actions = document.createElement('div');
    actions.className = 'archive-card-actions';

    const editBtn = document.createElement('button');
    editBtn.className = 'card-act-btn primary-act';
    editBtn.type = 'button';
    editBtn.textContent = '編集';
    editBtn.addEventListener('click', () => {
      loadArchiveRecord(rec);
      if (onEdit) onEdit(rec);
    });

    const viewCardBtn = document.createElement('button');
    viewCardBtn.className = 'card-act-btn';
    viewCardBtn.type = 'button';
    viewCardBtn.textContent = '鑑賞';
    viewCardBtn.addEventListener('click', () => {
      loadArchiveRecord(rec);
      if (onView) onView(rec);
    });

    const exportCardBtn = document.createElement('button');
    exportCardBtn.className = 'card-act-btn';
    exportCardBtn.type = 'button';
    exportCardBtn.textContent = '書き出し';
    exportCardBtn.addEventListener('click', () => {
      loadArchiveRecord(rec);
      if (onExport) onExport(rec);
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'card-act-btn danger-act';
    delBtn.type = 'button';
    delBtn.textContent = '削除';
    delBtn.addEventListener('click', () => {
      if (!delBtn.classList.contains('confirming')) {
        delBtn.classList.add('confirming');
        delBtn.textContent = '削除する？';
        clearTimeout(delBtn._confirmTimer);
        delBtn._confirmTimer = setTimeout(() => {
          delBtn.classList.remove('confirming');
          delBtn.textContent = '削除';
        }, 3000);
      } else {
        clearTimeout(delBtn._confirmTimer);
        const nextList = readArchiveList().filter(item => item.id !== rec.id);
        writeArchiveList(nextList, onBadgeUpdate);
        if (state.currentSavedId === rec.id) {
          state.currentSavedId = null;
        }
        renderArchiveList(archiveContainer, callbacks);
      }
    });

    actions.appendChild(editBtn);
    actions.appendChild(viewCardBtn);
    actions.appendChild(exportCardBtn);
    actions.appendChild(delBtn);

    card.appendChild(thumbWrap);
    card.appendChild(body);
    card.appendChild(actions);
    grid.appendChild(card);

    requestAnimationFrame(() => renderArchiveThumbnail(thumbCanvas, rec));
  }

  archiveContainer.appendChild(grid);
}
