// One session's local conversation as a drill-down level of a session list. The list is passed to layout(): while a
// conversation is open it replaces the list, and Back returns to the list without changing the page.
// Reading is explicit (one `insights-review` call per open); text goes into text nodes only, with paths redacted.
import { redactPaths } from './insights-model.js';

const el = (tag, attrs = {}, ...kids) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (['disabled', 'className', 'value'].includes(key)) node[key] = value;
    else if (value !== false && value !== undefined) node.setAttribute(key, value);
  }
  node.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined)); return node;
};
const button = (text, onclick, attrs = {}) => el('button', { type: 'button', onclick, ...attrs }, text);
const date = (n) => new Date(n).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const humanLabel = (key) => key.replaceAll('_', ' ');

// "Label this exchange" (spec 17 section 10): verdict, frustration and adherence, the other categories optional. Saved without text.
// exchange: { i, labels }; options: label choices from the server. Calls onSaved(labels) after a successful save.
export function labelForm({ api, session, exchange, options, onSaved, onCancel }) {
  const have = exchange.labels ?? {};
  const select = (name, values, label) => {
    const input = el('select', { 'aria-label': label, 'data-label': name }, el('option', { value: '' }, '—'), values.map((v) => el('option', { value: String(v) }, humanLabel(String(v)))));
    input.value = have[name] === undefined ? '' : String(have[name]); return el('label', { className: 'small' }, `${label} `, input);
  };
  const scale = [1, 2, 3, 4, 5];
  const fields = [select('verdict', options.verdict, 'Verdict'), select('frustration', scale, 'Frustration (1 positive, 5 hostile)'), select('adherence', scale, 'Adherence (1 ignores, 5 exact)')];
  const more = el('details', {}, el('summary', {}, 'More labels'),
    select('scope', options.scope, 'Scope'), select('admission', options.admission, 'Admission'), select('complaint', options.complaint, 'Complaint'),
    el('fieldset', {}, el('legend', { className: 'small' }, 'Tags that apply (an empty set means none apply)'),
      options.tags.map((tag) => el('label', { className: 'small' }, el('input', { type: 'checkbox', 'data-tag': tag }), ` ${humanLabel(tag)} `))));
  const form = el('form', { className: 'exchange-label' }, ...fields, more);
  for (const box of form.querySelectorAll('[data-tag]')) box.checked = (have.tags ?? []).includes(box.dataset.tag);
  const status = el('span', { className: 'small muted', role: 'status' });
  const tagsTouched = Boolean(have.tags);
  let touched = tagsTouched;
  form.addEventListener('change', (event) => { if (event.target.dataset?.tag !== undefined) touched = true; });
  const collect = () => {
    const labels = {};
    for (const input of form.querySelectorAll('select[data-label]')) if (input.value) labels[input.dataset.label] = ['frustration', 'adherence'].includes(input.dataset.label) ? Number(input.value) : input.value;
    if (touched) labels.tags = [...form.querySelectorAll('[data-tag]')].filter((b) => b.checked).map((b) => b.dataset.tag);
    return labels;
  };
  form.append(button('Save label', async () => {
    try { const labels = collect(); await api('classification-label', { session, i: exchange.i, labels }); onSaved?.(labels); }
    catch (e) { status.textContent = e.message; }
  }, { className: 'primary' }), button('Cancel', () => onCancel?.()), status);
  form.addEventListener('submit', (event) => event.preventDefault());
  return form;
}

function exchangeLabels({ assistant, user }) {
  const labels = [];
  for (const [category, value] of Object.entries({ ...assistant, verdict: user.verdict, frustration: user.frustration, complaint: user.complaint })) {
    const label = value?.label ?? value?.level;
    if (label == null || label === 'none' || label === 'unknown') continue;
    const name = `${category} · ${humanLabel(String(label))}`;
    labels.push({ name, detail: value.score == null ? name : `${category} · ${value.score}/5`, source: value.source });
  }
  for (const { key, source } of user.tags ?? []) labels.push({ name: humanLabel(key), detail: humanLabel(key), source });
  return labels;
}

// api(action, input) reads the conversation; onChange() asks the owner to redraw; onClose() runs when the user closes it.
// extra(session) may return { before, toolbar, after } node lists to add the owner's own actions around the dialogue.
export function createSessionPreview({ api, onChange, onClose, rel = (path) => path, extra }) {
  let row = null, session = null, loading = false, message = '', clue = 0, version = 0, panel = null, show = 'all';
  let classificationFilter = '', exchanges = [], labelling = new Map(), labelOptions = null, editing = null;
  const bubbles = new Map();
  // show: 'all' steps through corrections and apologies; a hint kind steps through that kind only.
  const marked = (m) => m.highlights.some((h) => show === 'all' ? h.kind !== 'recovery' : h.kind === show);
  const matchesLabel = (e) => !classificationFilter || (classificationFilter === 'frustration ≥ 4'
    ? e.user.frustration?.score >= 4 : e.labels.some(({ name }) => name === classificationFilter));
  const moments = () => visible().filter(marked);
  function clear() { version++; row = null; session = null; loading = false; message = ''; clue = 0; panel = null; show = 'all'; classificationFilter = ''; exchanges = []; labelling = new Map(); labelOptions = null; editing = null; bubbles.clear(); }
  async function open(next) {
    const token = ++version;
    row = next; session = null; loading = true; message = ''; clue = 0; onChange?.();
    try {
      const result = await api('insights-review', { ids: [next.id], conversation: true, confirm: true });
      if (token !== version) return;
      session = result.sessions[0];
      exchanges = (session.classification?.exchanges ?? []).map((exchange) => ({
        ...exchange, labels: exchangeLabels(exchange),
      }));
      labelOptions = session.labelling?.options ?? null;
      labelling = new Map((session.labelling?.exchanges ?? []).map((e) => [e.i, e]));
      if (session.unavailable) message = session.unavailable;
    } catch (e) { if (token === version) message = e.message; }
    finally { if (token === version) { loading = false; onChange?.(); jump(0); } }
  }
  function jump(index) {
    const list = moments(); if (!list.length) return;
    clue = (index + list.length) % list.length;
    bubbles.get(list[clue].index)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const counter = panel?.querySelector('[data-clue-count]'); if (counter) counter.textContent = `${clue + 1} / ${list.length}`;
  }
  function highlighted(m) {
    const parts = [], text = redactPaths(m.text);
    // Redaction changes offsets: match the original phrases again against the redacted text.
    const terms = m.highlights.map((h) => ({ ...h, phrase: m.text.slice(h.start, h.end) }));
    const ranges = [];
    for (const hint of terms.filter((h, i, all) => all.findIndex((x) => x.phrase === h.phrase && x.kind === h.kind) === i)) {
      let from = 0, matches = 0;
      while (matches++ < 200) {
        const index = text.toLocaleLowerCase().indexOf(hint.phrase.toLocaleLowerCase(), from);
        if (index < 0) break;
        ranges.push({ ...hint, start: index, end: index + hint.phrase.length }); from = index + hint.phrase.length;
      }
    }
    let cursor = 0;
    for (const h of ranges.sort((a, b) => a.start - b.start)) {
      if (h.start < cursor) continue;
      parts.push(text.slice(cursor, h.start), el('mark', { className: `clue-${h.kind}`, title: h.reason }, text.slice(h.start, h.end))); cursor = h.end;
    }
    parts.push(text.slice(cursor)); return parts;
  }
  // With a filter, only the turns holding that hint and one turn either side stay visible; gaps are counted.
  function visible() {
    const all = session?.messages ?? [];
    if (classificationFilter) {
      const turns = new Set(exchanges.filter(matchesLabel).map((e) => e.i));
      return all.filter((m) => turns.has(m.turn) || (m.role === 'user' && turns.has(m.turn - 1)));
    }
    if (show === 'all') return all;
    const turns = new Set(all.filter(marked).flatMap((m) => [m.turn - 1, m.turn, m.turn + 1]));
    return all.filter((m) => turns.has(m.turn));
  }
  function filters() {
    const all = session.messages ?? [], count = (kind) => all.filter((m) => m.highlights.some((h) => h.kind === kind)).length;
    const pick = (value) => () => { show = value; classificationFilter = ''; clue = 0; onChange?.(); jump(0); };
    return el('div', { className: 'subtabs clue-filter', role: 'group', 'aria-label': 'Show' }, el('span', { className: 'eyebrow' }, 'Show'),
      ...[['all', `All (${all.length})`], ['correction', `Corrections (${count('correction')})`], ['admission', `Apology / mistake (${count('admission')})`], ['recovery', `Recovery (${count('recovery')})`]]
        .map(([value, label]) => button(label, pick(value), { 'aria-pressed': String(!classificationFilter && show === value), disabled: value !== 'all' && !count(value) })));
  }
  function classificationControls() {
    const names = [...new Set(exchanges.flatMap((e) => e.labels.map(({ name }) => name)))].sort();
    if (exchanges.some((e) => e.user.frustration?.score >= 4)) names.unshift('frustration ≥ 4');
    const select = el('select', { 'aria-label': 'Exchange label', 'data-exchange-filter': '', onchange: (event) => {
      classificationFilter = event.target.value; show = 'all'; clue = 0; onChange?.();
      panel?.querySelector('[data-exchange-filter]')?.focus?.();
    } }, el('option', { value: '' }, 'All labels'), names.map((name) => el('option', { value: name }, name)));
    select.value = classificationFilter;
    const unmatched = session.classification?.unmatched;
    return [names.length ? el('label', { className: 'small' }, 'Filter by exchange label ', select) : null,
      unmatched ? el('p', { className: 'small muted' }, `${unmatched} saved exchange${unmatched === 1 ? '' : 's'} could not be matched to the readable transcript.`) : null];
  }
  function labelControl(i) {
    const exchange = labelling.get(i);
    if (!exchange || !labelOptions) return null;
    if (editing === i) {
      return labelForm({ api, session: row.id, exchange, options: labelOptions,
        onSaved: (labels) => { exchange.labels = labels; editing = null; onChange?.(); }, onCancel: () => { editing = null; onChange?.(); } });
    }
    return el('p', { className: 'small' }, button(exchange.labels ? 'Edit your label' : 'Label this exchange', () => { editing = i; onChange?.(); }, { title: 'Your own verdict, frustration and adherence for this exchange, used to measure agreement and calibrate. Saved without text.' }),
      exchange.labels ? el('span', { className: 'muted' }, ` Labelled by you: ${Object.entries(exchange.labels).map(([k, v]) => `${k} ${Array.isArray(v) ? (v.join(', ') || 'no tags') : humanLabel(String(v))}`).join(' · ')}`) : null);
  }
  function conversation(toolbar = []) {
    const list = moments(), messages = el('div', { className: 'improve-dialogue', 'aria-label': 'Recorded conversation' });
    bubbles.clear();
    const shown = visible();
    const labelsByTurn = new Map(exchanges.filter(matchesLabel).map(({ i, labels }) => [i, labels]));
    shown.forEach((m, i) => {
      const gap = m.index - (i ? shown[i - 1].index + 1 : 0);
      if (gap > 0) messages.append(el('p', { className: 'conversation-gap small muted' }, `… ${gap} message${gap === 1 ? '' : 's'} hidden …`));
      const bubble = el('article', { className: `conversation-message from-${m.role}${m.highlights.some((h) => h.kind !== 'recovery') ? ' has-clue' : ''}` },
        el('div', { className: 'message-role' }, m.role === 'user' ? 'You' : 'Assistant'), el('div', { className: 'message-text' }, ...highlighted(m)),
        m.role === 'user' && labelsByTurn.get(m.turn)?.length
          ? el('p', { className: 'small muted' }, `Exchange ${m.turn} · `, labelsByTurn.get(m.turn).map(({ detail, source }) => `${detail} (${source === 'model' ? 'estimate' : source})`).join(' · ')) : null,
        m.role === 'user' ? labelControl(m.turn) : null);
      bubbles.set(m.index, bubble); messages.append(bubble);
    });
    const rest = (session.messages?.length ?? 0) - (shown.at(-1)?.index ?? -1) - 1;
    if ((show !== 'all' || classificationFilter) && rest > 0) messages.append(el('p', { className: 'conversation-gap small muted' }, `… ${rest} message${rest === 1 ? '' : 's'} hidden …`));
    return el('section', { className: 'conversation-reader' }, el('div', { className: 'conversation-toolbar' },
      el('div', {}, el('h3', {}, 'The conversation'), el('p', { className: 'small muted' }, `${session.messages?.length ?? 0} recorded messages${session.limited ? ' · Partial read: later messages or broken lines may be missing' : ''}`)),
      el('div', { className: 'clue-navigation' }, button('← Previous clue', () => jump(clue - 1), { disabled: !list.length }), el('span', { 'data-clue-count': '', 'aria-live': 'polite' }, list.length ? `${clue + 1} / ${list.length}` : 'No phrase clues'), button('Next clue →', () => jump(clue + 1), { disabled: !list.length }), ...toolbar)),
    filters(), ...classificationControls(),
    el('div', { className: 'clue-legend small' }, el('mark', { className: 'clue-correction' }, 'Correction'), el('mark', { className: 'clue-admission' }, 'Apology / mistake'), el('mark', { className: 'clue-recovery' }, 'Recovery'), el('span', { className: 'muted' }, 'Phrase hints, not confirmed errors. Paths redacted.')),
    messages);
  }
  function node() {
    if (!row) return null;
    const ready = session && !session.unavailable, more = ready ? extra?.(session) ?? {} : {};
    panel = el('aside', { className: 'session-preview', 'aria-label': 'Conversation preview' },
      el('div', { className: 'session-preview-head' },
        el('div', {}, el('h2', {}, row.title || 'Session conversation'), el('p', { className: 'muted small' }, `${rel(row.project)} · ${row.agent} · ${row.model} · ${date(row.started)}`)),
        button('← Back to sessions', () => close(), { title: 'Return to the session list' })),
      message ? el('p', { className: 'improve-notice', role: 'status' }, message) : null,
      loading ? el('p', { role: 'status' }, 'Opening the local conversation…') : null,
      ...(more.before ?? []), ready ? conversation(more.toolbar) : null, ...(more.after ?? []));
    return panel;
  }
  // The list, or while a conversation is open, that conversation in its place.
  function layout(list) {
    const side = node();
    return el('div', { className: 'session-split' }, side ?? el('div', { className: 'session-split-list' }, list));
  }
  function close() { clear(); onClose?.(); onChange?.(); }
  return { open, close, reset: clear, layout, isOpen: () => Boolean(row), get row() { return row; }, get session() { return session; } };
}
