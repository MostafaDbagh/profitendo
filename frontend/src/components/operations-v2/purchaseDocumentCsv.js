import {currencyPrecision,roundedLineValue} from '../../lib/currencyFormat';
import {formatQuantity} from '../../lib/quantity';
import {generatedSkuPrefix} from '../../lib/productSku';
import {unitLabel} from '../catalogue-v2/units';
import {csvCell} from './receiptCsvUtils';
import {purchaseDiscountSummary} from './receiptDiscount';

function csvAmount(value) {
  const [whole, fraction = ''] = value.split('.');
  return `${whole}.${fraction.replace(/0+$/, '').padEnd(2, '0')}`;
}

function scaled(value) {
  const [whole, fraction=''] = value.split('.');
  return BigInt(whole)*10000n+BigInt(fraction.slice(0,4).padEnd(4,'0'));
}

function money(amount) {
  return csvAmount(String(amount/10000n)+'.'+String(amount%10000n).padStart(4,'0'));
}

export function purchaseDocumentCsv(doc, fields, canViewCost, c) {
  const order = doc.kind === 'ORDER';
  const planned = order && !doc.locationId;
  const showCost = canViewCost && !planned && doc.totalValue != null;
  const rows = [
    [c('reference'), doc.reference],
    [c('operationType'), c(doc.kind)],
    [c('status'), c(doc.status)],
    ...fields.map(([key, value]) => [c(key), value]),
  ];
  if (doc.orderId) rows.push([c('linkedOrder'), doc.orderId]);
  if (doc.notes) rows.push([c('notes'), doc.notes]);
  const summary = showCost && purchaseDiscountSummary(doc);
  const discounted = summary?.lineDiscounted;
  if (summary) {
    rows.push([c('documentCurrency'),doc.currency],
      ...summary.rows.map(({label,amount}) => [c(label),csvAmount(amount)]),
      [c('afterDiscount'),csvAmount(doc.invoiceTotal)]);
  } else if (showCost) {
    rows.push([c('documentCurrency'), doc.currency], [c('totalValue'), csvAmount(doc.totalValue)]);
    if (doc.invoiceTotal != null) rows.push([c('invoiceTotal'), csvAmount(doc.invoiceTotal)]);
  }

  const hasPacks = !planned && doc.lines.some(line => line.packName);
  const headers = planned ? ['productName', 'quantity', 'receivedQuantity'] : [
    'productName', 'sku', 'barcodes', 'unit',
    ...(hasPacks ? ['packName', 'quantity', 'unitsPerPack'] : []), 'baseQuantity',
    ...(order ? ['receivedQuantity'] : []),
    ...(discounted ? ['unitCost','beforeDiscount',summary.invoiceDiscounted?'itemDiscount':'receiptDiscount','netUnitCost','afterDiscount']
      : showCost ? ['unitCost', 'totalValue'] : []),
  ];
  rows.push([], headers.map(c));
  if (planned) {
    for (const item of doc.plannedItems) rows.push([item.name, formatQuantity(item.quantity), formatQuantity(item.receivedQuantity)]);
  } else {
    for (const line of doc.lines) {
      const prefix = generatedSkuPrefix(line.sku);
      const gross = discounted ? roundedLineValue(scaled(line.baseQuantity),scaled(line.originalUnitCost??line.unitCost),currencyPrecision(doc.currency)) : 0n;
      rows.push([
        line.name, prefix ? `${prefix}…` : line.sku, line.barcodes?.join(' / '), unitLabel(line.unit, c),
        ...(hasPacks ? [line.packName, formatQuantity(line.quantity), formatQuantity(line.factor)] : []),
        formatQuantity(line.baseQuantity), ...(order ? [formatQuantity(line.receivedQuantity)] : []),
        ...(discounted ? [line.originalUnitCost??line.unitCost,money(gross),money(gross-scaled(line.lineTotal)),line.unitCost,csvAmount(line.lineTotal)]
          : showCost ? [line.unitCost, csvAmount(line.lineTotal)] : []),
      ]);
    }
  }
  return {
    filename: `${doc.reference || doc.id}.csv`,
    csv: rows.map(row => headers.map((_, index) => csvCell(row[index])).join(',')).join('\r\n'),
  };
}
