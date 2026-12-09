import { n as note, d as details, e as el, a as actions, b as button, v as version, m as marked, s as select, c as controls, l as label } from './controls-8c21c4b4.js';
import { b as buildTimeline } from './case-view-1246f408.js';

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

export { mountPanel };
