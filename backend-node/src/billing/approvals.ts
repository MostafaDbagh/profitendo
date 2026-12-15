import {latestTerm,requirePaymentAmount,upgradeQuote} from './upgrade.js';
import {manualMethod, paymentDetailsSchema, readPaymentDetails, requirePaymentMethod, savePaymentDetails} from './payment-details.js';
import { Router } from 'express';
import { z } from 'zod';
import type { AuthService, Tx } from '../auth/service.js';
import { authHttp } from '../auth/http.js';
import { billingState, lockCapacity, requirePlanCapacity } from './entitlements.js';
import { requireBusiness } from '../businesses/access.js';
import { requireBillingOwner } from './access.js';
import { requirePlatform } from '../platform/service.js';
import { ApiError, validateBody } from '../errors.js';
export async function requirePaidApproval(tx:Tx,businessId:string,planId:string){
 const row=await tx.paidApproval.findUnique({where:{businessId_planId:{businessId,planId}}});
 if(row?.status!=='APPROVED')throw new ApiError(403,'PAID_APPROVAL_REQUIRED','Request administrator approval before paid checkout');
  if(row.paymentMethod && row.paymentMethod!=='PAYPAL')throw new ApiError(409,'PAYMENT_METHOD_MISMATCH','PayPal requires a matching approval');
}
const paging=z.object({page:z.coerce.number().int().min(1).max(10000).default(1),status:z.enum(['ALL','PENDING','APPROVED','REJECTED','CANCELLED']).default('ALL')}).strict();
export function approvalRouter(auth:AuthService){
 const router=Router(),{origin,attach,full,csrf,ctx}=authHttp(auth);
 router.use(origin,attach,full);router.use((req,res,next)=>{res.setHeader('Cache-Control','no-store');if(req.method==='GET')next();else csrf(req,res,next);});
 for(const k of ['businessId','id'])router.param(k,(_q,_s,next,id)=>{if(!z.uuid().safeParse(id).success)return next(new ApiError(400,'INVALID_ID','Invalid ID'));next();});
 router.patch('/payment-details',validateBody(paymentDetailsSchema),async(req,res)=>res.json(await auth.transaction(async tx=>{
  const {user}=await requirePlatform(auth,tx,ctx(res));
  return savePaymentDetails(tx,user.id,req.body);
 })));
 router.get('/businesses/:businessId/approvals',async(req,res)=>res.json(await auth.transaction(async tx=>{
  const businessId=String(req.params.businessId);await requireBillingOwner(auth,tx,ctx(res),businessId);
  const query = paging.pick({page:true}).safeParse(req.query);
  if (!query.success) throw new ApiError(422,'VALIDATION_ERROR','Invalid query');
  const paginated = req.query.page !== undefined;
  const page = query.data.page;
  const pageSize = 25;
  const include = {plan:true,requestedPlan:true} as const;
  const rows = await tx.paidApproval.findMany({
    where:{businessId}, include, orderBy:[{createdAt:'desc'},{id:'desc'}],
    ...(paginated && {skip:(page-1)*pageSize,take:pageSize}),
  });
  const items = rows.map(({requestedPlan,...row})=>({...row,plan:requestedPlan??row.plan}));
  if (!paginated) return items;
  const total = page===1 && items.length<pageSize ? items.length : await tx.paidApproval.count({where:{businessId}});
  const current = items.find(row=>row.status==='PENDING');
  let pending = current ?? null;
  if (!current && total>items.length) {
    const row=await tx.paidApproval.findFirst({where:{businessId,status:'PENDING'},include,orderBy:[{createdAt:'desc'},{id:'desc'}]});
    if(row) pending={...row,plan:row.requestedPlan??row.plan};
  }
  return {page,pageSize,total,items,pending,paymentDetails:await readPaymentDetails(tx)};
 })));
 router.post('/businesses/:businessId/approvals',validateBody(z.union([z.object({planId:z.uuid()}).strict(),z.object({planId:z.uuid().optional(),planRevision:z.number().int().nonnegative().optional(),expectedAmountMinor:z.number().int().positive().optional(),expectedPaymentId:z.uuid().optional(),method:manualMethod,detailsRevision:z.number().int().nonnegative().optional()}).strict()])),async(req,res)=>{
  const businessId=String(req.params.businessId);await auth.limit('paid-requests',ctx(res).user.id,10,3600);
  res.status(201).json(await auth.transaction(async tx=>{
   if(req.body.method){
    await requireBillingOwner(auth,tx,ctx(res),businessId);
    await lockCapacity(tx,businessId);
    const business=await tx.business.findUniqueOrThrow({where:{id:businessId}});
    if(business.subscriptionBlocked)throw new ApiError(403,'FORBIDDEN','Subscription requests are blocked');
    const pending=await tx.paidApproval.findFirst({where:{businessId,status:'PENDING'}});
    const requestedPlanId=req.body.planId??null;
    if(pending){
     if(pending.paymentMethod!==req.body.method)throw new ApiError(409,'REVISION_CONFLICT','Review the pending payment method');
     if(requestedPlanId && requestedPlanId!==(pending.requestedPlanId??pending.planId))throw new ApiError(409,'REVISION_CONFLICT','Another plan request is pending');
     return pending;
    }
    const term=await latestTerm(tx,businessId);
    let upgrade=null;
    if(requestedPlanId){
     const plan=await tx.billingPlan.findFirst({where:{id:requestedPlanId,published:true,priceMinor:{gt:0}}});
     if(!plan)throw new ApiError(409,'PLAN_UNAVAILABLE','Choose a published paid plan');
     upgrade=upgradeQuote(term,plan,new Date());
     if(upgrade)requirePaymentAmount(upgrade.amountMinor);
     await requirePlanCapacity(tx,businessId,plan);
     if(((upgrade || req.body.expectedAmountMinor!==undefined) && req.body.expectedAmountMinor!==(upgrade?.amountMinor??plan.priceMinor)) ||
        req.body.expectedPaymentId!==upgrade?.paymentId)
      throw new ApiError(409,'REVISION_CONFLICT','The upgrade changed. Review the current amount.');
     if(req.body.planRevision!==undefined && req.body.planRevision!==plan.revision)throw new ApiError(409,'REVISION_CONFLICT','Plan terms changed; refresh before submitting');
    }else if(await tx.billingPlan.findFirst({where:{published:true,priceMinor:{gt:0}},select:{id:true}})){
     throw new ApiError(422,'PLAN_REQUIRED','Choose a subscription plan');
    }
    await requirePaymentMethod(tx,req.body.method,req.body.detailsRevision);
    const renewal=await tx.manualSubscriptionPayment.findFirst({where:{businessId},select:{id:true}});
    const provider=await tx.billingCheckout.findUnique({where:{businessId},select:{paidUntil:true}});
    const kind=renewal||provider?.paidUntil?'RENEW':'SUBSCRIBE';
    const created=await tx.paidApproval.createMany({data:{businessId,kind,requestedPlanId,...(upgrade&&{upgrade}),paymentMethod:req.body.method,requestedBy:ctx(res).user.id},skipDuplicates:true});
    const row=await tx.paidApproval.findFirstOrThrow({where:{businessId,kind:{not:null},status:'PENDING'}});
    if(!created.count)return row;
    await tx.billingAudit.create({data:{actorId:ctx(res).user.id,businessId,planId:requestedPlanId,action:'approval.requested',changes:{approvalId:row.id,kind:row.kind,...(upgrade&&{upgrade})}}});
    return row;
   }
   await requireBusiness(auth,tx,ctx(res),businessId,'billing.manage');
   const plan=await tx.billingPlan.findUnique({where:{id:req.body.planId}});
   if(!plan?.published||!plan.priceMinor)throw new ApiError(409,'PLAN_UNAVAILABLE','Choose a published paid plan');
   const where={businessId_planId:{businessId,planId:plan.id}},existing=await tx.paidApproval.findUnique({where});
   if(existing&&!['REJECTED','CANCELLED'].includes(existing.status))return existing;
   const row=await tx.paidApproval.upsert({where,create:{businessId,planId:plan.id,requestedBy:ctx(res).user.id},update:{status:'PENDING',reason:'',decidedAt:null,decidedBy:null,requestedBy:ctx(res).user.id,revision:{increment:1}}});
   await tx.billingAudit.create({data:{actorId:ctx(res).user.id,businessId,planId:plan.id,action:'approval.requested',changes:{approvalId:row.id}}});return row;
  }));
 });
 router.patch('/businesses/:businessId/approvals/:id/method',validateBody(z.object({method:manualMethod,detailsRevision:z.number().int().nonnegative().optional(),revision:z.number().int().nonnegative()}).strict()),async(req,res)=>res.json(await auth.transaction(async tx=>{
  const businessId=String(req.params.businessId),id=String(req.params.id);
  await requireBillingOwner(auth,tx,ctx(res),businessId);
  await lockCapacity(tx,businessId);
  const business=await tx.business.findUniqueOrThrow({where:{id:businessId},select:{subscriptionBlocked:true}});
  if(business.subscriptionBlocked)throw new ApiError(403,'FORBIDDEN','Subscription requests are blocked');
  const row=await tx.paidApproval.findFirst({where:{id,businessId,kind:{not:null}}});
  if(!row)throw new ApiError(404,'NOT_FOUND','Request not found');
  if(row.status!=='PENDING')throw new ApiError(409,'REVISION_CONFLICT','Request is no longer pending');
  if(row.paymentMethod===req.body.method)return {ok:true};
  await requirePaymentMethod(tx,req.body.method,req.body.detailsRevision);
  const changed=await tx.paidApproval.updateMany({where:{id,businessId,revision:req.body.revision,status:'PENDING'},data:{paymentMethod:req.body.method,instructions:'',revision:{increment:1}}});
  if(!changed.count)throw new ApiError(409,'REVISION_CONFLICT','Request changed; refresh before updating');
  await tx.billingAudit.create({data:{actorId:ctx(res).user.id,businessId,planId:row.requestedPlanId,action:'approval.method_changed',changes:{approvalId:id,method:req.body.method}}});
  return {ok:true};
 })));
 router.post('/businesses/:businessId/cancel-manual',validateBody(z.discriminatedUnion('kind',[
  z.object({kind:z.literal('request'),id:z.uuid(),revision:z.number().int().nonnegative()}).strict(),
  z.object({kind:z.literal('subscription'),id:z.uuid()}).strict()
 ])),async(req,res)=>res.json(await auth.transaction(async tx=>{
  const businessId=String(req.params.businessId),actorId=ctx(res).user.id;
  await requireBillingOwner(auth,tx,ctx(res),businessId);
  await lockCapacity(tx,businessId);
  if(req.body.kind==='request'){
   const row=await tx.paidApproval.findFirst({where:{id:req.body.id,businessId}});
   if(!row)throw new ApiError(404,'NOT_FOUND','Request not found');
   if(row.status==='CANCELLED')return {ok:true};
   const updated=await tx.paidApproval.updateMany({where:{id:row.id,businessId,revision:req.body.revision,status:'PENDING'},data:{status:'CANCELLED',decidedAt:new Date(),decidedBy:actorId,revision:{increment:1}}});
   if(!updated.count)throw new ApiError(409,'REVISION_CONFLICT','Request changed; refresh its status');
   await tx.billingAudit.create({data:{businessId,actorId,planId:row.requestedPlanId??row.planId,action:'approval.cancelled',changes:{approvalId:row.id}}});
  }else{
   const state=await billingState(tx,businessId);
   if(!state.active || state.manualTermId!==req.body.id)throw new ApiError(409,'REVISION_CONFLICT','Paid term changed; refresh its status');
   if(state.status==='CANCELLED_PAID')return {ok:true};
   if(await tx.paidApproval.count({where:{businessId,status:'PENDING'}}))throw new ApiError(409,'REVISION_CONFLICT','Resolve the pending request first');
   await tx.manualSubscriptionPayment.update({where:{id:req.body.id},data:{cancelledAt:new Date()}});
   await tx.billingAudit.create({data:{businessId,actorId,planId:state.subscription?.planId,action:'subscription.manually_cancelled',changes:{paymentId:req.body.id,paidUntil:state.paidUntil?.toISOString()}}});
  }
  return {ok:true};
 })));
 router.get('/approvals',async(req,res)=>{
  const p=paging.safeParse(req.query);if(!p.success)throw new ApiError(422,'VALIDATION_ERROR','Invalid query');const {page,status}=p.data;
  res.json(await auth.transaction(async tx=>{await requirePlatform(auth,tx,ctx(res));const where=status==='ALL'?{}:{status};
   const rows=await tx.paidApproval.findMany({where,skip:(page-1)*25,take:25,orderBy:[{createdAt:'desc'},{id:'desc'}],
    include:{plan:true,requestedPlan:true,business:{select:{name:true,suspendedAt:true,manualPayments:{where:{supersededAt:null},orderBy:{endsAt:'desc'},take:1,select:{id:true,planId:true,endsAt:true}}}}}});
   return {page,pageSize:25,paymentDetails:await readPaymentDetails(tx),total:await tx.paidApproval.count({where}),items:rows.map(({business,requestedPlan,...row})=>({...row,plan:requestedPlan??row.plan,businessName:business.name,suspendedAt:business.suspendedAt,currentPayment:business.manualPayments[0]??null}))};
  }));
 });
 router.patch('/approvals/:id/instructions',validateBody(z.object({revision:z.number().int().nonnegative(),instructions:z.string().trim().min(1).max(1000)}).strict()),async(req,res)=>res.json(await auth.transaction(async tx=>{
  const {user}=await requirePlatform(auth,tx,ctx(res));
  const id=String(req.params.id);
  const updated=await tx.paidApproval.updateMany({where:{id,revision:req.body.revision,status:'PENDING'},data:{instructions:req.body.instructions,revision:{increment:1}}});
  if(!updated.count)throw new ApiError(409,'REVISION_CONFLICT','Request changed; reload');
  const row=await tx.paidApproval.findUniqueOrThrow({where:{id}});
  await tx.billingAudit.create({data:{actorId:user.id,businessId:row.businessId,action:'approval.instructions',changes:{approvalId:id}}});
  return {ok:true};
 })));
 router.patch('/approvals/:id',validateBody(z.object({revision:z.number().int().nonnegative(),status:z.enum(['APPROVED','REJECTED']),reason:z.string().trim().min(5).max(500)}).strict()),async(req,res)=>res.json(await auth.transaction(async tx=>{
  await requirePlatform(auth,tx,ctx(res));const row=await tx.paidApproval.findUnique({where:{id:String(req.params.id)}});
  if(!row)throw new ApiError(404,'NOT_FOUND','Request not found');
  if(row.kind && req.body.status==='APPROVED')throw new ApiError(409,'PAYMENT_REVIEW_REQUIRED','Confirm payment to approve the request');
  if(row.status!=='PENDING'||row.revision!==req.body.revision)throw new ApiError(409,'REVISION_CONFLICT','Request changed; reload');
  const updated=await tx.paidApproval.updateMany({where:{id:row.id,status:'PENDING',revision:row.revision},data:{status:req.body.status,reason:req.body.reason,decidedBy:ctx(res).user.id,decidedAt:new Date(),revision:{increment:1}}});
  if(!updated.count)throw new ApiError(409,'REVISION_CONFLICT','Request changed; reload');
  await tx.billingAudit.create({data:{actorId:ctx(res).user.id,businessId:row.businessId,planId:row.planId,action:'approval.'+req.body.status.toLowerCase(),changes:{reason:req.body.reason,approvalId:row.id}}});return {ok:true};
 })));
 return router;
}
