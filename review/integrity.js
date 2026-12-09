import { outcomes, programs, staff, topics } from '../intake/contracts.js';

const insist = (condition, label) => {
  if (!condition) throw Error('归档校验失败：' + label);
};
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const idOf = (rows, id) => rows.some(row => row.id === id);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function verifyCaptions(state) {
  const index = new Map();
  for (const program of programs) {
    const items = state.captions?.[program.id];
    insist(Array.isArray(items), '缺少节目转录');
    for (const item of items) {
      const key = program.id + '/' + item.id;
      insist(typeof item.id === 'string' && !index.has(key), '片段标识重复');
      insist(Array.isArray(item.versions) && item.versions.length, '缺少转录版本');
      let previous = 0;
      for (const entry of item.versions) {
        insist(entry.id === item.id && Number.isInteger(entry.rev) && entry.rev > previous, '转录版本乱序');
        insist(Number.isInteger(entry.start) && Number.isInteger(entry.end) && entry.start >= 0 && entry.start < entry.end &&
          typeof entry.text === 'string' && entry.text.length > 0, '片段边界或内容非法');
        previous = entry.rev;
      }
      index.set(key, item.versions);
    }
  }
  return index;
}

function verifyEvidence(index, record, evidence, label) {
  insist(Array.isArray(evidence), label);
  const seen = new Set();
  for (const marker of evidence) {
    const versions = index.get(record.program + '/' + marker.id) ?? [];
    insist(!seen.has(marker.id) && versions.some(item => same(item, marker)), label);
    seen.add(marker.id);
  }
}

const reviewPhases = ['collecting', 'recheck', 'adjudication', 'closed'];
const slotStates = ['draft', 'sealed'];

function verifyBasis(basis) {
  insist(basis && typeof basis.hash === 'string' && basis.hash.startsWith('sha256:') &&
    Array.isArray(basis.markers) &&
    basis.markers.every(marker => typeof marker.id === 'string' && Number.isInteger(marker.rev) && marker.rev > 0),
    '复核依据无法找回');
}

function verifyReview(review, staffIds) {
  insist(review && reviewPhases.includes(review.phase) && Array.isArray(review.slots) && review.slots.length === 2,
    '独立复核结构非法');
  const reviewers = new Set();
  for (const slot of review.slots) {
    insist(staffIds.has(slot.reviewer) && !reviewers.has(slot.reviewer), '复核成员身份不完整');
    reviewers.add(slot.reviewer);
    insist(slotStates.includes(slot.state) && (!('evidence' in slot) || Array.isArray(slot.evidence)), '意见槽状态非法');
    if (slot.state === 'sealed') {
      insist(idOf(outcomes, slot.outcome) && typeof slot.reason === 'string' && time(slot.at), '密封意见内容非法');
      verifyBasis(slot.basis);
      if (Array.isArray(slot.evidence)) insist(slot.basis.markers.length === slot.evidence.length, '密封依据与证据不一致');
    } else {
      insist(slot.outcome === null && slot.reason === null && slot.basis === null && slot.at === null, '底稿意见未清空');
    }
    if (slot.superseded !== null && slot.superseded !== undefined) {
      insist(Array.isArray(slot.superseded), '被取代意见记录非法');
      for (const previous of slot.superseded) {
        insist(idOf(outcomes, previous.outcome) && typeof previous.reason === 'string' && time(previous.at) &&
          Array.isArray(previous.moved) && previous.moved.length > 0, '被取代意见内容非法');
        verifyBasis(previous.basis);
      }
    }
  }
  insist(Array.isArray(review.warnings), '复核告警记录非法');
  if (review.phase === 'adjudication') insist(review.adjudicator === null && review.adjudication === null, '复决状态非法');
  if (review.phase === 'closed') {
    const adjudicated = Boolean(review.adjudication);
    if (adjudicated) {
      insist(staffIds.has(review.adjudicator) && !reviewers.has(review.adjudicator), '复决人身份非法');
      insist(review.adjudication.by === review.adjudicator && idOf(outcomes, review.adjudication.outcome) &&
        typeof review.adjudication.reason === 'string' && time(review.adjudication.at), '复决内容非法');
      verifyBasis(review.adjudication.basis);
    } else {
      insist(review.adjudicator === null, '一致结论不应有复决人');
    }
  }
  return reviewers;
}

function verifyCase(record, index, nextCase) {
  insist(/^R[1-9]\d*$/.test(record.id) && Number(record.id.slice(1)) < nextCase &&
    idOf(programs, record.program) && idOf(topics, record.topic) && idOf(staff, record.owner), '案卷身份不完整');
  insist(Number.isInteger(record.rev) && record.rev > 0 && Array.isArray(record.events) &&
    record.events.length === record.rev && record.events[0].type === 'open' &&
    Array.isArray(record.decisions), '案卷版本不连贯');
  verifyEvidence(index, record, record.evidence, '当前证据无法找回');
  const staffIds = new Set(staff.map(item => item.id));
  if (record.review !== undefined) {
    if (record.review !== null) verifyReview(record.review, staffIds);
  }
  let phase = 'open';
  let decisionIndex = 0;
  let reviewOpen = false;
  for (const [i, event] of record.events.entries()) {
    insist(event.rev === i + 1 && idOf(staff, event.by) && time(event.at), '办理历史版本或时间非法');
    switch (event.type) {
      case 'open':
        insist(i === 0, '重复登记');
        break;
      case 'claim':
      case 'annotate':
        insist(phase === 'open', '已结案案卷被直接改写');
        break;
      case 'invite':
        insist(phase === 'open' && !reviewOpen && record.priority === 'urgent', '独立复核发起时机非法');
        insist(staffIds.has(event.partner) && event.partner !== event.by, '独立复核对象非法');
        reviewOpen = true;
        break;
      case 'panel-annotate':
        insist(phase === 'open' && reviewOpen, '复核底稿写入时机非法');
        insist(Array.isArray(event.ids), '复核底稿证据非法');
        break;
      case 'panel-submit':
        insist(phase === 'open' && reviewOpen, '意见密封时机非法');
        insist(['sealed', 'recheck', 'agreement', 'diverged'].includes(event.slot), '密封结果非法');
        if (event.slot === 'agreement') {
          const decision = record.decisions[decisionIndex++];
          insist(decision?.caseRev === event.rev && idOf(outcomes, decision.outcome), '一致结论与办理事件不符');
          phase = 'closed';
          reviewOpen = false;
        }
        break;
      case 'supersede':
        insist(phase === 'open' && reviewOpen, '退回重核时机非法');
        break;
      case 'adjudicate': {
        insist(phase === 'open' && reviewOpen, '复决时机非法');
        insist(event.closed === true, '复决未结案');
        const decision = record.decisions[decisionIndex++];
        insist(decision?.caseRev === event.rev && idOf(outcomes, decision.outcome), '复决与办理事件不符');
        phase = 'closed';
        reviewOpen = false;
        break;
      }
      case 'decide': {
        const decision = record.decisions[decisionIndex++];
        insist(phase === 'open' && decision?.caseRev === event.rev && time(decision.at) &&
          idOf(outcomes, decision.outcome) && decision.by === event.by &&
          typeof decision.reason === 'string', '历史结论与办理事件不符');
        verifyEvidence(index, record, decision.evidence, '历史结论证据被改写');
        phase = 'closed';
        break;
      }
      case 'reopen':
        insist(phase === 'closed', '重复打开案卷');
        phase = 'open';
        reviewOpen = false;
        break;
      default:
        insist(false, '未知办理事件');
    }
  }
  insist(record.phase === phase && decisionIndex === record.decisions.length, '办理状态与历史不符');
  for (const decision of record.decisions) {
    if (decision.review) {
      const reviewers = verifyReview(decision.review, staffIds);
      insist(decision.review.phase === 'closed', '凭证内复核流程未结束');
      insist(typeof decision.basisHash === 'string' && decision.basisHash.startsWith('sha256:'), '凭证缺少依据摘要');
      const sealedOutcomes = new Set(decision.review.slots.map(slot => slot.outcome));
      if (decision.review.adjudication) {
        insist(decision.review.adjudication.outcome === decision.outcome &&
          decision.review.adjudication.by === decision.by, '凭证复决与结论不符');
      } else {
        insist(sealedOutcomes.size === 1 && sealedOutcomes.has(decision.outcome), '凭证一致结论不符');
      }
      const decisionMarkers = decision.evidence.map(item => item.id + '@' + item.rev).sort();
      const reviewMarkers = [...new Set(decision.review.slots.flatMap(slot =>
        slot.basis.markers.map(marker => marker.id + '@' + marker.rev)))].sort();
      insist(same(decisionMarkers, reviewMarkers), '凭证证据与复核依据不符');
      for (const reviewer of reviewers) insist(reviewers.size === 2, '凭证复核成员数量不符');
    }
  }
}

export function auditArchive(state) {
  insist(state?.schema === 1 && Number.isInteger(state.seq) && state.seq >= 0 &&
    Number.isInteger(state.nextCase) && state.nextCase > 0 && Array.isArray(state.cases) &&
    state.operations && Object.getPrototypeOf(state.operations) === Object.prototype, '格式未知');
  const index = verifyCaptions(state);
  const seen = new Set();
  for (const record of state.cases) {
    insist(!seen.has(record.id), '案卷编号重复');
    verifyCase(record, index, state.nextCase);
    seen.add(record.id);
  }
  const sequences = new Set();
  for (const receipt of Object.values(state.operations)) {
    insist(typeof receipt.version === 'string' && Number.isInteger(receipt.seq) &&
      receipt.seq >= 1 && receipt.seq <= state.seq && !sequences.has(receipt.seq) && receipt.result, '操作凭证非法');
    sequences.add(receipt.seq);
  }
  insist(sequences.size === state.seq, '操作凭证不完整');
}
