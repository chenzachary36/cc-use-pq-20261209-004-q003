import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { Archive } from '../review/archive.js';
import { Board } from '../review/board.js';
import { seed } from '../review/samples.js';
import { close, listen, serverOf } from '../interface/server.js';
import { assets, build } from '../tooling/assets.js';

async function launch(t) {
  const directory = await mkdtemp(join(tmpdir(), 'review-panel-http-'));
  const release = join(directory, 'build');
  await build(release);
  const board = new Board(new Archive(join(directory, 'review.json')),
    (() => { let n = 0; return () => new Date(Date.UTC(2026, 11, 9, 13, 0, 0) + n++ * 1000); })());
  seed(board);
  const server = await serverOf(board, await assets(release), { error: issue => { throw issue; } });
  const origin = await listen(server);
  t.after(async () => {
    await close(server);
    await rm(directory, { recursive: true, force: true });
  });
  const get = (path, headers) => fetch(origin + path, { headers });
  const post = (path, data) => fetch(origin + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  let n = 0;
  const req = () => 'http-panel-' + String(++n).padStart(3, '0');
  return { origin, get, post, req, board };
}

async function json(reply, status) {
  assert.equal(reply.status, status);
  return reply.json();
}

test('加急独立复核 HTTP 全流程：密封脱敏、相左复决、凭证含材料版本', async t => {
  const { get, post, req } = await launch(t);
  let current = await json(await get('/api/cases/R1?actor=ming'), 200);
  // 发起独立双复核
  await json(await post('/api/cases/R1/invite', {
    actor: 'ming', request: req(), base: current.rev, partner: 'lin', note: '加急独立核对',
  }), 200);
  // ming 保存底稿并密封
  current = await json(await get('/api/cases/R1?actor=ming'), 200);
  await json(await post('/api/cases/R1/panel-annotate', {
    actor: 'ming', request: req(), base: current.rev, choice: [{ id: 'description', rev: 1 }],
  }), 200);
  current = await json(await get('/api/cases/R1?actor=ming'), 200);
  await json(await post('/api/cases/R1/panel-submit', {
    actor: 'ming', request: req(), base: current.rev, outcome: 'hold', note: 'ming 暂停',
  }), 200);
  // lin 视角：看不到 ming 的结论、理由、证据，只能看到状态与依据摘要
  const linView = await json(await get('/api/cases/R1?actor=lin'), 200);
  const mingSlot = linView.review.slots[0];
  assert.equal(mingSlot.state, 'sealed');
  assert.ok(mingSlot.basis.hash.startsWith('sha256:'));
  assert.equal(mingSlot.outcome, undefined);
  assert.equal(mingSlot.reason, undefined);
  assert.equal(mingSlot.evidence, undefined);
  // lin 完成自己的密封，结论相左
  await json(await post('/api/cases/R1/panel-annotate', {
    actor: 'lin', request: req(), base: linView.rev, choice: [{ id: 'description', rev: 1 }],
  }), 200);
  let linFresh = await json(await get('/api/cases/R1?actor=lin'), 200);
  const diverged = await json(await post('/api/cases/R1/panel-submit', {
    actor: 'lin', request: req(), base: linFresh.rev, outcome: 'clarify', note: 'lin 补充',
  }), 200);
  assert.equal(diverged.record.review.phase, 'adjudication');
  // 复决阶段 ming 可以看到 lin 的意见
  const mingAtAdj = await json(await get('/api/cases/R1?actor=ming'), 200);
  assert.equal(mingAtAdj.review.slots[1].outcome, 'clarify');
  // 原成员复决被拒
  linFresh = await json(await get('/api/cases/R1?actor=lin'), 200);
  const refused = await json(await post('/api/cases/R1/adjudicate', {
    actor: 'lin', request: req(), base: linFresh.rev, outcome: 'clarify', note: '自裁',
  }), 409);
  assert.equal(refused.code, 'panelist');
  // zhou 复决
  const zhouView = await json(await get('/api/cases/R1?actor=zhou'), 200);
  const final = await json(await post('/api/cases/R1/adjudicate', {
    actor: 'zhou', request: req(), base: zhouView.rev, outcome: 'clarify', note: '复决补充说明',
  }), 200);
  assert.equal(final.record.phase, 'closed');
  const cert = await json(await get('/api/cases/R1/export?rev=' + final.record.decisions.at(-1).caseRev), 200);
  assert.equal(cert.decision.review.mode, 'dual');
  assert.equal(cert.decision.review.adjudication.by, 'zhou');
  assert.deepEqual(cert.decision.review.slots.map(slot => [slot.reviewer, slot.outcome]),
    [['ming', 'hold'], ['lin', 'clarify']]);
  assert.ok(cert.decision.basisHash.startsWith('sha256:'));
  assert.equal(cert.decision.evidence[0].id, 'description');
});

test('材料更正触发退回重核，重核期对方意见继续保密，旧判断不进复决', async t => {
  const { get, post, req } = await launch(t);
  let view = await json(await get('/api/cases/R1?actor=ming'), 200);
  await json(await post('/api/cases/R1/invite', {
    actor: 'ming', request: req(), base: view.rev, partner: 'lin', note: '核对',
  }), 200);
  view = await json(await get('/api/cases/R1?actor=ming'), 200);
  await json(await post('/api/cases/R1/panel-annotate', {
    actor: 'ming', request: req(), base: view.rev, choice: [{ id: 'description', rev: 1 }],
  }), 200);
  view = await json(await get('/api/cases/R1?actor=ming'), 200);
  await json(await post('/api/cases/R1/panel-submit', {
    actor: 'ming', request: req(), base: view.rev, outcome: 'hold', note: 'ming 旧',
  }), 200);
  view = await json(await get('/api/cases/R1?actor=lin'), 200);
  await json(await post('/api/cases/R1/panel-annotate', {
    actor: 'lin', request: req(), base: view.rev, choice: [{ id: 'description', rev: 1 }],
  }), 200);
  // 第二位准备提交时更正到达
  await json(await post('/api/programs/garden/captions', {
    request: req(), items: [{ id: 'description', rev: 2, start: 7000, end: 15400, text: '更正正文' }],
  }), 200);
  view = await json(await get('/api/cases/R1?actor=lin'), 200);
  const stale = await json(await post('/api/cases/R1/panel-submit', {
    actor: 'lin', request: req(), base: view.rev, outcome: 'clarify', note: 'lin 旧证据',
  }), 409);
  assert.equal(stale.code, 'stale-evidence');
  await json(await post('/api/cases/R1/panel-annotate', {
    actor: 'lin', request: req(), base: view.rev, choice: [{ id: 'description', rev: 2 }],
  }), 200);
  view = await json(await get('/api/cases/R1?actor=lin'), 200);
  const recheck = await json(await post('/api/cases/R1/panel-submit', {
    actor: 'lin', request: req(), base: view.rev, outcome: 'clarify', note: 'lin 新',
  }), 200);
  assert.equal(recheck.record.review.phase, 'recheck');
  // ming 重核视角：自己被取代，看不到 lin 的结论
  const mingView = await json(await get('/api/cases/R1?actor=ming'), 200);
  assert.equal(mingView.review.slots[0].superseded.length, 1);
  assert.equal(mingView.review.slots[1].outcome, undefined);
  // 复决入口在重核期关闭
  const zhouView = await json(await get('/api/cases/R1?actor=zhou'), 200);
  const early = await json(await post('/api/cases/R1/adjudicate', {
    actor: 'zhou', request: req(), base: zhouView.rev, outcome: 'hold', note: '过早',
  }), 409);
  assert.equal(early.code, 'review-phase');
  // ming 重核后重新密封，仍相左，再由 zhou 复决；凭证保留被取代记录
  await json(await post('/api/cases/R1/panel-annotate', {
    actor: 'ming', request: req(), base: mingView.rev, choice: [{ id: 'description', rev: 2 }],
  }), 200);
  view = await json(await get('/api/cases/R1?actor=ming'), 200);
  await json(await post('/api/cases/R1/panel-submit', {
    actor: 'ming', request: req(), base: view.rev, outcome: 'hold', note: 'ming 新',
  }), 200);
  view = await json(await get('/api/cases/R1?actor=zhou'), 200);
  const done = await json(await post('/api/cases/R1/adjudicate', {
    actor: 'zhou', request: req(), base: view.rev, outcome: 'hold', note: '复决暂停',
  }), 200);
  const cert = await json(await get('/api/cases/R1/export?rev=' + done.record.decisions.at(-1).caseRev), 200);
  assert.equal(cert.decision.review.slots[0].superseded[0].moved[0].current, 2);
  assert.equal(cert.decision.review.slots[0].outcome, 'hold');
});

test('独立复核的非法请求返回明确状态码，队列带出复核状态', async t => {
  const { get, post, req } = await launch(t);
  const view = await json(await get('/api/cases/R1?actor=ming'), 200);
  // 常规案卷不能发起
  const routine = await json(await post('/api/cases/R2/invite', {
    actor: 'lin', request: req(), base: 1, partner: 'ming', note: 'x',
  }), 409);
  assert.equal(routine.code, 'not-urgent');
  // 未知复核员
  const unknown = await json(await post('/api/cases/R1/invite', {
    actor: 'ming', request: req(), base: view.rev, partner: 'nobody', note: 'x',
  }), 404);
  assert.equal(unknown.code, 'reviewer');
  // 未发起复核时面板动作报错
  const noReview = await json(await post('/api/cases/R1/panel-submit', {
    actor: 'ming', request: req(), base: view.rev, outcome: 'clear', note: 'x',
  }), 409);
  assert.equal(noReview.code, 'no-review');
  // 发起后队列摘要出现状态
  await json(await post('/api/cases/R1/invite', {
    actor: 'ming', request: req(), base: view.rev, partner: 'lin', note: 'x',
  }), 200);
  const queue = await json(await get('/api/cases?program=garden'), 200);
  assert.equal(queue.items.find(item => item.id === 'R1').reviewStatus, '独立复核收集中');
  // 未知路由仍 404
  assert.equal((await post('/api/cases/R1/unknown', { actor: 'ming' })).status, 404);
});
