// Settings dialog and the Auto edit flow.
import { wordsToCaptions } from '../core/project.js';

const $ = (sel) => document.querySelector(sel);

export function initAi({ getProject, setProjectData, toast, onCaptions }) {
  // ---------- settings ----------
  const settingsModal = $('#settings-modal');

  async function openSettings(message) {
    const s = await window.api.settings.get();
    $('#set-key').value = '';
    $('#set-key').placeholder = s.hasKey ? `Saved: ${s.keyHint} (type to replace)` : 'sk-ant-…';
    $('#set-key-hint').textContent = s.fromEnv ? 'Using the key from the ANTHROPIC_API_KEY environment variable.' : '';
    const sel = $('#set-model');
    sel.replaceChildren(...s.models.map((m) => new Option(m.label, m.id)));
    sel.value = s.model;
    $('#set-msg').textContent = message || '';
    settingsModal.classList.remove('hidden');
    $('#set-key').focus();
  }

  async function save() {
    const patch = { model: $('#set-model').value };
    if ($('#set-key').value.trim()) patch.apiKey = $('#set-key').value.trim();
    const s = await window.api.settings.set(patch);
    $('#set-key').value = '';
    $('#set-key').placeholder = s.hasKey ? `Saved: ${s.keyHint} (type to replace)` : 'sk-ant-…';
    return s;
  }

  $('#btn-settings').addEventListener('click', () => openSettings());
  document.addEventListener('nve:open-settings', (e) => openSettings(e.detail));
  $('#set-close').addEventListener('click', () => settingsModal.classList.add('hidden'));
  $('#link-console').addEventListener('click', (e) => {
    e.preventDefault();
    window.api.openConsole();
  });
  $('#set-save').addEventListener('click', async () => {
    const s = await save();
    $('#set-msg').textContent = s.hasKey ? 'Saved.' : 'Saved. No API key yet.';
    setTimeout(() => settingsModal.classList.add('hidden'), 600);
  });
  $('#set-test').addEventListener('click', async () => {
    $('#set-msg').textContent = 'Testing…';
    await save();
    const r = await window.api.settings.testKey();
    $('#set-msg').textContent = r.ok ? '✓ ' + r.message : '✕ ' + r.message;
  });

  // ---------- progress ----------
  window.api.ai.onProgress((p) => {
    if (p.text) $('#ai-status').textContent = p.text;
    const bar = $('#ai-bar');
    if (typeof p.progress === 'number') {
      bar.classList.remove('indeterminate');
      bar.style.width = `${Math.round(p.progress * 100)}%`;
    } else {
      bar.classList.add('indeterminate');
    }
    if ($('#tr-status')) $('#tr-status').textContent = p.text || '';
  });

  // ---------- transcribe only ----------
  $('#btn-transcribe').addEventListener('click', async () => {
    const project = getProject();
    if (!project.clip.path) return toast('Open a clip first.');
    const btn = $('#btn-transcribe');
    btn.disabled = true;
    btn.textContent = '🎙 Listening…';
    try {
      const r = await window.api.ai.transcribe(project);
      if (r.error) return toast(`Transcription failed: ${r.error}`);
      project.transcript = r.transcript;
      if (!r.transcript.words.length) return toast('No speech found in this part of the clip.');
      onCaptions(wordsToCaptions(r.transcript.words));
      toast(`Made ${r.transcript.words.length} words into captions. Check the spelling.`);
    } finally {
      btn.disabled = false;
      btn.textContent = '🎙 From speech';
    }
  });

  // ---------- auto edit ----------
  const modal = $('#ai-modal');
  let before = null;
  let running = false;

  function show(part) {
    for (const id of ['ai-form', 'ai-progress', 'ai-result']) $(`#${id}`).classList.toggle('hidden', id !== part);
    $('#ai-start').classList.toggle('hidden', part !== 'ai-form');
    $('#ai-undo').classList.toggle('hidden', part !== 'ai-result' || !before);
    $('#ai-cancel').textContent = part === 'ai-result' ? 'Done' : 'Close';
    $('#ai-cancel').disabled = part === 'ai-progress';
  }

  $('#btn-autoedit').addEventListener('click', async () => {
    const project = getProject();
    if (!project.clip.path) return toast('Open a clip first.');
    const s = await window.api.settings.get();
    if (!s.hasKey) return openSettings('Add a Claude API key to use Auto edit.');
    $('#ai-title').textContent = '✨ Auto edit';
    $('#ai-notes').value = project.ai.notes || '';
    show('ai-form');
    modal.classList.remove('hidden');
    $('#ai-notes').focus();
  });

  $('#ai-cancel').addEventListener('click', () => {
    if (!running) modal.classList.add('hidden');
  });

  $('#ai-start').addEventListener('click', async () => {
    const project = getProject();
    before = JSON.parse(JSON.stringify(project));
    running = true;
    $('#ai-status').textContent = 'Starting…';
    show('ai-progress');
    let r;
    try {
      r = await window.api.ai.autoEdit(project, $('#ai-notes').value);
    } finally {
      running = false;
    }
    if (r.error) {
      before = null;
      show('ai-form');
      if (r.needsKey) {
        modal.classList.add('hidden');
        return openSettings(r.error);
      }
      $('#ai-title').textContent = '✨ Auto edit: something went wrong';
      toast(r.error);
      return;
    }
    await setProjectData(r.project);
    $('#ai-title').textContent = '✨ Draft ready';
    $('#ai-summary').textContent = r.plan.summary;
    const notes = [];
    notes.push(`Hook: ${r.plan.hook}`);
    notes.push(`${r.project.captions.length} captions, ${r.project.effects.length ? 'black & white punchline' : 'no black & white'}, ${r.project.inserts.filter((i) => i.kind === 'meme').length} memes, ${r.project.inserts.filter((i) => i.kind === 'sound').length} sounds.`);
    if (r.libraryEmpty) notes.push('Your library is empty, so no memes or sounds were added. Add some with tags and run it again.');
    if (r.skipped.length) notes.push(`Ignored ${r.skipped.length} suggestion(s) that were not in the library.`);
    notes.push('Play it through and fix anything you like.');
    $('#ai-notes-out').textContent = notes.join(' ');
    show('ai-result');
  });

  $('#ai-undo').addEventListener('click', async () => {
    if (!before) return;
    await setProjectData(before);
    before = null;
    modal.classList.add('hidden');
    toast('Auto edit undone.');
  });
}
