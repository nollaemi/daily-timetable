const START_HOUR = 8;
const END_HOUR = 22;

const QUARTERS_PER_HOUR = 4;
const MIN_PER_QUARTER = 15;

const COLOR_PALETTE = [
  { bg: "#EEDCDA", fg: "#D78C79" },
  { bg: "#D78C79", fg: "#EEDCDA" },
  { bg: "#AAB072", fg: "#DDE7CE" },
  { bg: "#DDE7CE", fg: "#AAB072" },
  { bg: "#D2E1E8", fg: "#A1BDC8" },
  { bg: "#A1BDC8", fg: "#D2E1E8" },
];

const els = {
  day: document.getElementById('day'),
  clearDay: document.getElementById('clearDay'),
  todoInput: document.getElementById('todoInput'),
  addTodo: document.getElementById('addTodo'),
  todoList: document.getElementById('todoList'),
  big3List: document.getElementById('big3List'),
  timeLabels: document.getElementById('timeLabels'),
  grid: document.getElementById('grid'),
  schedule: document.getElementById('schedule'),
};

function uid() {
  return Math.random().toString(16).slice(2) + Date.now().toString(16);
}
function todayISO() {
  const d = new Date();
  const tz = d.getTimezoneOffset() * 60000;
  return new Date(d - tz).toISOString().slice(0,10);
}
function storeKey(dateISO) { return `timetable:${dateISO}`; }

function normalizeState(s){
  const out = s && typeof s === 'object' ? s : {};
  if(!Array.isArray(out.todos)) out.todos = [];
  if(!Array.isArray(out.big3)) out.big3 = [];
  if(!Array.isArray(out.blocks)) out.blocks = [];
  if(typeof out.colorCursor !== 'number' || !Number.isFinite(out.colorCursor)) out.colorCursor = 0;
  return out;
}

function loadState(dateISO) {
  const raw = localStorage.getItem(storeKey(dateISO));
  if (!raw) return normalizeState({ todos: [], big3: [], blocks: [], colorCursor: 0 });
  try { return normalizeState(JSON.parse(raw)); }
  catch { return normalizeState({ todos: [], big3: [], blocks: [], colorCursor: 0 }); }
}

function saveState(dateISO, state) {
  localStorage.setItem(storeKey(dateISO), JSON.stringify(state));
}

let currentDate = todayISO();
let state = loadState(currentDate);

function escapeHtml(s){
  return String(s)
    .replaceAll('&','&amp;')
    .replaceAll('<','&lt;')
    .replaceAll('>','&gt;')
    .replaceAll('"','&quot;')
    .replaceAll("'","&#039;");
}
function clamp(v, min, max){ return Math.max(min, Math.min(max, v)); }

function totalQuartersInDayRange(){
  return (END_HOUR - START_HOUR) * QUARTERS_PER_HOUR; // 56
}
function minToQuarter(min){ return Math.round(min / MIN_PER_QUARTER); }
function quarterToMin(q){ return q * MIN_PER_QUARTER; }

function pickNextColor(){
  const idx = state.colorCursor % COLOR_PALETTE.length;
  const c = COLOR_PALETTE[idx];
  state.colorCursor += 1;
  return c;
}

/* ✅ 내일 날짜 ISO */
function addDaysISO(iso, days){
  const [y,m,d] = iso.split('-').map(Number);
  const dt = new Date(y, m-1, d);
  dt.setDate(dt.getDate() + days);
  const tz = dt.getTimezoneOffset() * 60000;
  return new Date(dt - tz).toISOString().slice(0,10);
}

/* ---------- Grid cell rect cache + hit test ---------- */
let cellRects = [];
function refreshCellRects(){
  const cells = Array.from(els.grid.querySelectorAll('.cell'));
  cellRects = cells.map((el, idx) => ({ rect: el.getBoundingClientRect(), idx }));
}
function cellIndexFromPoint(x, y){
  for (const it of cellRects){
    const r = it.rect;
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return it.idx;
  }
  return -1;
}
function idxToRowCol(idx){ return { row: Math.floor(idx / 4), col: idx % 4 }; }

/* ---------- Overlap helpers ---------- */
function getBlockRangeQ(block){
  const startQ = clamp(minToQuarter(block.startMin), 0, totalQuartersInDayRange()-1);
  const durQ = clamp(minToQuarter(block.durationMin), 1, totalQuartersInDayRange());
  const endQ = clamp(startQ + durQ, startQ + 1, totalQuartersInDayRange());
  return { startQ, endQExclusive: endQ, durQ: endQ - startQ };
}

function buildOccupiedQ(excludeBlockId){
  const maxQ = totalQuartersInDayRange();
  const occ = new Array(maxQ).fill(false);
  for(const b of state.blocks){
    if(b.id === excludeBlockId) continue;
    const { startQ, endQExclusive } = getBlockRangeQ(b);
    for(let q=startQ; q<endQExclusive; q++) occ[q] = true;
  }
  return occ;
}
function isRangeFree(occ, startQ, durQ){
  const maxQ = occ.length;
  if(startQ < 0 || startQ + durQ > maxQ) return false;
  for(let q=startQ; q<startQ+durQ; q++){
    if(occ[q]) return false;
  }
  return true;
}
function findFreeStart(occ, proposedStartQ, durQ){
  const maxQ = occ.length;
  const latestStart = maxQ - durQ;
  if(latestStart < 0) return null;

  const p = clamp(proposedStartQ, 0, latestStart);

  for(let s=p; s<=latestStart; s++){
    if(isRangeFree(occ, s, durQ)) return s;
  }
  for(let s=p; s>=0; s--){
    if(isRangeFree(occ, s, durQ)) return s;
  }
  return null;
}
function clampDurNoOverlap(occ, startQ, desiredDurQ){
  const maxQ = occ.length;
  const maxDurByBounds = maxQ - startQ;
  let durQ = clamp(desiredDurQ, 1, maxDurByBounds);

  for(let q=startQ; q<startQ+durQ; q++){
    if(occ[q]){
      durQ = Math.max(1, q - startQ);
      break;
    }
  }
  return durQ;
}
function clampStartNoOverlapWithFixedEnd(occ, desiredStartQ, endQExclusive){
  let lastOcc = -1;
  for(let q=0; q<endQExclusive; q++){
    if(occ[q]) lastOcc = q;
  }
  const minStart = lastOcc + 1;
  return clamp(desiredStartQ, minStart, endQExclusive - 1);
}

/* ---------- Render: Time labels & grid ---------- */
function renderTimeLabelsAndGrid(){
  els.timeLabels.innerHTML = '';
  els.grid.innerHTML = '';

  for(let h=START_HOUR; h<END_HOUR; h++){
    const lbl = document.createElement('div');
    lbl.className = 'timeLabel';
    lbl.textContent = `${String(h).padStart(2,'0')}:00`;
    els.timeLabels.appendChild(lbl);

    for(let c=0; c<4; c++){
      const cell = document.createElement('div');
      cell.className = 'cell';
      els.grid.appendChild(cell);
    }
  }

  requestAnimationFrame(() => refreshCellRects());
}

/* ---------- Cards ---------- */
function makeCard(item, zone){
  const card = document.createElement('div');
  card.className = 'card draggable';
  card.dataset.id = item.id;
  card.dataset.kind = 'card';
  card.dataset.zone = zone;

  // ✅ To Do(=TODO 태그)에서만 "내일로 이월(→)" 버튼 추가
  const carryBtn = (zone === 'todo')
    ? `<button class="icon-btn" data-action="carry-tomorrow" title="내일로 이월" aria-label="내일로 이월">→</button>`
    : '';

  card.innerHTML = `
    <div class="row">
      <div class="title">${escapeHtml(item.title)}</div>
      <div class="right">
        <span class="badge">${zone === 'big3' ? 'BIG 3' : 'TODO'}</span>
        ${carryBtn}
        <button class="icon-btn" data-action="delete-card" title="삭제" aria-label="삭제">✕</button>
      </div>
    </div>
  `;
  return card;
}

/* ---------- Timetable: wrap rendering ---------- */
function splitBlockIntoSegments(block){
  const { startQ, endQExclusive } = getBlockRangeQ(block);

  const segments = [];
  let q = startQ;

  while(q < endQExclusive){
    const row = Math.floor(q / 4);
    const colStart = q % 4;
    const rowEndQ = (row + 1) * 4;
    const q2 = Math.min(endQExclusive, rowEndQ);
    const colEndExclusive = colStart + (q2 - q);

    segments.push({
      row,
      colStart,
      colEndExclusive,
      isFirst: (q === startQ),
      isLast: (q2 === endQExclusive),
    });
    q = q2;
  }
  return segments;
}

function makeSegmentEl(block, seg, segIndex){
  const div = document.createElement('div');
  div.className = `block-seg draggable-seg ${block.done ? 'done' : ''}`;
  div.dataset.kind = 'seg';
  div.dataset.blockId = block.id;
  div.dataset.segIndex = String(segIndex);

  div.style.gridRow = String(seg.row + 1);
  div.style.gridColumn = `${seg.colStart + 1} / ${seg.colEndExclusive + 1}`;

  if(block.bg && block.fg){
    div.style.setProperty('--bg', block.bg);
    div.style.setProperty('--fg', block.fg);
  }

  const actionsHtml = seg.isFirst ? `
    <div class="block-actions">
      <button class="icon-btn" data-action="toggle-done" title="완료" aria-label="완료">✓</button>
      <button class="icon-btn" data-action="delete-block" title="삭제" aria-label="삭제">✕</button>
    </div>` : '';

  const leftHandle = seg.isFirst ? `<div class="resize-handle-left" data-resize="left"></div>` : '';
  const rightHandle = seg.isLast ? `<div class="resize-handle-right" data-resize="right"></div>` : '';

  div.innerHTML = `
    ${actionsHtml}
    ${leftHandle}
    ${rightHandle}
    <div class="title">${escapeHtml(block.title)}</div>
  `;
  return div;
}

function renderSchedule(){
  els.schedule.innerHTML = '';
  state.blocks.forEach(block => {
    const segs = splitBlockIntoSegments(block);
    segs.forEach((seg, i) => els.schedule.appendChild(makeSegmentEl(block, seg, i)));
  });
  requestAnimationFrame(() => refreshCellRects());
}

function renderAll(){
  els.todoList.innerHTML = '';
  els.big3List.innerHTML = '';

  state.todos.forEach(t => els.todoList.appendChild(makeCard(t,'todo')));
  state.big3.forEach(t => els.big3List.appendChild(makeCard(t,'big3')));

  renderSchedule();
  wireInteractions();
}

/* ---------- CRUD ---------- */
function addTodo(title){
  const t = title.trim();
  if(!t) return;
  state.todos.unshift({ id: uid(), title: t });
  saveState(currentDate, state);
  renderAll();
  els.todoInput.value = '';
  els.todoInput.focus();
}

function deleteCard(cardId){
  state.todos = state.todos.filter(x => x.id !== cardId);
  state.big3 = state.big3.filter(x => x.id !== cardId);
  saveState(currentDate, state);
  renderAll();
}

function carryTodoToTomorrow(cardId){
  // 오늘 ToDo에서 해당 카드 찾기
  const idx = state.todos.findIndex(x => x.id === cardId);
  if(idx < 0) return;
  const [item] = state.todos.splice(idx, 1);

  // 오늘 저장
  saveState(currentDate, state);

  // 내일 state 로드 후 추가
  const tomorrowISO = addDaysISO(currentDate, 1);
  const nextState = loadState(tomorrowISO);
  nextState.todos.unshift(item);
  saveState(tomorrowISO, nextState);

  renderAll();
}

function moveCardTo(cardId, from, to){
  if(from === to) return;
  const fromArr = from === 'todo' ? state.todos : state.big3;
  const toArr = to === 'todo' ? state.todos : state.big3;

  const idx = fromArr.findIndex(x => x.id === cardId);
  if(idx < 0) return;

  if(to === 'big3' && toArr.length >= 3) return;

  const [item] = fromArr.splice(idx,1);
  toArr.unshift(item);

  saveState(currentDate, state);
  renderAll();
}

function createBlockFromCard(cardId){
  const item = state.todos.find(x=>x.id===cardId) || state.big3.find(x=>x.id===cardId);
  if(!item) return null;

  const { bg, fg } = pickNextColor();

  const b = {
    id: uid(),
    title: item.title,
    startMin: 0,
    durationMin: 60,
    done: false,
    bg, fg,
  };
  state.blocks.push(b);

  saveState(currentDate, state);
  return b;
}

function updateBlock(id, patch){
  const b = state.blocks.find(x => x.id === id);
  if(!b) return;
  Object.assign(b, patch);
  saveState(currentDate, state);
  renderAll();
}

function deleteBlock(id){
  state.blocks = state.blocks.filter(x => x.id !== id);
  saveState(currentDate, state);
  renderAll();
}

/* ---------- Resize (overlap-safe) ---------- */
let resizeState = null;
function beginResize(blockId, edge){
  const b = state.blocks.find(x=>x.id===blockId);
  if(!b) return;
  const { startQ, endQExclusive } = getBlockRangeQ(b);
  resizeState = { blockId, edge, startQ, endQExclusive };
  document.body.style.cursor = 'ew-resize';
}
function endResize(){
  resizeState = null;
  document.body.style.cursor = '';
}
function applyResizeByPointer(clientX, clientY){
  if(!resizeState) return;

  const idx = cellIndexFromPoint(clientX, clientY);
  if(idx < 0) return;

  const { row, col } = idxToRowCol(idx);
  const pointerQ = clamp(row * 4 + col, 0, totalQuartersInDayRange()-1);

  const b = state.blocks.find(x=>x.id===resizeState.blockId);
  if(!b) return;

  const occ = buildOccupiedQ(b.id);

  if(resizeState.edge === 'right'){
    const fixedStartQ = resizeState.startQ;
    const desiredEnd = clamp(pointerQ + 1, fixedStartQ + 1, totalQuartersInDayRange());
    const desiredDurQ = desiredEnd - fixedStartQ;
    const durQ = clampDurNoOverlap(occ, fixedStartQ, desiredDurQ);

    b.startMin = quarterToMin(fixedStartQ);
    b.durationMin = quarterToMin(durQ);
  } else {
    const fixedEnd = resizeState.endQExclusive;
    const desiredStart = clamp(pointerQ, 0, fixedEnd - 1);
    const safeStart = clampStartNoOverlapWithFixedEnd(occ, desiredStart, fixedEnd);

    b.startMin = quarterToMin(safeStart);
    b.durationMin = quarterToMin(fixedEnd - safeStart);
  }

  saveState(currentDate, state);
  renderAll();
}

/* ---------- Interactions ---------- */
function wireInteractions(){
  interact('.draggable').unset();
  interact('.droppable').unset();
  interact('.draggable-seg').unset();

  interact('.draggable').draggable({
    inertia: true,
    listeners: {
      move (event) {
        const target = event.target;
        const x = (parseFloat(target.getAttribute('data-x')) || 0) + event.dx;
        const y = (parseFloat(target.getAttribute('data-y')) || 0) + event.dy;
        target.style.transform = `translate(${x}px, ${y}px)`;
        target.setAttribute('data-x', x);
        target.setAttribute('data-y', y);
      },
      end (event) {
        const target = event.target;
        target.style.transform = '';
        target.removeAttribute('data-x');
        target.removeAttribute('data-y');
      }
    }
  });

  interact('.droppable').dropzone({
    overlap: 0.25,
    ondropactivate (event) { event.target.classList.add('drop-active'); },
    ondropdeactivate (event) { event.target.classList.remove('drop-active'); },
    ondrop (event) {
      const zone = event.target.dataset.dropzone;
      const dragged = event.relatedTarget;
      if(dragged.dataset.kind !== 'card') return;

      const id = dragged.dataset.id;
      const from = dragged.dataset.zone;

      if(zone === 'todo' || zone === 'big3'){
        moveCardTo(id, from, zone);
        return;
      }

      if(zone === 'schedule'){
        const b = createBlockFromCard(id);
        if(!b) return;

        const idx = cellIndexFromPoint(event.dragEvent.clientX, event.dragEvent.clientY);
        let startQ = 0;
        if(idx >= 0){
          const { row, col } = idxToRowCol(idx);
          startQ = clamp(row * 4 + col, 0, totalQuartersInDayRange()-1);
        }

        const occ = buildOccupiedQ(b.id);
        const { durQ } = getBlockRangeQ(b);
        const freeStart = findFreeStart(occ, startQ, durQ);
        if(freeStart != null){
          b.startMin = quarterToMin(freeStart);
        }

        saveState(currentDate, state);
        renderAll();
      }
    }
  });

  interact('.draggable-seg').draggable({
    inertia: true,
    listeners: {
      move (event) {
        const origin = event.interaction.downEvent?.target;
        if(origin && origin.closest && origin.closest('[data-resize], .block-actions, button')) return;

        const target = event.target;
        const x = (parseFloat(target.getAttribute('data-x')) || 0) + event.dx;
        const y = (parseFloat(target.getAttribute('data-y')) || 0) + event.dy;
        target.style.transform = `translate(${x}px, ${y}px)`;
        target.setAttribute('data-x', x);
        target.setAttribute('data-y', y);
      },
      end (event) {
        const origin = event.interaction.downEvent?.target;
        const target = event.target;

        if(origin && origin.closest && origin.closest('[data-resize], .block-actions, button')) {
          target.style.transform = '';
          target.removeAttribute('data-x');
          target.removeAttribute('data-y');
          return;
        }

        const blockId = target.dataset.blockId;
        const b = state.blocks.find(x=>x.id===blockId);
        if(!b) return;

        const clientX = event.clientX ?? event.interaction?.curCoords?.client?.x;
        const clientY = event.clientY ?? event.interaction?.curCoords?.client?.y;

        if(clientX != null && clientY != null){
          const idx = cellIndexFromPoint(clientX, clientY);
          if(idx >= 0){
            const { row, col } = idxToRowCol(idx);
            const proposedStartQ = clamp(row * 4 + col, 0, totalQuartersInDayRange()-1);

            const { durQ } = getBlockRangeQ(b);
            const occ = buildOccupiedQ(b.id);

            const freeStart = findFreeStart(occ, proposedStartQ, durQ);
            if(freeStart != null){
              b.startMin = quarterToMin(freeStart);
              saveState(currentDate, state);
            }
          }
        }

        target.style.transform = '';
        target.removeAttribute('data-x');
        target.removeAttribute('data-y');
        renderAll();
      }
    }
  });
}

/* ---------- UI Events ---------- */
els.addTodo.addEventListener('click', () => addTodo(els.todoInput.value));
els.todoInput.addEventListener('keydown', (e) => {
  if(e.key === 'Enter') addTodo(els.todoInput.value);
});

els.day.value = currentDate;
els.day.addEventListener('change', () => {
  currentDate = els.day.value || todayISO();
  state = loadState(currentDate);
  renderAll();
});

els.clearDay.addEventListener('click', () => {
  state = normalizeState({ todos: [], big3: [], blocks: [], colorCursor: 0 });
  saveState(currentDate, state);
  renderAll();
});

function handleCardClicks(e){
  const delBtn = e.target.closest?.('[data-action="delete-card"]');
  const carryBtn = e.target.closest?.('[data-action="carry-tomorrow"]');

  if(delBtn){
    e.preventDefault(); e.stopPropagation();
    const card = delBtn.closest('.card');
    if(card) deleteCard(card.dataset.id);
    return;
  }

  if(carryBtn){
    e.preventDefault(); e.stopPropagation();
    const card = carryBtn.closest('.card');
    if(card) carryTodoToTomorrow(card.dataset.id);
    return;
  }
}
els.todoList.addEventListener('click', handleCardClicks);
els.big3List.addEventListener('click', handleCardClicks);

// resize
els.schedule.addEventListener('pointerdown', (e) => {
  const resizeEl = e.target.closest?.('[data-resize]');
  if(!resizeEl) return;

  e.preventDefault();
  e.stopPropagation();

  const seg = resizeEl.closest('.block-seg');
  if(!seg) return;

  const blockId = seg.dataset.blockId;
  const edge = resizeEl.dataset.resize;
  beginResize(blockId, edge);

  const onMove = (ev) => applyResizeByPointer(ev.clientX, ev.clientY);
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    endResize();
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
});

// block actions
els.schedule.addEventListener('click', (e) => {
  const btn = e.target.closest?.('[data-action]');
  if(!btn) return;

  e.preventDefault();
  e.stopPropagation();

  const seg = btn.closest('.block-seg');
  if(!seg) return;

  const blockId = seg.dataset.blockId;
  const action = btn.dataset.action;

  if(action === 'delete-block'){
    deleteBlock(blockId);
  } else if(action === 'toggle-done'){
    const b = state.blocks.find(x=>x.id===blockId);
    if(!b) return;
    updateBlock(blockId, { done: !b.done });
  }
});

window.addEventListener('resize', () => refreshCellRects());

/* ---------- Init ---------- */
renderTimeLabelsAndGrid();
renderAll();
els.todoInput.focus();