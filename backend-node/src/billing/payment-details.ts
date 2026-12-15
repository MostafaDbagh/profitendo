import { z } from 'zod';
import type { Tx } from '../auth/service.js';
import { ApiError } from '../errors.js';

export const paymentDetailsKey = 'billing.payment-details';
const instructions = z.string().trim().max(1000);
export const paymentDetailsSchema = z.object({
  revision: z.number().int().nonnegative(),
  SHAM_CASH: instructions,
  BANK_TRANSFER: instructions,
  CASH: instructions,
  PAYPAL: instructions,
}).strict();
type Details = z.infer<typeof paymentDetailsSchema>;
export const manualMethod = z.enum(['SHAM_CASH', 'BANK_TRANSFER', 'CASH', 'PAYPAL']);

export async function readPaymentDetails(tx: Tx): Promise<Details> {
  const row = await tx.systemMetadata.findUnique({where:{key:paymentDetailsKey}});
  return row ? paymentDetailsSchema.parse(JSON.parse(row.value))
    // First-run preview for authenticated owners and the Super Admin editor.
    : {revision:0, SHAM_CASH:'', BANK_TRANSFER:'', CASH:'', PAYPAL:'mostafadbagh52@gmail.com'};
}

// Preview only. Never copy these destinations into a payment request or saved settings.
const examples = {
  SHAM_CASH: ['Demo wallet · SHAM-DEMO-001', 'محفظة تجريبية · SHAM-DEMO-001'],
  BANK_TRANSFER: ['Example Bank · Demo account\nIBAN · XX00 DEMO 0000 0000 0000 0000', 'بنك تجريبي · حساب تجريبي\nالآيبان · XX00 DEMO 0000 0000 0000 0000'],
  CASH: ['Demo office · Desk 3\nSunday to Thursday, 9 am to 5 pm', 'مكتب تجريبي · شباك ٣\nالأحد إلى الخميس، ٩ صباحًا حتى ٥ مساءً'],
} as const;

export async function readPaymentSetup(tx: Tx) {
  const paymentDetails = await readPaymentDetails(tx);
  if (paymentDetails.revision !== 0) return {paymentDetails};
  const preview = (language: 0 | 1) => ({
    PAYPAL: paymentDetails.PAYPAL,
    SHAM_CASH: examples.SHAM_CASH[language],
    BANK_TRANSFER: examples.BANK_TRANSFER[language],
    CASH: examples.CASH[language],
  });
  return {paymentDetails, paymentPreview: {en: preview(0), ar: preview(1)}};
}

export async function requirePaymentMethod(tx: Tx, method: z.infer<typeof manualMethod>, revision?: number) {
  const details = await readPaymentDetails(tx);
  if (details.revision === 0 || !details[method]) throw new ApiError(409, 'PAYMENT_METHOD_UNAVAILABLE', 'Choose an available payment method');
  if (revision !== undefined && details.revision !== revision)
    throw new ApiError(409, 'REVISION_CONFLICT', 'Payment details changed. Review them again.');
}

export async function savePaymentDetails(tx: Tx, actorId: string, input: Details) {
  const before = await readPaymentDetails(tx);
  const conflict = new ApiError(409, 'REVISION_CONFLICT', 'Reload payment details before saving');
  if (before.revision !== input.revision) throw conflict;
  const after = {...input, revision:before.revision+1};
  const value = JSON.stringify(after);
  const result = before.revision
    ? await tx.systemMetadata.updateMany({where:{key:paymentDetailsKey,value:JSON.stringify(before)},data:{value}})
    : await tx.systemMetadata.createMany({data:[{key:paymentDetailsKey,value}],skipDuplicates:true});
  if (!result.count) throw conflict;
  const methods = manualMethod.options.filter(method=>before[method]!==after[method]);
  await tx.billingAudit.create({data:{actorId,action:'billing.payment_details_updated',changes:{methods,revision:after.revision}}});
  return after;
}
