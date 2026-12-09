import { createHash } from 'node:crypto';
import { conflict, invalid, reviewerOf } from '../intake/contracts.js';
import { captionHistory, currentCaption } from '../intake/captions.js';

const copy = value => structuredClone(value);
export const panelActions = ['invite', 'panel-annotate', 'panel-submit', 'adjudicate'];

export function basisHash(markers) {
  const canonical = markers
    .map(marker => marker.id + '@' + marker.rev)
    .sort()
    .join('|');
  return 'sha256:' + createHash('sha256').update(canonical).digest('hex');
}

function slotOf(record, actor) {
  const index = record.review?.slots.findIndex(slot => slot.reviewer === actor) ?? -1;
  if (index < 0) throw conflict('not-panelist', '你不是此案卷的独立复核成员');
  return index;
}

export function panelReviewOf(record, actor) {
  if (!record.review) return null;
  if (!actor) return record.review;
  const own = record.review.slots.findIndex(slot => slot.reviewer === actor);
  const published = record.review.phase === 'adjudication' || record.review.phase === 'closed';
  const redactSlot = (slot, index) => {
    const mine = index === own;
    const visible = mine || published;
    const view = { reviewer: slot.reviewer, state: slot.state };
    if (slot.basis) view.basis = slot.basis;
    if (slot.superseded) view.superseded = slot.superseded;
    if (visible) {
      view.evidence = slot.evidence ?? [];
      if (slot.outcome) view.outcome = slot.outcome;
      if (slot.reason) view.reason = slot.reason;
      if (slot.at) view.at = slot.at;
    }
    return view;
  };
  const review = { ...record.review, slots: record.review.slots.map(redactSlot), mine: own };
  if (record.review.adjudication && (published || actor === record.review.adjudicator)) {
    review.adjudication = record.review.adjudication;
  }
  return review;
}

export function markerStatus(state, record, markers) {
  const moved = [];
  const reaffirmed = [];
  for (const marker of markers) {
    const current = currentCaption(state, record.program, marker.id);
    if (current.rev === marker.rev) continue;
    const entry = { id: marker.id, pinned: marker.rev, current: current.rev };
    // 取出密封时所依据的完整旧版本，按正文与时段判断事实是否改变
    const pinned = captionHistory(state, record.program, marker.id).find(item => item.rev === marker.rev);
    if (pinned && current.text === pinned.text &&
      current.start === pinned.start && current.end === pinned.end) reaffirmed.push(entry);
    else moved.push(entry);
  }
  return { moved, reaffirmed };
}

function freshChoice(state, record, choice) {
  if (!Array.isArray(choice) || choice.length > 25) throw invalid('evidence', '最多选择 25 条片段作为证据');
  const ids = new Set();
  return choice.map(marker => {
    const id = marker.id;
    if (ids.has(id)) throw invalid('evidence', '同一片段不可重复');
    ids.add(id);
    const candidate = currentCaption(state, record.program, id);
    if (candidate.rev !== marker.rev) {
      throw conflict('caption-moved', '片段已有新版，请核对后选择', { id, current: candidate.rev });
    }
    return copy(candidate);
  });
}

function buildBasis(evidence) {
  const markers = evidence.map(item => ({ id: item.id, rev: item.rev }));
  return { hash: basisHash(markers), markers };
}

export function inviteReview(state, record, actor, partner, note) {
  if (record.priority !== 'urgent') throw conflict('not-urgent', '只有加急案卷可以发起独立双复核');
  if (record.review) throw conflict('review-exists', '该案卷已经发起独立复核');
  if (actor !== record.owner) throw conflict('owner', '只有当前办理人可以发起独立复核', { owner: record.owner });
  const other = reviewerOf(partner);
  if (other.id === actor) throw invalid('panel', '两位复核成员必须不同');
  record.review = {
    phase: 'collecting',
    slots: [
      { reviewer: actor, state: 'draft', evidence: [], outcome: null, reason: null, basis: null, superseded: null, at: null },
      { reviewer: other.id, state: 'draft', evidence: [], outcome: null, reason: null, basis: null, superseded: null, at: null },
    ],
    warnings: [],
    adjudicator: null,
    adjudication: null,
    note,
  };
}

export function annotateReview(state, record, actor, choice) {
  if (!record.review) throw conflict('no-review', '该案卷尚未发起独立复核');
  if (!['collecting', 'recheck'].includes(record.review.phase)) {
    throw conflict('review-phase', '独立复核已结束，不能再修改底稿', { phase: record.review.phase });
  }
  const slot = record.review.slots[slotOf(record, actor)];
  if (slot.state !== 'draft') throw conflict('slot-sealed', '你的意见已经密封，等待复核流程结束');
  slot.evidence = freshChoice(state, record, choice);
}

function logSeal(slot, evidence) {
  slot.state = 'sealed';
  slot.evidence = copy(evidence);
  slot.basis = buildBasis(evidence);
}

function supersede(record, index, moved) {
  const slot = record.slots[index];
  const previous = { outcome: slot.outcome, reason: slot.reason, basis: copy(slot.basis), at: slot.at, moved: copy(moved) };
  slot.superseded = [...(slot.superseded ?? []), previous];
  slot.state = 'draft';
  slot.outcome = null;
  slot.reason = null;
  slot.basis = null;
  slot.at = null;
}

function agreementDecision(state, record, outcome, reason, at) {
  const chosen = new Map();
  for (const slot of record.review.slots) {
    for (const item of slot.evidence) if (!chosen.has(item.id) || chosen.get(item.id).rev < item.rev) chosen.set(item.id, item);
  }
  const evidence = [...chosen.values()]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(item => copy(currentCaption(state, record.program, item.id)));
  return { by: record.review.slots.at(-1).reviewer, at, reason, outcome, evidence };
}

function opinionSummary(slot) {
  return {
    reviewer: slot.reviewer,
    state: slot.state,
    outcome: slot.outcome,
    reason: slot.reason,
    at: slot.at,
    basis: copy(slot.basis),
    superseded: copy(slot.superseded ?? []),
  };
}

function reviewSummary(record) {
  const review = record.review;
  return {
    mode: 'dual',
    phase: review.phase,
    slots: review.slots.map(opinionSummary),
    warnings: copy(review.warnings),
    adjudicator: review.adjudicator,
    adjudication: review.adjudication ? copy(review.adjudication) : null,
  };
}

export function submitReview(state, record, actor, outcome, reason, at) {
  if (!record.review) throw conflict('no-review', '该案卷尚未发起独立复核');
  if (!['collecting', 'recheck'].includes(record.review.phase)) {
    throw conflict('review-phase', '独立复核已结束', { phase: record.review.phase });
  }
  const index = slotOf(record, actor);
  const slot = record.review.slots[index];
  if (slot.state !== 'draft') throw conflict('slot-sealed', '你的意见已经密封，等待复核流程结束');
  const status = markerStatus(state, record, slot.evidence.map(item => ({ id: item.id, rev: item.rev })));
  // 仅改变事实（正文或时段）的过期片段强制重核；同文同时段重发属于同事实更正，允许密封并在双密封时升级
  if (status.moved.length) throw conflict('stale-evidence', '证据内容有影响事实的新版，请核对后重新保存', status.moved);
  slot.outcome = outcome;
  slot.reason = reason;
  slot.at = at;
  logSeal(slot, slot.evidence);
  const sealed = record.review.slots.filter(item => item.state === 'sealed');
  if (sealed.length < 2) return { type: 'sealed' };

  const stale = record.review.slots
    .map((item, slotIndex) => ({ slotIndex, ...markerStatus(state, record, item.basis.markers) }));
  const movedAny = stale.flatMap(item => item.moved);
  if (movedAny.length) {
    record.review.phase = 'recheck';
    record.review.warnings = [];
    for (const item of stale.filter(entry => entry.moved.length)) {
      supersede(record.review, item.slotIndex, item.moved);
    }
    return { type: 'recheck' };
  }
  // 没有任何改变事实的过期引用：同文同时段重发属于同事实更正，把依据升级到当前版本，意见保持有效
  const reaffirmed = [];
  for (const item of stale) {
    if (!item.reaffirmed.length) continue;
    const slot = record.review.slots[item.slotIndex];
    for (const marker of item.reaffirmed) reaffirmed.push(marker);
    slot.evidence = slot.evidence.map(piece => {
      const newer = item.reaffirmed.find(marker => marker.id === piece.id);
      return newer ? copy(currentCaption(state, record.program, piece.id)) : piece;
    });
    slot.basis = buildBasis(slot.evidence);
  }
  record.review.warnings = reaffirmed.map(entry => ({
    kind: 'reaffirmed-facts',
    message: '片段 ' + entry.id + ' 以同文同时段重新发布（v' + entry.pinned + ' → v' + entry.current + '），依据事实未变，意见仍可比',
    ...entry,
  }));
  const outcomes = new Set(record.review.slots.map(item => item.outcome));
  if (outcomes.size === 1) {
    const first = record.review.slots[0];
    const second = record.review.slots[1];
    const decision = agreementDecision(state, record, outcome,
      '两位独立复核结论一致：' + first.reason + ' / ' + second.reason, at);
    record.review.phase = 'closed';
    return { type: 'agreement', decision, review: reviewSummary(record) };
  }
  record.review.phase = 'adjudication';
  return { type: 'diverged' };
}

export function adjudicateReview(state, record, actor, outcome, reason, at) {
  if (!record.review) throw conflict('no-review', '该案卷尚未发起独立复核');
  if (record.review.phase !== 'adjudication') {
    throw conflict('review-phase', '只有结论相左、等待复决的案卷可以复决', { phase: record.review.phase });
  }
  if (record.review.slots.some(slot => slot.reviewer === actor)) {
    throw conflict('panelist', '复决人不能是原独立复核成员');
  }
  const chosen = new Map();
  for (const slot of record.review.slots) {
    for (const item of slot.evidence) if (!chosen.has(item.id) || chosen.get(item.id).rev < item.rev) chosen.set(item.id, item);
  }
  const evidence = [...chosen.values()]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(item => copy(currentCaption(state, record.program, item.id)));
  const adjudication = { by: actor, at, outcome, reason, basis: buildBasis(evidence) };
  record.review.adjudicator = actor;
  record.review.adjudication = adjudication;
  record.review.phase = 'closed';
  return {
    type: 'adjudicated',
    decision: { by: actor, at, reason, outcome, evidence },
    review: reviewSummary(record),
  };
}
