// Temperature calibration and agreement reporting (kickoff/17-session-classification.md section 10). The maths is pure;
// readCalibration only reads ~/.yaw/classification-calibration.json.
import { readUserData } from './user-store.js';

// Items are { probs: { label: p }, truth: label }; tags are binary items with labels yes and no.
export const GRID = Object.freeze(Array.from({ length: 19 }, (_, k) => 0.5 + k * 0.25)); // 0.5 … 5 in 0.25 steps
export const CALIBRATED_FROM = 30;
export const CALIBRATION_FILE = 'classification-calibration.json';
const FLOOR = 1e-9;
const LEVELS = ['1', '2', '3', '4', '5'];

// p'_k ∝ p_k^(1/T): the same as temperature scaling on the logits, since log p_k differs from the logit by a constant.
export function applyTemperature(probs, T) {
  const logs = Object.entries(probs).map(([k, p]) => [k, Math.log(Math.max(p, FLOOR)) / T]);
  const top = Math.max(...logs.map(([, l]) => l));
  const exp = logs.map(([k, l]) => [k, Math.exp(l - top)]);
  const total = exp.reduce((n, [, v]) => n + v, 0);
  return Object.fromEntries(exp.map(([k, v]) => [k, v / total]));
}
export const tagProbs = (p) => ({ yes: p, no: 1 - p });
export const applyTagTemperature = (p, T) => applyTemperature(tagProbs(p), T).yes;

const usable = (items) => items.filter((i) => i.truth in i.probs);
export function nll(items, T) {
  const list = usable(items);
  if (!list.length) return null;
  return list.reduce((n, { probs, truth }) => n - Math.log(Math.max(applyTemperature(probs, T)[truth], FLOOR)), 0) / list.length;
}
// Grid search over T; the first minimum wins, so ties prefer the lower temperature.
export function fitTemperature(items) {
  if (!usable(items).length) return null;
  let best = null;
  for (const T of GRID) {
    const loss = nll(items, T);
    if (best === null || loss < best.nll - 1e-12) best = { T, nll: loss };
  }
  return best.T;
}

const argmax = (probs) => Object.entries(probs).reduce((a, b) => (b[1] > a[1] ? b : a))[0];
const round = (n, d = 3) => n === null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d;
// Derived scale score as in the classifier (sum k·p_k over the five levels, renormalised); null when not_applicable wins.
function scaleScore(probs) {
  const total = LEVELS.reduce((n, k) => n + (probs[k] ?? 0), 0);
  if (total <= 0 || (probs.not_applicable ?? 0) >= Math.max(...LEVELS.map((k) => probs[k] ?? 0))) return null;
  return LEVELS.reduce((n, k) => n + Number(k) * (probs[k] ?? 0), 0) / total;
}

function choiceMetrics(items) {
  const list = usable(items), confusion = {};
  let right = 0;
  for (const { probs, truth } of list) {
    const predicted = argmax(probs);
    (confusion[truth] ??= {})[predicted] = (confusion[truth]?.[predicted] ?? 0) + 1;
    if (predicted === truth) right++;
  }
  return { accuracy: list.length ? round(right / list.length) : null, confusion };
}
function scaleMetrics(items) {
  const errors = [];
  for (const { probs, truth } of usable(items)) {
    const score = scaleScore(probs);
    if (score !== null && LEVELS.includes(truth)) errors.push(Math.abs(score - Number(truth)));
  }
  return { scored: errors.length, mae: errors.length ? round(errors.reduce((n, e) => n + e, 0) / errors.length) : null,
    within1: errors.length ? round(errors.filter((e) => e <= 1).length / errors.length) : null };
}
function tagMetrics(items, threshold) {
  let tp = 0, fp = 0, fn = 0;
  for (const { probs, truth } of usable(items)) {
    const yes = probs.yes >= threshold;
    if (yes && truth === 'yes') tp++; else if (yes) fp++; else if (truth === 'yes') fn++;
  }
  return { precision: tp + fp ? round(tp / (tp + fp)) : null, recall: tp + fn ? round(tp / (tp + fn)) : null };
}
const metricsOf = (type, items, threshold) => ({
  ...(type === 'scale' ? scaleMetrics(items) : type === 'tag' ? tagMetrics(items, threshold) : choiceMetrics(items)), nll: round(nll(items, 1)),
});

// samples: [{ key, type: 'choice' | 'scale' | 'tag', probs, truth }]. A tag sample carries probs { yes, no }.
// Reports per category: n, the fitted temperature, whether it counts as calibrated, and metrics before and after.
// Choice accuracy and the confusion table do not change: temperature scaling never changes the winning label.
export function calibrationReport(samples, thresholds = {}, fallback = 0.65) {
  const byKey = new Map();
  for (const s of samples) (byKey.get(s.key) ?? byKey.set(s.key, { type: s.type, items: [] }).get(s.key)).items.push({ probs: s.probs, truth: s.truth });
  const categories = {};
  for (const [key, { type, items }] of byKey) {
    const threshold = thresholds[key] ?? fallback, T = fitTemperature(items);
    const scaled = T === null ? items : items.map(({ probs, truth }) => ({ probs: applyTemperature(probs, T), truth }));
    categories[key] = { type, n: items.length, temperature: T, calibrated: items.length >= CALIBRATED_FROM && T !== null,
      before: metricsOf(type, items, threshold), after: { ...metricsOf(type, scaled, threshold), nll: round(nll(items, T ?? 1)) } };
  }
  return { categories };
}

// Temperatures of the calibrated categories only; { id: null } when none is calibrated.
export function readCalibration(env) {
  const doc = readUserData(env, CALIBRATION_FILE);
  if (!doc?.categories) return { id: null, temperatures: {}, categories: {} };
  const temperatures = Object.fromEntries(Object.entries(doc.categories).filter(([, c]) => c.calibrated && c.temperature).map(([key, c]) => [key, c.temperature]));
  return { id: Object.keys(temperatures).length ? doc.id : null, temperatures, categories: doc.categories, evaluated: doc.evaluated, taxonomy: doc.taxonomy ?? null };
}

