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
  if (row) return paymentDetailsSchema.parse(JSON.parse(row.value));

  // Until setup, the administrator supplies payment instructions on each pending request.
  return {
    revision: 0,
    SHAM_CASH: 'انتظر رقم المحفظة من إدارة المنصة قبل التحويل.\nWait for the administrator to provide the wallet number before transferring money.',
    BANK_TRANSFER: 'انتظر بيانات الحساب من إدارة المنصة قبل التحويل.\nWait for the administrator to provide bank details before transferring money.',
    CASH: 'انتظر تأكيد مكان وموعد الدفع من إدارة المنصة.\nWait for the administrator to confirm when and where to pay.',
    PAYPAL: 'mostafadbagh52@gmail.com',
  };
}

export async function readPaymentSetup(tx: Tx) {
  return {paymentDetails: await readPaymentDetails(tx)};
}

export async function requirePaymentMethod(tx: Tx, method: z.infer<typeof manualMethod>, revision?: number) {
  const details = await readPaymentDetails(tx);
  if (!details[method]) throw new ApiError(409, 'PAYMENT_METHOD_UNAVAILABLE', 'Choose an available payment method');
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
