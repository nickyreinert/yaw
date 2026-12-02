// `yaw task <verb>` (ADR-0010): list, next, start, log, done, new, sync. `just task ...` calls it.
//
//   local, both   TASKS.md is the source; only `sync` (both) talks to GitHub.
//   github        issues are the source; TASKS.md is regenerated after every change.

import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { modelEffort, parseTasks, renderTasks } from '../../../core/lib/tasks.js';
import { ARCHIVE, LedgerError, archiveText, doneTask, formatLedger, formatNext, issueNumber, logTask, modelOption, newTask, oneLine, priorityOption, startTask } from './ledger.js';
import { createIssue, defaultGh, fetchView, journalComment, syncBoth } from './github.js';

export const TASKS_FILE = 'TASKS.md';
export const VERBS = ['list', 'next', 'start', 'log', 'done', 'new', 'sync'];
export const USAGE = [
  'usage: yaw task list | next | sync',
  '       yaw task start <id>',
  '       yaw task log <id> "text" [--resume "next step"] [--progress 0-100]',
  '       yaw task done <id>',
  '       yaw task new "title" [--priority P0|P1|P2|P3] [--model <tier>] [--effort low|medium|high|xhigh|max]',
  'ids: T-012 (local, both) or #41 (github)',
  'Configured Project Status (github start/done) and epic milestones (sync) require user-terminal confirmation.',
].join('\n');

export class TaskUsageError extends Error {}

const readIf = (root, rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null);

function readLedger(root, mode) {
  const text = readIf(root, TASKS_FILE);
  if (text === null) throw new LedgerError(`${TASKS_FILE} is missing; run: yaw update`);
  const ledger = parseTasks(text, { file: TASKS_FILE });
  // Read-only follows the configured mode (manifest tasks.mode), not the notice in the file (T-089).
  ledger.readOnly = mode === 'github';
  // GitHub mode never uses the archive; in the other modes it is checked whatever the ledger claims (readOnly included).
  if (mode !== 'github') checkArchivePath(root, ledger.archive ?? ARCHIVE);
  return ledger;
}

// The archive file comes from the "## Done → <file>" line of a user-editable file: a relative path inside the project.
const REL_PATH = /^(?!\/)(?!(.*\/)?\.\.(\/|$))[^\\]+$/;
export function checkArchivePath(root, file) {
  if (file === undefined) return;
  const bad = (why) => new LedgerError(`${TASKS_FILE}: the archive "${file}" ${why}`);
  const base = resolve(root);
  if (!REL_PATH.test(file) || !resolve(base, file).startsWith(base + sep)) throw bad('must be a relative path inside the project');
  const parts = file.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p.toLowerCase() === '.git')) throw bad('must not be inside .git');
  // No component may be a symlink (a link could point out of the project); the nearest existing ancestor is real.
  let cur = base;
  for (const part of parts) {
    cur = join(cur, part);
    let st;
    try {
      st = lstatSync(cur);
    } catch (e) {
      if (e.code === 'ENOENT') break;
      throw bad('cannot be checked');
    }
    if (st.isSymbolicLink()) throw bad('must not go through a symbolic link');
  }
  const real = realpathSync(base);
  const probe = existsSync(cur) ? cur : base;
  if (!(realpathSync(probe) + sep).startsWith(real + sep)) throw bad('must be inside the project');
}

const writeLedger = (root, ledger) => writeFileSync(join(root, TASKS_FILE), renderTasks(ledger));

// The generated GitHub view keeps the working rules of the current file (#175); a broken file just loses them.
function writeView(root, view) {
  let rules;
  try {
    rules = parseTasks(readIf(root, TASKS_FILE) ?? '').rules;
  } catch {
    rules = undefined;
  }
  writeLedger(root, rules ? { ...view, rules } : view);
}

// io: { root, stdout, stderr, env, gh, now }; mode: local | github | both (manifest.modules.tasks.mode).
export async function runTask({ verb, args = [], values = {}, mode = 'local', io }) {
  const { root, stdout, stderr } = io;
  const now = io.now ?? new Date();
  const gh = io.gh ?? ((a) => defaultGh(a, { cwd: root, env: io.env }));
  const need = (n, what) => {
    if (args.length < n) throw new TaskUsageError(`missing ${what}`);
  };
  if (!VERBS.includes(verb)) throw new TaskUsageError(verb ? `unknown verb "${verb}"` : 'missing verb');

  // Rewrite the generated view; a failure here must not hide that the change itself worked.
  const refresh = () => {
    try {
      writeView(root, fetchView(gh));
    } catch (e) {
      stderr.write(`task: could not refresh ${TASKS_FILE} (${e.message})\n`);
    }
  };

  if (mode === 'github') {
    switch (verb) {
      case 'sync': {
        const apply = await io.prepareWorkflow?.({ verb, gh });
        apply?.();
        const view = fetchView(gh);
        writeView(root, view);
        stdout.write(`${TASKS_FILE}: ${view.active.length} active, ${view.backlog.length} in the backlog\n`);
        return 0;
      }
      case 'list':
      case 'next': {
        try {
          writeView(root, fetchView(gh));
        } catch (e) {
          stderr.write(`task: using the last ${TASKS_FILE} (${e.message})\n`);
        }
        const ledger = readLedger(root, mode);
        stdout.write(verb === 'list' ? formatLedger(ledger) : formatNext(ledger));
        return 0;
      }
      case 'start': {
        need(1, 'issue number');
        const n = issueNumber(args[0]);
        const apply = await io.prepareWorkflow?.({ verb, number: n, gh });
        gh(['issue', 'edit', String(n), '--add-assignee', '@me']);
        stdout.write(`#${n} assigned to you\n`);
        refresh();
        // Team mode (ADR-0031): the issue branch, from the team module (io.startBranch is set only there).
        if (io.startBranch) await io.startBranch(n, { ...io, gh });
        apply?.();
        return 0;
      }
      case 'log': {
        need(2, 'issue number and text');
        const n = issueNumber(args[0]);
        const body = journalComment(args[1], { now, resume: values.resume });
        if (oneLine(args[1]) === '') throw new LedgerError('a journal line needs text');
        gh(['issue', 'comment', String(n), '--body', body]);
        stdout.write(`#${n}: journal line posted as a comment\n`);
        refresh();
        return 0;
      }
      case 'done': {
        need(1, 'issue number');
        const n = issueNumber(args[0]);
        const apply = await io.prepareWorkflow?.({ verb, number: n, gh });
        gh(['issue', 'comment', String(n), '--body', journalComment('ready for review', { now })]);
        apply?.();
        stdout.write(`#${n}: marked ready for review; the pull request closes it\n`);
        refresh();
        return 0;
      }
      case 'new': {
        need(1, 'title');
        const title = oneLine(args[0]);
        if (title === '') throw new LedgerError('a task needs a title');
        const hint = modelOption(values);
        const fields = [`**Priority:** ${priorityOption(values.priority)}`, '**Status:** todo', hint.model ? `**Model / effort:** ${modelEffort(hint.model, hint.effort)}` : '',
          ...['spec', 'acceptance'].filter((k) => values[k] !== undefined).map((k) => {
            const text = oneLine(values[k]);
            if (!text) throw new LedgerError(`--${k} must not be empty`);
            return `**${k === 'spec' ? 'Spec' : 'Acceptance'}:** ${text}`;
          })];
        const n = createIssue(gh, title, fields.filter(Boolean).join('\n\n'));
        stdout.write(`#${n} ${title}\n`);
        refresh();
        return 0;
      }
    }
  }

  // local and both
  if (verb === 'sync') {
    if (mode !== 'both') throw new LedgerError('sync mirrors tasks to GitHub issues; this project tracks tasks locally only');
    const ledger = readLedger(root, mode);
    const apply = await io.prepareWorkflow?.({ verb, gh });
    const result = syncBoth({ ledger, archive: readIf(root, ledger.archive ?? ARCHIVE) ?? '', gh });
    if (result.actions.some((a) => a.kind === 'created' || a.kind === 'linked')) writeLedger(root, result.ledger);
    apply?.();
    for (const w of result.warnings) stderr.write(`task: ${w}\n`);
    if (result.actions.length === 0) stdout.write('sync: nothing to do, issues are up to date\n');
    for (const a of result.actions) stdout.write(`sync: ${a.kind} ${a.id} -> #${a.issue}\n`);
    return 0;
  }
  const ledger = readLedger(root, mode);
  switch (verb) {
    case 'list':
      stdout.write(formatLedger(ledger));
      return 0;
    case 'next':
      stdout.write(formatNext(ledger));
      return 0;
    case 'start': {
      need(1, 'task ID');
      const t = startTask(ledger, args[0]);
      writeLedger(root, ledger);
      stdout.write(`${t.id} ${t.title} — ${t.status}\n`);
      return 0;
    }
    case 'log': {
      need(2, 'task ID and text');
      const t = logTask(ledger, args[0], args[1], { now, resume: values.resume, progress: values.progress });
      writeLedger(root, ledger);
      stdout.write(`${t.id}: logged\n`);
      return 0;
    }
    case 'done': {
      need(1, 'task ID');
      const { task, line } = doneTask(ledger, args[0], { now });
      const file = ledger.archive;
      writeFileSync(join(root, file), archiveText(readIf(root, file), line));
      writeLedger(root, ledger);
      stdout.write(`${task.id} done, archived in ${file}\n`);
      return 0;
    }
    case 'new': {
      need(1, 'title');
      const item = newTask(ledger, args[0], readIf(root, ledger.archive ?? ARCHIVE) ?? '', values);
      writeLedger(root, ledger);
      stdout.write(`${item.id} ${item.title}${item.model ? ` (model: ${modelEffort(item.model, item.effort)})` : ''}\n`);
      return 0;
    }
  }
  return 0;
}
