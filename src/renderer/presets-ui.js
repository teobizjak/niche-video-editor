// Style presets panel: pick a saved look, save the current look, share as files.
import {
  BUILT_IN_PRESETS,
  isBuiltIn,
  applyPreset,
  matchesPreset,
  presetFromProject,
  presetsToFile,
  presetsFromFile,
  normalizePreset,
} from '../core/presets.js';

const $ = (sel) => document.querySelector(sel);

export async function initPresets({ getProject, applyLook, toast }) {
  const select = $('#preset-select');
  const state = $('#preset-state');
  const nameRow = $('#preset-name-row');
  const nameInput = $('#preset-name');
  const btnSave = $('#preset-save');
  const btnNew = $('#preset-new');
  const btnRename = $('#preset-rename');
  const btnDelete = $('#preset-delete');
  const btnDefault = $('#preset-default');
  const btnExport = $('#preset-export');
  const btnImport = $('#preset-import');

  let saved = { presets: [], defaultId: null };
  try {
    const data = await window.api.presets.load();
    saved = {
      presets: Array.isArray(data && data.presets) ? data.presets.map(normalizePreset) : [],
      defaultId: (data && data.defaultId) || null,
    };
  } catch {
    /* first run */
  }
  let nameMode = null; // 'new' | 'rename'
  let deleteArmed = false;

  const all = () => [...BUILT_IN_PRESETS, ...saved.presets];
  const byId = (id) => all().find((p) => p.id === id) || null;
  const defaultPreset = () => byId(saved.defaultId) || BUILT_IN_PRESETS[0];
  const persist = () => window.api.presets.save({ presets: saved.presets, defaultId: saved.defaultId });
  const current = () => byId(getProject().presetId);

  function renderSelect() {
    const id = getProject().presetId;
    const opt = (p) => `<option value="${p.id}">${p.id === defaultPreset().id ? '★ ' : ''}${escapeHtml(p.name)}</option>`;
    select.innerHTML =
      (current() ? '' : '<option value="">— No preset —</option>') +
      `<optgroup label="Your presets">${saved.presets.map(opt).join('') || '<option disabled>None yet. Use “Save as new”.</option>'}</optgroup>` +
      `<optgroup label="Built in">${BUILT_IN_PRESETS.map(opt).join('')}</optgroup>`;
    select.value = current() ? id : '';
    refreshState();
  }

  function refreshState() {
    if ((select.value || null) !== (current() ? current().id : null)) return renderSelect(); // undo, open, auto edit
    const p = current();
    const builtIn = p && isBuiltIn(p.id);
    const changed = p && !matchesPreset(getProject(), p);
    state.textContent = !p ? '' : changed ? '• changed' : '✓';
    state.title = changed ? 'You changed the look since applying this preset.' : '';
    btnSave.disabled = !p || builtIn || !changed;
    btnSave.title = builtIn ? 'Built-in presets cannot be changed. Use “Save as new”.' : 'Save the current look into this preset';
    btnRename.disabled = !p || builtIn;
    btnDelete.disabled = !p || builtIn;
    btnDefault.disabled = !p || p.id === defaultPreset().id;
    btnExport.disabled = !p;
    if (!deleteArmed) btnDelete.textContent = 'Delete';
  }

  function use(preset, quiet) {
    const next = applyPreset(getProject(), preset);
    next.presetId = preset.id;
    applyLook(next);
    renderSelect();
    if (!quiet) toast(`Applied “${preset.name}”.`);
  }

  select.addEventListener('change', () => {
    const p = byId(select.value);
    if (p) use(p);
  });

  btnSave.addEventListener('click', async () => {
    const p = current();
    if (!p || isBuiltIn(p.id)) return;
    const updated = presetFromProject(getProject(), p.name, p.id);
    saved.presets = saved.presets.map((x) => (x.id === p.id ? updated : x));
    await persist();
    refreshState();
    toast(`Saved “${p.name}”.`);
  });

  function openName(mode) {
    nameMode = mode;
    nameRow.classList.remove('hidden');
    nameInput.value = mode === 'rename' && current() ? current().name : '';
    nameInput.placeholder = mode === 'rename' ? 'New name' : 'Name, e.g. “Truth memes page”';
    nameInput.focus();
    nameInput.select();
  }
  function closeName() {
    nameMode = null;
    nameRow.classList.add('hidden');
  }
  async function confirmName() {
    const name = nameInput.value.trim();
    if (!name) return nameInput.focus();
    if (nameMode === 'new') {
      const p = presetFromProject(getProject(), name);
      saved.presets.push(p);
      getProject().presetId = p.id;
      toast(`Saved “${name}”. It's in the list now.`);
    } else if (nameMode === 'rename' && current()) {
      const id = current().id;
      saved.presets = saved.presets.map((x) => (x.id === id ? { ...x, name } : x));
    }
    await persist();
    closeName();
    renderSelect();
    document.dispatchEvent(new CustomEvent('nve:changed'));
  }
  btnNew.addEventListener('click', () => openName('new'));
  btnRename.addEventListener('click', () => openName('rename'));
  $('#preset-name-ok').addEventListener('click', confirmName);
  $('#preset-name-cancel').addEventListener('click', closeName);
  nameInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') confirmName();
    if (e.key === 'Escape') closeName();
  });

  btnDelete.addEventListener('click', async () => {
    const p = current();
    if (!p || isBuiltIn(p.id)) return;
    if (!deleteArmed) {
      deleteArmed = true;
      btnDelete.textContent = 'Click again to delete';
      setTimeout(() => {
        deleteArmed = false;
        refreshState();
      }, 3000);
      return;
    }
    deleteArmed = false;
    saved.presets = saved.presets.filter((x) => x.id !== p.id);
    if (saved.defaultId === p.id) saved.defaultId = null;
    getProject().presetId = null;
    await persist();
    renderSelect();
    toast(`Deleted “${p.name}”. The video keeps its current look.`);
  });

  btnDefault.addEventListener('click', async () => {
    const p = current();
    if (!p) return;
    saved.defaultId = p.id;
    await persist();
    renderSelect();
    toast(`New projects will start with “${p.name}”.`);
  });

  btnExport.addEventListener('click', async () => {
    const p = current();
    if (!p) return;
    const file = await window.api.presets.exportFile(p.name, presetsToFile([p]));
    if (file) toast('Exported. Send the .nvestyle file to anyone and they can import it.');
  });

  btnImport.addEventListener('click', async () => {
    try {
      const json = await window.api.presets.importFile();
      if (!json) return;
      const list = presetsFromFile(json);
      const names = new Set(all().map((p) => p.name));
      for (const p of list) {
        let n = p.name;
        for (let i = 2; names.has(n); i++) n = `${p.name} (${i})`;
        p.name = n;
        names.add(n);
      }
      saved.presets.push(...list);
      await persist();
      use(list[0], true);
      toast(list.length === 1 ? `Imported and applied “${list[0].name}”.` : `Imported ${list.length} presets.`);
    } catch (err) {
      toast(`Could not import: ${err.message}`);
    }
  });

  // Keep the "changed" mark honest whatever edited the project.
  for (const ev of ['input', 'change', 'nve:changed', 'nve:project-loaded']) {
    document.addEventListener(ev, () => setTimeout(() => (ev === 'nve:project-loaded' ? renderSelect() : refreshState()), 0));
  }

  renderSelect();
  return {
    // used when starting a new project
    applyDefault: () => use(defaultPreset(), true),
    defaultPreset,
    render: renderSelect,
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}
