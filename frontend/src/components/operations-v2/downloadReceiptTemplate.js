import {fieldLabels, importFields} from './receiptImport';

export async function downloadReceiptTemplate(lang, fields) {
  const {default: Excel} = await import('exceljs');
  const workbook = new Excel.Workbook();
  const sheet = workbook.addWorksheet(lang === 'ar' ? 'أصناف الشراء' : 'Purchase items', {
    views: [{rightToLeft: lang === 'ar', state: 'frozen', ySplit: 1}],
  });
  sheet.columns = fields.map(key => ({
    header: fieldLabels[lang][importFields.indexOf(key)],
    key,
    width: key === 'name' ? 32 : 20,
    style: ['sku', 'barcode', 'invoice'].includes(key) ? {numFmt: '@'} : {},
  }));
  sheet.getRow(1).font = {bold: true};
  const bytes = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `purchase-import-template-${lang}.xlsx`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
