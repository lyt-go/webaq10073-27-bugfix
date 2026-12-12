// 分包方案实测的本地持久化层。
// 所有记录（试测、回执、交付）都落在 localStorage，刷新或重开浏览器后仍然可读。
// 同域任意标签页写入后，其他标签页通过 storage 事件同步。

export const TRIALS_KEY = 'bundle-audit-desk:chunk-trials';
// 回执与交付共用一个账本键，单次写入同时落盘，保证两者状态一致。
export const RECEIPTS_KEY = 'bundle-audit-desk:chunk-trial-receipts';

// 旧版本把回执存在单独的键里，首次读取时一次性搬到统一账本。
const LEGACY_RECEIPTS_KEY = RECEIPTS_KEY;

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readArray(key) {
  let raw;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return [];
  }
  if (raw == null) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeArray(key, rows) {
  localStorage.setItem(key, JSON.stringify(rows));
}

function migrateLegacyReceipts(ledger) {
  let legacy = [];
  try {
    const raw = localStorage.getItem(LEGACY_RECEIPTS_KEY);
    legacy = raw == null ? [] : JSON.parse(raw);
  } catch {
    legacy = [];
  }
  if (!Array.isArray(legacy) || legacy.length === 0) return ledger;
  const known = new Set(ledger.receipts.map(row => row.id));
  for (const row of legacy) {
    if (!isPlainRecord(row) || !row.id || known.has(row.id)) continue;
    known.add(row.id);
    // 旧回执没有修订与交付字段，按首次签发补齐，原始方案/预算/传输量保持不动。
    ledger.receipts.push(normalizeReceipt(row));
  }
  return ledger;
}

function normalizeReceipt(row) {
  const issuedAt = typeof row.issuedAt === 'string' ? row.issuedAt : new Date().toISOString();
  const amendments = Array.isArray(row.amendments) ? row.amendments : [];
  const initialBudget = Number.isFinite(row.initialBudgetBytes)
    ? row.initialBudgetBytes
    : row.budgetBytes;
  return {
    id: row.id,
    runId: row.runId,
    recipe: row.recipe,
    variant: row.variant,
    transferBytes: row.transferBytes,
    initialBudgetBytes: initialBudget,
    budgetBytes: Number.isFinite(row.budgetBytes) ? row.budgetBytes : initialBudget,
    initialVerdict: row.initialVerdict ?? row.verdict,
    verdict: row.verdict,
    result: Array.isArray(row.result) ? row.result : [],
    resources: Array.isArray(row.resources) ? row.resources : [],
    issuedAt,
    amendedAt: typeof row.amendedAt === 'string' ? row.amendedAt : null,
    amendments,
    exportedAt: typeof row.exportedAt === 'string' ? row.exportedAt : null,
  };
}

function normalizeDelivery(row) {
  return {
    id: row.id,
    receiptId: row.receiptId,
    status: row.status,
    createdAt: row.createdAt,
    acceptedAt: row.acceptedAt,
    deliveredAt: row.deliveredAt ?? null,
    returnedAt: row.returnedAt ?? null,
    returnReason: row.returnReason ?? null,
    // 受理时冻结的授权快照：之后回执预算被更正也不影响这笔交付。
    acceptedReceipt: isPlainRecord(row.acceptedReceipt) ? row.acceptedReceipt : null,
  };
}

function emptyLedger() {
  return { receipts: [], deliveries: [] };
}

export function readLedger() {
  let ledger = emptyLedger();
  try {
    const raw = localStorage.getItem(RECEIPTS_KEY);
    if (raw != null) {
      const parsed = JSON.parse(raw);
      if (isPlainRecord(parsed) && Array.isArray(parsed.receipts)) {
        ledger = {
          receipts: parsed.receipts.map(normalizeReceipt),
          deliveries: Array.isArray(parsed.deliveries)
            ? parsed.deliveries.map(normalizeDelivery)
            : [],
        };
      } else if (Array.isArray(parsed)) {
        // 旧版本的数据形态：顶层就是回执数组。
        ledger = { receipts: parsed.map(normalizeReceipt), deliveries: [] };
      }
    }
  } catch {
    ledger = emptyLedger();
  }
  ledger = migrateLegacyReceipts(ledger);
  // 检测到旧版数据形态时立即规范化落盘，其他标签页也能通过 storage 事件同步。
  try {
    const raw = localStorage.getItem(RECEIPTS_KEY);
    const current = raw == null ? null : JSON.parse(raw);
    const normalized = !isPlainRecord(current) || !Array.isArray(current.deliveries);
    if (normalized) saveLedger(ledger);
  } catch {
    // 落盘失败不影响本次读取，后续写操作会再次尝试。
  }
  return ledger;
}

export function saveLedger(ledger) {
  const payload = {
    receipts: ledger.receipts.map(normalizeReceipt),
    deliveries: ledger.deliveries.map(normalizeDelivery),
  };
  writeArray(RECEIPTS_KEY, payload);
}

export function readTrials() {
  return readArray(TRIALS_KEY).filter(
    row => isPlainRecord(row) && typeof row.id === 'string',
  );
}

export function saveTrial(run) {
  const history = readTrials();
  history.push(run);
  writeArray(TRIALS_KEY, history);
  return run;
}

export function findTrial(runId) {
  return readTrials().find(run => run.id === runId) ?? null;
}

export { normalizeReceipt, normalizeDelivery };
