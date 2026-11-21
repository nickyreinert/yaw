import test from 'node:test';
import assert from 'node:assert/strict';
import { GRID, applyTemperature, calibrationReport, fitTemperature, nll, readCalibration } from '../core/lib/classification-calibration.js';
import { matchingLabels, readLabels, removeLabel, saveLabel, samplesOf, validLabels } from '../core/lib/classification-labels.js';
import { buildExchanges, effectiveTaxonomy, parseAnswers } from '../core/lib/session-classification.js';
import { writeUserData } from '../core/lib/user-store.js';
import { tmp } from './helpers/fixtures.js';

const choice = (probs, truth) => ({ probs, truth });
const FP = 'a'.repeat(64);

test('temperature grid runs 0.5 to 5 in 0.25 steps', () => {
  assert.equal(GRID.length, 19);
  assert.deepEqual([GRID[0], GRID[1], GRID.at(-1)], [0.5, 0.75, 5]);
});

test('applyTemperature keeps the winner, sums to 1 and is the identity at T = 1', () => {
  const p = { a: 0.6, b: 0.3, c: 0.1 };
  const same = applyTemperature(p, 1);
  for (const k of Object.keys(p)) assert.ok(Math.abs(same[k] - p[k]) < 1e-12);
  const soft = applyTemperature(p, 3), sharp = applyTemperature(p, 0.5);
  assert.ok(soft.a < p.a && sharp.a > p.a);
  for (const q of [soft, sharp]) { assert.ok(q.a > q.b && q.b > q.c); assert.ok(Math.abs(Object.values(q).reduce((n, v) => n + v, 0) - 1) < 1e-12); }
  assert.ok(Math.abs(sharp.a - 0.6 ** 2 / (0.6 ** 2 + 0.3 ** 2 + 0.1 ** 2)) < 1e-12);
});

test('fitTemperature softens overconfident answers, sharpens underconfident ones and respects the grid bounds', () => {
  const over = [...Array(7)].map(() => choice({ a: 0.99, b: 0.01 }, 'a')).concat([...Array(3)].map(() => choice({ a: 0.99, b: 0.01 }, 'b')));
  const T = fitTemperature(over);
  assert.ok(T > 1 && T <= 5);
  assert.ok(nll(over, T) < nll(over, 1));
  assert.equal(fitTemperature([...Array(10)].map(() => choice({ a: 0.6, b: 0.4 }, 'a'))), 0.5);
  assert.equal(fitTemperature([...Array(10)].map((_, k) => choice({ a: 0.999, b: 0.001 }, k < 5 ? 'a' : 'b'))), 5);
  // A perfectly calibrated set stays at 1: 70 % right at p = 0.7.
  const calibrated = [...Array(7)].map(() => choice({ a: 0.7, b: 0.3 }, 'a')).concat([...Array(3)].map(() => choice({ a: 0.7, b: 0.3 }, 'b')));
  assert.equal(fitTemperature(calibrated), 1);
  assert.equal(fitTemperature([]), null);
  assert.equal(fitTemperature([choice({ a: 1 }, 'zzz')]), null);
});

test('the report counts accuracy, confusion, scale error, tag precision and recall; 30 labels make a category calibrated', () => {
  const scale = (level) => Object.fromEntries(['1', '2', '3', '4', '5', 'not_applicable'].map((k) => [k, k === String(level) ? 0.9 : 0.02]));
  const samples = [
    { key: 'verdict', type: 'choice', probs: { accepted: 0.8, corrected: 0.2 }, truth: 'accepted' },
    { key: 'verdict', type: 'choice', probs: { accepted: 0.8, corrected: 0.2 }, truth: 'corrected' },
    { key: 'verdict', type: 'choice', probs: { accepted: 0.1, corrected: 0.9 }, truth: 'corrected' },
    { key: 'verdict', type: 'choice', probs: { accepted: 0.1, corrected: 0.9 }, truth: 'corrected' },
    { key: 'frustration', type: 'scale', probs: scale(2), truth: '2' },
    { key: 'frustration', type: 'scale', probs: scale(4), truth: '2' },
    { key: 'frustration', type: 'scale', probs: scale(5), truth: '1' },
    { key: 'sarcasm', type: 'tag', probs: { yes: 0.9, no: 0.1 }, truth: 'yes' },
    { key: 'sarcasm', type: 'tag', probs: { yes: 0.9, no: 0.1 }, truth: 'no' },
    { key: 'sarcasm', type: 'tag', probs: { yes: 0.1, no: 0.9 }, truth: 'yes' },
    { key: 'sarcasm', type: 'tag', probs: { yes: 0.2, no: 0.8 }, truth: 'no' },
  ];
  const { categories } = calibrationReport(samples, { sarcasm: 0.65 });
  const verdict = categories.verdict;
  assert.equal(verdict.n, 4);
  assert.equal(verdict.before.accuracy, 0.75);
  assert.deepEqual(verdict.before.confusion, { accepted: { accepted: 1 }, corrected: { accepted: 1, corrected: 2 } });
  assert.deepEqual(verdict.after.confusion, verdict.before.confusion);
  assert.equal(verdict.after.accuracy, verdict.before.accuracy);
  assert.ok(verdict.after.nll <= verdict.before.nll);
  assert.equal(verdict.calibrated, false);
  const f = categories.frustration;
  assert.equal(f.n, 3);
  // Scores (renormalised over the five levels) 2.102, 3.898 and 4.796 against 2, 2 and 1: errors 0.102, 1.898 and 3.796.
  assert.equal(f.before.scored, 3);
  assert.equal(f.before.mae, 1.932);
  assert.equal(f.before.within1, 0.333);
  const tag = categories.sarcasm;
  assert.deepEqual([tag.before.precision, tag.before.recall], [0.5, 0.5]);
  assert.equal(tag.n, 4);
  const many = [...Array(30)].map((_, k) => ({ key: 'scope', type: 'choice', probs: { as_requested: 0.9, too_broad: 0.1 }, truth: k % 2 ? 'as_requested' : 'too_broad' }));
  assert.equal(calibrationReport(many).categories.scope.calibrated, true);
  assert.equal(calibrationReport(many.slice(1)).categories.scope.calibrated, false);
  assert.ok(calibrationReport(many).categories.scope.temperature > 1);
});

test('a not_applicable scale answer is left out of the error numbers', () => {
  const probs = { 1: 0.01, 2: 0.01, 3: 0.01, 4: 0.01, 5: 0.01, not_applicable: 0.95 };
  const { categories } = calibrationReport([{ key: 'adherence', type: 'scale', probs, truth: '3' }]);
  assert.deepEqual([categories.adherence.n, categories.adherence.before.scored, categories.adherence.before.mae], [1, 0, null]);
});

test('labels are validated, stored without text and replaced per exchange', () => {
  const env = { YAW_HOME: tmp() };
  assert.deepEqual(readLabels(env), []);
  assert.throws(() => validLabels({}), /at least one/);
  assert.throws(() => validLabels({ frustration: 6 }), /1 to 5/);
  assert.throws(() => validLabels({ verdict: 'great' }), /Unknown verdict/);
  assert.throws(() => validLabels({ tags: ['nope'] }), /tag/);
  assert.throws(() => validLabels({ text: 'secret' }), /Unknown label/);
  saveLabel(env, { session: 'claude:s1', i: 2, fp: FP, labels: { verdict: 'corrected', frustration: 4, adherence: 2, tags: ['repeats_request'] } });
  saveLabel(env, { session: 'claude:s1', i: 2, fp: FP, labels: { verdict: 'accepted' } });
  saveLabel(env, { session: 'claude:s1', i: 3, fp: FP, labels: { frustration: 1 } });
  assert.deepEqual(readLabels(env).map((l) => [l.i, l.labels]), [[2, { verdict: 'accepted' }], [3, { frustration: 1 }]]);
  assert.throws(() => saveLabel(env, { session: 'claude:s1', i: 0, fp: FP, labels: { verdict: 'accepted' } }), /exchange/);
  assert.throws(() => saveLabel(env, { session: 'claude:s1', i: 1, fp: 'abc', labels: { verdict: 'accepted' } }), /fingerprint/);
  removeLabel(env, { session: 'claude:s1', i: 3 });
  assert.equal(readLabels(env).length, 1);
  assert.equal(Object.keys(readLabels(env)[0]).sort().join(), 'fp,i,labels,session');
});

test('labels with a fingerprint that no longer matches the transcript are ignored', () => {
  const messages = [{ role: 'user', text: 'Rename x' }, { role: 'assistant', text: 'Done' }, { role: 'user', text: 'Thanks' }, { role: 'assistant', text: 'Welcome' }];
  const [first, second] = buildExchanges(messages);
  const labels = [{ session: 's', i: 1, fp: first.fp, labels: { verdict: 'accepted' } }, { session: 's', i: 2, fp: first.fp, labels: { verdict: 'accepted' } },
    { session: 'other', i: 1, fp: first.fp, labels: { verdict: 'accepted' } }, { session: 's', i: 9, fp: second.fp, labels: { verdict: 'accepted' } }];
  assert.deepEqual(matchingLabels(labels, 's', buildExchanges(messages)).map((l) => l.i), [1]);
  const edited = messages.map((m, k) => k === 1 ? { ...m, text: 'Done, but changed' } : m);
  assert.deepEqual(matchingLabels(labels, 's', buildExchanges(edited)), []);
});

test('samples pair your labels with the raw model answers; tags are all labelled once a tag list exists', () => {
  const { taxonomy } = effectiveTaxonomy({});
  const answers = (subject, entries) => parseAnswers({ answers: entries }, subject, taxonomy);
  const level = (k) => ({ choice: String(k), probabilities: Object.fromEntries(['1', '2', '3', '4', '5'].map((l) => [l, l === String(k) ? 0.9 : 0.025])) });
  const tags = Object.fromEntries(['repeats_request', 'cites_ignored_instruction', 'stops_or_reverts', 'profanity_or_shouting', 'sarcasm'].map((t) => [t, { noul: 0.4 }]));
  const user = answers('user', { verdict: { choice: 'accepted', probabilities: { accepted: 0.7, partial: 0.1, corrected: 0.1, abandoned: 0.05, new_topic: 0.03, unknown: 0.02 } }, frustration: level(2),
    complaint: { choice: 'none', probabilities: { none: 0.93, misunderstood_intent: 0.01, wrong_scope: 0.01, broke_something: 0.01, ignored_instruction: 0.01, invented_fact_or_api: 0.01, incomplete: 0.01, other: 0.01 } }, ...tags });
  const samples = samplesOf({ verdict: 'corrected', frustration: 3, adherence: 4, tags: ['sarcasm'] }, { user });
  assert.deepEqual(samples.map((s) => `${s.key}:${s.truth}`).sort(), ['frustration:3', 'profanity_or_shouting:no', 'repeats_request:no', 'cites_ignored_instruction:no', 'sarcasm:yes', 'stops_or_reverts:no', 'verdict:corrected'].sort());
  assert.deepEqual(samples.find((s) => s.key === 'sarcasm').probs, { yes: 0.4, no: 0.6 });
  assert.deepEqual(samplesOf({ verdict: 'accepted' }, {}), []);
});

test('parseAnswers applies the temperature without changing the winning label', () => {
  const { taxonomy } = effectiveTaxonomy({});
  const probabilities = { as_requested: 0.7, too_narrow: 0.1, too_broad: 0.1, not_applicable: 0.1 };
  const result = { answers: { scope: { choice: 'as_requested', probabilities }, admission: { choice: 'none', probabilities: { none: 1, admits_error: 0, apology_without_fix: 0 } },
    adherence: { choice: '3', probabilities: { 1: 0.1, 2: 0.1, 3: 0.5, 4: 0.1, 5: 0.1, not_applicable: 0.1 } } } };
  const plain = parseAnswers(result, 'assistant', taxonomy), soft = parseAnswers(result, 'assistant', taxonomy, { scope: 2 });
  assert.equal(soft.scope.choice, 'as_requested');
  assert.ok(soft.scope.probabilities.as_requested < plain.scope.probabilities.as_requested);
  assert.deepEqual(soft.admission, plain.admission);
});

test('only categories with 30 labels are applied', () => {
  const env = { YAW_HOME: tmp() };
  assert.deepEqual(readCalibration(env), { id: null, temperatures: {}, categories: {} });
  writeUserData(env, 'classification-calibration.json', { version: 1, id: 'abc', evaluated: 'now', categories: {
    verdict: { n: 31, temperature: 2, calibrated: true }, frustration: { n: 12, temperature: 1.5, calibrated: false } } });
  const c = readCalibration(env);
  assert.deepEqual([c.id, c.temperatures], ['abc', { verdict: 2 }]);
  assert.equal(c.categories.frustration.calibrated, false);
});
