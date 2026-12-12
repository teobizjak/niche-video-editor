// "🔥 Trending": find what's viral with Claude, then download and add.
const $ = (sel) => document.querySelector(sel);

export function initTrending({ toast, onLibraryChanged, openSettings }) {
  const modal = $('#trend-modal');
  let items = [];
  let busy = false;

  window.api.trending.onProgress((p) => {
    if (p.text) $('#trend-status').textContent = p.text;
    if (p.id) {
      const el = document.querySelector(`.trend-item[data-id="${p.id}"] .t-state`);
      if (el) {
        el.className = `t-state ${p.state}`;
        el.textContent = p.state === 'working' ? 'Downloading…' : p.state === 'done' ? '✓ Added' : '✕ Failed';
        el.title = p.error || '';
      }
    }
  });

  function show(step) {
    $('#trend-form').classList.toggle('hidden', step !== 'form');
    $('#trend-list').classList.toggle('hidden', step === 'form');
    $('#trend-find').classList.toggle('hidden', step !== 'form');
    $('#trend-import').classList.toggle('hidden', step !== 'list');
  }

  function setBusy(b) {
    busy = b;
    $('#trend-find').disabled = b;
    $('#trend-import').disabled = b;
    $('#trend-close').textContent = b ? 'Stop' : 'Close';
  }

  function renderList() {
    const box = $('#trend-items');
    box.replaceChildren();
    for (const it of items) {
      const row = document.createElement('label');
      row.className = 'trend-item';
      row.dataset.id = it.id;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = it.selected !== false;
      cb.addEventListener('input', () => {
        it.selected = cb.checked;
        updateCount();
      });
      const info = document.createElement('div');
      info.innerHTML = '<div class="t-name"></div><div class="t-meta"></div><div class="t-meta t-why"></div>';
      info.querySelector('.t-name').textContent = `${it.kind === 'sound' ? '🔊' : '🖼'} ${it.name}`;
      info.querySelectorAll('.t-meta')[0].textContent = `${it.tags.join(', ')} · ${it.seconds}s`;
      info.querySelector('.t-why').textContent = it.why;
      const state = document.createElement('span');
      state.className = 't-state';
      row.append(cb, info, state);
      box.append(row);
    }
    updateCount();
  }

  function updateCount() {
    const n = items.filter((i) => i.selected !== false).length;
    $('#trend-import').textContent = `Download & add ${n}`;
    $('#trend-import').disabled = busy || n === 0;
    $('#trend-all').checked = n === items.length;
  }

  $('#trend-all').addEventListener('input', (e) => {
    items.forEach((i) => (i.selected = e.target.checked));
    renderList();
  });

  $('#lib-trending').addEventListener('click', async () => {
    const st = await window.api.trending.status();
    if (!st.hasKey) return openSettings('Add a Claude API key to find trending memes and sounds.');
    $('#trend-consent').classList.toggle('hidden', st.ytdlp.installed);
    $('#trend-title').textContent = '🔥 Get trending memes & sounds';
    $('#trend-status').textContent = '';
    items = [];
    show('form');
    setBusy(false);
    modal.classList.remove('hidden');
  });

  $('#trend-close').addEventListener('click', () => {
    if (busy) {
      window.api.trending.cancel();
      $('#trend-status').textContent = 'Stopping after the current one…';
      return;
    }
    modal.classList.add('hidden');
  });

  $('#trend-find').addEventListener('click', async () => {
    setBusy(true);
    $('#trend-status').textContent = 'Searching the web for what is trending… (about a minute)';
    const r = await window.api.trending.find({
      memes: Number($('#trend-memes').value) || 0,
      sounds: Number($('#trend-sounds').value) || 0,
      focus: $('#trend-focus').value,
    });
    setBusy(false);
    if (r.error) {
      $('#trend-status').textContent = r.error;
      return;
    }
    items = r.items;
    if (!items.length) {
      $('#trend-status').textContent = 'Nothing new found. Your library may already have the current favourites.';
      return;
    }
    $('#trend-title').textContent = `🔥 ${items.length} trending right now`;
    $('#trend-status').textContent = 'Untick anything you don\'t want, then download.';
    show('list');
    renderList();
  });

  $('#trend-import').addEventListener('click', async () => {
    const chosen = items.filter((i) => i.selected !== false);
    if (!chosen.length) return;
    setBusy(true);
    document.querySelectorAll('.trend-item input').forEach((c) => (c.disabled = true));
    const r = await window.api.trending.import(chosen.map(({ selected, ...rest }) => rest));
    setBusy(false);
    $('#trend-import').classList.add('hidden');
    if (r.error) {
      $('#trend-status').textContent = `Could not download: ${r.error}`;
      return;
    }
    await onLibraryChanged(r);
    const failed = chosen.length - r.added;
    $('#trend-status').textContent = `Added ${r.added} to your library.${failed ? ` ${failed} failed (hover ✕ to see why).` : ''} Press ▶ or hover to check them, and delete any you don't like.`;
    toast(`Added ${r.added} trending items.`);
  });
}
