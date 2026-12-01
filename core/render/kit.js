// Kit access for the render engine: version, module definitions, rendering module outputs.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from '../lib/yaml.js';
import { codingPractices, architecturePractices } from '../lib/coding-practices.js';
import { defaultQuestion } from '../interview/depth.js';
import { tasksMode } from '../lib/tasks.js';
import { validAnswer } from '../interview/engine.js';
import { deriveFacts } from '../interview/facts.js';
import { settingClass } from '../interview/policy.js';
import { formatError } from '../lib/schema.js';
import { loadSchemas } from '../schema/validate.js';
import { render } from './template.js';
import { AGENTS_MAX_LINES, compose, SHARED_FILES } from './compose.js';
import { checkRelPath } from './files.js';
import { excludedByName, listFiles, loadSecretRules } from '../../modules/code-map/lib/index.js';
import { starterMap } from '../../modules/code-map/lib/map.js';
import { HOOK_SHIM, hookParts, pathWanted, shimContent, skillFiles } from './agents.js';

export const KIT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let cachedSchemas;
export function schemas() {
  cachedSchemas ??= loadSchemas();
  return cachedSchemas;
}

export class KitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'KitError';
  }
}

export function kitVersion(kitRoot = KIT_ROOT) {
  return JSON.parse(readFileSync(join(kitRoot, 'package.json'), 'utf8')).version;
}

// Compare x.y.z[-pre] versions; a pre-release sorts before its release. Returns -1, 0 or 1.
export function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre = null] = String(v).replace(/^v/, '').split(/-(.*)/s);
    return { nums: core.split('.').map(Number), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) < (y.nums[i] ?? 0) ? -1 : 1;
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  return x.pre < y.pre ? -1 : 1;
}

export function moduleDir(kitRoot, name) {
  return join(kitRoot, 'modules', name);
}

export function hasModule(kitRoot, name) {
  return /^[a-z][a-z0-9-]*$/.test(name) && existsSync(join(moduleDir(kitRoot, name), 'module.yaml'));
}

// Read and validate modules/<name>/module.yaml.
export function loadModule(kitRoot, name) {
  if (!hasModule(kitRoot, name)) throw new KitError(`module "${name}" does not exist in this kit`);
  const file = join(moduleDir(kitRoot, name), 'module.yaml');
  const { value, lines } = parseDocument(readFileSync(file, 'utf8'), { file });
  const errors = schemas().validate('module.schema.json', value, { lines });
  if (errors.length > 0) throw new KitError(errors.map((e) => formatError(e, file)).join('\n'));
  if (value.name !== name) throw new KitError(`${file}: name "${value.name}" does not match its folder "${name}"`);
  return value;
}

export function profileDir(kitRoot, name) {
  return join(kitRoot, 'profiles', name);
}

export function hasProfile(kitRoot, name) {
  return /^[a-z][a-z0-9-]*$/.test(name) && existsSync(join(profileDir(kitRoot, name), 'profile.yaml'));
}

// Read and validate profiles/<name>/profile.yaml.
export function loadProfile(kitRoot, name) {
  if (!hasProfile(kitRoot, name)) throw new KitError(`profile "${name}" does not exist in this kit`);
  const file = join(profileDir(kitRoot, name), 'profile.yaml');
  const { value, lines } = parseDocument(readFileSync(file, 'utf8'), { file });
  const errors = schemas().validate('profile.schema.json', value, { lines });
  if (errors.length > 0) throw new KitError(errors.map((e) => formatError(e, file)).join('\n'));
  if (value.name !== name) throw new KitError(`${file}: name "${value.name}" does not match its folder "${name}"`);
  const options = Object.entries(value.options ?? {});
  for (const [option, def] of options) {
    const values = def.choices.map(optionValue);
    // The option becomes the question arch.<profile>-<option> (ADR-0105).
    if (!/^[a-z][a-z0-9]*$/.test(option) || values.some((v) => typeof v !== 'string' || !/^[a-z][a-z0-9-]*$/.test(v))) {
      throw new KitError(`${file}: options.${option} needs a lowercase name and lowercase text choices`);
    }
    if (new Set(values).size !== values.length) throw new KitError(`${file}: options.${option} lists a choice twice`);
    if (!values.includes(def.default)) throw new KitError(`${file}: options.${option} default "${def.default}" is not one of its choices`);
    if (def.scaffold) for (const v of values) {
      if (!existsSync(join(profileDir(kitRoot, name), 'variants', v))) throw new KitError(`${file}: options.${option} choice "${v}" has no variants/${v}/ folder`);
    }
  }
  if (options.filter(([, def]) => def.scaffold).length > 1) throw new KitError(`${file}: only one option can select the scaffold`);
  return value;
}

// Profile options (ADR-0105): one generated choice question per option, asked for the profile's pairs.
const optionValue = (c) => (typeof c === 'object' ? c.value : c);
export const optionQuestionId = (profile, option) => `arch.${profile}-${option}`;

export function profileOptionQuestions(kitRoot) {
  return listProfiles(kitRoot).flatMap((p) => Object.entries(p.options ?? {}).map(([option, def]) => ({
    id: optionQuestionId(p.name, option),
    mode: 'Q',
    type: 'choice',
    label: def.label ?? `${p.title}: ${option}`,
    ...(def.hint ? { hint: def.hint } : {}),
    choices: def.choices.map((c) => (typeof c === 'object' ? { ...c } : { value: c })),
    default: def.default,
    when: { 'arch.language': p.stack.language, 'arch.runs-on': p.stack.runsOn },
    profileOption: p.name,
    scope: 'team',
  })));
}

// The chosen value of each option of a profile; a missing or unknown answer means the default. -> { option: value }
export function profileOptionValues(profile, answers = {}) {
  return Object.fromEntries(Object.entries(profile.options ?? {}).map(([option, def]) => {
    const given = answers[optionQuestionId(profile.name, option)];
    return [option, def.choices.map(optionValue).includes(given) ? given : def.default];
  }));
}

// Third-party tools a profile needs for the chosen options (T-004, ADR-0116), with the install command of this platform.
// answers null keeps every tool (the browser filters by the live answers). -> [{ name, check, install, when? }]; when is { questionId: choice }.
export function profileTools(profile, answers = {}, platform = process.platform) {
  const values = answers && profileOptionValues(profile, answers);
  const key = platform === 'darwin' ? 'macos' : 'linux';
  return (profile.tools ?? [])
    .filter((t) => !t.when || !values || Object.entries(t.when).every(([option, choice]) => values[option] === choice))
    .map((t) => ({ name: t.name, check: t.check, install: t.install[key],
      ...(t.when ? { when: Object.fromEntries(Object.entries(t.when).map(([o, c]) => [optionQuestionId(profile.name, o), c])) } : {}) }));
}

export function listProfiles(kitRoot) {
  const dir = join(kitRoot, 'profiles');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => hasProfile(kitRoot, n)).sort().map((n) => loadProfile(kitRoot, n));
}

// interview/base.yaml: the questions every setup asks (doc 02 §3).
export function loadBaseQuestions(kitRoot) {
  const file = join(kitRoot, 'interview', 'base.yaml');
  if (!existsSync(file)) return [];
  const { value, lines } = parseDocument(readFileSync(file, 'utf8'), { file });
  const errors = schemas().validate('questions.schema.json', value, { lines });
  if (errors.length > 0) throw new KitError(errors.map((e) => formatError(e, file)).join('\n'));
  return value.questions;
}

// Base questions plus the inline questions of the given modules; ids are unique across the kit (ADR-0017).
export function collectQuestions(kitRoot, modules, definitions) {
  const all = [...loadBaseQuestions(kitRoot)];
  const options = profileOptionQuestions(kitRoot);
  if (options.length) {
    const at = all.findIndex((q) => q.id === 'arch.runs-on');
    all.splice(at === -1 ? all.length : at + 1, 0, ...options);
  }
  for (const m of modules) all.push(...((definitions?.get(m) ?? loadModule(kitRoot, m)).questions ?? []));
  const seen = new Set();
  for (const q of all) {
    if (seen.has(q.id)) throw new KitError(`question id "${q.id}" is defined twice`);
    seen.add(q.id);
  }
  return all.map(defaultQuestion);
}

const AUTONOMY = {
  'ask-often': 'Ask before every change that is not trivial.',
  'ask-risky': 'Ask before risky steps; otherwise act.',
  'act-and-report': 'Act, then report what you did and why.',
};

// Communication style lines, rendered from the user profile (answers user.length, user.explain, user.expertise).
// Wording and examples follow the experience level.
const STYLE = {
  length: {
    brief: 'Prefer bullet points, key points and direct answers. Avoid unnecessary explanations.',
    balanced: 'Give balanced answers: the result first, then the reasoning that matters.',
    extensive: 'Give thorough answers with full detail.',
  },
  register: {
    layperson: 'Use plain words; avoid jargon.',
    intermediate: 'Use a professional tone.',
    expert: 'Use precise technical terms.',
  },
  examples: {
    layperson: 'Illustrate every explanation with an example or analogy.',
    intermediate: 'Use examples or analogies when they help.',
    expert: 'Do not use examples or analogies unless asked.',
  },
  explain: {
    'one-line': 'After a change, confirm briefly what was done.',
    'short-paragraph': 'After a change, report in detail what changed and why.',
    'on-request': 'Explain your actions only when asked.',
  },
  expertise: {
    layperson: 'The user is new to software development: explain terms and steps.',
    intermediate: 'The user has intermediate development experience.',
    expert: 'The user is an expert: skip the basics.',
  },
};
const STYLE_DEFAULTS = { length: 'balanced', expertise: 'intermediate' };

// ADR-0024: the stack overlay rendered in docs/engineering.md (profiles/<p>/standards.md) has at most 20 lines.
export const OVERLAY_MAX_LINES = 20;

export function profileOverlay(kitRoot, profiles) {
  const parts = [];
  for (const p of profiles) {
    const file = join(profileDir(kitRoot, p), 'standards.md');
    if (!hasProfile(kitRoot, p) || !existsSync(file)) continue;
    const text = readFileSync(file, 'utf8').trim();
    const lines = text === '' ? 0 : text.split('\n').length;
    if (lines > OVERLAY_MAX_LINES) throw new KitError(`${file}: ${lines} lines, the overlay is limited to ${OVERLAY_MAX_LINES}`);
    if (text !== '') parts.push(text);
  }
  return parts.join('\n');
}

// ADR-0025: variable names a profile ships for the devenv module. env.example (variable names, comments) is joined
// over all profiles. Docker is the Architecture switch and the profile scaffold, not part of devenv.
export function profileDevenv(kitRoot, profiles) {
  const env = [];
  for (const p of profiles) {
    if (!hasProfile(kitRoot, p)) continue;
    const envFile = join(profileDir(kitRoot, p), 'env.example');
    if (!existsSync(envFile)) continue;
    const text = readFileSync(envFile, 'utf8').trim();
    if (text !== '') env.push(text);
  }
  return { env: env.join('\n\n') };
}

// ADR-0027: the toolchain steps of the profiles' ci/check.yml fragments for the ci module's workflow.
// The workflow itself supplies checkout, the kit install, `just setup` and `just check`, so those are
// dropped from the fragments; identical steps of several profiles are kept once. Steps are kept as
// text so the pin comments (`# v4.4.0`) survive. -> { steps: text for the workflow, needsNode: boolean }
export function profileCi(kitRoot, profiles) {
  const blocks = [];
  let needsNode = true;
  for (const p of profiles) {
    const file = join(profileDir(kitRoot, p), 'ci', 'check.yml');
    if (!hasProfile(kitRoot, p) || !existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    const doc = parseDocument(text, { file: `profiles/${p}/ci/check.yml` }).value;
    if (!Array.isArray(doc?.steps) || doc.steps.some((s) => s === null || typeof s !== 'object' || Array.isArray(s))) {
      throw new KitError(`profiles/${p}/ci/check.yml: "steps" must be a list of steps`);
    }
    const lines = text.split('\n');
    const at = lines.findIndex((l) => /^steps:\s*$/.test(l));
    let current = null;
    for (const line of lines.slice(at + 1)) {
      if (/^ {2}- /.test(line)) {
        current = [line.slice(2)];
        blocks.push(current);
      } else if (current && (/^ {4}/.test(line) || line.trim() === '')) {
        current.push(line.startsWith('  ') ? line.slice(2) : line);
      } else if (!/^\s*(#.*)?$/.test(line)) {
        throw new KitError(`profiles/${p}/ci/check.yml: cannot read the step "${line.trim()}"; use the "  - key: value" layout`);
      }
    }
  }
  const kept = [];
  const seen = new Set();
  for (const block of blocks) {
    while (block.length > 0 && block[block.length - 1].trim() === '') block.pop();
    const head = block[0].replace(/\s+#.*$/, '').trim();
    if (/^- uses: actions\/checkout@/.test(head) || /^- run: just (setup|check)$/.test(head)) continue;
    const text = block.join('\n');
    if (seen.has(text)) continue;
    seen.add(text);
    if (/^- uses: actions\/setup-node@/.test(head)) needsNode = false;
    kept.push(text);
  }
  return { steps: kept.join('\n').replace(/\n/g, '\n      '), needsNode };
}

// One line of free text that is safe inside AGENTS.md (no markers, no line breaks).
function oneLine(text) {
  return String(text ?? '').replace(/<!--|-->/g, ' ').replace(/\s+/g, ' ').trim();
}

function taskFlags(mode) {
  return { mode, local: mode === 'local', github: mode === 'github', both: mode === 'both', source: mode !== 'github' };
}

export const COMFORT_DEFAULT = ['hygiene', 'status-line'];

function comfortFlags(picked, agents, shared) {
  const list = Array.isArray(picked) ? picked : COMFORT_DEFAULT;
  return {
    hygiene: list.includes('hygiene'),
    notifications: list.includes('notifications'),
    statusLine: list.includes('status-line') && agents.includes('claude') && shared,
  };
}

// Context for templates (ADR-0002): computed in JS, templates only read it.
// Answers are nested by question group: "idea.text" is answers.idea.text. Questions the user did not
// answer take their default, so a template never sees a missing answer.
export function templateContext({ kitRoot, answersDoc, modules, definitions }) {
  const flat = {};
  const questions = collectQuestions(kitRoot, [...modules, ...(!modules.includes('communication') && hasModule(kitRoot, 'communication') ? ['communication'] : [])], definitions);
  for (const q of questions) {
    if (Object.hasOwn(answersDoc.answers ?? {}, q.id) && !validAnswer(q, answersDoc.answers[q.id])) {
      throw new KitError(`invalid answer for ${q.id}: expected ${q.type}${q.choices ? ' from the available choices' : ''}`);
    }
    flat[q.id] = q.default;
  }
  Object.assign(flat, answersDoc.answers ?? {});
  // Preserve explicit GitHub task/module choices in older files without the newer on/off field.
  if (!Object.hasOwn(answersDoc.answers ?? {}, 'tasks.use-github') &&
      (answersDoc.answers?.['idea.team'] === 'team' || ['github', 'both'].includes(flat['tasks.mode']) || modules.some((name) => ['github', 'team'].includes(name)))) flat['tasks.use-github'] = true;
  const team = modules.includes('team') || deriveFacts(flat).team === true;
  // T-027: a personal setting never reaches a committed file, solo or team; only a setting switched to team does.
  const byId = new Map(questions.map((q) => [q.id, q]));
  const shared = (id) => settingClass(byId.get(id) ?? id, answersDoc.scopes) === 'team';
  const share = { language: shared('user.language'), autonomy: shared('user.autonomy'),
    style: ['user.length', 'user.explain', 'user.expertise'].every(shared), comfort: shared('user.comfort') };
  const answers = {};
  for (const [id, value] of Object.entries(flat)) {
    const [group, name] = id.split('.');
    answers[group] ??= {};
    answers[group][name] = value;
  }
  const profiles = answersDoc.proposal?.profiles ?? [];
  const stack = profiles.map((p) => {
    if (!hasProfile(kitRoot, p)) return p;
    const profile = loadProfile(kitRoot, p);
    const picked = Object.entries(profileOptionValues(profile, flat)).map(([k, v]) => `${k}: ${v}`).join(', ');
    return `${p}${picked ? ` (${picked})` : ''} - ${profile.summary}`;
  }).join('; ');
  return {
    kit: { version: kitVersion(kitRoot) },
    mode: answersDoc.mode,
    answers,
    proposal: answersDoc.proposal ?? null,
    agents: flat['user.agents'] ?? [],
    // #170: per-agent flags, so templates can ignore an agent's machine-local files.
    agent: Object.fromEntries(['claude', 'codex', 'copilot', 'gemini'].map((name) => [name, (flat['user.agents'] ?? []).includes(name)])),
    profiles,
    // ADR-0041: several profiles are namespaced; the frame of the justfile defines the uniform verbs.
    composed: profiles.length > 1,
    composedVerbs: composedVerbs(profiles, (p, verb) => profileDefines(kitRoot, p, verb)),
    modules: [...modules],
    ideaLine: oneLine(flat['idea.text']),
    wrapper: { shell: flat['arch.wrapper'] === 'shell', make: flat['arch.wrapper'] === 'make' },
    codingPractices: codingPractices(flat, { modules: [...modules] }),
    architecturePractices: architecturePractices(flat),
    stack,
    rules: {
      autonomy: AUTONOMY[flat['user.autonomy']] ?? '',
      length: STYLE.length[flat['user.length']] ?? '',
      register: STYLE.register[flat['user.expertise'] ?? STYLE_DEFAULTS.expertise] ?? '',
      examples: STYLE.examples[flat['user.expertise'] ?? STYLE_DEFAULTS.expertise] ?? '',
      explain: STYLE.explain[flat['user.explain']] ?? '',
      expertise: STYLE.expertise[flat['user.expertise']] ?? '',
    },
    // ADR-0013, T-027: personal settings are not committed; `share` names the ones this project switched to team.
    team,
    share,
    coreCommunication: share.style && !modules.includes('communication'),
    // Output style: Claude only, and only when length or experience (wording) differ from the default (doc 04).
    outputStyle: share.style && (flat['user.agents'] ?? []).includes('claude')
      && ((flat['user.length'] ?? STYLE_DEFAULTS.length) !== STYLE_DEFAULTS.length
        || (flat['user.expertise'] ?? STYLE_DEFAULTS.expertise) !== STYLE_DEFAULTS.expertise),
    profileStandards: profileOverlay(kitRoot, profiles),
    devenv: profileDevenv(kitRoot, profiles),
    // ADR-0027: toolchain steps for the ci module.
    ci: profileCi(kitRoot, profiles),
    dependencyUpdates: profiles.flatMap((name) => (hasProfile(kitRoot, name)
      ? (loadProfile(kitRoot, name).dependencyEcosystems ?? []).map((ecosystem) => ({
        ecosystem, directory: profiles.length > 1 ? `/${name}` : '/',
      })) : [])),
    tasks: taskFlags(tasksMode(flat)),
    // ADR-0030: the comfort features the user picked. Only the status line is a committed setting, and it is
    // personal, so it is committed only when the project switched user.comfort to team (ADR-0013, T-027); hooks
    // are registered for everyone and decide at run time, from the user's own configuration, what to do.
    comfort: comfortFlags(flat['user.comfort'], flat['user.agents'] ?? [], share.comfort),
    // ADR-0031: the team module adds its pr-policy check to the required checks of .yaw/github.yaml.
    teamModule: modules.includes('team'),
    // The pr-policy check needs a GitHub issue; with local tasks the issue is a task id and the check is not installed.
    prPolicy: modules.includes('team') && tasksMode(flat) !== 'local',
    // Approvals need other people: the workflow rules of a solo project ask for none (a ruleset without bypass would lock the author out).
    teamPeople: deriveFacts(flat).team === true,
    // ADR-0033: git-hooks adds the code-map pre-commit job when the code-map module is installed.
    codeMapModule: modules.includes('code-map'),
    gitHooksModule: modules.includes('git-hooks'),
    // ADR-0055: the review module's reviewers and push gate; git-hooks owns the shared pre-push key.
    review: reviewFlags(flat, modules),
    prePush: modules.includes('team') || reviewFlags(flat, modules).anyPush,
    // ADR-0028: gate recipes of the enabled modules (`outputs.gates`); `just check` runs them via sync-check.
    gates: [...new Set(modules.flatMap((m) => (definitions?.get(m) ?? loadModule(kitRoot, m)).outputs?.gates ?? []))].sort(),
  };
}

export const REVIEWERS = ['quality', 'logic', 'ux', 'feature', 'security'];
export const REVIEW_DEFAULTS = { quality: 'push', logic: 'push', ux: 'off', feature: 'request', security: 'off' };

// Trigger per reviewer (off | request | suggest | push) from the quality.review-* answers (ADR-0055).
export function reviewTriggers(flat) {
  return Object.fromEntries(REVIEWERS.map((k) => [k, flat[`quality.review-${k}`] ?? REVIEW_DEFAULTS[k]]));
}

function reviewFlags(flat, modules) {
  const on = modules.includes('review');
  const triggers = reviewTriggers(flat);
  const flags = Object.fromEntries(REVIEWERS.map((k) => [k, { on: on && triggers[k] !== 'off', push: on && triggers[k] === 'push' }]));
  return { ...flags, anyPush: REVIEWERS.some((k) => flags[k].push), block: flat['quality.review-gate'] === 'block' };
}

// ADR-0041: with several profiles each profile is a `just` module (`just <profile>::<verb>`) that runs in its
// own folder `<profile>/`; the root justfile defines the uniform verbs, each calling that verb of every profile.
// dev and preview start servers that never end, so they only name the namespaced verbs.
// Core verbs every profile defines; the optional ones (screenshot, preview-share, db-*, backup, restore, deploy) exist only
// where a profile implements them (ADR-0120), so the root justfile calls them only on those profiles.
const PLAIN_VERBS = ['setup', 'fmt', 'lint', 'typecheck', 'test', 'build', 'audit'];
const OPTIONAL_PLAIN_VERBS = ['screenshot', 'preview-share', 'db-migrate', 'db-reset', 'backup', 'restore'];

// Does profiles/<p>/just/<p>.just define the recipe `verb`?
export function profileDefines(kitRoot, name, verb) {
  const file = join(profileDir(kitRoot, name), 'just', `${name}.just`);
  if (!existsSync(file)) return false;
  return new RegExp(`^${verb}\\b`, 'm').test(readFileSync(file, 'utf8'));
}

export function composedVerbs(profiles, defines = () => true) {
  if (profiles.length < 2) return '';
  const all = (verb, list = profiles) => list.map((p) => `${p}::${verb}`).join(' ');
  const serves = (verb) => {
    const list = profiles.filter((p) => defines(p, verb));
    return list.length === 0 ? null : `${verb}:\n    @echo "${verb}: ${list.length} profiles, each runs a server; start them in separate terminals: ${list.map((p) => `just ${p}::${verb}`).join(', ')}"`;
  };
  const optional = OPTIONAL_PLAIN_VERBS.map((v) => [v, profiles.filter((p) => defines(p, v))]).filter(([, list]) => list.length > 0).map(([v, list]) => `${v}: ${all(v, list)}`);
  const deployers = profiles.filter((p) => defines(p, 'deploy'));
  return [
    `# Composed profiles (ADR-0041): each verb runs the verb of ${profiles.join(' and ')}; just <profile>::<verb> runs one.`,
    ...PLAIN_VERBS.map((v) => `${v}: ${all(v)}`),
    ...optional,
    `check: ${all('check')} sync-check`,
    serves('dev'),
    serves('preview'),
    deployers.length > 0 ? `deploy env='': ${deployers.map((p) => `(${p}::deploy env)`).join(' ')}` : null,
  ].filter(Boolean).join('\n');
}

// A profile's just file as a `just` module in <profile>/ (ADR-0041): recipes run in the profile's folder, and
// the profile's check no longer depends on sync-check, which the root justfile runs once.
function composedJust(name, text) {
  const gate = /^(check: .*?) sync-check$/m;
  if (!gate.test(text)) throw new KitError(`profiles/${name}/just/${name}.just: "check" must end with sync-check to be composed`);
  return `# Composed (ADR-0041): runs in ${name}/.\nset working-directory := '../${name}'\n${text.replace(gate, '$1')}`;
}

// compact module (T-050, kickoff/16 §4 L1): the check steps run each body line through `yaw run --compact`,
// which decides at run time (YAW_COMPACT, then the project answer). Without the kit the line runs
// as before. Plain echo lines and lines with just interpolation ({{) stay as they are.
const COMPACT_VERBS = ['lint', 'typecheck', 'test', 'build', 'audit'];
const shellQuote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
export function compactJust(text, { warnings } = {}) {
  let recipe = null;
  return text.split('\n').map((line) => {
    if (/^\S/.test(line) && !line.startsWith('#')) recipe = line.match(/^([a-z][a-z0-9-]*)\b[^:]*:(?!=)/)?.[1] ?? null;
    const body = line.match(/^ {4}@?(.*)$/)?.[1];
    if (!COMPACT_VERBS.includes(recipe) || !body || /^echo\b/.test(body) || body.includes('{{')) return line;
    const args = `run --compact --step ${recipe}${warnings ? ' --warn "$w"' : ''} -- sh -cu "$c"`;
    const kit = '"${YAW_KIT:-$HOME/.yaw/kit}/bin/yaw"';
    return `    @c=${shellQuote(body)};${warnings ? ` w=${shellQuote(warnings)};` : ''} if command -v yaw >/dev/null 2>&1; then yaw ${args}; elif [ -f ${kit} ]; then node ${kit} ${args}; else sh -cu "$c"; fi`;
  }).join('\n');
}

// Files of the given profiles (ADR-0004: owned by core; profiles are not modules).
//   just/<p>.just   <- profiles/<p>/just/<p>.just          (plus `import` in the justfile)
// With several profiles (ADR-0041) the plus is `mod <p> 'just/<p>.just'` and the scaffold goes to <p>/.
//   .gitignore part <- profiles/<p>/gitignore
//   scaffold        <- profiles/<p>/scaffold/**            (user-owned code, written once; `scaffold` is a
//                      function rel -> boolean (file exists); one existing file skips the whole scaffold)
// standards.md, guards.yaml and ci/check.yml are read by the modules that need them (core, security, ci).
// Profiles missing from the kit are reported, not rendered.
// -> { parts: [{ path, module, kind, content }], files: Map<path, { module, content, fragments, managed }>, missing }
// A profile option with scaffold: true adds profiles/<p>/variants/<choice>/ to the scaffold (ADR-0105); `answers` picks the choice.
// With the compact module in `modules`, the check steps run through `yaw run --compact` (compactJust).
export function renderProfiles({ kitRoot, profiles, scaffold = null, answers = {}, modules = [] }) {
  const parts = [];
  const files = new Map();
  const missing = [];
  const composed = profiles.length > 1;
  for (const name of profiles) {
    if (!hasProfile(kitRoot, name)) {
      missing.push(name);
      continue;
    }
    const dir = profileDir(kitRoot, name);
    const justFile = join(dir, 'just', `${name}.just`);
    if (existsSync(justFile)) {
      const source = readFileSync(justFile, 'utf8');
      const text = modules.includes('compact') ? compactJust(source, loadProfile(kitRoot, name).compact) : source;
      files.set(`just/${name}.just`, { module: 'core', content: composed ? Buffer.from(composedJust(name, text), 'utf8') : Buffer.from(text, 'utf8'), fragments: [], managed: true });
      parts.push({ path: 'justfile', module: name, kind: 'part', content: `${composed ? 'mod' : 'import'} ${composed ? `${name} ` : ''}'just/${name}.just'\n` });
    }
    const ignore = join(dir, 'gitignore');
    if (existsSync(ignore)) parts.push({ path: '.gitignore', module: name, kind: 'part', content: readFileSync(ignore) });
    if (scaffold) {
      const profile = loadProfile(kitRoot, name);
      const picked = profileOptionValues(profile, answers);
      const variant = Object.entries(profile.options ?? {}).find(([, def]) => def.scaffold);
      const sources = [join(dir, 'scaffold'), ...(variant ? [join(dir, 'variants', picked[variant[0]])] : [])];
      const fromDir = new Map();
      for (const source of sources) for (const rel of walk(source).filter((r) => !GENERATED.test(r))) {
        if (fromDir.has(rel)) throw new KitError(`profiles/${name}: ${rel} is in both scaffold/ and the variant`);
        fromDir.set(rel, source);
      }
      const rels = [...fromDir.keys()];
      const target = (rel) => (composed ? `${name}/${rel}` : rel);
      if (!rels.some((rel) => scaffold(target(rel)))) {
        for (const rel of rels) {
          checkRelPath(target(rel));
          if (files.has(target(rel))) throw new KitError(`profiles write ${target(rel)} twice`);
          files.set(target(rel), { module: 'core', content: readFileSync(join(fromDir.get(rel), rel)), fragments: [], managed: false });
        }
      }
    }
  }
  return { parts, files, missing };
}

// Gradle writes its caches (.gradle/) and reports (build/) into the project; they are never scaffold files.
const GENERATED = /(?:^|\/)(?:\.gradle|build)\//;

function walk(dir, prefix = '') {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(join(dir, name)).isDirectory()) out.push(...walk(join(dir, name), rel));
    else out.push(rel);
  }
  return out;
}

// Render the outputs of the given modules (and of the profile output from renderProfiles).
// -> Map<path, { module, content: Buffer, fragments: [{ module, hash }], managed? }>
export function renderModules({ kitRoot, modules, context, definitions, profileOutput, root }) {
  const owned = new Map();
  const shared = new Map();
  const addPart = (path, part) => {
    if (!shared.has(path)) shared.set(path, []);
    shared.get(path).push(part);
  };
  const agents = context.agents ?? [];
  const defs = new Map(modules.map((name) => [name, definitions?.get(name) ?? loadModule(kitRoot, name)]));
  const addOwned = (path, file) => {
    if (owned.has(path)) throw new KitError(`${path} is written by modules "${owned.get(path).module}" and "${file.module}" but is not a shared file`);
    owned.set(path, file);
  };
  for (const name of modules) {
    const def = defs.get(name);
    const dir = join(moduleDir(kitRoot, name), 'templates');
    for (const path of def.outputs?.templates ?? []) {
      checkRelPath(path);
      // agent-specific files only for the selected agents (.claude/, .codex/; ADR-0021)
      if (!pathWanted(path, agents)) continue;
      const tmpl = join(dir, `${path}.tmpl`);
      const plain = join(dir, path);
      const hasTmpl = existsSync(tmpl);
      const hasPlain = existsSync(plain);
      if (hasTmpl && hasPlain) throw new KitError(`module "${name}": both ${path} and ${path}.tmpl exist`);
      if (!hasTmpl && !hasPlain) throw new KitError(`module "${name}": template ${path} not found`);
      const content = hasTmpl
        ? Buffer.from(render(readFileSync(tmpl, 'utf8'), context, { file: `modules/${name}/templates/${path}.tmpl` }), 'utf8')
        : readFileSync(plain);
      // ADR-0024: a template that renders to nothing but whitespace produces no file and no part.
      if (hasTmpl && content.toString('utf8').trim() === '') continue;
      if (SHARED_FILES[path]) {
        addPart(path, { module: name, kind: 'template', content });
      } else if (owned.has(path)) {
        throw new KitError(`${path} is written by modules "${owned.get(path).module}" and "${name}" but is not a shared file`);
      } else {
        owned.set(path, { module: name, content, fragments: [] });
      }
    }
    if (def.agentsMd) addPart('AGENTS.md', { module: name, kind: 'agentsMd', content: def.agentsMd });
    // skills: .agents/skills/ + the Claude copy (ADR-0012)
    for (const [path, content] of skillFiles({ moduleDir: moduleDir(kitRoot, name), def, agents })) addOwned(path, { module: name, content, fragments: [] });
  }
  // hook registrations in the agents' settings files, and the shim they call (ADR-0006, ADR-0021)
  const hooks = hookParts({ definitions: defs, modules, agents });
  for (const part of hooks) addPart(part.path, { module: part.module, kind: part.kind, content: part.content });
  if (hooks.length > 0 && modules.includes('core')) addOwned(HOOK_SHIM, { module: 'core', content: shimContent(), fragments: [] });
  for (const part of profileOutput?.parts ?? []) {
    if (!SHARED_FILES[part.path]) throw new KitError(`${part.path} is not a shared file`);
    addPart(part.path, { module: part.module, kind: part.kind, content: part.content });
  }
  for (const [path, file] of profileOutput?.files ?? []) {
    if (owned.has(path) || shared.has(path)) throw new KitError(`${path} is written by a profile and by "${owned.get(path)?.module ?? 'a module'}"`);
    owned.set(path, file);
  }
  for (const [path, parts] of shared) {
    const spec = SHARED_FILES[path];
    const { content, fragments } = compose(path, spec, parts);
    if (content === null) continue;
    if (path === 'AGENTS.md') checkAgentsBudget(content, parts);
    owned.set(path, { module: spec.owner, content: Buffer.from(content, 'utf8'), fragments });
  }
  // `outputs.starter`: generated once from the project tree plus the files of this render, then user-owned
  // (managed: false, never rewritten). An existing file produces nothing, so update and remove leave it alone.
  for (const [name, def] of defs) {
    const path = def.outputs?.starter;
    if (!path) continue;
    checkRelPath(path);
    if (owned.has(path)) throw new KitError(`${path} is written by "${owned.get(path).module}" and is also the starter of "${name}"`);
    if (root && existsSync(join(root, path))) continue;
    const secrets = loadSecretRules(kitRoot);
    const known = root ? listFiles(root, { kitRoot }).files : [];
    const files = [...new Set([...known, ...owned.keys(), path])].filter((f) => !excludedByName(f, { secrets })).sort();
    owned.set(path, { module: name, content: Buffer.from(starterMap(files), 'utf8'), fragments: [], managed: false });
  }
  return owned;
}

// M16: AGENTS.md has a hard line budget in every mode (ADR-0009); the error names the contributors.
function checkAgentsBudget(content, parts) {
  const lines = content.replace(/\n$/, '').split('\n').length;
  if (lines <= AGENTS_MAX_LINES) return;
  const count = (text) => String(text).replace(/\n$/, '').split('\n').length;
  const per = parts.map((p) => `${p.module} ${p.kind === 'agentsMd' ? 'rules' : 'frame'} ${count(p.content)}`).join(', ');
  throw new KitError(`AGENTS.md would have ${lines} lines, the budget is ${AGENTS_MAX_LINES} (${per}); shorten a module's agentsMd or move detail into docs/spec/`);
}
