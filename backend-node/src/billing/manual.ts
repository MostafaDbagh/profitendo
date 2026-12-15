import {latestTerm,requirePaymentAmount,upgradeQuote,upgradeSchema} from './upgrade.js';
import {z} from 'zod';
import type {AuthContext,AuthService} from '../auth/service.js';
import {requirePlatform} from '../platform/service.js';
import {ApiError} from '../errors.js';
import {lockCapacity,requirePlanCapacity} from './entitlements.js';
export const manualPaymentSchema=z.object({approvalId:z.uuid().optional(),approvalRevision:z.number().int().nonnegative().optional(),expectedAmountMinor:z.number().int().positive().optional(),requestKey:z.uuid(),planId:z.uuid(),method:z.enum(['SHAM_CASH','PAYPAL','BANK_TRANSFER','CASH']),reference:z.string().trim().min(3).max(120),confirmed:z.literal(true),expectedPaymentId:z.uuid().nullable().optional(),replaceActivePlan:z.boolean().optional()}).strict();
export async function activateManualPayment(auth:AuthService,ctx:AuthContext,businessId:string,input:z.infer<typeof manualPaymentSchema>){
 try{return await auth.transaction(async tx=>{
  const {user}=await requirePlatform(auth,tx,ctx);await lockCapacity(tx,businessId);
  const prior=await tx.manualSubscriptionPayment.findUnique({where:{requestKey:input.requestKey}});
  if(prior){if(prior.businessId!==businessId||prior.planId!==input.planId||prior.method!==input.method||prior.reference!==input.reference)throw new ApiError(409,'PAYMENT_CONFLICT','Request already used for another payment');return prior;}
  if(!input.approvalId && await tx.paidApproval.findFirst({where:{businessId,kind:{not:null},status:'PENDING'}}))
   throw new ApiError(409,'PENDING_SUBSCRIPTION_REQUEST','Confirm payment from the pending subscription request');
  let requestedUpgrade=null;
  if(input.approvalId){
   if(input.approvalId!==input.requestKey||input.approvalRevision===undefined)throw new ApiError(422,'VALIDATION_ERROR','Invalid request confirmation');
   const approved=await tx.paidApproval.updateMany({where:{id:input.approvalId,businessId,status:'PENDING',revision:input.approvalRevision,AND:[{OR:[{planId:null},{planId:input.planId}]},{OR:[{requestedPlanId:null},{requestedPlanId:input.planId}]}]},data:{status:'APPROVED',decidedBy:user.id,decidedAt:new Date(),revision:{increment:1}}});
   if(!approved.count)throw new ApiError(409,'REVISION_CONFLICT','Request changed; reload');
   const request=await tx.paidApproval.findUniqueOrThrow({where:{id:input.approvalId},select:{upgrade:true,paymentMethod:true}});
   if(request.paymentMethod && request.paymentMethod!==input.method)
    throw new ApiError(409,'REVISION_CONFLICT','Confirm the payment method selected by the customer');
   if(request.upgrade)requestedUpgrade=upgradeSchema.parse(request.upgrade);
  }
  const business=await tx.business.findUnique({where:{id:businessId}}),plan=await tx.billingPlan.findUnique({where:{id:input.planId}});
  if(!business)throw new ApiError(404,'NOT_FOUND','Business not found');
  if(business.suspendedAt)throw new ApiError(409,'BUSINESS_SUSPENDED','Resolve business suspension first');
  const reservedPlan=plan?.archivedAt && input.approvalId && await tx.paidApproval.findFirst({where:{id:input.approvalId,businessId,OR:[{requestedPlanId:plan.id},{planId:plan.id}]}});
  if(!plan||(!plan.published&&!reservedPlan)||!plan.priceMinor||!['MONTH','YEAR'].includes(plan.interval))throw new ApiError(409,'PLAN_UNAVAILABLE','Choose a published paid plan');
  const checkout=await tx.billingCheckout.findUnique({where:{businessId}});
  if(checkout && (checkout.accessHold || checkout.reconciliationError || !['EXPIRED','CANCELLED'].includes(checkout.providerStatus??'') || (checkout.paidUntil && checkout.paidUntil>new Date())))throw new ApiError(409,'PROVIDER_CHECKOUT_EXISTS','Reconcile the existing PayPal checkout before recording an external payment');
  const now=new Date(),latest=await latestTerm(tx,businessId,now);
  const upgrade=upgradeQuote(latest,plan,now);
  const amountMinor=upgrade?.amountMinor??plan.priceMinor;
  requirePaymentAmount(amountMinor);
  if(requestedUpgrade && (requestedUpgrade.paymentId!==upgrade?.paymentId || requestedUpgrade.endsAt!==upgrade.endsAt ||
     requestedUpgrade.validUntil!==upgrade.validUntil || requestedUpgrade.periods!==upgrade.periods ||
     requestedUpgrade.amountMinor!==amountMinor || requestedUpgrade.creditMinor!==upgrade.creditMinor))
    throw new ApiError(409,'REVISION_CONFLICT','The quoted upgrade has expired or changed');
  if((upgrade || input.expectedAmountMinor!==undefined) && input.expectedAmountMinor!==amountMinor)
    throw new ApiError(409,'REVISION_CONFLICT','Review the amount due before confirming payment');
  const switching=!!latest&&latest.endsAt>now&&latest.planId!==plan.id;
  if(input.expectedPaymentId!==undefined&&input.expectedPaymentId!==(latest?.id??null))throw new ApiError(409,'REVISION_CONFLICT','Payment changed; reload');
  if(switching&&(!input.replaceActivePlan||input.expectedPaymentId!==latest.id))throw new ApiError(409,'PLAN_CHANGE_CONFIRMATION_REQUIRED','Confirm replacing the current paid term');
  await requirePlanCapacity(tx,businessId,plan);
  const replaced=switching?await tx.manualSubscriptionPayment.findMany({where:{businessId,supersededAt:null,endsAt:{gt:now}},select:{id:true,planId:true}}):[];
  if(switching)await tx.manualSubscriptionPayment.updateMany({where:{id:{in:replaced.map(p=>p.id)}},data:{supersededAt:now}});
  const startsAt=!switching&&latest&&latest.endsAt>now?latest.endsAt:now,endsAt=upgrade?new Date(upgrade.endsAt):new Date(startsAt);
  if(!upgrade){
    const day=startsAt.getUTCDate();
    endsAt.setUTCDate(1);endsAt.setUTCMonth(endsAt.getUTCMonth()+(plan.interval==='YEAR'?12:1));
    const last=new Date(Date.UTC(endsAt.getUTCFullYear(),endsAt.getUTCMonth()+1,0)).getUTCDate();endsAt.setUTCDate(Math.min(day,last));
  }
  const row=await tx.manualSubscriptionPayment.create({data:{businessId,planId:plan.id,actorId:user.id,requestKey:input.requestKey,method:input.method,reference:input.reference,amountMinor,currency:plan.currency,paidAt:now,startsAt,endsAt}});
  await tx.billingAudit.create({data:{actorId:user.id,businessId,planId:plan.id,action:switching?'subscription.plan_changed':'subscription.manually_activated',changes:{...(input.approvalId?{approvalId:input.approvalId}:{}),replacedPayments:replaced,...(upgrade?.periods && {periods:upgrade.periods}),creditMinor:upgrade?.creditMinor??0,paymentId:row.id,method:row.method,reference:row.reference,amountMinor:row.amountMinor,currency:row.currency,startsAt:startsAt.toISOString(),endsAt:endsAt.toISOString()}}});
  return row;
 });}catch(error){if((error as {code?:string}).code==='P2002')throw new ApiError(409,'PAYMENT_CONFLICT','This payment reference has already been recorded');throw error;}
}

export async function activateProviderPayment(auth:AuthService,ctx:AuthContext,businessId:string,input:{revision:number;transactionId:string;confirmed:true}){
 return auth.transaction(async tx=>{
  const {user}=await requirePlatform(auth,tx,ctx);await lockCapacity(tx,businessId);
  const checkout=await tx.billingCheckout.findUnique({where:{businessId}}),business=await tx.business.findUnique({where:{id:businessId}});
  if(!checkout||!business)throw new ApiError(404,'NOT_FOUND','Checkout not found');
  if(business.suspendedAt||checkout.accessHold||checkout.reconciliationError)throw new ApiError(409,'PAYMENT_REVIEW_REQUIRED','Resolve the payment or access hold first');
  if(checkout.activatedTransaction===input.transactionId&&checkout.paidTransaction===input.transactionId)return {ok:true};
  if(checkout.revision!==input.revision||checkout.paidTransaction!==input.transactionId)throw new ApiError(409,'REVISION_CONFLICT','Payment changed; reload');
  const receipt=await tx.billingReceipt.findUnique({where:{scope_transactionId:{scope:checkout.scope,transactionId:input.transactionId}}});
  if(!receipt||receipt.checkoutId!==checkout.id||!checkout.paidFrom||!checkout.paidUntil||checkout.paidUntil<=new Date()||!['ACTIVE','CANCELLED','SUSPENDED'].includes(checkout.providerStatus??''))throw new ApiError(409,'PAYMENT_REVIEW_REQUIRED','A verified current payment is required');
  const approval=await tx.paidApproval.findUnique({where:{businessId_planId:{businessId,planId:checkout.planId}}});
  if(approval?.status!=='APPROVED')throw new ApiError(409,'PAID_APPROVAL_REQUIRED','Approve the subscription request first');
  if(approval.paymentMethod && approval.paymentMethod!=='PAYPAL')throw new ApiError(409,'PAYMENT_METHOD_MISMATCH','PayPal requires a matching approval');
  const plan=await tx.billingPlan.findUniqueOrThrow({where:{id:checkout.planId}});
  await requirePlanCapacity(tx,businessId,plan);
  const updated=await tx.billingCheckout.updateMany({where:{id:checkout.id,revision:input.revision,paidTransaction:input.transactionId},data:{activatedTransaction:input.transactionId,revision:{increment:1}}});
  if(!updated.count)throw new ApiError(409,'REVISION_CONFLICT','Payment changed; reload');
  await tx.billingAudit.create({data:{actorId:user.id,businessId,planId:checkout.planId,action:'subscription.payment_activated',changes:{transactionId:input.transactionId,receiptId:receipt.id,paidUntil:checkout.paidUntil.toISOString()}}});return {ok:true};
 });
}
