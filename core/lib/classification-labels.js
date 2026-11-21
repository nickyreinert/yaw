// Optional exchange labels and calibration (kickoff/17-session-classification.md section 10). Labels are stored in
// ~/.yaw/classification-labels.json as { session, i, fp, labels } without any text; a label whose fingerprint no longer
// matches the transcript is ignored. Calibration results live in ~/.yaw/classification-calibration.json.
import { createHash } from 'node:crypto';
import { transcriptFiles } from '../../modules/sessions/lib/import.js';
import { effectiveSources } from './session-sources.js';
import { classifierSettings, postLaya, readAnalysis, readTurns } from './session-analysis.js';
import { TAXONOMY, assistantState, buildExchanges, effectiveTaxonomy, parseAnswers, questionsFor, taxonomyHash, userState } from './session-classification.js';
import { CALIBRATED_FROM, CALIBRATION_FILE, calibrationReport, tagProbs } from './classification-calibration.js';
import { readUserData, writeUserData } from './user-store.js';

const LABELS_FILE = 'classification-labels.json';
const MAX_LABELS = 20000;
const SCALES = ['adherence', 'frustration'];
const CHOICES = { verdict: Object.keys(TAXONOMY.user.verdict.criteria), scope: Object.keys(TAXONOMY.assistant.scope.criteria),
  admission: Object.keys(TAXONOMY.assistant.admission.criteria), complaint: Object.keys(TAXONOMY.user.complaint.criteria) };
const TAGS = Object.entries(TAXONOMY.user).filter(([, q]) => q.type === 'tag').map(([key]) => key);
// Choices offered by the label form.
export const LABEL_OPTIONS = Object.freeze({ ...CHOICES, tags: TAGS });
const SUBJECT = { adherence: 'assistant', scope: 'assistant', admission: 'assistant' };
const subjectOf = (key) => SUBJECT[key] ?? 'user';

// Accepts verdict, frustration 1–5, adherence 1–5, scope, admission, complaint and tags (the tags that are yes); at least one.
export function validLabels(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('Labels must be an object');
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null || value === '') continue;
    if (SCALES.includes(key)) {
      if (!Number.isInteger(value) || value < 1 || value > 5) throw new Error(`${key} must be a whole number from 1 to 5`);
      out[key] = value;
    } else if (CHOICES[key]) {
      if (!CHOICES[key].includes(value)) throw new Error(`Unknown ${key} label`);
      out[key] = value;
    } else if (key === 'tags') {
      if (!Array.isArray(value) || value.some((t) => !TAGS.includes(t)) || new Set(value).size !== value.length) throw new Error('Unknown or repeated tag');
      out.tags = [...value];
    } else throw new Error(`Unknown label ${key}`);
  }
  if (!Object.keys(out).length) throw new Error('Choose at least one label');
  return out;
}

export function readLabels(env) {
  const doc = readUserData(env, LABELS_FILE);
  return Array.isArray(doc?.labels) ? doc.labels : [];
}
function storeLabel(env, entry) {
  const all = readLabels(env).filter((l) => !(l.session === entry.session && l.i === entry.i));
  if (all.length >= MAX_LABELS) throw new Error('Too many saved labels');
  writeUserData(env, LABELS_FILE, { version: 1, labels: [...all, entry] });
  return entry;
}
export function saveLabel(env, { session, i, fp, labels }) {
  if (typeof session !== 'string' || !session || session.length > 512) throw new Error('Choose a saved session');
  if (!Number.isInteger(i) || i < 1) throw new Error('Choose an exchange');
  if (typeof fp !== 'string' || !/^[0-9a-f]{64}$/.test(fp)) throw new Error('The exchange fingerprint is invalid');
  return storeLabel(env, { session, i, fp, labels: validLabels(labels) });
}
// The browser never sees fingerprints: the server reads the transcript and fingerprints the exchange itself.
export async function labelExchange({ env, session, i, labels }) {
  if (!Number.isInteger(i) || i < 1) throw new Error('Choose an exchange');
  const valid = validLabels(labels);
  const read = await sessionExchanges(env, session);
  const exchange = read?.exchanges[i - 1];
  if (!exchange) throw new Error('This exchange is not in the readable transcript. Refresh Sessions and open the conversation again.');
  return storeLabel(env, { session, i, fp: exchange.fp, labels: valid });
}
export function removeLabel(env, { session, i }) {
  writeUserData(env, LABELS_FILE, { version: 1, labels: readLabels(env).filter((l) => !(l.session === session && l.i === i)) });
}
// Labels of one session that still match the transcript's exchanges, by index and fingerprint.
export function matchingLabels(labels, session, exchanges) {
  const fingerprints = new Map(exchanges.map(({ i, fp }) => [i, fp]));
  return labels.filter((l) => l.session === session && fingerprints.get(l.i) === l.fp);
}

// The saved local session's exchanges, or null when its transcript is unavailable or unreadable.
async function sessionExchanges(env, session) {
  if (typeof session !== 'string' || !session || session.length > 512) throw new Error('Choose a saved session');
  const row = readAnalysis(env).rows.find((r) => r.id === session && r.source !== 'synced');
  if (!row) throw new Error('This session has no saved local scan. Refresh Sessions first.');
  const file = transcriptFiles(effectiveSources(env)).find((f) => f.agent === row.agent && createHash('sha256').update(f.file).digest('hex') === row.file_key)?.file;
  if (!file) return null;
  try { return { agent: row.agent, exchanges: buildExchanges((await readTurns(file, row.agent)).messages, { agent: row.agent }) }; } catch { return null; }
}

// Truth values per category for one label entry; tags are all labelled (yes or no) once a tags list is present.
export function truths(labels) {
  const out = [];
  for (const [key, value] of Object.entries(labels)) {
    if (key === 'tags') for (const tag of TAGS) out.push({ key: tag, type: 'tag', truth: value.includes(tag) ? 'yes' : 'no' });
    else out.push({ key, type: SCALES.includes(key) ? 'scale' : 'choice', truth: String(value) });
  }
  return out;
}
// Combines labelled truths with raw model answers ({ assistant?, user? } from parseAnswers) into report samples.
export function samplesOf(labels, model) {
  const samples = [];
  for (const { key, type, truth } of truths(labels)) {
    const a = model[subjectOf(key)]?.[key];
    if (!a) continue;
    samples.push(type === 'tag' ? { key, type, probs: tagProbs(a.noul), truth } : { key, type, probs: a.probabilities, truth });
  }
  return samples;
}

// Runs Laya on the labelled exchanges (raw probabilities, no earlier calibration), fits one temperature per question,
// saves the temperatures of categories with at least 30 labels and returns the before/after report.
export async function calibrate({ env, classifier, fetchFn = fetch, signal }) {
  const settings = classifierSettings(classifier);
  const { taxonomy, thresholds } = effectiveTaxonomy(settings.taxonomy, settings.threshold);
  const labels = readLabels(env);
  if (!labels.length) throw new Error('No exchange labels saved yet. Label exchanges in the conversation reader first.');
  const samples = [];
  let used = 0, ignored = 0;
  for (const session of new Set(labels.map((l) => l.session))) {
    const own = labels.filter((l) => l.session === session);
    let read = null;
    try { read = await sessionExchanges(env, session); } catch { /* no saved scan: the labels are ignored */ }
    if (!read) { ignored += own.length; continue; }
    const { exchanges } = read;
    const matched = matchingLabels(own, session, exchanges);
    ignored += own.length - matched.length;
    for (const entry of matched) {
      const exchange = exchanges[entry.i - 1], model = {};
      const need = (subject) => Object.keys(entry.labels).some((key) => key === 'tags' ? subject === 'user' : subjectOf(key) === subject);
      const aState = need('assistant') && exchange.answer ? assistantState(exchange, exchanges[entry.i - 2] ?? null, settings) : null;
      const uState = need('user') ? userState(exchange, settings) : null;
      if (aState) model.assistant = parseAnswers(await postLaya({ state: aState, questions: questionsFor('assistant', settings.prompt, taxonomy) }, settings, fetchFn, signal), 'assistant', taxonomy);
      if (uState) model.user = parseAnswers(await postLaya({ state: uState, questions: questionsFor('user', settings.prompt, taxonomy) }, settings, fetchFn, signal), 'user', taxonomy);
      samples.push(...samplesOf(entry.labels, model));
      used++;
    }
  }
  // Nothing matched: keep the saved calibration untouched instead of overwriting it with an empty result.
  if (!used) throw new Error('No labelled exchange matches the current transcripts. The saved calibration is unchanged.');
  const report = calibrationReport(samples, thresholds, settings.threshold);
  const evaluated = new Date().toISOString();
  const criteria = taxonomyHash(taxonomy, settings.prompt);
  // Categories without new samples keep their earlier temperature, but only while the criteria they were fitted on still apply.
  const prior = readUserData(env, CALIBRATION_FILE);
  const kept = prior?.taxonomy === criteria ? (prior.categories ?? {}) : {};
  const fresh = Object.fromEntries(Object.entries(report.categories).map(([key, c]) => [key, { n: c.n, temperature: c.temperature, calibrated: c.calibrated }]));
  const categories = { ...kept, ...fresh };
  const id = createHash('sha256').update(JSON.stringify(categories)).update(evaluated).digest('hex').slice(0, 12);
  writeUserData(env, CALIBRATION_FILE, { version: 1, id, evaluated, taxonomy: criteria, categories });
  return { ...report, id, evaluated, used, ignored, calibratedFrom: CALIBRATED_FROM,
    message: `Calibrated from ${used} labelled exchange${used === 1 ? '' : 's'}${ignored ? `; ${ignored} label${ignored === 1 ? '' : 's'} ignored (transcript changed or unavailable)` : ''}. Categories below ${CALIBRATED_FROM} labels stay uncalibrated.` };
}
