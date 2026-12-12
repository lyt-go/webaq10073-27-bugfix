import { recipeLabels, recipes } from './recipes.js';
import { readTrials, saveTrial, TRIALS_KEY, RECEIPTS_KEY } from './storage.js';
import {
  issueReceipt,
  listReceipts,
  locateReceipt,
  amendReceiptBudget,
  buildReceiptExport,
} from './receipts.js';
import {
  acceptDelivery,
  listDeliveries,
  completeDelivery,
  returnDelivery,
  deliveryQualifiesNow,
} from './deliveries.js';

const variantLabels = { interactive: '交互首开', detail: '完整复核' };

const trialForm = document.querySelector('#trial');
const acceptanceForm = document.querySelector('#acceptance');
const queryForm = document.querySelector('#query');
const runSelect = acceptanceForm.elements.run;
const status = document.querySelector('#trial-status');
const trialResult = document.querySelector('#trial-result');
const acceptanceStatus = document.querySelector('#acceptance-status');
const queryStatus = document.querySelector('#query-status');
const queryResult = document.querySelector('#query-result');
const queryExportButton = document.querySelector('#query-export');

let queriedReceiptId = null;

function setMessage(element, text, isError = false) {
  element.textContent = text;
  element.classList.toggle('error', isError);
}

function variantLabel(variant) {
  return variantLabels[variant] ?? variant;
}

function formatTime(value) {
  if (!value) return '';
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? value : time.toLocaleString();
}

function showRows(rows) {
  const list = document.createElement('ul');
  for (const row of rows) {
    const item = document.createElement('li');
    item.textContent = row;
    list.append(item);
  }
  trialResult.replaceChildren(list);
}

function refreshRuns() {
  const current = runSelect.value;
  const options = readTrials().map(run => new Option(
    `${recipeLabels[run.recipe] ?? run.recipe} · ${variantLabel(run.variant)} · ${run.transferBytes} B`,
    run.id,
  ));
  runSelect.replaceChildren(...options);
  if ([...runSelect.options].some(option => option.value === current)) {
    runSelect.value = current;
  }
}

function downloadReceipt(receiptId) {
  // 永远从持久化账本取同一张回执的完整快照，不依赖页面内存里的临时变量，
  // 因此刷新后、跨标签页都能下载，文件内方案/预算/传输量同出一处。
  const payload = buildReceiptExport(receiptId);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  }));
  link.download = `chunk-trial-${payload.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  renderReceipts();
}

function activeDeliveryFor(receiptId) {
  return listDeliveries().find(
    delivery => delivery.receiptId === receiptId && delivery.status === 'accepted',
  );
}

function renderReceipts() {
  const receipts = listReceipts();
  const table = document.querySelector('#receipt-table');
  const empty = document.querySelector('#ledger-empty');
  table.hidden = receipts.length === 0;
  empty.hidden = receipts.length !== 0;
  const body = document.querySelector('#receipt-rows');
  body.replaceChildren();

  for (const receipt of receipts) {
    const row = body.insertRow();
    const amended = receipt.amendments.length > 0;
    const amendmentText = amended
      ? `已更正 ${receipt.amendments.length} 次，最近 ${formatTime(receipt.amendedAt)}`
      : '未更正';
    row.title = amendmentText;

    const cells = [
      receipt.id,
      recipeLabels[receipt.recipe] ?? receipt.recipe,
      variantLabel(receipt.variant),
      String(receipt.transferBytes),
      `${receipt.budgetBytes}${amended ? '（已更正）' : ''}`,
      String(receipt.initialBudgetBytes),
      `${receipt.verdict}${amended ? `（原始结论：${receipt.initialVerdict}）` : ''}`,
    ];
    for (const value of cells) row.insertCell().textContent = value;

    const amendCell = row.insertCell();
    const amendInput = document.createElement('input');
    amendInput.type = 'number';
    amendInput.min = '0';
    amendInput.max = '10000000';
    amendInput.value = String(receipt.budgetBytes);
    amendInput.dataset.action = 'amend-limit';
    amendInput.dataset.id = receipt.id;
    const amendButton = document.createElement('button');
    amendButton.type = 'button';
    amendButton.textContent = '更正预算';
    amendButton.dataset.action = 'amend';
    amendButton.dataset.id = receipt.id;
    amendCell.append(amendInput, amendButton);

    const exportCell = row.insertCell();
    const exportButton = document.createElement('button');
    exportButton.type = 'button';
    exportButton.textContent = '下载回执';
    exportButton.dataset.action = 'download';
    exportButton.dataset.id = receipt.id;
    const exportedAt = document.createElement('span');
    exportedAt.className = 'hint';
    exportedAt.textContent = receipt.exportedAt ? `已导出 ${formatTime(receipt.exportedAt)}` : '尚未导出';
    exportCell.append(exportButton, exportedAt);

    const deliveryCell = row.insertCell();
    const active = activeDeliveryFor(receipt.id);
    const acceptButton = document.createElement('button');
    acceptButton.type = 'button';
    acceptButton.dataset.action = 'accept';
    acceptButton.dataset.id = receipt.id;
    if (active) {
      acceptButton.textContent = '领取受理中';
      acceptButton.disabled = true;
    } else if (receipt.verdict !== '通过') {
      acceptButton.textContent = '当前预算超限，不可领取';
      acceptButton.disabled = true;
    } else {
      acceptButton.textContent = '办理领取';
    }
    deliveryCell.append(acceptButton);
  }
}

function renderDeliveries() {
  const deliveries = listDeliveries();
  const table = document.querySelector('#delivery-table');
  const empty = document.querySelector('#delivery-empty');
  table.hidden = deliveries.length === 0;
  empty.hidden = deliveries.length !== 0;
  const body = document.querySelector('#delivery-rows');
  body.replaceChildren();

  const statusLabels = { accepted: '受理中', delivered: '已交付', returned: '已退回' };
  for (const delivery of deliveries) {
    const row = body.insertRow();
    const qualifies = delivery.status === 'accepted' ? deliveryQualifiesNow(delivery) : null;
    const cells = [
      delivery.id,
      delivery.receiptId,
      String(delivery.acceptedReceipt?.budgetBytes ?? ''),
      String(delivery.acceptedReceipt?.transferBytes ?? ''),
      qualifies === null ? '—' : qualifies ? '仍有效' : '已失效（预算更正）',
      statusLabels[delivery.status] ?? delivery.status,
    ];
    for (const value of cells) row.insertCell().textContent = value;
    if (delivery.status === 'returned' && delivery.returnReason) {
      row.cells[5].title = delivery.returnReason;
    }

    const actionCell = row.insertCell();
    if (delivery.status === 'accepted') {
      const completeButton = document.createElement('button');
      completeButton.type = 'button';
      completeButton.textContent = '按受理授权完成交付';
      completeButton.dataset.action = 'complete';
      completeButton.dataset.id = delivery.id;
      const returnButton = document.createElement('button');
      returnButton.type = 'button';
      returnButton.textContent = '发现更正，退回';
      returnButton.disabled = qualifies;
      returnButton.title = qualifies
        ? '更正后的预算仍覆盖实际传输量，本领取仍具交付资格'
        : '按更正后的结论退回，并告知接收人另行办理';
      returnButton.dataset.action = 'return';
      returnButton.dataset.id = delivery.id;
      actionCell.append(completeButton, returnButton);
    } else {
      actionCell.textContent = delivery.status === 'delivered'
        ? `完成于 ${formatTime(delivery.deliveredAt)}`
        : `退回于 ${formatTime(delivery.returnedAt)}`;
    }
  }
}

function renderQueryResult() {
  queryExportButton.disabled = queriedReceiptId === null;
  if (queriedReceiptId === null) {
    queryResult.replaceChildren();
    return;
  }
  const receipt = listReceipts().find(item => item.id === queriedReceiptId);
  if (!receipt) {
    queryResult.replaceChildren();
    setMessage(queryStatus, '该编号的回执已不存在', true);
    queriedReceiptId = null;
    queryExportButton.disabled = true;
    return;
  }
  const summary = document.createElement('dl');
  const entries = [
    ['回执编号', receipt.id],
    ['方案', `${recipeLabels[receipt.recipe] ?? receipt.recipe} · ${variantLabel(receipt.variant)}`],
    ['实际传输', `${receipt.transferBytes} B`],
    ['当前预算', `${receipt.budgetBytes} B`],
    ['原始预算', `${receipt.initialBudgetBytes} B`],
    ['当前结论', receipt.verdict],
    ['签发时刻', formatTime(receipt.issuedAt)],
    ['方案明细', `${receipt.result.length} 项，已随回执冻结`],
  ];
  for (const [term, detail] of entries) {
    const termElement = document.createElement('dt');
    termElement.textContent = term;
    const detailElement = document.createElement('dd');
    detailElement.textContent = detail;
    summary.append(termElement, detailElement);
  }
  queryResult.replaceChildren(summary);
}

function refreshAll() {
  refreshRuns();
  renderReceipts();
  renderDeliveries();
  renderQueryResult();
}

function runAction(action, id) {
  switch (action) {
    case 'download':
      try {
        downloadReceipt(id);
        setMessage(acceptanceStatus, `已导出回执 ${id}`);
      } catch (error) {
        setMessage(acceptanceStatus, error.message, true);
      }
      break;
    case 'amend': {
      const input = document.querySelector(`input[data-action="amend-limit"][data-id="${id}"]`);
      try {
        const receipt = amendReceiptBudget(id, Number(input.value));
        setMessage(acceptanceStatus, `预算更正已生效：${receipt.budgetBytes} B，当前结论 ${receipt.verdict}`);
      } catch (error) {
        setMessage(acceptanceStatus, error.message, true);
      }
      refreshAll();
      break;
    }
    case 'accept':
      try {
        const delivery = acceptDelivery(id);
        setMessage(acceptanceStatus, `领取已受理，领取编号 ${delivery.id}，授权已按受理时回执冻结`);
      } catch (error) {
        setMessage(acceptanceStatus, error.message, true);
      }
      refreshAll();
      break;
    case 'complete':
      try {
        completeDelivery(id);
        setMessage(acceptanceStatus, `领取 ${id} 已按受理时授权完成交付`);
      } catch (error) {
        setMessage(acceptanceStatus, error.message, true);
      }
      refreshAll();
      break;
    case 'return':
      try {
        const delivery = returnDelivery(id);
        setMessage(acceptanceStatus, `领取已退回：${delivery.returnReason}`);
      } catch (error) {
        setMessage(acceptanceStatus, error.message, true);
      }
      refreshAll();
      break;
    default:
      break;
  }
}

document.querySelector('#receipt-rows').addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (button) runAction(button.dataset.action, button.dataset.id);
});

document.querySelector('#delivery-rows').addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (button) runAction(button.dataset.action, button.dataset.id);
});

trialForm.addEventListener('submit', async event => {
  event.preventDefault();
  const fields = new FormData(trialForm);
  const recipe = fields.get('recipe');
  const variant = fields.get('variant');
  const button = trialForm.querySelector('button');
  if (!Object.hasOwn(recipes, recipe)) return;
  button.disabled = true;
  setMessage(status, '正在办理试测');
  try {
    const start = performance.now();
    const rows = await recipes[recipe](variant);
    const resources = performance.getEntriesByType('resource')
      .filter(entry => entry.startTime >= start && entry.name.startsWith(location.origin + '/'))
      .map(entry => ({
        url: new URL(entry.name).pathname,
        start: Math.round(entry.startTime - start),
        finish: Math.round(entry.responseEnd - start),
        transferBytes: entry.transferSize,
        encodedBytes: entry.encodedBodySize,
      }));
    const transferBytes = resources.reduce((sum, resource) => sum + resource.transferBytes, 0);
    const run = { id: crypto.randomUUID(), recipe, variant, rows, resources, transferBytes };
    saveTrial(run);
    showRows(rows);
    setMessage(status, `已完成 ${rows.length} 项，浏览器传输 ${transferBytes} B`);
    refreshRuns();
    runSelect.value = run.id;
  } catch {
    setMessage(status, '本次试测未完成，可以重新进入页面再试', true);
  } finally {
    button.disabled = false;
  }
});

acceptanceForm.addEventListener('submit', event => {
  event.preventDefault();
  const limit = Number(acceptanceForm.elements.limit.value);
  try {
    const receipt = issueReceipt(runSelect.value, limit);
    queriedReceiptId = receipt.id;
    setMessage(
      acceptanceStatus,
      `${receipt.verdict} · ${receipt.transferBytes} / ${receipt.budgetBytes} B · 回执编号 ${receipt.id}`,
    );
  } catch (error) {
    setMessage(acceptanceStatus, error.message, true);
  }
  refreshAll();
});

queryForm.addEventListener('submit', event => {
  event.preventDefault();
  const keyword = queryForm.elements.receiptId.value;
  try {
    const receipt = locateReceipt(keyword);
    if (!receipt) {
      queriedReceiptId = null;
      setMessage(queryStatus, '没有找到该编号的回执', true);
    } else {
      queriedReceiptId = receipt.id;
      setMessage(queryStatus, `已找到回执，方案与传输量以签发时冻结内容为准`);
    }
  } catch (error) {
    queriedReceiptId = null;
    setMessage(queryStatus, error.message, true);
  }
  renderQueryResult();
});

queryExportButton.addEventListener('click', () => {
  if (queriedReceiptId === null) return;
  try {
    downloadReceipt(queriedReceiptId);
    setMessage(queryStatus, '已按原回执编号导出，文件内含签发时的方案、预算与传输量');
  } catch (error) {
    setMessage(queryStatus, error.message, true);
  }
});

// 另一个标签页签发、更正或办理领取后，本标签页同步刷新。
window.addEventListener('storage', event => {
  if ([TRIALS_KEY, RECEIPTS_KEY].includes(event.key)) {
    refreshAll();
  }
});

refreshAll();
