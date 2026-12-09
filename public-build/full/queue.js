const inbox = document.querySelector('#inbox');
const tbody = document.querySelector('#queue-items');
const work = document.querySelector('#work');
const activity = document.querySelector('#activity');
const form = document.querySelector('#filters');
const actor = document.querySelector('#actor');
const phase = document.querySelector('#phase');
const catalog = JSON.parse(document.querySelector('#catalog').textContent);
let controller;
let dirty = false;

async function json(path, signal, payload) {
  const request = payload === undefined ? { signal } : {
    signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
  const response = await fetch(path, request);
  const value = await response.json();
  if (!response.ok) throw Object.assign(Error(value.message), { code: value.code, details: value.details });
  return value;
}

function row(item) {
  const tr = document.createElement('tr');
  const cells = [null, item.program.title, item.topic.label, item.priority === 'urgent' ? '加急' : '常规',
    (item.phase === 'closed' ? '已结案' : '待复核') + (item.reviewStatus ? ' · ' + item.reviewStatus : ''),
    item.staleCount ? item.staleCount + ' 项待重核' : item.evidenceCount + ' 项'];
  for (const value of cells) tr.insertCell().textContent = value;
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.case = item.id;
  button.textContent = item.id;
  tr.cells[0].append(button);
  return tr;
}

async function refresh(signal) {
  const params = new URLSearchParams(location.search);
  params.delete('delivery');
  params.delete('actor');
  params.set('phase', phase.value);
  const { items } = await json('/api/cases?' + params, signal);
  if (signal.aborted) return;
  tbody.replaceChildren(...items.map(row));
  if (!items.length) {
    const info = tbody.insertRow().insertCell();
    info.colSpan = 6;
    info.textContent = '当前条件下没有案卷';
  }
  dirty = false;
}

async function show(view, id) {
  controller?.abort();
  const { signal } = controller = new AbortController();
  const active = () => !signal.aborted;
  work.hidden = view === 'queue';
  inbox.hidden = !work.hidden;
  work.dataset.view = 'loading';
  work.replaceChildren();
  activity.textContent = '';
  const person = actor.value;
  const request = (path, payload) => json(path, signal, payload);
  try {
    if (view === 'queue') {
      if (dirty) await refresh(signal);
    } else {
      const modules = {
        archive: () => Promise.resolve().then(function () { return historyView; }),
        intake: () => Promise.resolve().then(function () { return intakeView; }),
      };
      const module = await (modules[view]?.() ?? Promise.resolve().then(function () { return caseView; }));
      if (!active()) return;
      await module.mount({
        root: work, request, active, actor: person, catalog, id,
        invalidate: () => { dirty = true; },
        write: (path, content, token = crypto.randomUUID()) => {
          dirty = true;
          return request(path, { actor: person, request: token, ...content });
        },
        open: navigate,
      }, view);
    }
    if (!active()) return;
    work.dataset.view = view;
    performance.mark('review:' + view + ':ready');
  } catch (error) {
    if (!active()) return;
    activity.textContent = error.message;
    work.dataset.view = 'error';
  }
}

function navigate(view, id) {
  const target = view === 'queue' ? '#queue' : '#' + view + (id ? '/' + id : '');
  if (location.hash !== target) history.pushState(null, '', target);
  return show(view, id);
}

function syncLocation() {
  const match = location.hash.match(/^#(case|archive)\/(R[1-9]\d*)$/);
  if (match) return show(match[1], match[2]);
  return show(['#new', '#intake'].includes(location.hash) ? location.hash.slice(1) : 'queue');
}

inbox.addEventListener('click', event => {
  const choice = event.target.closest('[data-case]');
  if (choice) navigate('case', choice.dataset.case);
  else if (event.target.closest('#new-case')) navigate('new');
  else if (event.target.closest('#intake-case')) navigate('intake');
});

form.addEventListener('submit', () => { controller?.abort(); });
window.addEventListener('popstate', syncLocation);
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    dirty = true;
    syncLocation();
  }
});
syncLocation();

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter(value => value !== null && value !== undefined));
  return node;
}

const button = (label, click, css) => el('button', { type: 'button', onclick: click, class: css }, label);
const note = (value, role = 'status') => el('p', { role, class: 'notice' }, value);
const label = (title, input) => el('label', { class: 'field' }, el('span', {}, title), input);
const actions = (...items) => el('div', { class: 'actions' }, items);

function select(title, items) {
  return el('select', { 'aria-label': title },
    items.map(item => el('option', { value: item.id }, item.title ?? item.label ?? item.name)));
}

function details(title, message) {
  return el('header', { class: 'intro' }, el('h1', {}, title), message ? el('p', {}, message) : null);
}

const version = value => 'v' + value;
const timecode = time => (time / 1000).toFixed(3) + ' 秒';

function table(headers, entries) {
  return el('div', { class: 'scroll' }, el('table', {},
    el('thead', {}, el('tr', {}, headers.map(title => el('th', { scope: 'col' }, title)))),
    el('tbody', {}, entries.map(row => el('tr', {}, row.map(value => el('td', {}, value))))),
  ));
}

function controls(text, callback, output) {
  let token = crypto.randomUUID();
  const action = button(text, async () => {
    action.disabled = true;
    try {
      await callback(token);
    } catch (error) {
      if (error.name !== 'AbortError') output.replaceChildren(note(error.message, 'alert'));
    } finally {
      action.disabled = false;
    }
  }, 'primary');
  return { action, renew: () => { token = crypto.randomUUID(); } };
}

function marked(item) {
  return el('article', { class: 'caption' },
    el('div', { class: 'caption-label' }, item.id + ' · ' + version(item.rev) + ' · ' + timecode(item.start) + '–' + timecode(item.end)),
    el('p', {}, item.text),
  );
}

const eventLabels = {
  open: '登记', claim: '交接', annotate: '确认片段', decide: '结案', reopen: '重新复核',
  invite: '发起独立复核', 'panel-annotate': '保存复核底稿', 'panel-submit': '密封复核意见',
  supersede: '材料更正退回重核', adjudicate: '第三位复决',
};

function reviewBlock(item, catalog) {
  if (!item.review) return null;
  const rows = item.review.slots.map(slot => {
    const name = catalog.staff.find(value => value.id === slot.reviewer).name;
    const outcome = slot.outcome ? catalog.outcomes.find(value => value.id === slot.outcome).label : '（重核中）';
    const basis = slot.basis ? slot.basis.markers.map(marker => marker.id + ' ' + version(marker.rev)).join('、') : '–';
    return [name, outcome, basis, slot.superseded?.length ? slot.superseded.length + ' 次被取代' : '–'];
  });
  const children = [
    el('h3', {}, '独立复核依据'),
    table(['复核员', '密封结论', '材料版本', '取代记录'], rows),
  ];
  for (const slot of item.review.slots) {
    for (const previous of slot.superseded ?? []) {
      const name = catalog.staff.find(value => value.id === slot.reviewer).name;
      children.push(note(name + ' 的旧意见（' + previous.basis.hash.slice(0, 19) + '…）因材料更正被取代，未参与复决', 'alert'));
    }
  }
  if (item.review.adjudication) {
    const name = catalog.staff.find(value => value.id === item.review.adjudicator).name;
    children.push(note('复决：' + name + ' · ' +
      catalog.outcomes.find(value => value.id === item.review.adjudication.outcome).label + ' · ' +
      item.review.adjudication.basis.hash));
  }
  if (item.basisHash) children.push(el('p', {}, '本次决议依据摘要：'), el('code', {}, item.basisHash));
  return el('div', {}, ...children);
}

function decisionCard(record, item, catalog) {
  const outcome = catalog.outcomes.find(value => value.id === item.outcome).label;
  const actor = catalog.staff.find(value => value.id === item.by).name;
  return el('section', { class: 'paper' },
    el('h2', {}, '处置 ' + version(item.caseRev)),
    el('p', {}, outcome + ' · ' + actor),
    note(item.reason),
    item.evidence.map(marked),
    reviewBlock(item, catalog),
    el('a', { href: '/api/cases/' + record.id + '/export?rev=' + item.caseRev, download: true }, '下载凭证 ' + version(item.caseRev)),
  );
}

async function mount$2(context) {
  const record = await context.request('/api/cases/' + context.id);
  if (!context.active()) return;
  const history = record.events.map(item => [
    version(item.rev),
    eventLabels[item.type],
    context.catalog.staff.find(actor => actor.id === item.by).name,
    item.note ?? '–',
    item.at,
  ]);
  context.root.replaceChildren(
    details('处置历史 ' + record.id, record.programInfo.title),
    actions(button('返回案卷', () => context.open('case', record.id)), button('返回队列', () => context.open('queue'))),
    ...(record.decisions.length ? record.decisions.slice().reverse().map(item => decisionCard(record, item, context.catalog))
      : [note('该案卷尚未生成正式处置')]),
    el('h2', {}, '办理记录'),
    table(['版本', '操作', '审核员', '说明', '时间'], history),
  );
}

var historyView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  mount: mount$2
});

async function mount$1(context) {
  const program = select('收录节目', context.catalog.programs);
  const id = el('input', { maxlength: 32 });
  const rev = el('input', { type: 'number', min: 1, step: 1, value: 1 });
  const start = el('input', { type: 'number', min: 0, step: 1 });
  const end = el('input', { type: 'number', min: 1, step: 1 });
  const text = el('textarea', { maxlength: 1200, rows: 4 });
  const output = el('div', { 'aria-live': 'polite' });
  const current = el('div', { 'aria-live': 'polite' });
  let previewEpoch = 0;

  const submit = controls('收录该版转录', async request => {
    const version = { id: id.value, rev: Number(rev.value), start: Number(start.value), end: Number(end.value), text: text.value };
    const chosen = program.value;
    const result = await context.request('/api/programs/' + chosen + '/captions', { request, items: [version] });
    if (!context.active()) return;
    context.invalidate();
    const kinds = { older: '晚到旧版', duplicate: '完全重复' };
    const rows = [
      ...result.changed.map(item => [item.id, 'v' + item.rev, '已采用']),
      ...result.ignored.map(item => [item.id, 'v' + item.rev, kinds[item.reason]]),
    ];
    output.replaceChildren(note('收录回执 · ' + result.seq), table(['片段', '版本', '结果'], rows));
    if (chosen === program.value && version.id === id.value) await preview();
  }, output);
  const load = button('查找现有片段', preview);
  for (const control of [program, id, rev, start, end, text]) control.addEventListener('input', () => {
    submit.renew();
    if (control === id || control === program) {
      previewEpoch++;
      current.replaceChildren();
    }
  });

  async function preview() {
    const epoch = ++previewEpoch;
    try {
      const path = '/api/programs/' + program.value + '/captions/' + encodeURIComponent(id.value);
      const versions = await context.request(path);
      if (context.active() && epoch === previewEpoch) {
        current.replaceChildren(el('h2', {}, '已收录的最新版本'), marked(versions[0]));
      }
    } catch (error) {
      if (context.active() && epoch === previewEpoch) current.replaceChildren(note(error.message, 'alert'));
    }
  }

  context.root.replaceChildren(
    details('收录转录', '填写合成片段。已收录的同一版保留原文。'),
    actions(button('返回队列', () => context.open('queue'))),
    el('section', { class: 'paper' },
      actions(label('收录节目', program), label('片段编号', id), load),
      current,
      actions(label('版本号', rev), label('起点毫秒', start), label('终点毫秒', end)),
      label('转录正文', text), submit.action, output),
  );
}

var intakeView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  mount: mount$1
});

function rowFor(caption, chosen, context, state) {
  const check = el('input', { type: 'checkbox', 'aria-label': '选择 ' + caption.id });
  check.checked = chosen.get(caption.id)?.rev === caption.rev;
  check.disabled = state.locked;
  check.addEventListener('change', () => {
    if (check.checked) chosen.set(caption.id, { id: caption.id, rev: caption.rev });
    else chosen.delete(caption.id);
    state.onChange();
  });
  const history = el('div', { class: 'caption-history' });
  const toggle = button('版本 ' + caption.id, async () => {
    if (history.childElementCount) {
      history.replaceChildren();
      return;
    }
    toggle.disabled = true;
    try {
      const records = await context.request('/api/programs/' + state.program + '/captions/' + caption.id);
      if (!context.active() || !history.isConnected) return;
      history.replaceChildren(el('h3', {}, '已接收版本'), records.map(marked));
      if (records.length > 1) {
        const { attachComparison } = await Promise.resolve().then(function () { return compareView; });
        if (context.active() && history.isConnected) await attachComparison(context, state.program, caption.id, records, history);
      }
    } catch (error) {
      if (context.active()) history.replaceChildren(note(error.message, 'alert'));
    } finally {
      toggle.disabled = false;
    }
  });
  const neighbors = el('div', {});
  const showNeighbors = button('上下文 ' + caption.id, async () => {
    if (neighbors.childElementCount) {
      neighbors.replaceChildren();
      return;
    }
    showNeighbors.disabled = true;
    try {
      const { showContext } = await Promise.resolve().then(function () { return compareView; });
      if (context.active()) await showContext(context, state.program, caption, neighbors);
    } catch (error) {
      if (context.active()) neighbors.replaceChildren(note(error.message, 'alert'));
    } finally {
      showNeighbors.disabled = false;
    }
  });
  return el('li', { class: 'caption-row' }, marked(caption),
    actions(label('纳入证据', check), toggle, showNeighbors), history, neighbors);
}

async function buildTimeline(context, record, update, canEdit) {
  const chosen = new Map(record.evidence.map(item => [item.id, { id: item.id, rev: item.rev }]));
  const root = el('section', { class: 'timeline', 'aria-label': '转录时间线' });
  const list = el('ol', { class: 'captions' });
  const status = el('div', { role: 'status' });
  const more = button('显示后续片段', nextPage);
  const jump = el('input', { type: 'number', min: 0, max: 86400, step: '0.001', value: 0 });
  const filter = button('定位秒数', () => fill(null));
  const selected = el('div', { class: 'chosen' });
  let next = null;
  let from = 0;
  let epoch = 0;

  function showSelected() {
    selected.replaceChildren(el('span', {}, '选中 ' + chosen.size + ' 项'), ...[...chosen.values()].map(item =>
      button('移除 ' + item.id + ' ' + version(item.rev), () => {
        chosen.delete(item.id);
        for (const checkbox of list.querySelectorAll('[type=checkbox]')) {
          if (checkbox.getAttribute('aria-label') === '选择 ' + item.id) checkbox.checked = false;
        }
        changed();
      })));
    if (!canEdit) {
      for (const control of selected.querySelectorAll('button')) control.disabled = true;
    }
  }

  function changed() {
    showSelected();
    update([...chosen.values()]);
  }

  async function fill(after, requested = Number(jump.value) * 1000) {
    const own = ++epoch;
    more.disabled = true;
    filter.disabled = true;
    try {
      const query = new URLSearchParams({ from: String(Math.round(requested)), limit: '12' });
      if (after) query.set('after', after);
      const result = await context.request('/api/programs/' + record.program + '/captions?' + query);
      if (!context.active() || own !== epoch) return;
      const items = result.items.map(item => rowFor(item, chosen, context,
        { program: record.program, onChange: changed, locked: !canEdit }));
      if (after) list.append(...items);
      else list.replaceChildren(...items);
      status.textContent = result.count ? '从 ' + timecode(requested) + ' 起找到 ' + result.count + ' 条片段' : '该位置以后没有片段';
      from = requested;
      next = result.next;
      more.hidden = !next;
    } catch (error) {
      if (context.active() && own === epoch) status.replaceChildren(note(error.message, 'alert'));
    } finally {
      if (own === epoch) {
        more.disabled = false;
        filter.disabled = false;
      }
    }
  }

  function nextPage() {
    if (next) return fill(next, from);
  }

  showSelected();
  root.append(el('h2', {}, '转录时间线'), actions(label('起点（秒）', jump), filter), status, selected, list, more);
  await fill(null, 0);
  return root;
}

const pathOf$1 = id => '/api/cases/' + id;

function setupForm(context) {
  const catalog = context.catalog;
  const program = select('节目', catalog.programs);
  const topic = select('复核事由', catalog.topics);
  const priority = select('优先级', [{ id: 'routine', label: '常规' }, { id: 'urgent', label: '加急' }]);
  const reason = el('textarea', { maxlength: 400, rows: 3 });
  const output = el('div', {});
  const submit = controls('登记并开案', async token => {
    const result = await context.write('/api/cases', { program: program.value, topic: topic.value,
      priority: priority.value, note: reason.value }, token);
    if (context.active()) await context.open('case', result.record.id);
  }, output);
  for (const field of [program, topic, priority, reason]) field.addEventListener('input', submit.renew);
  context.root.replaceChildren(details('登记案卷'),
    actions(label('节目', program), label('复核事由', topic), label('优先级', priority)),
    label('登记说明', reason), actions(submit.action, button('返回队列', () => context.open('queue'))), output);
}

function actionForm(context, record, action, title, fieldName) {
  const reason = el('textarea', { maxlength: 400, rows: 3 });
  const choice = action === 'decide' ? select('处置结论', context.catalog.outcomes) : null;
  const output = el('div', {});
  const submit = controls(title, async token => {
    await context.write(pathOf$1(record.id) + '/' + action, {
      base: record.rev, note: reason.value, ...(choice ? { outcome: choice.value } : {}),
    }, token);
    if (context.active()) await context.open(action === 'decide' ? 'archive' : 'case', record.id);
  }, output);
  reason.addEventListener('input', submit.renew);
  choice?.addEventListener('input', submit.renew);
  return el('section', { class: 'paper' },
    el('h2', {}, title),
    choice ? label('处置结论', choice) : null,
    label(fieldName, reason), submit.action, output);
}

function evidenceCards(record) {
  const articles = record.evidence.map(item => {
    const block = marked(item);
    const stale = record.stale.find(marker => marker.id === item.id);
    if (stale) block.append(note('此证据已更新至 ' + version(stale.current), 'alert'));
    return block;
  });
  return el('section', { class: 'paper' }, el('h2', {}, '当前证据'),
    articles.length ? articles : note('尚未选择证据'));
}

async function showRecord(context) {
  const record = await context.request(pathOf$1(context.id) + '?actor=' + encodeURIComponent(context.actor));
  if (!context.active()) return;
  const actorName = context.catalog.staff.find(item => item.id === record.owner).name;
  const isOwner = context.actor === record.owner;
  const isOpen = record.phase === 'open';
  const reviewActive = Boolean(record.review && record.review.phase !== 'closed');
  const canEdit = isOwner && isOpen && !reviewActive;
  const output = el('div', {});
  const choices = { used: record.evidence.map(({ id, rev }) => ({ id, rev })) };
  const submit = controls('保存证据', async token => {
    await context.write(pathOf$1(record.id) + '/annotate', { base: record.rev, choice: choices.used }, token);
    if (context.active()) await context.open('case', record.id);
  }, output);
  const timeline = await buildTimeline(context, record, selected => {
    choices.used = selected;
    submit.renew();
  }, canEdit);
  if (!context.active()) return;
  const operations = [];
  if (reviewActive) {
    operations.push(note('独立复核进行中，单人证据与处置动作已暂停'));
  } else if (canEdit) {
    operations.push(actions(submit.action), output, actionForm(context, record, 'decide', '确认处置', '处置说明'));
  } else if (isOpen) {
    operations.push(actionForm(context, record, 'claim', '接手案卷', '交接说明'));
  } else if (isOwner) {
    operations.push(actionForm(context, record, 'reopen', '重新复核', '复核说明'));
  }
  context.root.replaceChildren(
    details('案卷 ' + record.id, record.programInfo.title + ' · ' + version(record.rev) + ' · ' + actorName),
    actions(button('返回队列', () => context.open('queue')), button('处置历史', () => context.open('archive', record.id)),
      button('刷新案卷', () => context.open('case', record.id))),
    note(isOpen ? '待复核' : '已结案'), note(record.note),
    el('div', { class: 'work-grid' }, timeline, el('aside', {}, evidenceCards(record), operations)),
  );
  if (record.priority === 'urgent' || record.review) {
    const { mountPanel } = await Promise.resolve().then(function () { return panelView; });
    if (context.active()) await mountPanel(context, record);
  }
}

async function mount(context, view) {
  if (view === 'new') return setupForm(context);
  return showRecord(context);
}

var caseView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  mount: mount
});

function changeLabels(comparison) {
  const statuses = [];
  if (comparison.positionChanged) statuses.push('时段发生变化');
  if (comparison.textChanged) statuses.push('转录正文发生变化');
  return statuses.length ? statuses.join(' · ') : '两版的时段与正文一致';
}

function affected(comparison) {
  if (comparison.impacts.length === 0) return note('此片段还未被案卷固定为证据');
  return el('ul', {}, comparison.impacts.map(item => el('li', {},
    item.id,
    item.currentPin !== null ? ' · 当前证据 ' + version(item.currentPin) : '',
    item.records.length ? ' · 已用于正式处置 ' + item.records.map(version).join('、') : '')));
}

async function attachComparison(context, program, id, records, target) {
  const choices = records.map(record => ({ id: record.rev, label: version(record.rev) }));
  const left = select('对照原版', choices);
  const right = select('对照新版', choices);
  left.value = String(records.at(-1).rev);
  right.value = String(records[0].rev);
  const output = el('div', {}, note('选择两版可核对修订及所引用的案卷'));
  const endpoint = '/api/programs/' + program + '/captions/' + id;
  const show = button('对照版本', async () => {
    show.disabled = true;
    try {
      const query = new URLSearchParams({ left: left.value, right: right.value });
      const result = await context.request(endpoint + '/compare?' + query);
      if (!context.active() || !target.isConnected) return;
      output.replaceChildren(
        note(changeLabels(result)),
        el('div', { class: 'work-grid' }, marked(result.original), marked(result.edited)),
        el('h3', {}, '曾使用此片段的案卷'), affected(result),
      );
    } catch (error) {
      if (context.active()) output.replaceChildren(note(error.message, 'alert'));
    } finally {
      show.disabled = false;
    }
  });
  target.append(actions(left, right, show), output);
}

async function showContext(context, program, marker, target) {
  const endpoint = '/api/programs/' + program + '/captions/' + marker.id + '/context?rev=' + marker.rev;
  const result = await context.request(endpoint);
  if (!context.active() || !target.isConnected) return;
  target.replaceChildren(
    note('锚点使用所选版本，相邻片段来自当前时间线'),
    result.preceding ? marked(result.preceding) : note('没有上文'),
    marked(result.anchor),
    result.following ? marked(result.following) : note('没有下文'),
    ...(result.overlapsEarlier || result.overlapsLater ? [note('锚点和相邻片段在时间上有重叠')] : []),
  );
}

var compareView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  attachComparison: attachComparison,
  showContext: showContext
});

const pathOf = id => '/api/cases/' + id;
const reviewLabels = {
  collecting: '独立复核收集中：两人各自核对，密封前互不可见',
  recheck: '材料发生影响事实的更正，被取代意见须按新材料重新核对',
  adjudication: '两份密封意见结论相左，等待第三位复决',
  closed: '独立复核已结束，正式凭证已生成',
};
const stateLabels = { draft: '底稿（仅自己可见）', sealed: '已密封' };

function basisCard(basis, superseded) {
  const lines = basis.markers
    .slice()
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(marker => marker.id + ' · ' + version(marker.rev))
    .join('，');
  return el('div', { class: 'basis' },
    el('h4', {}, superseded ? '已被取代的材料依据' : '密封时的材料依据'),
    el('p', {}, lines),
    el('code', {}, basis.hash));
}

function movedNote(entries) {
  return note('这些片段已出新版：' + entries.map(item => item.id + '（' + version(item.pinned) + ' → ' + version(item.current) + '）').join('，'), 'alert');
}

function sealedCard(slot, catalog, published) {
  const name = catalog.staff.find(item => item.id === slot.reviewer).name;
  const children = [el('h3', {}, name + ' · ' + stateLabels[slot.state])];
  if (slot.superseded?.length) {
    for (const previous of slot.superseded) {
      children.push(note('该审核员此前的意见因材料更正被取代，不参与复决', 'alert'));
      children.push(basisCard(previous.basis, true), movedNote(previous.moved));
    }
  }
  if (published && slot.outcome) {
    children.push(el('p', {}, '结论：' + catalog.outcomes.find(item => item.id === slot.outcome).label));
    children.push(note(slot.reason));
    children.push(...slot.evidence.map(marked), basisCard(slot.basis));
  } else if (slot.basis) {
    children.push(note('意见密封中，复核结束前不公开结论与理由'), basisCard(slot.basis));
  } else {
    children.push(note('尚未提交密封意见'));
  }
  return el('article', { class: 'paper slot' }, ...children);
}

function inviteForm(context, record) {
  const partners = context.catalog.staff.filter(item => item.id !== context.actor);
  const partner = select('第二位复核员', partners.map(item => ({ id: item.id, label: item.name })));
  const reason = el('textarea', { maxlength: 400, rows: 3 });
  const output = el('div', {});
  const submit = controls('发起独立双复核', async token => {
    await context.write(pathOf(record.id) + '/invite', {
      base: record.rev, partner: partner.value, note: reason.value,
    }, token);
    if (context.active()) await context.open('case', record.id);
  }, output);
  reason.addEventListener('input', submit.renew);
  submit.action.setAttribute('data-testid', 'panel-invite-submit');
  return el('section', { class: 'paper', 'data-testid': 'panel-invite-form' },
    el('h2', {}, '加急独立双复核'),
    note('两人独立核对同一材料，密封前看不到对方意见；结论相左由第三位复决。'),
    label('复核说明', reason), label('第二位复核员', partner), submit.action, output);
}

async function draftForm(context, record, slot) {
  const output = el('div', {});
  const choices = { used: (slot.evidence ?? []).map(({ id, rev }) => ({ id, rev })) };
  const outcome = select('复核结论', context.catalog.outcomes);
  const reason = el('textarea', { maxlength: 400, rows: 3 });
  let save;
  let seal;
  // 任一提交在途时禁用另一个动作，避免重挂载前发出会被中止的并发请求
  save = controls('保存我的复核底稿', async token => {
    seal.action.disabled = true;
    try {
      await context.write(pathOf(record.id) + '/panel-annotate', {
        base: record.rev, choice: choices.used,
      }, token);
      if (context.active()) await context.open('case', record.id);
    } finally {
      if (context.active()) seal.action.disabled = false;
    }
  }, output);
  seal = controls('密封我的意见', async token => {
    save.action.disabled = true;
    try {
      await context.write(pathOf(record.id) + '/panel-submit', {
        base: record.rev, outcome: outcome.value, note: reason.value,
      }, token);
      if (context.active()) await context.open('case', record.id);
    } finally {
      if (context.active()) save.action.disabled = false;
    }
  }, output);
  const timeline = await buildTimeline(context, record, selected => {
    choices.used = selected;
    save.renew();
    seal.renew();
  }, true);
  reason.addEventListener('input', seal.renew);
  outcome.addEventListener('input', seal.renew);
  save.action.setAttribute('data-testid', 'panel-save-draft');
  seal.action.setAttribute('data-testid', 'panel-seal');
  const stale = slot.superseded?.length ? slot.superseded.flatMap(item => item.moved) : [];
  return el('section', { class: 'paper', 'data-testid': 'panel-draft-form' },
    el('h2', {}, '我的独立核对'),
    stale.length ? movedNote(stale) : null,
    note('密封前其他复核员看不到你的证据、结论与理由；密封后本人也不能再改。'),
    timeline, save.action,
    el('h3', {}, '密封意见'), label('复核结论', outcome), label('复核意见', reason), seal.action, output);
}

function adjudicationForm(context, record) {
  const output = el('div', {});
  const outcome = select('复决结论', context.catalog.outcomes);
  const reason = el('textarea', { maxlength: 400, rows: 3 });
  const submit = controls('提交复决', async token => {
    await context.write(pathOf(record.id) + '/adjudicate', {
      base: record.rev, outcome: outcome.value, note: reason.value,
    }, token);
    if (context.active()) await context.open('case', record.id);
  }, output);
  reason.addEventListener('input', submit.renew);
  submit.action.setAttribute('data-testid', 'panel-adjudicate');
  return el('section', { class: 'paper', 'data-testid': 'panel-adjudication-form' },
    el('h2', {}, '第三位复决'),
    note('两份密封意见已公开。复决结论将生成正式凭证，并记录所依据的事实与材料版本。'),
    label('复决结论', outcome), label('复决说明', reason), submit.action, output);
}

function warnings(review) {
  if (!review.warnings?.length) return null;
  return el('section', { class: 'paper' }, el('h2', {}, '同事实更正提示'),
    ...review.warnings.map(item => note(item.message, 'status')));
}

function adjudicationCard(review, catalog) {
  if (!review.adjudication) return null;
  const name = catalog.staff.find(item => item.id === review.adjudicator).name;
  return el('section', { class: 'paper' },
    el('h2', {}, '复决决定'),
    el('p', {}, name + ' · ' + catalog.outcomes.find(item => item.id === review.adjudication.outcome).label),
    note(review.adjudication.reason), basisCard(review.adjudication.basis));
}

async function mountPanel(context, record) {
  const review = record.review;
  const catalog = context.catalog;
  if (!review) {
    const canInvite = record.priority === 'urgent' && record.phase === 'open' && context.actor === record.owner;
    context.root.append(canInvite ? inviteForm(context, record) :
      note('该案卷不是加急案卷，或当前不可发起独立双复核'));
    return;
  }
  const published = review.phase === 'adjudication' || review.phase === 'closed';
  const ownIndex = review.mine;
  const own = ownIndex >= 0 ? review.slots[ownIndex] : null;
  const head = [
    details('独立双复核 · 案卷 ' + record.id, record.programInfo.title),
    note(reviewLabels[review.phase]),
    warnings(review),
  ];
  const cards = review.slots.map(slot => sealedCard(slot, catalog, published));
  context.root.replaceChildren(...head, ...cards);
  if (review.phase === 'closed') {
    const decision = record.decisions.at(-1);
    context.root.append(adjudicationCard(review, catalog),
      el('section', { class: 'paper' },
        el('h2', {}, '正式凭证'),
        el('p', {}, '凭证版本 ' + version(decision.caseRev) + ' · 依据摘要 '),
        el('code', {}, decision.basisHash),
        el('a', { href: pathOf(record.id) + '/export?rev=' + decision.caseRev, download: true }, '下载正式凭证'),
        actions(button('查看处置历史', () => context.open('archive', record.id)))));
    return;
  }
  const isPanelist = ownIndex >= 0;
  if (review.phase === 'adjudication') {
    if (!isPanelist) context.root.append(await adjudicationForm(context, record));
    else context.root.append(note('原复核成员不能复决，请等待第三位审核员。'));
    return;
  }
  if (isPanelist && own.state === 'draft') {
    context.root.append(await draftForm(context, record, own));
  } else if (isPanelist) {
    context.root.append(note('你的意见已密封。' + (review.phase === 'recheck' ? '正在等待按新材料重核。' : '正在等待另一位复核员。')));
  } else {
    context.root.append(note('你不是本案卷的复核成员，密封意见不公开。'));
  }
}

var panelView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  mountPanel: mountPanel
});

export { json };
