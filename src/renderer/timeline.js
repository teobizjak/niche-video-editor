// The visual timeline under the preview. Everything is a block you can drag
// (move) or stretch (drag an edge). Times are source-clip seconds.
const LABEL_W = 92;
const EDGE_PX = 7;
const SNAP_PX = 8;
const LANE_H = 24;

const TRACKS = [
  { id: 'clip', label: 'Clip' },
  { id: 'captions', label: 'Captions' },
  { id: 'effects', label: 'Effects' },
  { id: 'memes', label: 'Memes' },
  { id: 'sounds', label: 'Sounds' },
];

const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

export function initTimeline({ root, getProject, getTime, seek, onLive, onCommit, onDelete, onSplit, onEditCaption }) {
  root.innerHTML = `
    <div class="tl-toolbar">
      <span class="muted">Drag to move, drag an edge to change length. Double-click a caption to edit it.</span>
      <span class="spacer"></span>
      <button class="small ghost" data-act="split" title="Split the caption at the playhead (S)">✂ Split</button>
      <button class="small ghost" data-act="delete" title="Delete the selected block (Delete)">🗑 Delete</button>
      <label class="tl-zoom">Zoom <input type="range" min="1" max="8" step="0.1" value="1" /></label>
    </div>
    <div class="tl-body">
      <div class="tl-labels"></div>
      <div class="tl-scroll"><div class="tl-inner"><div class="tl-ruler"></div><div class="tl-tracks"></div><div class="tl-playhead"></div></div></div>
    </div>`;
  const scroll = root.querySelector('.tl-scroll');
  const inner = root.querySelector('.tl-inner');
  const ruler = root.querySelector('.tl-ruler');
  const tracksEl = root.querySelector('.tl-tracks');
  const playheadEl = root.querySelector('.tl-playhead');
  const labels = root.querySelector('.tl-labels');
  const zoomInput = root.querySelector('.tl-zoom input');

  labels.innerHTML = '<div class="tl-label ruler-label"></div>' + TRACKS.map((t) => `<div class="tl-label">${t.label}</div>`).join('');
  const rows = {};
  for (const t of TRACKS) {
    const row = document.createElement('div');
    row.className = `tl-row tl-${t.id}`;
    row.dataset.track = t.id;
    tracksEl.append(row);
    rows[t.id] = row;
  }

  let pps = 50; // pixels per second
  let selected = null; // { kind, id }
  let drag = null;
  let lastKey = '';

  const duration = () => getProject().clip.duration || 0;

  function computeScale() {
    const width = Math.max(200, scroll.clientWidth - 8);
    const d = duration() || 10;
    pps = (width / d) * Number(zoomInput.value);
    inner.style.width = `${Math.ceil(d * pps) + 8}px`;
  }

  // ---------- model access ----------
  function itemsFor(track) {
    const p = getProject();
    if (track === 'captions') return p.captions.map((c) => ({ kind: 'caption', obj: c, start: c.start, end: c.end, text: c.text || '…' }));
    if (track === 'effects') {
      return p.effects.map((e) => ({ kind: 'effect', obj: e, start: e.start, end: e.end, text: e.type === 'zoom' ? '🔍 Punch-in' : '⬛ B&W', cls: `fx-${e.type}` }));
    }
    if (track === 'memes' || track === 'sounds') {
      const k = track === 'memes' ? 'meme' : 'sound';
      return p.inserts
        .filter((i) => i.kind === k)
        .map((i) => ({
          kind: 'insert',
          obj: i,
          start: i.at,
          end: i.at + i.duration,
          text: `${i.pauseClip ? '⏸ ' : ''}${i.name || 'item'}`,
          cls: i.pauseClip ? 'paused' : i.mode === 'overlay' ? 'overlay' : '',
        }));
    }
    if (track === 'clip') {
      const c = p.clip;
      const end = c.trimEnd > c.trimStart ? c.trimEnd : c.duration;
      return [{ kind: 'trim', obj: c, start: c.trimStart || 0, end, text: 'Kept part of the clip' }];
    }
    return [];
  }

  function setTimes(item, start, end, mode) {
    const o = item.obj;
    if (item.kind === 'insert') {
      if (mode === 'start' && o.media !== 'image' && o.mediaDuration) {
        // trimming the front of a meme/sound skips into it
        const delta = start - o.at;
        o.offset = Math.min(Math.max(0, o.offset + delta), Math.max(0, o.mediaDuration - 0.1));
      }
      o.at = start;
      o.duration = end - start;
    } else if (item.kind === 'trim') {
      o.trimStart = start;
      o.trimEnd = end >= duration() - 0.01 ? 0 : end;
    } else {
      o.start = start;
      o.end = end;
    }
  }

  // ---------- rendering ----------
  function key() {
    const p = getProject();
    return JSON.stringify([p.clip.duration, p.clip.trimStart, p.clip.trimEnd, p.captions, p.effects, p.inserts.map((i) => [i.id, i.at, i.duration, i.name, i.pauseClip, i.mode]), selected, pps]);
  }

  function render() {
    computeScale();
    const d = duration();
    // ruler
    ruler.replaceChildren();
    const step = pps > 120 ? 0.5 : pps > 40 ? 1 : pps > 15 ? 2 : 5;
    for (let t = 0; t <= d + 1e-6; t += step) {
      const tick = document.createElement('div');
      tick.className = 'tl-tick';
      tick.style.left = `${t * pps}px`;
      if (Math.abs(t - Math.round(t)) < 1e-6) tick.textContent = fmt(t).replace(/\.0$/, '');
      ruler.append(tick);
    }
    const labelEls = labels.querySelectorAll('.tl-label:not(.ruler-label)');
    TRACKS.forEach((t, ti) => {
      const row = rows[t.id];
      row.replaceChildren();
      // overlapping blocks go on separate lanes so none hides another
      const laneEnds = [];
      const items = itemsFor(t.id).sort((a, b) => a.start - b.start);
      for (const it of items) {
        let lane = laneEnds.findIndex((e) => e <= it.start + 1e-6);
        if (lane < 0) lane = laneEnds.length;
        laneEnds[lane] = it.end;
        it.lane = lane;
      }
      const h = Math.max(1, laneEnds.length) * LANE_H + 6;
      row.style.height = `${h}px`;
      labelEls[ti].style.height = `${h}px`;
      for (const it of items) {
        const b = document.createElement('div');
        b.className = `tl-block tl-b-${it.kind} ${it.cls || ''}`;
        if (selected && selected.id === (it.obj.id || 'trim')) b.classList.add('sel');
        b.style.left = `${it.start * pps}px`;
        b.style.top = `${3 + it.lane * LANE_H}px`;
        b.style.width = `${Math.max(4, (it.end - it.start) * pps)}px`;
        b.textContent = it.text;
        b.title = `${it.text}\n${fmt(it.start)} – ${fmt(it.end)}`;
        b._item = it;
        b._track = t.id;
        row.append(b);
      }
    });
    // dim the trimmed-away parts
    const p = getProject();
    const trimEnd = p.clip.trimEnd > p.clip.trimStart ? p.clip.trimEnd : d;
    inner.style.setProperty('--trim-a', `${(p.clip.trimStart || 0) * pps}px`);
    inner.style.setProperty('--trim-b', `${trimEnd * pps}px`);
    lastKey = key();
    playhead(getTime());
  }

  function playhead(t) {
    const x = t * pps;
    playheadEl.style.left = `${x}px`;
    // follow the playhead while playing
    if (!drag && (x < scroll.scrollLeft || x > scroll.scrollLeft + scroll.clientWidth - 30)) {
      scroll.scrollLeft = Math.max(0, x - 60);
    }
  }

  // Re-render when the project changed somewhere else (lists, undo, auto edit).
  function sync() {
    if (drag) return;
    if (key() !== lastKey) render();
  }

  // ---------- snapping ----------
  function snapTargets(except) {
    const pts = [getTime(), 0, duration()];
    for (const t of TRACKS) {
      for (const it of itemsFor(t.id)) {
        if (it.obj === except) continue;
        pts.push(it.start, it.end);
      }
    }
    return pts;
  }
  function snap(t, targets, disabled) {
    if (disabled) return t;
    let best = t;
    let bestPx = SNAP_PX;
    for (const p of targets) {
      const dpx = Math.abs(p - t) * pps;
      if (dpx < bestPx) {
        bestPx = dpx;
        best = p;
      }
    }
    return best;
  }

  // ---------- pointer handling ----------
  const timeAt = (clientX) => {
    const r = inner.getBoundingClientRect();
    return Math.min(duration(), Math.max(0, (clientX - r.left) / pps));
  };

  tracksEl.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('.tl-block');
    if (!b) {
      // click on an empty spot: move the playhead there
      selected = null;
      seek(timeAt(e.clientX));
      render();
      return;
    }
    const it = b._item;
    selected = { kind: it.kind, id: it.obj.id || 'trim', track: b._track };
    const r = b.getBoundingClientRect();
    const mode = e.clientX - r.left < EDGE_PX ? 'start' : r.right - e.clientX < EDGE_PX ? 'end' : it.kind === 'trim' ? null : 'move';
    if (!mode) {
      seek(timeAt(e.clientX));
      render();
      return;
    }
    drag = { it, mode, x0: e.clientX, start: it.start, end: it.end, targets: snapTargets(it.obj), moved: false };
    try { tracksEl.setPointerCapture(e.pointerId); } catch {}
    render();
  });

  tracksEl.addEventListener('pointermove', (e) => {
    const b = e.target.closest('.tl-block');
    if (!drag) {
      if (b) {
        const r = b.getBoundingClientRect();
        const edge = e.clientX - r.left < EDGE_PX || r.right - e.clientX < EDGE_PX;
        b.style.cursor = edge ? 'ew-resize' : b._item.kind === 'trim' ? 'pointer' : 'grab';
      }
      return;
    }
    const dt = (e.clientX - drag.x0) / pps;
    if (Math.abs(e.clientX - drag.x0) > 2) drag.moved = true;
    const d = duration();
    const len = drag.end - drag.start;
    let s = drag.start;
    let en = drag.end;
    if (drag.mode === 'move') {
      s = Math.min(Math.max(0, drag.start + dt), d - len);
      const snappedS = snap(s, drag.targets, e.altKey);
      const snappedE = snap(s + len, drag.targets, e.altKey);
      if (snappedS !== s) s = snappedS;
      else if (snappedE !== s + len) s = snappedE - len;
      en = s + len;
    } else if (drag.mode === 'start') {
      s = Math.min(Math.max(0, snap(drag.start + dt, drag.targets, e.altKey)), drag.end - 0.1);
    } else {
      en = Math.max(Math.min(d, snap(drag.end + dt, drag.targets, e.altKey)), drag.start + 0.1);
    }
    s = Math.round(s * 100) / 100;
    en = Math.round(en * 100) / 100;
    setTimes(drag.it, s, en, drag.mode);
    if (drag.mode === 'move') {
      drag.start = drag.start; // keep the origin
    }
    // show the frame under the edge being dragged
    seek(drag.mode === 'end' ? Math.max(0, en - 0.03) : s);
    // move the dragged block without a full re-render
    const el = [...tracksEl.querySelectorAll('.tl-block.sel')][0];
    if (el) {
      el.style.left = `${s * pps}px`;
      el.style.width = `${Math.max(4, (en - s) * pps)}px`;
    }
    onLive();
  });

  function endDrag() {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    render();
    if (moved) onCommit();
  }
  tracksEl.addEventListener('pointerup', endDrag);
  tracksEl.addEventListener('pointercancel', endDrag);

  // Scrub by dragging on the ruler.
  let scrubbing = false;
  ruler.addEventListener('pointerdown', (e) => {
    scrubbing = true;
    try { ruler.setPointerCapture(e.pointerId); } catch {}
    seek(timeAt(e.clientX));
  });
  ruler.addEventListener('pointermove', (e) => scrubbing && seek(timeAt(e.clientX)));
  ruler.addEventListener('pointerup', () => (scrubbing = false));

  // Double-click a caption to edit its text in place.
  tracksEl.addEventListener('dblclick', (e) => {
    const b = e.target.closest('.tl-block');
    if (!b || b._item.kind !== 'caption') return;
    const cap = b._item.obj;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tl-edit';
    input.value = cap.text;
    b.replaceChildren(input);
    input.focus();
    input.select();
    const done = (save) => {
      if (save) onEditCaption(cap, input.value);
      render();
    };
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') done(true);
      if (ev.key === 'Escape') done(false);
    });
    input.addEventListener('blur', () => done(true), { once: true });
  });

  function selectedItem() {
    if (!selected) return null;
    for (const t of TRACKS) for (const it of itemsFor(t.id)) if ((it.obj.id || 'trim') === selected.id) return it;
    return null;
  }

  function deleteSelected() {
    const it = selectedItem();
    if (!it || it.kind === 'trim') return;
    onDelete(it.kind, it.obj);
    selected = null;
    render();
  }

  function splitAtPlayhead() {
    const t = getTime();
    let it = selectedItem();
    if (!it || it.kind !== 'caption' || t <= it.start || t >= it.end) {
      it = itemsFor('captions').find((c) => t > c.start + 0.05 && t < c.end - 0.05);
    }
    if (!it) return;
    onSplit(it.obj, t);
    render();
  }

  root.querySelector('[data-act="delete"]').addEventListener('click', deleteSelected);
  root.querySelector('[data-act="split"]').addEventListener('click', splitAtPlayhead);
  zoomInput.addEventListener('input', () => {
    const t = getTime();
    render();
    scroll.scrollLeft = Math.max(0, t * pps - scroll.clientWidth / 2);
  });
  scroll.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomInput.value = Math.min(8, Math.max(1, Number(zoomInput.value) * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      zoomInput.dispatchEvent(new Event('input'));
    },
    { passive: false },
  );

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (['input', 'textarea', 'select'].includes(tag)) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selected) {
        e.preventDefault();
        deleteSelected();
      }
    } else if (e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      splitAtPlayhead();
    }
  });

  new ResizeObserver(() => render()).observe(scroll);
  render();
  return { render, sync, playhead, get selected() { return selected; } };
}
