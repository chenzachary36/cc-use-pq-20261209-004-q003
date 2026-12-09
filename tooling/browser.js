import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { Archive } from '../review/archive.js';
import { Board } from '../review/board.js';
import { seed } from '../review/samples.js';
import { close, listen, serverOf } from '../interface/server.js';
import { assets } from './assets.js';
import { browserContext, ready, sample, settings } from './measure.js';

const clock = () => new Date('2026-12-09T00:00:00Z');
const ENTRY_BUDGET = 7 * 1024;

async function routineRun(browser, files, archivePath, mode) {
  const archive = new Archive(archivePath);
  const board = new Board(archive, clock);
  seed(board);
  const server = await serverOf(board, files);
  const origin = await listen(server);
  let probe;
  try {
    probe = await browserContext(browser);
    const { page } = probe;
    const errors = [];
    page.on('pageerror', exception => errors.push(exception.message));
    await page.goto(origin + '/?delivery=' + mode);
    await ready(page, 'queue');
    const initial = await sample(probe, 'queue');
    const rows = await page.locator('#queue-items').innerText();
    assert.equal(initial.visibleRows, 2);
    await page.getByRole('button', { name: 'R1', exact: true }).click();
    await ready(page, 'case');
    const caseView = await sample(probe, 'case');
    await page.getByRole('checkbox', { name: '选择 description', exact: true }).check();
    await page.getByRole('button', { name: '保存证据', exact: true }).click();
    await ready(page, 'case');
    await page.locator('.paper').getByText(/description · v1/).waitFor();

    board.ingest('garden', { request: 'browser-correction', items: [{
      id: 'description', rev: 2, start: 7000, end: 15400, text: '补充说明：样品来自本项目虚构资料。',
    }] });
    await page.getByRole('combobox', { name: '处置结论', exact: true }).selectOption('clarify');
    await page.getByRole('textbox', { name: '处置说明', exact: true }).fill('需要按实际说明核对');
    await page.getByRole('button', { name: '确认处置', exact: true }).click();
    const refusal = await page.getByRole('alert').innerText();
    assert.match(refusal, /证据内容有新版/);

    await page.getByRole('button', { name: '刷新案卷', exact: true }).click();
    await ready(page, 'case');
    await page.getByRole('button', { name: '版本 description', exact: true }).click();
    await page.getByRole('button', { name: '对照版本', exact: true }).click();
    await page.getByText('时段发生变化 · 转录正文发生变化').waitFor();
    const inspected = await sample(probe, 'case');
    await page.getByRole('checkbox', { name: '选择 description', exact: true }).check();
    await page.getByRole('button', { name: '保存证据', exact: true }).click();
    await ready(page, 'case');
    await page.locator('aside .paper').getByText(/description · v2/).waitFor();
    await page.getByRole('combobox', { name: '处置结论', exact: true }).selectOption('clarify');
    await page.getByRole('textbox', { name: '处置说明', exact: true }).fill('已核对更新的证据');
    await page.getByRole('button', { name: '确认处置', exact: true }).click();
    await ready(page, 'archive');
    const exportLink = page.locator('#work a[download]');
    assert.equal(await exportLink.count(), 1, await page.locator('#work').innerText());
    assert.equal(await exportLink.getAttribute('href'), '/api/cases/R1/export?rev=4',
      await page.locator('#work').innerText());
    const historical = await sample(probe, 'archive');
    const contents = await page.locator('#work').innerText();
    const reopened = new Board(new Archive(archivePath), clock);
    const certificate = reopened.export('R1', 4);
    assert.equal(certificate.decision.evidence[0].rev, 2);
    assert.equal(certificate.decision.outcome, 'clarify');
    assert.deepEqual(errors, []);
    return { initial, caseView, inspected, historical, contract: { rows, refusal, contents, certificate } };
  } finally {
    if (probe) await probe.context.close();
    await close(server);
  }
}

async function panelRun(browser, files, archivePath, mode) {
  const archive = new Archive(archivePath);
  const board = new Board(archive, clock);
  seed(board);
  const server = await serverOf(board, files);
  const origin = await listen(server);
  let probe;
  try {
    probe = await browserContext(browser);
    const { page } = probe;
    const errors = [];
    const expectedBusinessErrors = ['stale-evidence'];
    page.on('pageerror', exception => errors.push(exception.message));
    page.on('response', async response => {
      if (response.url().includes('/api/') && response.status() >= 400) {
        const body = await response.text().catch(() => '');
        if (!expectedBusinessErrors.some(code => body.includes('"' + code + '"'))) {
          errors.push(response.status() + ' ' + response.url().replace(origin, '') + ' ' + body);
        }
      }
    });
    const goto = actor => page.goto(origin + '/?delivery=' + mode + '&actor=' + actor);
    const openCase = async actor => {
      await goto(actor);
      await ready(page, 'queue');
      await page.getByRole('button', { name: 'R1', exact: true }).click();
      await ready(page, 'case');
    };
    const clickAndWait = async (locator, suffix) => {
      const response = page.waitForResponse(value => value.url().includes(suffix), { timeout: 30000 });
      await locator.click();
      const reply = await response;
      assert.equal(reply.status(), 200, suffix + ' -> ' + reply.status() + ' ' + (await reply.text().catch(() => '')));
    };
    // 保存底稿会重挂载整个表单，结论与意见必须在最新节点上重新填写
    const waitForValue = async (locator, value) => {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if ((await locator.inputValue().catch(() => '')) === value) return;
        await page.waitForTimeout(100);
      }
      assert.equal(await locator.inputValue().catch(() => ''), value);
    };
    const fillDraft = async (outcome, note) => {
      const form = page.locator('[data-testid="panel-draft-form"]');
      await form.waitFor();
      await form.getByRole('combobox', { name: '复核结论', exact: true }).selectOption(outcome);
      const noteBox = form.getByRole('textbox', { name: '复核意见', exact: true });
      await noteBox.fill(note);
      await waitForValue(noteBox, note);
    };

    await openCase('ming');
    const queueMetrics = await sample(probe, 'queue');
    // 发起独立双复核
    await page.locator('[data-testid="panel-invite-form"]').waitFor();
    await page.getByRole('combobox', { name: '第二位复核员', exact: true }).selectOption('lin');
    await page.locator('[data-testid="panel-invite-form"]').getByRole('textbox').fill('加急材料双人独立核对');
    await page.locator('[data-testid="panel-invite-submit"]').click();
    await page.getByText('独立复核收集中').waitFor();
    const panelLoaded = await sample(probe, 'case');
    // ming 勾选证据并保存底稿、密封 hold
    await page.locator('[data-testid="panel-draft-form"]').waitFor();
    await page.getByRole('checkbox', { name: '选择 description', exact: true }).check();
    await clickAndWait(page.locator('[data-testid="panel-save-draft"]'), 'panel-annotate');
    await fillDraft('hold', 'ming 认为应暂停发布');
    await clickAndWait(page.locator('[data-testid="panel-seal"]'), 'panel-submit');
    await page.getByText('意见密封中，复核结束前不公开结论与理由').waitFor();

    // lin 登录：看不到 ming 的结论/理由/证据，只能看到状态与依据摘要
    await openCase('lin');
    const linText = await page.locator('#work').innerText();
    // ming 的独特理由与结论标签不得出现在 lin 视角（结论下拉选项不算泄露，故只查独特文本）
    assert.doesNotMatch(linText, /ming 认为应暂停发布/);
    assert.match(linText, /意见密封中，复核结束前不公开结论与理由/);
    assert.match(linText, /sha256:/);
    // lin 自己的密封表单里可以有结论选项，但 ming 密封卡片不含任何 outcome 标签
    const mingSealedCard = page.locator('.slot').filter({ hasText: '齐明' });
    assert.equal(await mingSealedCard.getByText(/暂停发布片段|要求补充说明|无需处置/).count(), 0);
    // lin 保存自己的底稿（此时更正尚未到达）
    await page.locator('[data-testid="panel-draft-form"]').waitFor();
    await page.getByRole('checkbox', { name: '选择 description', exact: true }).check();
    await clickAndWait(page.locator('[data-testid="panel-save-draft"]'), 'panel-annotate');

    // 第二位正准备密封时，影响事实的更正到达
    board.ingest('garden', { request: 'browser-panel-correction', items: [{
      id: 'description', rev: 2, start: 7000, end: 15400, text: '更正：样品来源已补全。',
    }] });
    await fillDraft('clarify', 'lin 按新材料要求补充');
    await page.locator('[data-testid="panel-seal"]').click();
    const staleAlert = await page.getByRole('alert').innerText();
    assert.match(staleAlert, /证据内容有.*新版/);
    // 整页重新加载后重存 v2 再密封（等价于审核员刷新工作台）
    await openCase('lin');
    await page.locator('[data-testid="panel-draft-form"]').waitFor();
    await page.getByRole('checkbox', { name: '选择 description', exact: true }).check();
    await clickAndWait(page.locator('[data-testid="panel-save-draft"]'), 'panel-annotate');
    await fillDraft('clarify', 'lin 按新材料要求补充');
    await clickAndWait(page.locator('[data-testid="panel-seal"]'), 'panel-submit');
    await page.getByText('材料发生影响事实的更正，被取代意见须按新材料重新核对').waitFor();
    const recheckMetrics = await sample(probe, 'case');

    // ming 重核视角：自己被退回，仍看不到 lin 的具体意见
    await openCase('ming');
    const mingRecheck = await page.locator('#work').innerText();
    assert.match(mingRecheck, /此前的意见因材料更正被取代/);
    // lin 的独特理由文本不得泄露；结论下拉选项不算泄露
    assert.doesNotMatch(mingRecheck, /lin 按新材料要求补充/);
    const linSealedCard = page.locator('.slot').filter({ hasText: '宋林' });
    assert.equal(await linSealedCard.getByText(/暂停发布片段|要求补充说明|无需处置/).count(), 0);
    await page.locator('[data-testid="panel-draft-form"]').waitFor();
    await page.getByRole('checkbox', { name: '选择 description', exact: true }).check();
    await clickAndWait(page.locator('[data-testid="panel-save-draft"]'), 'panel-annotate');
    await fillDraft('hold', 'ming 重核后仍主张暂停');
    await clickAndWait(page.locator('[data-testid="panel-seal"]'), 'panel-submit');
    await page.getByText('结论相左，等待第三位复决').waitFor();
    // 复决阶段双方意见已公开
    await page.getByText('lin 按新材料要求补充').waitFor();

    // zhou 复决
    await openCase('zhou');
    await page.locator('[data-testid="panel-adjudication-form"]').waitFor();
    await page.getByRole('combobox', { name: '复决结论', exact: true }).selectOption('clarify');
    await page.getByRole('textbox', { name: '复决说明', exact: true }).fill('复决：要求节目方补充来源说明');
    await clickAndWait(page.locator('[data-testid="panel-adjudicate"]'), 'adjudicate');
    await page.getByText('独立复核已结束').waitFor();
    const certificate = board.export('R1').decision;
    assert.equal(certificate.outcome, 'clarify');
    assert.equal(certificate.by, 'zhou');
    assert.equal(certificate.review.slots[0].superseded.length, 1);
    assert.equal(certificate.review.slots[0].superseded[0].moved[0].current, 2);
    assert.ok(certificate.basisHash.startsWith('sha256:'));
    assert.equal(certificate.review.adjudication.by, 'zhou');
    // 页面上能下载正式凭证并看到依据摘要
    await page.locator('#work a[download]').waitFor();
    const href = await page.locator('#work a[download]').getAttribute('href');
    assert.match(href, /\/api\/cases\/R1\/export\?rev=\d+$/);
    const finalMetrics = await sample(probe, 'case');
    assert.deepEqual(errors, []);
    return { queueMetrics, panelLoaded, recheckMetrics, finalMetrics, certificate };
  } finally {
    if (probe) await probe.context.close();
    await close(server);
  }
}

function loaded(stage, name) {
  return stage.scripts.some(entry => entry.path.includes('/' + name + '-'));
}

async function sameFactsRun(browser, files, archivePath, mode) {
  const archive = new Archive(archivePath);
  const board = new Board(archive, clock);
  seed(board);
  const server = await serverOf(board, files);
  const origin = await listen(server);
  let probe;
  try {
    probe = await browserContext(browser);
    const { page } = probe;
    const errors = [];
    page.on('pageerror', exception => errors.push(exception.message));
    page.on('response', async response => {
      if (response.url().includes('/api/') && response.status() >= 400) {
        errors.push(response.status() + ' ' + response.url().replace(origin, ''));
      }
    });
    const openCase = async actor => {
      await page.goto(origin + '/?delivery=' + mode + '&actor=' + actor);
      await ready(page, 'queue');
      await page.getByRole('button', { name: 'R1', exact: true }).click();
      await ready(page, 'case');
    };
    const clickAndWait = async (locator, suffix) => {
      const response = page.waitForResponse(value => value.url().includes(suffix), { timeout: 30000 });
      await locator.click();
      const reply = await response;
      assert.equal(reply.status(), 200);
    };
    // 保存底稿会触发整页重挂载（case GET + 时间线 caption GET），等网络静默后旧表单才被新表单完全替换
    const saveDraft = async checkboxName => {
      await page.getByRole('checkbox', { name: checkboxName, exact: true }).check();
      const response = page.waitForResponse(value => value.url().includes('panel-annotate'), { timeout: 30000 });
      await page.locator('[data-testid="panel-save-draft"]').click();
      assert.equal((await response).status(), 200);
      await page.waitForLoadState('networkidle');
      await page.locator('[data-testid="panel-draft-form"]').waitFor();
    };
    const waitForValue = async (locator, value) => {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if ((await locator.inputValue().catch(() => '')) === value) return;
        await page.waitForTimeout(100);
      }
      assert.equal(await locator.inputValue().catch(() => ''), value);
    };
    const fillDraft = async (outcome, note) => {
      const form = page.locator('[data-testid="panel-draft-form"]');
      await form.waitFor();
      await form.getByRole('combobox', { name: '复核结论', exact: true }).selectOption(outcome);
      const noteBox = form.getByRole('textbox', { name: '复核意见', exact: true });
      await noteBox.fill(note);
      await waitForValue(noteBox, note);
    };

    // ming 发起并基于 update rev1 密封
    await openCase('ming');
    await page.locator('[data-testid="panel-invite-form"]').waitFor();
    await page.getByRole('combobox', { name: '第二位复核员', exact: true }).selectOption('lin');
    await page.locator('[data-testid="panel-invite-form"]').getByRole('textbox').fill('同事实重发核对');
    await clickAndWait(page.locator('[data-testid="panel-invite-submit"]'), 'invite');
    await page.getByText('独立复核收集中').waitFor();
    await saveDraft('选择 update');
    await fillDraft('clear', 'ming 无需处置');
    await clickAndWait(page.locator('[data-testid="panel-seal"]'), 'panel-submit');

    // lin 也基于 update rev1 保存底稿
    await openCase('lin');
    await saveDraft('选择 update');
    // 同文同时段重发 update rev2（同事实）
    const original = board.captions('garden', { from: 0 }).items.find(item => item.id === 'update');
    board.ingest('garden', { request: 'browser-same-facts', items: [{
      id: 'update', rev: 2, start: original.start, end: original.end, text: original.text,
    }] });
    await fillDraft('clear', 'lin 无需处置');
    // 同事实重发不拦截密封，直接一致结案
    await clickAndWait(page.locator('[data-testid="panel-seal"]'), 'panel-submit');
    await page.getByText('独立复核已结束').waitFor();
    const work = await page.locator('#work').innerText();
    assert.match(work, /依据事实未变，意见仍可比/);
    const certificate = board.export('R1').decision;
    assert.equal(certificate.outcome, 'clear');
    assert.deepEqual(certificate.review.slots.map(slot => slot.superseded.length), [0, 0]);
    assert.deepEqual(certificate.review.slots.map(slot => slot.basis.markers),
      [[{ id: 'update', rev: 2 }], [{ id: 'update', rev: 2 }]]);
    assert.equal(certificate.review.warnings[0].kind, 'reaffirmed-facts');
    const metrics = await sample(probe, 'case');
    assert.deepEqual(errors, []);
    return { metrics, certificate };
  } finally {
    if (probe) await probe.context.close();
    await close(server);
  }
}

function checkRoutine(full, split) {
  assert.deepEqual(full.contract, split.contract);
  assert.equal(full.initial.scripts.length, 1);
  assert.equal(split.initial.scripts.length, 1);
  assert.ok(split.initial.transfer > 0 && split.initial.transfer < full.initial.transfer * 0.55);
  assert.ok(!split.initial.requests.some(request => request.path.startsWith('/api/')));
  assert.ok(loaded(split.caseView, 'case-view'));
  assert.ok(!loaded(split.caseView, 'history-view') && !loaded(split.caseView, 'compare-view'));
  assert.ok(loaded(split.inspected, 'compare-view'));
  assert.ok(loaded(split.historical, 'history-view'));
  for (const mode of [full, split]) {
    assert.equal(mode.initial.viewport, mode.initial.document);
    assert.ok(mode.initial.cumulativeShift <= 0.08);
    for (const part of [mode.initial, mode.caseView, mode.inspected, mode.historical]) assert.ok(part.mark > 0);
  }
}

function checkPanel(full, split) {
  assert.deepEqual(full.certificate, split.certificate);
  // full 模式把所有动态 import 内联进单个入口，split 模式才产生独立 panel-view chunk
  // panel-view 必须是独立按需块，不能并入入口（入口 7 KiB 硬预算在主流程末尾断言）
  assert.ok(loaded(split.panelLoaded, 'panel-view'));
  for (const mode of [full, split]) {
    assert.ok(mode.panelLoaded.cumulativeShift <= 0.08);
    for (const part of [mode.queueMetrics, mode.panelLoaded, mode.recheckMetrics, mode.finalMetrics]) {
      assert.ok(part.mark > 0);
      assert.equal(part.viewport, part.document);
    }
  }
}

const directory = await mkdtemp(join(tmpdir(), 'live-review-browser-'));
let browser;
try {
  const files = await assets(join(directory, 'build'));
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE ?? '/ms-playwright/chromium-1194/chrome-linux/chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const routineFull = await routineRun(browser, files, join(directory, 'routine-full.json'), 'full');
  const routineSplit = await routineRun(browser, files, join(directory, 'routine-split.json'), 'split');
  checkRoutine(routineFull, routineSplit);
  const panelFull = await panelRun(browser, files, join(directory, 'panel-full.json'), 'full');
  const panelSplit = await panelRun(browser, files, join(directory, 'panel-split.json'), 'split');
  checkPanel(panelFull, panelSplit);
  const sameFactsFull = await sameFactsRun(browser, files, join(directory, 'same-full.json'), 'full');
  const sameFactsSplit = await sameFactsRun(browser, files, join(directory, 'same-split.json'), 'split');
  assert.deepEqual(sameFactsFull.certificate, sameFactsSplit.certificate);
  for (const mode of [sameFactsFull, sameFactsSplit]) {
    assert.equal(mode.metrics.viewport, mode.metrics.document);
    assert.ok(mode.metrics.cumulativeShift <= 0.08);
  }
  // 冷缓存下按需版入口脚本传输硬上限 7 KiB，且队列可操作前没有任何 /api 业务请求
  const splitEntry = routineSplit.initial.scripts[0];
  assert.equal(splitEntry.path, '/assets/split/queue.js');
  assert.ok(splitEntry.transfer <= ENTRY_BUDGET,
    '按需版入口传输 ' + splitEntry.transfer + ' B 超过 7 KiB 预算');
  assert.ok(!routineSplit.initial.requests.some(request => request.path.startsWith('/api/')),
    '队列可操作前不应出现业务接口请求');
  const stripContract = value => Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'contract'));
  console.log(JSON.stringify({
    browser: browser.version(),
    settings,
    entryBudgetBytes: ENTRY_BUDGET,
    splitEntryTransferBytes: splitEntry.transfer,
    routine: { full: stripContract(routineFull), split: stripContract(routineSplit) },
    panel: { full: panelFull, split: panelSplit },
    sameFactsCertificate: sameFactsSplit.certificate,
    routineCertificate: routineSplit.contract.certificate,
  }, null, 2));
} finally {
  if (browser) await browser.close();
  await rm(directory, { recursive: true, force: true });
}
