// 分包方案实测回执/交付领域逻辑测试。
// 运行：node --test
// 测试自带 localStorage 内存垫片，不依赖浏览器，也不读取任何外部数据。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const MODULE_DIR = '/workspace/frontend/chunk-trials';
const storageUrl = pathToFileURL(`${MODULE_DIR}/storage.js`).href;

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  clear() { this.map.clear(); }
}

globalThis.localStorage = new MemoryStorage();

const storage = await import(storageUrl);
const receipts = await import(`${storageUrl}/../receipts.js`);
const deliveries = await import(`${storageUrl}/../deliveries.js`);

const {
  TRIALS_KEY, RECEIPTS_KEY,
  saveTrial, readTrials, readLedger, saveLedger,
} = storage;

function seedRun(overrides = {}) {
  const run = {
    id: crypto.randomUUID(),
    recipe: 'trace',
    variant: 'interactive',
    rows: ['工作台 → 监测概览 → 运行样本', '工作台 → 签发回执 → 运行样本'],
    resources: [
      { url: '/chunk-a.js', transferBytes: 600, encodedBytes: 500 },
      { url: '/chunk-b.js', transferBytes: 400, encodedBytes: 300 },
    ],
    transferBytes: 1000,
    ...overrides,
  };
  saveTrial(run);
  return run;
}

beforeEach(() => {
  localStorage.clear();
});

test('签发后刷新：回执仍在持久化账本中，下载按钮数据不依赖内存变量', () => {
  const run = seedRun();
  const receipt = receipts.issueReceipt(run.id, 2000);
  assert.equal(receipt.verdict, '通过');

  // 模拟刷新：重新从 localStorage 读取（模块内无内存缓存，每次都现读）。
  const afterRefresh = receipts.listReceipts();
  assert.equal(afterRefresh.length, 1);
  assert.equal(afterRefresh[0].id, receipt.id);

  const payload = receipts.buildReceiptExport(receipt.id);
  assert.equal(payload.id, receipt.id);
  assert.equal(payload.recipe, run.recipe);
  assert.equal(payload.variant, run.variant);
  assert.equal(payload.transferBytes, run.transferBytes);
  assert.equal(payload.budgetBytes, 2000);
  assert.deepEqual(payload.result, run.rows);
  assert.deepEqual(payload.resources, run.resources);

  // 导出动作本身也落盘，刷新后仍可看到导出记录并再次下载。
  const stored = receipts.findReceipt(receipt.id);
  assert.ok(stored.exportedAt);
  const again = receipts.buildReceiptExport(receipt.id);
  assert.equal(again.id, receipt.id);
});

test('重新领取原回执无须重跑分片：试测记录删除后回执仍可独立导出', () => {
  const run = seedRun();
  const receipt = receipts.issueReceipt(run.id, 2000);
  localStorage.removeItem(TRIALS_KEY);
  assert.equal(readTrials().length, 0);

  const payload = receipts.buildReceiptExport(receipt.id);
  assert.deepEqual(payload.result, run.rows);
  assert.equal(payload.transferBytes, run.transferBytes);
  assert.equal(payload.budgetBytes, 2000);
});

test('两个标签页分别签发两种形态，按原编号导出的文件各自独立、数据同出一张回执', () => {
  const interactiveRun = seedRun({ variant: 'interactive', transferBytes: 1000 });
  const detailRun = seedRun({
    variant: 'detail',
    transferBytes: 1800,
    rows: ['工作台 → 监测概览 → 运行样本 · 观测值班员'],
  });
  const first = receipts.issueReceipt(interactiveRun.id, 2400);
  const second = receipts.issueReceipt(detailRun.id, 3000);

  // 模拟第一个标签页只拿原回执编号查询并导出。
  const located = receipts.locateReceipt(first.id);
  assert.equal(located.id, first.id);
  const file = receipts.buildReceiptExport(first.id);
  assert.equal(file.variant, 'interactive');
  assert.equal(file.transferBytes, 1000);
  assert.equal(file.budgetBytes, 2400);
  assert.deepEqual(file.result, interactiveRun.rows);
  assert.notEqual(file.id, second.id);

  const other = receipts.buildReceiptExport(second.id);
  assert.equal(other.variant, 'detail');
  assert.equal(other.transferBytes, 1800);
  assert.equal(other.budgetBytes, 3000);
});

test('预算更正生效后：已受理领取可按受理授权完成，新领取执行更正后限制', () => {
  const run = seedRun({ transferBytes: 1000 });
  const receipt = receipts.issueReceipt(run.id, 2000);

  // 标签一：领取已受理，尚未交给接收人。
  const delivery = deliveries.acceptDelivery(receipt.id);
  assert.equal(delivery.status, 'accepted');
  assert.equal(delivery.acceptedReceipt.budgetBytes, 2000);

  // 标签二：预算更正到低于实际传输，确认更正生效。
  const amended = receipts.amendReceiptBudget(receipt.id, 500);
  assert.equal(amended.budgetBytes, 500);
  assert.equal(amended.verdict, '超限');
  assert.equal(amended.initialBudgetBytes, 2000);
  assert.equal(amended.initialVerdict, '通过');
  assert.equal(amended.amendments.length, 1);
  assert.equal(amended.amendments[0].from, 2000);
  assert.equal(amended.amendments[0].to, 500);

  // 原领取继续：按受理时仍有效的授权完成手中这一笔。
  const done = deliveries.completeDelivery(delivery.id);
  assert.equal(done.status, 'delivered');
  assert.ok(done.deliveredAt);
  assert.equal(done.acceptedReceipt.budgetBytes, 2000);

  // 更正后的新领取被拒绝。
  assert.throws(() => deliveries.acceptDelivery(receipt.id), /不能按此授权受理/);
});

test('发现更正使原领取失去资格时可明确退回，列表可核对退回结果', () => {
  const run = seedRun({ transferBytes: 1000 });
  const receipt = receipts.issueReceipt(run.id, 2000);
  const delivery = deliveries.acceptDelivery(receipt.id);

  receipts.amendReceiptBudget(receipt.id, 800);
  assert.equal(deliveries.deliveryQualifiesNow(delivery), false);

  const returned = deliveries.returnDelivery(delivery.id);
  assert.equal(returned.status, 'returned');
  assert.ok(returned.returnedAt);
  assert.match(returned.returnReason, /800/);
  assert.match(returned.returnReason, /1000/);

  // 终态不可重复办理。
  assert.throws(() => deliveries.completeDelivery(delivery.id), /已结束/);
  assert.throws(() => deliveries.returnDelivery(delivery.id), /已结束/);

  const all = deliveries.listDeliveries();
  assert.equal(all[0].status, 'returned');
});

test('更正后预算仍覆盖实际传输时，领取仍具资格，不能退回', () => {
  const run = seedRun({ transferBytes: 1000 });
  const receipt = receipts.issueReceipt(run.id, 2000);
  const delivery = deliveries.acceptDelivery(receipt.id);

  receipts.amendReceiptBudget(receipt.id, 1500);
  assert.equal(deliveries.deliveryQualifiesNow(delivery), true);
  assert.throws(() => deliveries.returnDelivery(delivery.id), /仍具交付资格/);

  // 仍然可以正常完成。
  assert.equal(deliveries.completeDelivery(delivery.id).status, 'delivered');
});

test('已下载文件是独立快照：更正不改变已导出内容，也不能当作更正后的新授权', () => {
  const run = seedRun({ transferBytes: 1000 });
  const receipt = receipts.issueReceipt(run.id, 2000);
  const before = receipts.buildReceiptExport(receipt.id);
  assert.equal(before.budgetBytes, 2000);

  receipts.amendReceiptBudget(receipt.id, 500);

  // 手里的旧文件内容不受更正影响。
  assert.equal(before.budgetBytes, 2000);
  assert.equal(before.verdict, '通过');

  // 重新导出得到的是同一张回执的当前形态，且保留原始预算与修订链。
  const after = receipts.buildReceiptExport(receipt.id);
  assert.equal(after.budgetBytes, 500);
  assert.equal(after.initialBudgetBytes, 2000);
  assert.equal(after.amendments.length, 1);
  assert.equal(after.transferBytes, before.transferBytes);
  assert.deepEqual(after.result, before.result);

  // 授权只认账本里的回执：更正后无法凭旧文件对应的回执发起新领取。
  assert.throws(() => deliveries.acceptDelivery(receipt.id), /不能按此授权受理/);
});

test('同一张回执同一时间只允许一笔受理中的领取', () => {
  const run = seedRun();
  const receipt = receipts.issueReceipt(run.id, 2000);
  deliveries.acceptDelivery(receipt.id);
  assert.throws(() => deliveries.acceptDelivery(receipt.id), /已有一笔受理中的领取/);
});

test('旧版本回执数组可一次性迁移，原始签发数据不丢失', () => {
  const legacy = [{
    id: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    recipe: 'trace',
    variant: 'detail',
    transferBytes: 900,
    budgetBytes: 1200,
    verdict: '通过',
    result: ['旧明细'],
  }];
  localStorage.setItem(RECEIPTS_KEY, JSON.stringify(legacy));

  const ledger = readLedger();
  assert.equal(ledger.receipts.length, 1);
  const migrated = ledger.receipts[0];
  assert.equal(migrated.budgetBytes, 1200);
  assert.equal(migrated.initialBudgetBytes, 1200);
  assert.deepEqual(migrated.result, ['旧明细']);
  assert.deepEqual(migrated.amendments, []);

  // 迁移后账本按新形态持久化，重复读取不会产生重复数据。
  saveLedger(ledger);
  assert.equal(readLedger().receipts.length, 1);
  assert.ok(Array.isArray(JSON.parse(localStorage.getItem(RECEIPTS_KEY)).deliveries));
});

test('非法预算与未知编号被拒绝', () => {
  const run = seedRun();
  assert.throws(() => receipts.issueReceipt(run.id, -1), /非负整数/);
  assert.throws(() => receipts.issueReceipt(run.id, 1.5), /非负整数/);
  assert.throws(() => receipts.issueReceipt('missing-run', 100), /试测已不存在/);
  assert.throws(() => receipts.amendReceiptBudget('missing', 1), /没有找到/);
  assert.throws(() => receipts.buildReceiptExport('missing'), /没有找到/);
  assert.throws(() => receipts.locateReceipt('   '), /请输入/);
  assert.equal(receipts.locateReceipt('missing'), null);
});

test('交付与回执在同一账本键中原子持久化', () => {
  const run = seedRun();
  const receipt = receipts.issueReceipt(run.id, 2000);
  deliveries.acceptDelivery(receipt.id);
  const raw = JSON.parse(localStorage.getItem(RECEIPTS_KEY));
  assert.ok(Array.isArray(raw.receipts));
  assert.ok(Array.isArray(raw.deliveries));
  const ledger = readLedger();
  assert.equal(ledger.deliveries.length, 1);
  assert.equal(ledger.deliveries[0].receiptId, receipt.id);
});
