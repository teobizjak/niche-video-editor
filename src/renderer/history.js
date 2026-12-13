// Undo/redo and autosave. Watches the editor for any change (typing, sliders,
// buttons, drags), keeps snapshots of the project, and saves the latest one
// to disk so a crash or accidental close loses nothing.
const LIMIT = 150;

export function initHistory({ getProject, restore, toast }) {
  const undoStack = [];
  const redoStack = [];
  let current = null;
  let timer = null;
  let saveTimer = null;
  let applying = false;

  // The transcript is large and never edited by hand, so it stays out of history.
  const snap = () => {
    const { transcript, ...rest } = getProject();
    return JSON.stringify(rest);
  };

  function updateButtons() {
    document.querySelector('#btn-undo').disabled = !undoStack.length;
    document.querySelector('#btn-redo').disabled = !redoStack.length;
  }

  function autosave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      window.api.autosave.save(getProject()).catch(() => {});
    }, 1500);
  }

  function check() {
    if (applying) return;
    const now = snap();
    if (now === current) return;
    if (current !== null) {
      undoStack.push(current);
      if (undoStack.length > LIMIT) undoStack.shift();
      redoStack.length = 0;
    }
    current = now;
    updateButtons();
    autosave();
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(check, 350);
  }

  async function apply(json) {
    applying = true;
    try {
      const keepTranscript = getProject().transcript;
      const p = JSON.parse(json);
      p.transcript = keepTranscript;
      await restore(p);
      current = json;
    } finally {
      applying = false;
    }
    updateButtons();
    autosave();
  }

  async function undo() {
    check(); // capture anything typed in the last moment
    if (!undoStack.length) return;
    redoStack.push(current);
    await apply(undoStack.pop());
  }

  async function redo() {
    if (!redoStack.length) return;
    undoStack.push(current);
    await apply(redoStack.pop());
  }

  for (const ev of ['input', 'change', 'drop', 'pointerup', 'keyup']) {
    document.addEventListener(ev, schedule, true);
  }
  document.addEventListener('click', () => setTimeout(schedule, 0), true);
  document.addEventListener('nve:changed', schedule);

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = (tag === 'input' && ['text', 'number', 'password'].includes(e.target.type)) || tag === 'textarea';
    const key = e.key.toLowerCase();
    if (typing) return; // let the text box undo its own typing
    if (key === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
    } else if ((key === 'z' && e.shiftKey) || key === 'y') {
      e.preventDefault();
      redo();
    }
  });
  document.querySelector('#btn-undo').addEventListener('click', undo);
  document.querySelector('#btn-redo').addEventListener('click', redo);

  return {
    // Call after loading or creating a project: starts a fresh history.
    reset() {
      undoStack.length = 0;
      redoStack.length = 0;
      current = snap();
      updateButtons();
      autosave();
    },
    undo,
    redo,
    check,
  };
}

export async function loadAutosave() {
  try {
    return await window.api.autosave.load();
  } catch {
    return null;
  }
}
