// 回执领域逻辑：签发、查询、预算更正、导出。
// 回执一旦签发，方案（recipe/variant/result/resources）与实际传输量即被冻结，
// 预算更正只追加修订记录，绝不覆盖原始签发结论。
import { findTrial, readLedger, saveLedger } from './storage.js';

export function verdictFor(transferBytes, budgetBytes) {
  return transferBytes <= budgetBytes ? '通过' : '超限';
}

function assertBudget(limit) {
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new Error('请输入非负整数的传输预算（字节）');
  }
}

// 基于一次本地试测签发回执。试测的方案明细与浏览器实测传输量整体冻结进回执，
// 之后重新领取/下载都不需要再跑一次分包、也不需要重新加载归属注解。
export function issueReceipt(runId, limit) {
  assertBudget(limit);
  const run = findTrial(runId);
  if (!run) throw new Error('所选本地试测已不存在，请重新运行试测');

  const ledger = readLedger();
  const verdict = verdictFor(run.transferBytes, limit);
  const receipt = {
    id: crypto.randomUUID(),
    runId: run.id,
    recipe: run.recipe,
    variant: run.variant,
    transferBytes: run.transferBytes,
    initialBudgetBytes: limit,
    budgetBytes: limit,
    initialVerdict: verdict,
    verdict,
    // 同一份下载文件里的方案、预算、传输量都来自这一张回执，引用的是同一份冻结数据。
    result: run.rows,
    resources: run.resources,
    issuedAt: new Date().toISOString(),
    amendedAt: null,
    amendments: [],
    exportedAt: null,
  };
  ledger.receipts.push(receipt);
  saveLedger(ledger);
  return receipt;
}

export function listReceipts() {
  return readLedger().receipts;
}

export function findReceipt(receiptId) {
  return readLedger().receipts.find(item => item.id === receiptId) ?? null;
}

// 按原回执编号查询：编号即签发时生成的回执 id。
export function locateReceipt(query) {
  const keyword = String(query ?? '').trim();
  if (!keyword) throw new Error('请输入要查询的回执编号');
  return findReceipt(keyword);
}

// 预算更正：原预算与原结论保留在 initial* 字段和 amendments 里，
// 新预算只影响更正生效之后的新领取，已受理未交付的领取按受理时快照办理。
export function amendReceiptBudget(receiptId, nextLimit) {
  assertBudget(nextLimit);
  const ledger = readLedger();
  const receipt = ledger.receipts.find(item => item.id === receiptId);
  if (!receipt) throw new Error('没有找到这张回执，无法更正');
  if (nextLimit === receipt.budgetBytes) {
    throw new Error('更正后的预算与当前预算相同，无需更正');
  }
  const amendment = {
    from: receipt.budgetBytes,
    to: nextLimit,
    previousVerdict: receipt.verdict,
    verdict: verdictFor(receipt.transferBytes, nextLimit),
    amendedAt: new Date().toISOString(),
  };
  receipt.amendments.push(amendment);
  receipt.budgetBytes = nextLimit;
  receipt.verdict = amendment.verdict;
  receipt.amendedAt = amendment.amendedAt;
  saveLedger(ledger);
  return receipt;
}

// 导出的文件必须是一张已签发回执的完整快照：方案、预算、传输量同出一处。
export function buildReceiptExport(receiptId) {
  const receipt = findReceipt(receiptId);
  if (!receipt) throw new Error('没有找到这张回执，无法下载');

  const ledger = readLedger();
  const stored = ledger.receipts.find(item => item.id === receiptId);
  const payload = {
    id: stored.id,
    runId: stored.runId,
    recipe: stored.recipe,
    variant: stored.variant,
    transferBytes: stored.transferBytes,
    initialBudgetBytes: stored.initialBudgetBytes,
    budgetBytes: stored.budgetBytes,
    initialVerdict: stored.initialVerdict,
    verdict: stored.verdict,
    result: stored.result,
    resources: stored.resources,
    issuedAt: stored.issuedAt,
    amendedAt: stored.amendedAt,
    amendments: stored.amendments,
    exportedAt: new Date().toISOString(),
  };
  stored.exportedAt = payload.exportedAt;
  saveLedger(ledger);
  return payload;
}
