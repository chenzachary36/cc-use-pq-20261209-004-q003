import { v as version, d as details, a as actions, b as button, n as note, e as el, t as table, m as marked } from './controls-8c21c4b4.js';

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

async function mount(context) {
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

export { mount };
