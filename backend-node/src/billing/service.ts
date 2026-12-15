import {latestTerm,withUpgradeQuotes} from './upgrade.js';
import { withCards, saveCard } from './cards.js';
import type { AuthContext, AuthService, Tx } from '../auth/service.js';
import { ApiError } from '../errors.js';
import { requireBusiness } from '../businesses/access.js';
import { requirePlatform } from '../platform/service.js';
import { billingState, lockCapacity, memberUsage } from './entitlements.js';
import { requireBillingOwner } from './access.js';
import { emailConfigured } from '../auth/mail-settings.js';
export type PlanInput = { code: string; name: string; nameAr: string; priceMinor: number | null; currency: string; interval: string; trialDays: number; maxMembers: number; maxWarehouses: number; maxShops: number; tier?: string | null };
async function createTrial(tx: Tx, actorId: string, businessId: string, plan: { id: string; trialDays: number }, automatic = false) {
  const start = new Date();
  const end = new Date(start.getTime() + plan.trialDays * 86400000);
  const data = { businessId, planId: plan.id, trialStartedAt: start, trialEndsAt: end };
  if (automatic) {
    const { count } = await tx.businessSubscription.createMany({ data, skipDuplicates: true });
    if (!count) return;
  } else {
    await tx.businessSubscription.create({ data });
  }
  await tx.billingAudit.create({
    data: { actorId, businessId, planId: plan.id, action: 'trial.started', changes: { trialDays: plan.trialDays, endsAt: end.toISOString() } },
  });
  return { status: 'TRIAL', trialEndsAt: end };
}

export class BillingService {
  constructor(readonly auth: AuthService) {}
  async publicPlans() {
    const plans = await this.auth.db.billingPlan.findMany({
      where:{published:true,archivedAt:null,tier:{not:null},priceMinor:{not:null}},
      select:{tier:true,name:true,nameAr:true,priceMinor:true,currency:true,interval:true,maxShops:true,maxMembers:true},
      orderBy:[{priceMinor:'asc'},{id:'asc'}],
    });
    return {plans:await withCards(this.auth.db,plans),availability:this.serviceAvailability()};
  }
  private serviceAvailability() {
    return {email:emailConfigured(process.env)};
  }
  async startTrialsAfterSignIn(ctx: AuthContext) {
    if (this.auth.stage(ctx) !== 'authenticated') return;
    await this.auth.transaction(async tx => {
      const { user, session } = await this.auth.assertSession(tx, ctx);
      if (await this.auth.requiresMfa(tx, user) && !session.mfaVerified) return;
      const plan = await tx.billingPlan.findFirst({
        where: { published: true, priceMinor: null, trialDays: { gt: 0 } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      if (!plan) return;
      const memberships = await tx.membership.findMany({
        where: { userId: user.id, role: 'OWNER', disabledAt: null, business: { suspendedAt: null } },
        select: { businessId: true },
        orderBy: { businessId: 'asc' },
      });
      for (const { businessId } of memberships) {
        await lockCapacity(tx, businessId);
        if ((await billingState(tx, businessId)).status === 'NOT_STARTED') {
          await createTrial(tx, user.id, businessId, plan, true);
        }
      }
    });
  }
  async ownerBusinesses(ctx: AuthContext) {
    return this.auth.transaction(async tx => {
      const { user, session } = await this.auth.assertSession(tx, ctx);
      if (await this.auth.requiresMfa(tx, user) && !session.mfaVerified) throw new ApiError(403, 'MFA_REQUIRED', 'Complete MFA first');
      const rows = await tx.membership.findMany({ where: { userId: user.id, role: 'OWNER', disabledAt: null },
        select: { business: { select: { id: true, name: true, timezone: true, suspendedAt: true } } }, orderBy: { business: { name: 'asc' } } });
      return rows.map(({business}) => ({ id: business.id, name: business.name, timezone: business.timezone, suspended: !!business.suspendedAt }));
    });
  }
  async ownerStatus(ctx: AuthContext, businessId: string) {
    return this.auth.transaction(async tx => {
      await requireBillingOwner(this.auth, tx, ctx, businessId);
      const { subscription, active, status, paidUntil, manualTermId } = await billingState(tx, businessId);
      const term=manualTermId ? await latestTerm(tx,businessId) : null;
      const hasPaidHistory = !!paidUntil || !!await tx.manualSubscriptionPayment.findFirst({where:{businessId},select:{id:true}});
      return { status, active, manualTermId, hasPaidHistory, checkoutAvailable: false, accessStatus: await tx.business.findUniqueOrThrow({where:{id:businessId},select:{subscriptionBlocked:true,suspendedAt:true}}), paidUntil, subscription, usage: await memberUsage(tx, businessId),
        locationUsage: { maxWarehouses: await tx.location.count({where:{businessId,kind:'WAREHOUSE',archivedAt:null}}), maxShops: await tx.location.count({where:{businessId,kind:'SHOP',archivedAt:null}}) },
        availability:this.serviceAvailability(),
        plans: withUpgradeQuotes(await withCards(tx, await tx.billingPlan.findMany({ where: { published: true }, orderBy: [{ priceMinor: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] })),term) };
    });
  }
  async startTrial(ctx: AuthContext, businessId: string, planId: string) {
    return this.auth.transaction(async tx => {
      await requireBusiness(this.auth, tx, ctx, businessId, 'billing.manage');
      await lockCapacity(tx, businessId);
      if (await tx.businessSubscription.findUnique({ where: { businessId } })) throw new ApiError(409, 'TRIAL_ALREADY_USED', 'This business has already started its trial');
      const plan = await tx.billingPlan.findUnique({ where: { id: planId } });
      if (!plan || !plan.published || plan.priceMinor !== null || plan.trialDays <= 0) throw new ApiError(409, 'PLAN_UNAVAILABLE', 'This plan is not available for trial');
      return createTrial(tx, ctx.user.id, businessId, plan);
    });
  }
  async editCard(ctx: AuthContext, id: string, input: Parameters<typeof saveCard>[3]) {
    return this.auth.transaction(async tx => {
      await requirePlatform(this.auth, tx, ctx);
      return saveCard(tx, ctx.user.id, id, input);
    });
  }
  async plans(ctx: AuthContext, page: number) {
    return this.auth.transaction(async tx => { await requirePlatform(this.auth, tx, ctx); return { paidCheckoutConfigured:false, page, pageSize: 25, total: await tx.billingPlan.count({where:{archivedAt:null}}), items: await withCards(tx, await tx.billingPlan.findMany({ where:{archivedAt:null}, take: 25, skip: (page - 1) * 25, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }), true) }; });
  }
  async createPlan(ctx: AuthContext, input: PlanInput) {
    try { return await this.auth.transaction(async tx => {
      await requirePlatform(this.auth, tx, ctx);
      if (await tx.billingPlan.findUnique({ where: { code: input.code } })) throw new ApiError(409, 'PLAN_CODE_EXISTS', 'Choose a unique plan code');
      const plan = await tx.billingPlan.create({ data: input });
      await tx.billingAudit.create({ data: { actorId: ctx.user.id, planId: plan.id, action: 'plan.created', changes: { ...input } } });
      return plan;
    }); } catch (error) {
      if ((error as { code?: string }).code === 'P2002') throw new ApiError(409, 'PLAN_CODE_EXISTS', 'Choose a unique plan code');
      throw error;
    }
  }
  async deletePlan(ctx:AuthContext,id:string,revision:number){
    return this.auth.transaction(async tx=>{
      await requirePlatform(this.auth,tx,ctx);
      const before=await tx.billingPlan.findUnique({where:{id}});
      if(!before)throw new ApiError(404,'NOT_FOUND','Plan not found');
      if(before.archivedAt)return {ok:true};
      const changed=await tx.billingPlan.updateMany({where:{id,revision,archivedAt:null},data:{archivedAt:new Date(),published:false,code:'archived-'+id,revision:{increment:1}}});
      if(!changed.count)throw new ApiError(409,'REVISION_CONFLICT','Reload before deleting');
      await tx.billingAudit.create({data:{actorId:ctx.user.id,planId:id,action:'plan.deleted',changes:{code:before.code,name:before.name}}});
      return {ok:true};
    });
  }
  async updateDraft(ctx:AuthContext,id:string,revision:number,input:PlanInput,editCatalog=false){
    try{return await this.auth.transaction(async tx=>{
      await requirePlatform(this.auth,tx,ctx);
      const before=await tx.billingPlan.findUnique({where:{id}});
      if(!before || before.archivedAt)throw new ApiError(404,'NOT_FOUND','Plan not found');
      if(before.revision!==revision)throw new ApiError(409,'REVISION_CONFLICT','Reload before saving');
      input={...input,tier:input.tier===undefined?before.tier:input.tier};
      if(input.tier && input.priceMinor===null)throw new ApiError(422,'VALIDATION_ERROR','Paid tiers require a price');
      if(before.published && input.priceMinor===null && !input.trialDays)throw new ApiError(409,'PLAN_UNAVAILABLE','A published trial requires a duration');
      const linked=await tx.businessSubscription.count({where:{planId:id}})||await tx.billingCheckout.count({where:{planId:id}})||await tx.paidApproval.count({where:{OR:[{planId:id},{requestedPlanId:id}]}})||await tx.manualSubscriptionPayment.count({where:{planId:id}});
      if(!editCatalog && (before.published||linked))throw new ApiError(409,'PLAN_IN_USE','Plan is already in use');
      if(linked){
        const retired=await tx.billingPlan.updateMany({where:{id,revision,archivedAt:null},data:{published:false,archivedAt:new Date(),code:'archived-'+id,revision:{increment:1}}});
        if(!retired.count)throw new ApiError(409,'REVISION_CONFLICT','Reload before saving');
        const replacement=await tx.billingPlan.create({data:{...input,published:before.published}});
        if (!before.tier && !replacement.tier) {
          await tx.billingCard.updateMany({where:{key:'plan:'+id},data:{key:'plan:'+replacement.id}});
        }
        await tx.billingAudit.create({data:{actorId:ctx.user.id,planId:replacement.id,action:'plan.updated',changes:{previousPlanId:id,before:Object.fromEntries(Object.keys(input).map(k=>[k,before[k as keyof PlanInput]])),after:{...input}}}});
        return replacement;
      }
      const changed=await tx.billingPlan.updateMany({where:{id,revision},data:{...input,revision:{increment:1}}});
      if(!changed.count)throw new ApiError(409,'REVISION_CONFLICT','Reload before saving');
      const old=Object.fromEntries(Object.keys(input).map(k=>[k,before[k as keyof PlanInput]]));
      await tx.billingAudit.create({data:{actorId:ctx.user.id,planId:id,action:'plan.updated',changes:{before:old,after:{...input}}}});
      return tx.billingPlan.findUniqueOrThrow({where:{id}});
    });}catch(e){if((e as {code?:string}).code==='P2002')throw new ApiError(409,'PLAN_CODE_EXISTS','Choose a unique plan code');throw e;}
  }
  async publishPlan(ctx: AuthContext, id: string, revision: number, published: boolean) {
    return this.auth.transaction(async tx => {
      await requirePlatform(this.auth, tx, ctx);
      const plan = await tx.billingPlan.findUnique({ where: { id } });
      if (!plan || plan.archivedAt) throw new ApiError(404, 'NOT_FOUND', 'Plan not found');
      if (plan.revision !== revision) throw new ApiError(409, 'REVISION_CONFLICT', 'Reload before saving');
      // Published paid plans support manually confirmed payments without a provider binding.
      if (published && plan.trialDays === 0 && plan.priceMinor === null) throw new ApiError(409, 'PLAN_UNAVAILABLE', 'A trial offer needs a trial duration');
      if (plan.published === published) return plan;
      const updated = await tx.billingPlan.updateMany({ where: { id, revision }, data: { published, revision: { increment: 1 } } });
      if (!updated.count) throw new ApiError(409, 'REVISION_CONFLICT', 'Reload before saving');
      await tx.billingAudit.create({ data: { actorId: ctx.user.id, planId: id, action: published ? 'plan.published' : 'plan.unpublished', changes: { before: plan.published, after: published } } });
      return tx.billingPlan.findUniqueOrThrow({ where: { id } });
    });
  }
  async audit(ctx: AuthContext, page: number) {
    return this.auth.transaction(async tx => {
      await requirePlatform(this.auth, tx, ctx);
      const items = await tx.billingAudit.findMany({ skip: (page - 1) * 25, take: 25, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
      const people = await tx.authUser.findMany({ where: { id: { in: items.map(row => row.actorId) } }, select: { id: true, name: true } });
      const plans = await tx.billingPlan.findMany({ where: { id: { in: items.flatMap(row => row.planId ? [row.planId] : []) } }, select: { id: true, name: true, nameAr: true } });
      const businesses=await tx.business.findMany({where:{id:{in:items.flatMap(r=>r.businessId?[r.businessId]:[])}},select:{id:true,name:true}});
      return { page, pageSize: 25, total: await tx.billingAudit.count(), items: items.map(row => ({ ...row, businessName:businesses.find(b=>b.id===row.businessId)?.name??null, actorName: people.find(p => p.id === row.actorId)?.name ?? null, planName: plans.find(p => p.id === row.planId)?.name ?? null, planNameAr: plans.find(p => p.id === row.planId)?.nameAr ?? null })) };
    });
  }
}
