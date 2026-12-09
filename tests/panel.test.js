import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { Archive } from '../review/archive.js';
import { Board } from '../review/board.js';
import { seed } from '../review/samples.js';
import { basisHash } from '../review/panel.js';

const clock = (() => { let n = 0; return () => new Date(Date.UTC(2026, 11, 9, 12, 0, 0) + n++ * 1000); })();
const code = expected => error => error.code === expected;
let counter = 0;

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'review-panel-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'review.json');
  const board = new Board(new Archive(path), clock);
  seed(board);
  const run = (actor, action, id, body = {}) =>
    board.submit(actor, action, id, { request: 'panel-request-' + String(++counter).padStart(3, '0'), ...body });
  const view = (id = 'R1', actor = null) => board.read(id, actor);
  const rev = (id = 'R1') => view(id).rev;
  const ingest = items => board.ingest('garden', { request: 'panel-intake-' + String(++counter).padStart(3, '0'), items });
  const startPanel = (id = 'R1', owner = 'ming', partner = 'lin') =>
    run(owner, 'invite', id, { base: rev(id), partner, note: '加急独立核对' });
  return { directory, path, board, run, view, rev, ingest, startPanel };
}

test('只有加急案卷能发起独立复核，且两位成员必须不同', async t => {
  const { run, rev, startPanel } = await setup(t);
  assert.throws(() => run('lin', 'invite', 'R2', { base: rev('R2'), partner: 'ming', note: 'x' }), code('not-urgent'));
  assert.throws(() => run('lin', 'invite', 'R1', { base: rev('R1'), partner: 'ming', note: 'x' }), code('owner'));
  assert.throws(() => run('ming', 'invite', 'R1', { base: rev('R1'), partner: 'ming', note: 'x' }), code('panel'));
  const result = startPanel();
  assert.equal(result.record.review.phase, 'collecting');
  assert.deepEqual(result.record.review.slots.map(slot => slot.reviewer), ['ming', 'lin']);
  assert.throws(() => startPanel(), code('review-exists'));
});

test('密封前互不可见对方底稿，密封后只公开状态与依据摘要', async t => {
  const { run, view, startPanel } = await setup(t);
  startPanel();
  run('ming', 'panel-annotate', 'R1', { base: view('R1').rev, choice: [{ id: 'description', rev: 1 }] });
  const linView = view('R1', 'lin');
  assert.deepEqual(linView.review.slots[0], { reviewer: 'ming', state: 'draft' });
  assert.ok(!('outcome' in linView.review.slots[0]) && !('evidence' in linView.review.slots[0]));
  // 非成员在收集期什么细节都看不到
  assert.deepEqual(view('R1', 'zhou').review.slots,
    [{ reviewer: 'ming', state: 'draft' }, { reviewer: 'lin', state: 'draft' }]);
  run('ming', 'panel-submit', 'R1', {
    base: view('R1', 'ming').rev, outcome: 'hold', note: 'ming 暂停意见',
  });
  const linAfter = view('R1', 'lin').review.slots[0];
  assert.deepEqual(Object.keys(linAfter).sort(), ['basis', 'reviewer', 'state']);
  assert.equal(linAfter.basis.hash, basisHash([{ id: 'description', rev: 1 }]));
  assert.ok(!('reason' in linAfter) && !('outcome' in linAfter));
  // 本人仍能看到自己的完整意见
  const mine = view('R1', 'ming').review.slots[0];
  assert.equal(mine.outcome, 'hold');
  assert.equal(mine.evidence[0].id, 'description');
});

test('密封后本人不能再改底稿，非成员不能写入', async t => {
  const { run, view, startPanel } = await setup(t);
  startPanel();
  run('ming', 'panel-annotate', 'R1', { base: view('R1').rev, choice: [{ id: 'description', rev: 1 }] });
  run('ming', 'panel-submit', 'R1', { base: view('R1', 'ming').rev, outcome: 'hold', note: '一' });
  assert.throws(() => run('ming', 'panel-annotate', 'R1', {
    base: view('R1', 'ming').rev, choice: [{ id: 'intro', rev: 1 }],
  }), code('slot-sealed'));
  assert.throws(() => run('zhou', 'panel-annotate', 'R1', {
    base: view('R1').rev, choice: [{ id: 'intro', rev: 1 }],
  }), code('not-panelist'));
  assert.throws(() => run('lin', 'invite', 'R1', { base: view('R1').rev, partner: 'zhou', note: 'x' }), code('review-exists'));
});

test('独立复核活动期单人办理动作被统一暂停', async t => {
  const { run, view, startPanel } = await setup(t);
  startPanel();
  const base = view('R1').rev;
  assert.throws(() => run('ming', 'annotate', 'R1', { base, choice: [] }), code('review-active'));
  assert.throws(() => run('ming', 'decide', 'R1', { base, outcome: 'clear', note: 'x' }), code('review-active'));
  assert.throws(() => run('lin', 'claim', 'R1', { base, note: 'x' }), code('review-active'));
});

test('同基一致结论自动结案，凭证记录双方意见与材料依据', async t => {
  const { run, view, board, startPanel } = await setup(t);
  startPanel();
  run('ming', 'panel-annotate', 'R1', { base: view('R1').rev, choice: [{ id: 'description', rev: 1 }] });
  run('ming', 'panel-submit', 'R1', { base: view('R1', 'ming').rev, outcome: 'clear', note: 'ming 无异议' });
  run('lin', 'panel-annotate', 'R1', { base: view('R1', 'lin').rev, choice: [{ id: 'description', rev: 1 }] });
  const result = run('lin', 'panel-submit', 'R1', { base: view('R1', 'lin').rev, outcome: 'clear', note: 'lin 无异议' });
  assert.equal(result.record.phase, 'closed');
  assert.equal(result.record.review.phase, 'closed');
  const decision = board.export('R1').decision;
  assert.equal(decision.outcome, 'clear');
  assert.deepEqual(decision.review.slots.map(slot => slot.outcome), ['clear', 'clear']);
  assert.equal(decision.basisHash, basisHash([{ id: 'description', rev: 1 }]));
  assert.equal(decision.review.adjudication, null);
  assert.match(decision.reason, /ming 无异议/);
  assert.match(decision.reason, /lin 无异议/);
  // 结案后所有人都能看到完整意见
  assert.equal(view('R1', 'zhou').review.slots[0].outcome, 'clear');
});

test('无需处置可不带证据密封，空依据仍能落盘并通过重启审计', async t => {
  const { path, run, view, board, startPanel } = await setup(t);
  startPanel();
  run('ming', 'panel-submit', 'R1', { base: view('R1', 'ming').rev, outcome: 'clear', note: 'ming 无证据无异议' });
  run('lin', 'panel-submit', 'R1', { base: view('R1', 'lin').rev, outcome: 'clear', note: 'lin 无证据无异议' });
  const decision = board.export('R1').decision;
  assert.equal(decision.outcome, 'clear');
  assert.deepEqual(decision.evidence, []);
  assert.equal(decision.basisHash, basisHash([]));
  assert.deepEqual(decision.review.slots.map(slot => slot.basis.markers), [[], []]);
  const restarted = new Board(new Archive(path), clock);
  assert.deepEqual(restarted.export('R1').decision, decision);
  assert.equal(restarted.read('R1').phase, 'closed');
});

test('同基相左进入复决，原成员不能复决，第三位复决生成凭证', async t => {
  const { run, view, board, startPanel } = await setup(t);
  startPanel();
  run('ming', 'panel-annotate', 'R1', { base: view('R1').rev, choice: [{ id: 'description', rev: 1 }] });
  run('ming', 'panel-submit', 'R1', { base: view('R1', 'ming').rev, outcome: 'hold', note: '暂停' });
  run('lin', 'panel-annotate', 'R1', { base: view('R1', 'lin').rev, choice: [{ id: 'description', rev: 1 }] });
  const diverged = run('lin', 'panel-submit', 'R1', { base: view('R1', 'lin').rev, outcome: 'clarify', note: '补充' });
  assert.equal(diverged.record.review.phase, 'adjudication');
  assert.equal(diverged.record.phase, 'open');
  // 复决阶段双方意见公开
  assert.equal(view('R1', 'ming').review.slots[1].outcome, 'clarify');
  assert.throws(() => run('ming', 'adjudicate', 'R1', {
    base: view('R1').rev, outcome: 'clarify', note: '不能自裁',
  }), code('panelist'));
  assert.throws(() => run('zhou', 'panel-submit', 'R1', {
    base: view('R1').rev, outcome: 'clarify', note: '非成员',
  }), code('review-phase'));
  const adjudicated = run('zhou', 'adjudicate', 'R1', {
    base: view('R1').rev, outcome: 'clarify', note: '复决要求补充说明',
  });
  assert.equal(adjudicated.record.phase, 'closed');
  const decision = board.export('R1').decision;
  assert.equal(decision.by, 'zhou');
  assert.equal(decision.outcome, 'clarify');
  assert.equal(decision.review.adjudication.by, 'zhou');
  assert.equal(decision.review.adjudication.outcome, 'clarify');
  assert.deepEqual(decision.review.slots.map(slot => [slot.reviewer, slot.outcome]),
    [['ming', 'hold'], ['lin', 'clarify']]);
  assert.ok(decision.basisHash.startsWith('sha256:'));
});

test('影响事实的更正使旧意见被取代并退回重核，重核人看不到对方意见', async t => {
  const { run, view, ingest, board, startPanel } = await setup(t);
  startPanel();
  run('ming', 'panel-annotate', 'R1', { base: view('R1').rev, choice: [{ id: 'description', rev: 1 }] });
  run('ming', 'panel-submit', 'R1', { base: view('R1', 'ming').rev, outcome: 'hold', note: '旧判断' });
  run('lin', 'panel-annotate', 'R1', { base: view('R1', 'lin').rev, choice: [{ id: 'description', rev: 1 }] });
  // 第二位正准备提交时出现改变正文与时段的更正
  ingest([{ id: 'description', rev: 2, start: 7000, end: 15400, text: '更正后的来源说明' }]);
  assert.throws(() => run('lin', 'panel-submit', 'R1', {
    base: view('R1', 'lin').rev, outcome: 'clarify', note: '带旧证据',
  }), code('stale-evidence'));
  run('lin', 'panel-annotate', 'R1', { base: view('R1', 'lin').rev, choice: [{ id: 'description', rev: 2 }] });
  const recheck = run('lin', 'panel-submit', 'R1', { base: view('R1', 'lin').rev, outcome: 'clarify', note: '新判断' });
  assert.equal(recheck.record.review.phase, 'recheck');
  const mingView = view('R1', 'ming').review;
  assert.equal(mingView.slots[0].state, 'draft');
  assert.equal(mingView.slots[0].superseded[0].moved[0].current, 2);
  // lin 的意见在重核期对 ming 仍完全保密（只暴露状态与依据摘要，无结论/理由/证据/取代记录）
  const linSlot = mingView.slots[1];
  assert.equal(linSlot.state, 'sealed');
  assert.ok(linSlot.basis && linSlot.basis.hash.startsWith('sha256:'));
  assert.ok(!('outcome' in linSlot) && !('reason' in linSlot) && !('evidence' in linSlot));
  assert.ok(!('superseded' in linSlot) || linSlot.superseded == null);
  // 被取代的旧判断不会自动参与复决：ming 重核前不存在复决入口
  assert.throws(() => run('zhou', 'adjudicate', 'R1', {
    base: view('R1').rev, outcome: 'hold', note: '过早复决',
  }), code('review-phase'));
  // ming 按新材料重核，仍持 hold -> diverged -> zhou 复决
  run('ming', 'panel-annotate', 'R1', { base: view('R1', 'ming').rev, choice: [{ id: 'description', rev: 2 }] });
  run('ming', 'panel-submit', 'R1', { base: view('R1', 'ming').rev, outcome: 'hold', note: '重核后仍暂停' });
  assert.equal(view('R1').review.phase, 'adjudication');
  run('zhou', 'adjudicate', 'R1', { base: view('R1').rev, outcome: 'hold', note: '支持暂停' });
  const decision = board.export('R1').decision;
  assert.deepEqual(decision.review.slots[0].superseded.map(item => item.basis.markers),
    [[{ id: 'description', rev: 1 }]]);
  assert.equal(decision.review.slots[0].outcome, 'hold');
  assert.equal(decision.review.slots[1].superseded.length, 0);
});

test('同文同时段的重发属于同事实更正，旧意见不被退回，依据自动升级并附告警', async t => {
  const { run, view, ingest, board, startPanel } = await setup(t);
  startPanel();
  run('ming', 'panel-annotate', 'R1', { base: view('R1').rev, choice: [{ id: 'description', rev: 1 }] });
  run('ming', 'panel-submit', 'R1', { base: view('R1', 'ming').rev, outcome: 'clarify', note: 'ming' });
  // lin 保存 rev1 后，rev2 以完全相同的正文和时段重发（同事实）
  run('lin', 'panel-annotate', 'R1', { base: view('R1', 'lin').rev, choice: [{ id: 'description', rev: 1 }] });
  const original = (await board.captions('garden', { from: 0 })).items.find(item => item.id === 'description');
  ingest([{ id: 'description', rev: 2, start: original.start, end: original.end, text: original.text }]);
  // 同事实重发不拦截密封，也不退回任何一方
  const sealed = run('lin', 'panel-submit', 'R1', {
    base: view('R1', 'lin').rev, outcome: 'clarify', note: 'lin',
  });
  assert.equal(sealed.record.review.phase, 'closed');
  assert.equal(sealed.record.phase, 'closed');
  const decision = board.export('R1').decision;
  // 双方依据都升级到当前 rev2，没有任何被取代记录
  assert.deepEqual(decision.review.slots.map(slot => slot.basis.markers),
    [[{ id: 'description', rev: 2 }], [{ id: 'description', rev: 2 }]]);
  assert.deepEqual(decision.review.slots.map(slot => slot.superseded.length), [0, 0]);
  assert.equal(decision.review.warnings[0].kind, 'reaffirmed-facts');
  assert.equal(decision.evidence[0].rev, 2);
  assert.equal(decision.basisHash, basisHash([{ id: 'description', rev: 2 }]));
});

test('改变正文或时段的更正在密封时被拦截，属于不可比更正', async t => {
  const { run, view, ingest, startPanel } = await setup(t);
  startPanel();
  run('ming', 'panel-annotate', 'R1', { base: view('R1').rev, choice: [{ id: 'description', rev: 1 }] });
  run('ming', 'panel-submit', 'R1', { base: view('R1', 'ming').rev, outcome: 'hold', note: 'ming' });
  run('lin', 'panel-annotate', 'R1', { base: view('R1', 'lin').rev, choice: [{ id: 'description', rev: 1 }] });
  // 正文变化（不可比）
  ingest([{ id: 'description', rev: 2, start: 6800, end: 15300, text: '与原文不同的更正内容' }]);
  assert.throws(() => run('lin', 'panel-submit', 'R1', {
    base: view('R1', 'lin').rev, outcome: 'clarify', note: 'lin',
  }), error => error.code === 'stale-evidence' && error.details[0].current === 2);
});

test('复决与重核全流程落盘后，新进程通过完整性审计并保留全部历史', async t => {
  const { path, run, view, ingest, board } = await setup(t);
  run('ming', 'invite', 'R1', { base: view('R1').rev, partner: 'lin', note: '启动' });
  run('ming', 'panel-annotate', 'R1', { base: view('R1').rev, choice: [{ id: 'description', rev: 1 }] });
  run('ming', 'panel-submit', 'R1', { base: view('R1', 'ming').rev, outcome: 'hold', note: '一' });
  run('lin', 'panel-annotate', 'R1', { base: view('R1', 'lin').rev, choice: [{ id: 'description', rev: 1 }] });
  ingest([{ id: 'description', rev: 2, start: 7000, end: 15400, text: '更正' }]);
  run('lin', 'panel-annotate', 'R1', { base: view('R1', 'lin').rev, choice: [{ id: 'description', rev: 2 }] });
  run('lin', 'panel-submit', 'R1', { base: view('R1', 'lin').rev, outcome: 'clarify', note: '二' });
  run('ming', 'panel-annotate', 'R1', { base: view('R1', 'ming').rev, choice: [{ id: 'description', rev: 2 }] });
  run('ming', 'panel-submit', 'R1', { base: view('R1', 'ming').rev, outcome: 'hold', note: '三' });
  run('zhou', 'adjudicate', 'R1', { base: view('R1').rev, outcome: 'clarify', note: '复决' });
  const before = board.export('R1');
  const restarted = new Board(new Archive(path), clock);
  assert.deepEqual(restarted.export('R1'), before);
  const record = restarted.read('R1');
  assert.deepEqual(record.events.map(event => event.type), [
    'open', 'invite', 'panel-annotate', 'panel-submit', 'panel-annotate',
    'panel-annotate', 'panel-submit', 'supersede', 'panel-annotate', 'panel-submit', 'adjudicate',
  ]);
  assert.equal(record.review.phase, 'closed');
});

test('队列摘要带上独立复核状态，操作重放保持幂等', async t => {
  const setup1 = await setup(t);
  assert.equal(setup1.board.queue().items.find(row => row.id === 'R1').reviewStatus, null);
  setup1.startPanel();
  assert.equal(setup1.board.queue().items.find(row => row.id === 'R1').reviewStatus, '独立复核收集中');
  const base = setup1.view('R1').rev;
  const input = { request: 'panel-idempotent-0001', base, choice: [{ id: 'description', rev: 1 }] };
  const first = setup1.board.submit('ming', 'panel-annotate', 'R1', input);
  const replayed = setup1.board.submit('ming', 'panel-annotate', 'R1', input);
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.seq, first.seq);
  assert.equal(replayed.record.rev, first.record.rev);
});
