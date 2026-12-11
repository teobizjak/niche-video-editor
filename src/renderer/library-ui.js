// Left panel: the meme and sound library.
const $ = (sel) => document.querySelector(sel);

export function fileUrl(p) {
  let s = p.replace(/\\/g, '/');
  if (!s.startsWith('/')) s = '/' + s;
  return 'file://' + encodeURI(s).replace(/#/g, '%23').replace(/\?/g, '%3F');
}

function dur(sec) {
  if (!sec) return '';
  return sec < 60 ? `${sec.toFixed(1)}s` : `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
}

export function initLibrary({ onPlace, toast }) {
  let state = { dir: '', items: [], tags: [] };
  let kind = 'meme';
  let selectedId = null;
  const activeTags = new Set();
  const player = new Audio();
  let playingId = null;

  async function refresh(next) {
    state = next || (await window.api.library.get());
    if (selectedId && !state.items.some((i) => i.id === selectedId)) selectedId = null;
    render();
  }

  function visibleItems() {
    const q = $('#lib-search').value.trim().toLowerCase();
    return state.items.filter((it) => {
      if (it.kind !== kind) return false;
      for (const t of activeTags) if (!it.tags.includes(t)) return false;
      if (!q) return true;
      return it.name.toLowerCase().includes(q) || it.tags.some((t) => t.includes(q));
    });
  }

  function render() {
    $('#lib-dir').textContent = state.dir;
    $('#lib-dir').title = state.dir;
    $('#lib-count-meme').textContent = state.items.filter((i) => i.kind === 'meme').length;
    $('#lib-count-sound').textContent = state.items.filter((i) => i.kind === 'sound').length;
    document.querySelectorAll('.lib-tabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.kind === kind));

    // Tag chips for this kind only.
    const counts = new Map();
    for (const it of state.items) if (it.kind === kind) for (const t of it.tags) counts.set(t, (counts.get(t) || 0) + 1);
    const chips = $('#lib-tags');
    chips.replaceChildren();
    [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 24)
      .forEach(([tag]) => {
        const c = document.createElement('span');
        c.className = 'chip' + (activeTags.has(tag) ? ' on' : '');
        c.textContent = tag;
        c.addEventListener('click', () => {
          if (activeTags.has(tag)) activeTags.delete(tag);
          else activeTags.add(tag);
          render();
        });
        chips.append(c);
      });

    const list = $('#lib-items');
    list.classList.toggle('sounds', kind === 'sound');
    list.replaceChildren();
    const items = visibleItems();
    for (const it of items) list.append(kind === 'sound' ? soundCard(it) : memeCard(it));
    const total = state.items.filter((i) => i.kind === kind).length;
    $('#lib-empty').classList.toggle('hidden', total > 0);
    renderEditor();
  }

  function selectable(card, it) {
    card.classList.toggle('sel', it.id === selectedId);
    card.draggable = true;
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/x-nve-item', it.id);
      e.dataTransfer.effectAllowed = 'copy';
    });
    card.addEventListener('click', () => {
      selectedId = it.id;
      render();
    });
    card.addEventListener('dblclick', () => onPlace(it, 'cover'));
    card.title = `${it.name}\n${it.tags.join(', ')}\nDouble-click to add at the playhead`;
  }

  function memeCard(it) {
    const card = document.createElement('div');
    card.className = 'lib-card';
    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    const img = document.createElement('img');
    img.loading = 'lazy';
    if (it.thumb) img.src = fileUrl(it.thumb);
    else if (it.media === 'image') img.src = fileUrl(it.path);
    thumb.append(img);
    if (it.duration) {
      const d = document.createElement('span');
      d.className = 'dur';
      d.textContent = dur(it.duration);
      thumb.append(d);
    }
    if (it.media === 'video') {
      let v = null;
      card.addEventListener('mouseenter', () => {
        v = document.createElement('video');
        v.src = fileUrl(it.path);
        v.muted = true;
        v.loop = true;
        v.autoplay = true;
        thumb.prepend(v);
        img.style.display = 'none';
      });
      card.addEventListener('mouseleave', () => {
        if (v) v.remove();
        v = null;
        img.style.display = '';
      });
    }
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML = '<div class="name"></div><div class="tags"></div>';
    meta.querySelector('.name').textContent = it.name;
    meta.querySelector('.tags').textContent = it.tags.join(', ') || 'no tags';
    card.append(thumb, meta);
    selectable(card, it);
    return card;
  }

  function soundCard(it) {
    const card = document.createElement('div');
    card.className = 'lib-card lib-sound';
    const play = document.createElement('button');
    play.className = 'play';
    play.textContent = playingId === it.id ? '■' : '▶';
    play.title = 'Listen';
    play.addEventListener('click', (e) => {
      e.stopPropagation();
      if (playingId === it.id) {
        player.pause();
        playingId = null;
      } else {
        player.src = fileUrl(it.path);
        player.currentTime = 0;
        player.play();
        playingId = it.id;
      }
      render();
    });
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML = '<div class="name"></div><div class="tags"></div>';
    meta.querySelector('.name').textContent = `${it.name}  ·  ${dur(it.duration)}`;
    meta.querySelector('.tags').textContent = it.tags.join(', ') || 'no tags';
    card.append(play, meta);
    selectable(card, it);
    return card;
  }
  player.addEventListener('ended', () => {
    playingId = null;
    render();
  });

  function selected() {
    return state.items.find((i) => i.id === selectedId) || null;
  }

  function renderEditor() {
    const it = selected();
    $('#lib-editor').classList.toggle('hidden', !it);
    if (!it) return;
    if (document.activeElement !== $('#lib-name')) $('#lib-name').value = it.name;
    if (document.activeElement !== $('#lib-tags-input')) $('#lib-tags-input').value = it.tags.join(', ');
    $('#lib-place-overlay').classList.toggle('hidden', it.kind !== 'meme');
  }

  async function saveField(patch) {
    const it = selected();
    if (!it) return;
    try {
      await refresh(await window.api.library.update(it.id, patch));
    } catch (err) {
      toast(err.message);
    }
  }

  $('#lib-name').addEventListener('change', (e) => saveField({ name: e.target.value }));
  $('#lib-tags-input').addEventListener('change', (e) => saveField({ tags: e.target.value }));
  $('#lib-place').addEventListener('click', () => selected() && onPlace(selected(), 'cover'));
  $('#lib-place-overlay').addEventListener('click', () => selected() && onPlace(selected(), 'overlay'));
  $('#lib-delete').addEventListener('click', async () => {
    const it = selected();
    if (!it) return;
    // A two-step confirm in the button itself (no blocking dialogs).
    const btn = $('#lib-delete');
    if (btn.dataset.armed !== it.id) {
      btn.dataset.armed = it.id;
      btn.textContent = 'Click again to delete';
      setTimeout(() => {
        btn.dataset.armed = '';
        btn.textContent = 'Delete from library';
      }, 3000);
      return;
    }
    btn.dataset.armed = '';
    btn.textContent = 'Delete from library';
    await refresh(await window.api.library.remove(it.id));
    toast(`Deleted "${it.name}".`);
  });

  document.querySelectorAll('.lib-tabs .tab').forEach((b) =>
    b.addEventListener('click', () => {
      kind = b.dataset.kind;
      activeTags.clear();
      selectedId = null;
      render();
    }),
  );
  $('#lib-search').addEventListener('input', render);
  $('#lib-menu-btn').addEventListener('click', () => $('#lib-menu').classList.toggle('hidden'));
  $('#lib-open-folder').addEventListener('click', () => window.api.library.openFolder());
  $('#lib-change-folder').addEventListener('click', async () => refresh(await window.api.library.chooseDir()));

  async function importFiles(files) {
    try {
      const r = await window.api.library.import(files, files ? undefined : kind);
      await refresh(r);
      if (r.added.length) {
        kind = r.added[0].kind;
        selectedId = r.added[0].id;
        render();
        toast(`Added ${r.added.length} item${r.added.length > 1 ? 's' : ''}. Give them tags so the auto edit can find them.`);
      }
      if (r.skipped.length) toast(`Skipped ${r.skipped.length}: ${r.skipped[0].reason}`);
    } catch (err) {
      toast(`Import failed: ${err.message}`);
    }
  }
  $('#lib-add').addEventListener('click', () => importFiles(null));

  const panel = $('#library');
  panel.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    panel.classList.add('drag');
  });
  panel.addEventListener('dragleave', () => panel.classList.remove('drag'));
  panel.addEventListener('drop', (e) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    panel.classList.remove('drag');
    importFiles([...e.dataTransfer.files].map((f) => window.api.pathForFile(f)));
  });

  refresh();
  return {
    get: (id) => state.items.find((i) => i.id === id) || null,
    refresh,
  };
}
