// Time maths shared by preview and export.
//
// Project times are SOURCE seconds. Memes that pause the clip add time to the
// output, so the export maps source time -> output time with toOut().
import { trimRange } from './project.js';

export function buildTimeMap(project) {
  const { start, end } = trimRange(project);
  const pauses = project.inserts
    .filter((i) => i.kind === 'meme' && i.pauseClip && i.at >= start && i.at < end)
    .map((i) => ({ id: i.id, at: Math.max(i.at, start + 0.05), duration: i.duration }))
    .sort((a, b) => a.at - b.at);
  const added = pauses.reduce((sum, p) => sum + p.duration, 0);
  // A pause at `at` happens before the frame at `at` is shown.
  const toOut = (s) => {
    let t = s - start;
    for (const p of pauses) if (p.at <= s - 1e-6) t += p.duration;
    return t;
  };
  // Output time where a pause's meme begins.
  const pauseOut = (p) => toOut(p.at) - 0; // pauses before it are already counted
  return { start, end, pauses, length: end - start + added, toOut, pauseOut };
}

// ---------- zoom punch-in + shake ----------
export const PUNCH_IN = 0.08; // seconds to reach full zoom
export const SHAKE_TIME = 0.45; // seconds the shake lasts

export function zoomState(fx, u) {
  // u = seconds since the effect started
  const z = 1 + (fx.amount - 1) * Math.min(1, Math.max(0, u / PUNCH_IN));
  const fall = u < SHAKE_TIME ? 1 - u / SHAKE_TIME : 0;
  const maxAmp = (1 - 1 / z) / 2; // fraction of the box we can move without showing an edge
  const amp = Math.min(maxAmp, 0.014 * fx.shake) * fall;
  return {
    z,
    dx: amp * Math.sin(2 * Math.PI * 13 * u),
    dy: amp * Math.cos(2 * Math.PI * 11 * u),
  };
}

// Same maths as an ffmpeg expression of `T` (output seconds). `u` is
// substituted as (T-start).
export function zoomExpr(fx, startOut) {
  const u = `(T-${startOut.toFixed(3)})`;
  const z = `(1+${(fx.amount - 1).toFixed(4)}*min(1,max(0,${u}/${PUNCH_IN})))`;
  const fall = `if(lt(${u},${SHAKE_TIME}),1-${u}/${SHAKE_TIME},0)`;
  const amp = `(min((1-1/${z})/2,${(0.014 * fx.shake).toFixed(4)})*${fall})`;
  return {
    z,
    dx: `(${amp}*sin(2*PI*13*${u}))`,
    dy: `(${amp}*cos(2*PI*11*${u}))`,
  };
}

// ---------- caption pop-in ----------
export const POP_TIME = 0.14;
export function popScale(u) {
  if (u < 0) return 0.7;
  if (u < 0.07) return 0.7 + (1.08 - 0.7) * (u / 0.07);
  if (u < POP_TIME) return 1.08 - 0.08 * ((u - 0.07) / (POP_TIME - 0.07));
  return 1;
}
export function popExpr(startOut) {
  const u = `(t-${startOut.toFixed(3)})`;
  return `if(lt(${u},0.07),0.7+0.38*max(0,${u})/0.07,if(lt(${u},${POP_TIME}),1.08-0.08*(${u}-0.07)/${(POP_TIME - 0.07).toFixed(2)},1))`;
}
