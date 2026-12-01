// Full CLI interview (Y-7.1): setup depth, agents, solo/team, expertise levels; scripted runs with the resulting answers.yaml.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { main } from '../core/cli/main.js';
import { parseDocument } from '../core/lib/yaml.js';
import { readManifest } from '../core/render/manifest.js';
import { KIT_ROOT, capture, scripted, tmp } from './helpers/fixtures.js';

const NODE_ONLY = [dirname(process.execPath), '/usr/bin', '/bin'].join(':');

// Prompter that answers by the label of the question on screen; unlisted questions take Enter (the default).
function byLabel(replies) {
  const p = scripted();
  const left = new Map(Object.entries(replies));
  p.ask = async (question) => {
    p.asked.push(question);
    if (p.asked.length > 100) throw new Error(`too many questions; last: ${p.shown.at(-1)}`);
    const screen = [...p.shown].reverse().find((t) => /^ {2}\d+\/\d+ /.test(t)) ?? '';
    if (/Write these files\?/.test(question)) return 'y';
    if (/Setup depth \[/.test(question)) return left.get('depth') ?? '';
    if (/Profile/.test(question)) return left.get('profile') ?? '';
    for (const [label, reply] of left) {
      if (label === 'depth' || label === 'profile' || !screen.includes(label)) continue;
      return Array.isArray(reply) ? (reply.length > 1 ? reply.shift() : reply[0]) : reply;
    }
    return '';
  };
  return p;
}

async function init(replies) {
  const cwd = tmp('yaw-proj-');
  const prompter = byLabel(replies);
  const stdout = capture();
  const stderr = capture();
  const env = { PATH: NODE_ONLY, HOME: tmp('yaw-home-') };
  const code = await main(['init', '--skip-verify'], { stdout, stderr, cwd, env, kitRoot: KIT_ROOT, prompter });
  const text = code === 0 ? readFileSync(join(cwd, '.yaw/answers.yaml'), 'utf8') : '';
  // T-027: personal answers are saved only to ~/.yaw/user-profile.yaml; `doc` is the repository file read over it.
  const profileFile = join(env.HOME, '.yaw/user-profile.yaml');
  const profile = existsSync(profileFile) ? parseDocument(readFileSync(profileFile, 'utf8')).value.answers : {};
  const repo = text ? parseDocument(text).value : null;
  return { code, out: stdout.text(), err: stderr.text(), prompter, cwd, repo, profile, doc: repo ? { ...repo, answers: { ...repo.answers, ...profile } } : null, text };
}

const IDEA = { 'Purpose/Idea': 'A small tool.', 'What language do you want': 'typescript', 'Where will it run': 'local' };
const CONSTRAINTS = { 'arch.library-strategy': 'prefer-built-in', 'arch.docker': false, 'arch.wrapper': 'just', 'quality.unit-tests': false };

const SOLO_FULL = {
  'user.agents': ['claude'],
  'user.expertise': 'intermediate',
  'user.language': 'de',
  'user.autonomy': 'ask-risky',
  'idea.text': 'A small tool.',
  'idea.team': 'solo',
  'arch.language': 'typescript',
  'arch.runs-on': 'local',
  ...CONSTRAINTS,
  'user.comfort': [],
  'compact.levers': [],
  'user.length': 'balanced',
  'user.explain': 'short-paragraph',
  'quality.review-quality': 'off',
  'quality.review-logic': 'off',
  'quality.review-ux': 'off',
  'quality.review-feature': 'off',
  'quality.review-security': 'off',
  'quality.review-gate': 'warn',
  'tasks.use-github': true,
  'tasks.mode': 'local',
};
const QUICK = {
  'user.agents': ['claude'], 'user.expertise': 'intermediate', 'user.language': 'de', 'user.autonomy': 'ask-risky',
  'idea.text': 'A small tool.', 'idea.team': 'solo', 'tasks.use-github': false,
  'arch.language': 'typescript', 'arch.runs-on': 'local', ...CONSTRAINTS,
};
Object.assign(QUICK, { 'user.length': 'balanced', 'user.explain': 'short-paragraph' });
const QUICK_MODULES = ['core'];
const FULL_MODULES = ['core', 'ci', 'code-map', 'comfort', 'communication', 'decisions', 'devenv', 'git-hooks', 'github', 'review', 'security', 'sessions', 'tasks'];

test('Quick: depth is the first question; answers.yaml holds the Q answers and the Quick modules', async () => {
  const r = await init({ depth: 'quick', ...IDEA });
  assert.equal(r.code, 0, r.err);
  assert.match(r.prompter.shown.join(''), /^\nSetup depth\n/);
  assert.deepEqual(r.doc.mode, 'quick');
  assert.deepEqual(r.doc.answers, QUICK);
  for (const id of ['user.language', 'user.autonomy', 'user.expertise']) assert.equal(r.repo.answers[id], QUICK[id], `${id} is saved in answers.yaml (team default, T-027)`);
  assert.deepEqual(r.repo.answers['user.agents'], ['claude']);
  assert.deepEqual(r.doc.proposal.modules, QUICK_MODULES);
  assert.equal(r.doc.proposal.profiles[0], 'node-cli');
});

test('Quick is the default depth; "1" and "2" work', async () => {
  assert.equal((await init({ depth: '', ...IDEA })).doc.mode, 'quick');
  assert.equal((await init({ depth: '1', ...IDEA })).doc.mode, 'quick');
  assert.equal((await init({ depth: '2', ...IDEA })).doc.mode, 'basic');
});

test('Full solo: Q, S and F answers, GitHub modules on', async () => {
  const r = await init({ depth: 'full', ...IDEA, 'Use GitHub for the repo': 'y' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.doc.mode, 'full');
  assert.deepEqual(r.doc.answers, SOLO_FULL);
  assert.deepEqual(r.doc.proposal.modules, FULL_MODULES);
  assert.ok(Object.keys(r.doc.answers).indexOf('tasks.use-github') < Object.keys(r.doc.answers).indexOf('arch.language'), 'base GitHub question precedes architecture');
});

test('Full solo without GitHub: github and ci are off and the answer is recorded', async () => {
  const r = await init({ depth: 'full', ...IDEA, 'Use GitHub for the repo': 'n' });
  assert.deepEqual(r.doc.answers['tasks.use-github'], false);
  assert.deepEqual(r.doc.proposal.modules, FULL_MODULES.filter((m) => m !== 'github' && m !== 'ci'));
});

test('Full team: team questions and GitHub choice appear, task mode is forced to issues', async () => {
  const r = await init({ depth: 'full', ...IDEA, 'Use GitHub for the repo': 'y', 'Who works on this project': 'team', 'Tell the agent the active issue': 'n' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.doc.answers, {
    ...Object.fromEntries(Object.entries(SOLO_FULL).filter(([k]) => k !== 'tasks.mode')),
    'idea.team': 'team',
    'team.session-context': false,
  });
  assert.deepEqual(r.doc.proposal.modules, ['core', ...[...FULL_MODULES.slice(1), 'team'].sort()]);
  assert.doesNotMatch(r.out, /tasks\.mode/);
});

test('teams can select a local Git remote without GitHub and without hidden questions in the summary', async () => {
  const r = await init({ depth: 'full', ...IDEA, 'Use GitHub for the repo': 'y', 'Who works on this project': 'team', 'Use GitHub for the repo': 'n' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.doc.answers['tasks.use-github'], false);
  for (const name of ['github', 'ci', 'team']) assert.ok(!r.doc.proposal.modules.includes(name));
  assert.doesNotMatch(r.out, /team\.session-context|tasks\.mode/);
});

test('Basic team: the choice is recorded without optional team tooling', async () => {
  const r = await init({ depth: 'basic', ...IDEA, 'Who works on this project': 'team' });
  assert.equal(r.doc.answers['idea.team'], 'team');
  assert.ok(!('team.session-context' in r.doc.answers));
  assert.deepEqual(r.doc.proposal.modules, QUICK_MODULES);
});

test('agents: each of Claude, Codex and Copilot is selectable alone and together', async () => {
  for (const agents of [['claude'], ['codex'], ['copilot'], ['codex', 'copilot'], ['claude', 'codex', 'copilot']]) {
    const r = await init({ depth: 'basic', ...IDEA, 'Which coding agents': agents.join(', ') });
    assert.equal(r.code, 0, `${agents}: ${r.err}`);
    assert.deepEqual(r.doc.answers['user.agents'], agents);
  }
});

test('agents: Gemini is selectable in Quick without an obsolete phase gate', async () => {
  const r = await init({ depth: 'quick', ...IDEA, 'Which coding agents': 'gemini' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.doc.answers['user.agents'], ['gemini']);
  assert.equal(readFileSync(join(r.cwd, 'GEMINI.md'), 'utf8'), '@AGENTS.md\n');
  const shown = r.prompter.shown.join('');
  assert.match(shown, /\) Gemini CLI/);
  for (const agent of ['Antigravity CLI', 'Pi', 'Hermes']) assert.doesNotMatch(shown, new RegExp(`\\) ${agent} `));
  assert.doesNotMatch(shown, /phase 3|not available yet/);
});

test('expertise: a layperson is still asked the Q and S questions', async () => {
  const r = await init({ depth: 'full', ...IDEA, 'Your experience with software': 'layperson', 'Depth: How long': '', 'Language for chat': 'en' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.doc.answers['user.language'], 'en', 'Q question answered');
  const shown = r.prompter.shown.join('');
  for (const label of ['Language for chat', 'Use GitHub for the repo', 'Which comfort features', 'Task tracking']) assert.match(shown, new RegExp(label));
  assert.ok(!r.out.includes('user.language  en  (default)'));
});

test('yaw add team on a solo project fits the budget with communication rules in AGENTS.md (team by default)', async () => {
  const r = await init({ depth: 'full', ...IDEA, 'Use GitHub for the repo': 'y' });
  const stdout = capture();
  const stderr = capture();
  const code = await main(['add', 'team', '--yes'], { stdout, stderr, cwd: r.cwd, env: { PATH: NODE_ONLY, HOME: tmp('yaw-home-') }, kitRoot: KIT_ROOT, prompter: { ...scripted(), interactive: false } });
  assert.equal(code, 0, stderr.text());
  const agents = readFileSync(join(r.cwd, 'AGENTS.md'), 'utf8');
  assert.ok(agents.trimEnd().split('\n').length <= 90);
  assert.match(agents, /Chat in "de"/);
  assert.match(agents, /Ask before risky/);
  // ADR-0140: the team module follows the task setting; a solo project that chose local tasks keeps them.
  assert.equal(readManifest(r.cwd).modules.tasks.mode, 'local');
  assert.match(stdout.text(), /with local tasks a commit names a task id/);
  assert.match(stdout.text(), /not asked team\.session-context: applies only when .*; the default is true {2}\(default\)/);
});

test('expertise: each level is recorded; the level changes how the interview is shown', async () => {
  const runs = {};
  for (const level of ['layperson', 'intermediate', 'expert']) {
    runs[level] = await init({ depth: 'full', ...IDEA, 'Use GitHub for the repo': 'y', 'Who works on this project': 'team', 'Your experience with software': level });
    assert.equal(runs[level].code, 0, runs[level].err);
    assert.equal(runs[level].doc.answers['user.expertise'], level);
  }
  const shown = (level) => runs[level].prompter.shown.join('');
  // layperson: help of a question is shown without asking; F questions take their default
  assert.match(shown('layperson'), /A supplied purpose is saved in AGENTS.md/);
  assert.doesNotMatch(shown('expert'), /A supplied purpose is saved in AGENTS.md/);
  assert.equal(runs.layperson.doc.answers['team.session-context'], true);
  assert.match(shown('layperson'), /Tell the agent the active issue/);
  assert.match(shown('intermediate'), /Tell the agent the active issue/);
  assert.match(shown('expert'), /Tell the agent the active issue/);
  // expert: hints collapsed
  assert.match(shown('intermediate'), /Team settings are committed for everyone/);
  assert.doesNotMatch(shown('expert'), /Team settings are committed for everyone/);
  // the summary lists the layperson default
  assert.doesNotMatch(runs.layperson.out, /team\.session-context +true +\(documented default\)/);
  assert.doesNotMatch(runs.expert.out, /team\.session-context +true +\(documented default\)/);
});
