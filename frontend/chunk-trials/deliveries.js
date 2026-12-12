// 领取与交付领域逻辑。
// 受理（领取）时冻结当时仍有效的回执授权快照；之后回执预算被更正：
//   - 已受理的领取可继续按受理时的授权完成手中这一笔；
//   - 也可当场发现更正使原领取失去交付资格，明确退回；
//   - 更正生效之后的新领取一律执行更正后的限制。
import { findReceipt, verdictFor } from './receipts.js';
import { readLedger, saveLedger } from './storage.js';

export function listDeliveries() {
  return readLedger().deliveries;
}

export function findDelivery(deliveryId) {
  return readLedger().deliveries.find(item => item.id === deliveryId) ?? null;
}

function activeDeliveryFor(ledger, receiptId) {
  return ledger.deliveries.find(
    item => item.receiptId === receiptId && item.status === 'accepted',
  );
}

// 受理一笔领取：必须基于当前仍“通过”的回执，并冻结受理时的授权。
export function acceptDelivery(receiptId) {
  const ledger = readLedger();
  const receipt = ledger.receipts.find(item => item.id === receiptId);
  if (!receipt) throw new Error('没有找到这张回执，无法办理领取');
  if (activeDeliveryFor(ledger, receiptId)) {
    throw new Error('该回执已有一笔受理中的领取，请先完成或退回');
  }
  if (verdictFor(receipt.transferBytes, receipt.budgetBytes) !== '通过') {
    throw new Error('回执当前预算已不覆盖实际传输量，不能按此授权受理领取');
  }
  const now = new Date().toISOString();
  const delivery = {
    id: crypto.randomUUID(),
    receiptId: receipt.id,
    status: 'accepted',
    createdAt: now,
    acceptedAt: now,
    deliveredAt: null,
    returnedAt: null,
    returnReason: null,
    acceptedReceipt: {
      id: receipt.id,
      recipe: receipt.recipe,
      variant: receipt.variant,
      transferBytes: receipt.transferBytes,
      budgetBytes: receipt.budgetBytes,
      verdict: receipt.verdict,
      issuedAt: receipt.issuedAt,
      amendedAt: receipt.amendedAt,
    },
  };
  ledger.deliveries.push(delivery);
  saveLedger(ledger);
  return delivery;
}

// 继续原领取：按受理时冻结的授权完成手中这一笔，不受后续预算更正影响。
export function completeDelivery(deliveryId) {
  const ledger = readLedger();
  const delivery = ledger.deliveries.find(item => item.id === deliveryId);
  if (!delivery) throw new Error('没有找到这笔领取记录');
  if (delivery.status !== 'accepted') {
    throw new Error('这笔领取已结束，不能重复交付');
  }
  delivery.status = 'delivered';
  delivery.deliveredAt = new Date().toISOString();
  saveLedger(ledger);
  return delivery;
}

// 当场发现预算更正使原领取失去交付资格：明确退回，并写明依据，
// 告知接收人按更正后的结论另行办理。退回不会改动回执本身。
export function returnDelivery(deliveryId) {
  const ledger = readLedger();
  const delivery = ledger.deliveries.find(item => item.id === deliveryId);
  if (!delivery) throw new Error('没有找到这笔领取记录');
  if (delivery.status !== 'accepted') {
    throw new Error('这笔领取已结束，不能重复退回');
  }
  const receipt = ledger.receipts.find(item => item.id === delivery.receiptId);
  const stillValid = receipt
    && verdictFor(receipt.transferBytes, receipt.budgetBytes) === '通过';
  if (stillValid) {
    throw new Error('更正后的预算仍然覆盖实际传输量，本领取仍具交付资格，不能退回');
  }
  const now = new Date().toISOString();
  delivery.status = 'returned';
  delivery.returnedAt = now;
  delivery.returnReason = receipt
    ? `预算更正为 ${receipt.budgetBytes} B，低于实际传输 ${receipt.transferBytes} B，原领取失去交付资格，请按更正后的结论办理`
    : '回执已不存在，原领取失去交付资格，请按更正后的结论办理';
  saveLedger(ledger);
  return delivery;
}

// 供界面判断当前受理中的领取在最新预算下是否仍具交付资格。
export function deliveryQualifiesNow(delivery) {
  const receipt = findReceipt(delivery.receiptId);
  if (!receipt) return false;
  return verdictFor(receipt.transferBytes, receipt.budgetBytes) === '通过';
}
