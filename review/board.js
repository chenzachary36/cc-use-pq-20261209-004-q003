import { compareVersions, contextFor } from './receipt.js';
import { acceptCaptions, currentCaption, listing, readVersions } from '../intake/captions.js';
import { absent, batchOf, conflict, identify, invalid, outcomeOf, programOf, reviewerOf, revision, text, topicOf } from '../intake/contracts.js';
import { adjudicateReview, annotateReview, basisHash, inviteReview, panelActions, panelReviewOf, submitReview } from './panel.js';

const copy = value => structuredClone(value);

function recordOf(state, id) {
  const found = state.cases.find(item => item.id === id);
  if (!found) throw absent('case', '没有找到该案卷');
  return found;
}

function staleMarkers(state, record) {
  return record.evidence.flatMap(marker => {
    const current = currentCaption(state, record.program, marker.id);
    return current.rev === marker.rev ? [] : [{ id: marker.id, pinned: marker.rev, current: current.rev }];
  });
}

function projection(state, record, actor = null) {
  return { ...record, stale: staleMarkers(state, record), programInfo: programOf(record.program),
    review: panelReviewOf(record, actor) };
}

const reviewPhaseLabels = {
  collecting: '独立复核收集中',
  recheck: '材料更正，退回重核',
  adjudication: '结论相左，等待复决',
  closed: '独立复核已结束',
};

function summary(state, record) {
  return {
    id: record.id, owner: record.owner, rev: record.rev, phase: record.phase,
    program: programOf(record.program), topic: topicOf(record.topic), priority: record.priority,
    opened: record.events[0].at, changed: record.events.at(-1).at,
    evidenceCount: record.evidence.length, staleCount: staleMarkers(state, record).length,
    lastOutcome: record.decisions.at(-1)?.outcome ?? null,
    reviewStatus: record.review ? reviewPhaseLabels[record.review.phase] : null,
  };
}

function event(record, type, by, at, extra = {}) {
  record.rev++;
  record.events.push({ type, by, at, rev: record.rev, ...extra });
}

function relevantPhase(record, phase) {
  if (record.phase !== phase) throw conflict('phase', '案卷状态已变化', { phase: record.phase });
}

function chooseEvidence(state, record, choice) {
  if (!Array.isArray(choice) || choice.length > 25) throw invalid('evidence', '最多选择 25 条片段作为证据');
  const ids = new Set();
  return choice.map(marker => {
    const id = identify(marker?.id, '证据片段');
    if (ids.has(id)) throw invalid('evidence', '同一片段不可重复');
    ids.add(id);
    const rev = revision(marker.rev);
    const candidate = currentCaption(state, record.program, id);
    if (candidate.rev !== rev) {
      throw conflict('caption-moved', '片段已有新版，请核对后选择', { id, current: candidate.rev });
    }
    return copy(candidate);
  });
}

function readInput(action, data) {
  switch (action) {
    case 'open':
      if (!['routine', 'urgent'].includes(data.priority)) throw invalid('priority', '请选择复核优先级');
      return { program: programOf(data.program).id, topic: topicOf(data.topic).id, priority: data.priority,
        note: text(data.note, '登记说明', 400) };
    case 'annotate': return { base: revision(data.base), choice: data.choice };
    case 'claim': return { base: revision(data.base), note: text(data.note, '交接说明', 400) };
    case 'decide': return { base: revision(data.base), outcome: outcomeOf(data.outcome).id, note: text(data.note, '处置说明', 400) };
    case 'reopen': return { base: revision(data.base), note: text(data.note, '复核说明', 400) };
    case 'invite':
      return { base: revision(data.base), partner: reviewerOf(data.partner).id, note: text(data.note, '复核说明', 400) };
    case 'panel-annotate': return { base: revision(data.base), choice: data.choice };
    case 'panel-submit':
      return { base: revision(data.base), outcome: outcomeOf(data.outcome).id, note: text(data.note, '复核意见', 400) };
    case 'adjudicate':
      return { base: revision(data.base), outcome: outcomeOf(data.outcome).id, note: text(data.note, '复决说明', 400) };
    default: throw invalid('action', '没有该办理方式');
  }
}

export class Board {
  constructor(archive, clock = () => new Date()) {
    this.archive = archive;
    this.clock = clock;
  }

  queue(filter = {}) {
    return this.archive.query(state => {
      const records = state.cases.filter(item =>
        (!filter.phase || item.phase === filter.phase) &&
        (!filter.program || item.program === filter.program) &&
        (!filter.owner || item.owner === filter.owner));
      records.sort((left, right) => Number(right.priority === 'urgent') - Number(left.priority === 'urgent') ||
        Number(left.id.slice(1)) - Number(right.id.slice(1)));
      return { seq: state.seq, items: records.map(item => summary(state, item)) };
    });
  }

  read(id, actor = null) {
    return this.archive.query(state => projection(state, recordOf(state, id), actor));
  }

  captions(program, filter) {
    return this.archive.query(state => listing(state, program, filter));
  }

  versions(program, id) {
    return this.archive.query(state => readVersions(state, program, id));
  }

  compare(program, id, left, right) {
    return this.archive.query(state => compareVersions(state, program, id, left, right));
  }

  context(program, id, rev) {
    return this.archive.query(state => contextFor(state, program, id, rev));
  }

  ingest(program, body) {
    programOf(program);
    batchOf(body.items);
    return this.archive.write('intake', body.request, program, body.items,
      state => acceptCaptions(state, program, body.items));
  }

  submit(actor, action, id, body) {
    reviewerOf(actor);
    const fields = readInput(action, body);
    return this.archive.write(actor, body.request, action, { id, ...fields }, state => {
      const at = this.clock().toISOString();
      if (action === 'open') {
        const record = {
          id: 'R' + state.nextCase++, owner: actor, phase: 'open', rev: 0, evidence: [],
          decisions: [], events: [], ...fields,
        };
        event(record, 'open', actor, at, { note: fields.note });
        state.cases.push(record);
        return { record: projection(state, record) };
      }

      const record = recordOf(state, id);
      if (record.rev !== fields.base) {
        throw conflict('stale-case', '案卷已更新，请重新读取', { expected: fields.base, actual: record.rev });
      }
      relevantPhase(record, action === 'reopen' ? 'closed' : 'open');
      if (panelActions.includes(action)) {
        const at = this.clock().toISOString();
        switch (action) {
          case 'invite':
            inviteReview(state, record, actor, fields.partner, fields.note);
            event(record, 'invite', actor, at, { partner: fields.partner, note: fields.note });
            break;
          case 'panel-annotate':
            annotateReview(state, record, actor, fields.choice);
            event(record, 'panel-annotate', actor, at, {
              ids: record.review.slots.find(slot => slot.reviewer === actor).evidence.map(item => ({ id: item.id, rev: item.rev })),
            });
            break;
          case 'panel-submit': {
            const result = submitReview(state, record, actor, fields.outcome, fields.note, at);
            event(record, 'panel-submit', actor, at, { slot: result.type });
            if (result.type === 'recheck') event(record, 'supersede', actor, at);
            if (result.type === 'agreement' || result.type === 'adjudicated') {
              record.phase = 'closed';
              record.decisions.push({
                caseRev: record.rev, ...result.decision,
                basisHash: basisHash(result.decision.evidence.map(item => ({ id: item.id, rev: item.rev }))),
                review: result.review,
              });
            }
            break;
          }
          case 'adjudicate': {
            const result = adjudicateReview(state, record, actor, fields.outcome, fields.note, at);
            event(record, 'adjudicate', actor, at, { closed: true });
            record.phase = 'closed';
            record.decisions.push({
              caseRev: record.rev, ...result.decision,
              basisHash: basisHash(result.decision.evidence.map(item => ({ id: item.id, rev: item.rev }))),
              review: result.review,
            });
            break;
          }
        }
        return { record: projection(state, record, actor) };
      }
      if (record.review && ['collecting', 'recheck', 'adjudication'].includes(record.review.phase)) {
        throw conflict('review-active', '独立复核进行中，单人办理动作暂停', { review: record.review.phase });
      }
      if (action !== 'claim' && actor !== record.owner) {
        throw conflict('owner', '当前案卷由另一名审核员办理', { owner: record.owner });
      }
      switch (action) {
        case 'claim': {
          if (actor === record.owner) throw conflict('already-owned', '此案卷已经由你办理');
          const from = record.owner;
          record.owner = actor;
          event(record, 'claim', actor, at, { from, note: fields.note });
          break;
        }
        case 'annotate':
          record.evidence = chooseEvidence(state, record, fields.choice);
          event(record, 'annotate', actor, at, { ids: record.evidence.map(item => ({ id: item.id, rev: item.rev })) });
          break;
        case 'decide': {
          if (fields.outcome !== 'clear' && !record.evidence.length) {
            throw conflict('missing-evidence', '此处置须先确认至少一个证据片段');
          }
          const stale = staleMarkers(state, record);
          if (stale.length) throw conflict('stale-evidence', '证据内容有新版，请核对后结案', stale);
          record.phase = 'closed';
          event(record, 'decide', actor, at, { outcome: fields.outcome });
          record.decisions.push({
            caseRev: record.rev, by: actor, at, reason: fields.note, outcome: fields.outcome,
            evidence: copy(record.evidence),
          });
          break;
        }
        case 'reopen':
          record.phase = 'open';
          if (record.review) record.review.phase = 'closed';
          event(record, 'reopen', actor, at, { note: fields.note });
          break;
      }
      return { record: projection(state, record) };
    });
  }

  export(id, rev) {
    return this.archive.query(state => {
      const record = recordOf(state, id);
      const decision = rev === undefined ? record.decisions.at(-1)
        : record.decisions.find(item => item.caseRev === rev);
      if (!decision) throw absent('decision', '没有找到该正式处置凭证');
      return { schema: 1, id, program: programOf(record.program), topic: topicOf(record.topic), decision };
    });
  }
}
