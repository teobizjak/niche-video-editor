// Runs Whisper in a separate process so the editor never freezes.
import { transcribe } from '../core/transcribe.js';

process.parentPort.on('message', async (e) => {
  const { file, start, end, modelsDir, cacheDir } = e.data;
  try {
    const result = await transcribe(file, {
      start,
      end,
      modelsDir,
      cacheDir,
      onProgress: (p) => process.parentPort.postMessage({ type: 'progress', ...p }),
    });
    process.parentPort.postMessage({ type: 'done', result });
  } catch (err) {
    process.parentPort.postMessage({ type: 'error', message: err.message });
  }
});
