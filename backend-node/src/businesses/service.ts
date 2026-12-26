import { localDayStart, reportTimezone } from './date-range.js';
import { earlierBusinessDay } from '../reports/period.js';
import { countryCurrencies } from './countries.js';
import { customRole, customRoleCatalog, roleGrants } from './custom-roles.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AuthService, AuthContext, Tx } from '../auth/service.js';
import { billingState, planFeatures, requireMemberCapacity } from '../billing/entitlements.js';
import { ApiError } from '../errors.js';
import { ownerPinStatus, requireBusiness } from './access.js';
import { effectivePermissions, PERMISSIONS, permissionKeys, roleCatalog, type Permission } from './permissions.js';
export type Page = { page: number; pageSize: number };
export type BusinessPatch = { actionLabels?: Partial<Record<'ar' | 'en', Record<string, string>>>; revision: number; allowCashierPriceChanges?: boolean; countryCode?: string | null; salesTaxRate?: string; name?: string; baseCurrency?: string; timezone?: string; reportingTimezone?: string|null; dateFormat?: string; numberFormat?: string };
export type MemberPatch = { revision: number; customRoleId?: string | null; role?: 'OPERATIONS_MANAGER' | 'WAREHOUSE_STAFF' | 'SHOP_MANAGER' | 'CASHIER' | 'VIEWER'; permissionOverrides?: Partial<Record<Permission, boolean>>; active?: boolean };
const conflict = () => new ApiError(409, 'REVISION_CONFLICT', 'This record changed. Reload it before saving.');
const missing = () => new ApiError(404, 'NOT_FOUND', 'Record not found');
async function timezoneLocked(tx:Tx,business:{id:string;booksClosedThrough:string|null}){
  if(business.booksClosedThrough)return true;
  const id=business.id;
  const [row]=await tx.$queryRaw<{locked:boolean}[]>`
    SELECT EXISTS (SELECT FROM journal_entries WHERE business_id=${id}::uuid)
        OR EXISTS (SELECT FROM sale_payments WHERE business_id=${id}::uuid)
        OR EXISTS (SELECT FROM money_entries WHERE business_id=${id}::uuid)
        OR EXISTS (SELECT FROM cash_closes WHERE business_id=${id}::uuid) AS locked`;
  return row!.locked;
}
// Older accounts may have opening balances or drawer activity without a lock timestamp.
async function currencyLocked(tx: Tx, business: {id:string;currencyLockedAt:Date|null;booksClosedThrough:string|null;fifoStartedAt:Date|null}) {
  if (business.currencyLockedAt || business.booksClosedThrough || business.fifoStartedAt) return true;
  const id = business.id;
  const [row] = await tx.$queryRaw<{locked:boolean}[]>`
    SELECT EXISTS (SELECT 1 FROM journal_entries WHERE business_id=${id}::uuid)
        OR EXISTS (SELECT 1 FROM products WHERE business_id=${id}::uuid)
        OR EXISTS (SELECT 1 FROM money_entries WHERE business_id=${id}::uuid)
        OR EXISTS (SELECT 1 FROM sale_payments WHERE business_id=${id}::uuid)
        OR EXISTS (SELECT 1 FROM cash_closes WHERE business_id=${id}::uuid) AS locked`;
  return row!.locked;
}

export class BusinessService {
  constructor(readonly auth: AuthService) {}
  async setupStatus(ctx: AuthContext, businessId: string) {
    return this.auth.transaction(async tx => {
      const { membership } = await requireBusiness(this.auth, tx, ctx, businessId, 'business.view');
      // Only the owner has unrestricted visibility across all four setup steps.
      if (membership.role !== 'OWNER') throw new ApiError(403, 'FORBIDDEN', 'Owner access required');
      const [status] = await tx.$queryRaw<{ shop: boolean; products: boolean; stock: boolean; sale: boolean }[]>`
        SELECT EXISTS(SELECT FROM locations WHERE business_id=${businessId}::uuid
                        AND kind='SHOP' AND archived_at IS NULL) AS shop,
               EXISTS(SELECT FROM products WHERE business_id=${businessId}::uuid AND active) AS products,
               EXISTS(SELECT FROM purchase_documents WHERE business_id=${businessId}::uuid
                        AND kind='RECEIPT' AND status='COMPLETED') AS stock,
               EXISTS(SELECT FROM sales WHERE business_id=${businessId}::uuid AND status='COMPLETED') AS sale`;
      return status!;
    });
  }
  async list(ctx: AuthContext) {
    return this.auth.transaction(async tx => {
      const { user, session } = await this.auth.assertSession(tx, ctx);
      if (await this.auth.requiresMfa(tx, user) && !session.mfaVerified) throw new ApiError(403, 'MFA_REQUIRED', 'Complete MFA first');
      const rows = await tx.membership.findMany({ where: { userId: user.id, disabledAt: null, business: { suspendedAt: null } }, include: { business: true }, orderBy: { business: { name: 'asc' } } });
      return rows.map(row => ({ id: row.businessId, name: row.business.name, role: row.role,
        permissions: effectivePermissions(row.role, row.permissionOverrides) })).filter(row => row.permissions['business.view']);
    });
  }
  async get(ctx: AuthContext, businessId: string) {
    return this.auth.transaction(async tx => {
      const access = await requireBusiness(this.auth, tx, ctx, businessId, 'business.view');
      const state = await billingState(tx, businessId);
      const plan=state.subscription?.plan;
      const subscriptionAccess = { active: state.active, status: state.status, endsAt: state.subscription?.trialEndsAt ?? null, paid: !!state.paidUntil,
        features:planFeatures(plan?.tier,state.active),
        ...(access.membership.role==='OWNER'&&plan ? {plan:{name:plan.name,nameAr:plan.nameAr,tier:plan.tier,maxShops:plan.maxShops,maxMembers:plan.maxMembers,interval:plan.interval}}:{}) };
      return { subscriptionAccess, ownerPin: ownerPinStatus(access), business: { ...access.business, ...(access.permissions['business.edit'] && {currencyLocked:await currencyLocked(tx,access.business),timezoneLocked:await timezoneLocked(tx,access.business)}) }, ownerAsCashier: access.membership.role === 'OWNER' && access.membership.ownerAsCashier, hiddenTabs: access.membership.hiddenTabs, tabOrder: access.membership.tabOrder, membershipId: access.membership.id, role: access.membership.role, permissions: access.permissions };
    });
  }
  async preferences(ctx: AuthContext, businessId: string, hiddenTabs: string[], tabOrder?: string[], ownerAsCashier?: boolean) {
    return this.auth.transaction(async tx => {
      const { membership } = await requireBusiness(this.auth, tx, ctx, businessId, 'business.view');
      if (ownerAsCashier !== undefined && membership.role !== 'OWNER') throw new ApiError(403, 'FORBIDDEN', 'Only the business owner can enable owner cashier mode');
      const updated = await tx.membership.update({ where: { id: membership.id }, data: { ...(ownerAsCashier !== undefined ? { ownerAsCashier } : {}), hiddenTabs: [...new Set(hiddenTabs)], ...(tabOrder !== undefined ? { tabOrder } : {}) } });
      if (ownerAsCashier !== undefined && ownerAsCashier !== membership.ownerAsCashier) await tx.authAudit.create({ data: { userId: ctx.user.id, businessId, action: 'membership.owner_cashier_updated', targetId: membership.id, changes: { before: membership.ownerAsCashier, after: ownerAsCashier } } });
      return { ownerAsCashier: updated.ownerAsCashier, hiddenTabs: updated.hiddenTabs, tabOrder: updated.tabOrder };
    });
  }
  async update(ctx: AuthContext, businessId: string, patch: BusinessPatch) {
    return this.auth.transaction(async tx => {
      const { business } = await requireBusiness(this.auth, tx, ctx, businessId, 'business.edit');
      if (business.revision !== patch.revision) throw conflict();
      if(patch.timezone && patch.timezone!==business.timezone){
        await tx.$queryRaw`SELECT id FROM businesses WHERE id=${businessId}::uuid FOR UPDATE`;
        if(await timezoneLocked(tx,business))throw new ApiError(409,'TIMEZONE_LOCKED','Timezone is fixed after payment activity');
      }
      // Live reports use the business clock for every historical range. A
      // different effective clock could move transactions across a locked cutoff.
      if (business.booksClosedThrough && patch.reportingTimezone !== undefined &&
          (patch.reportingTimezone ?? business.timezone) !== reportTimezone(business)) {
        throw new ApiError(409, 'REPORT_TIMEZONE_LOCKED', 'Closed periods retain their reporting timezone');
      }
      for(const zone of [patch.timezone,patch.reportingTimezone]){
        if(!zone)continue;
        const [valid]=await tx.$queryRaw<{ok:boolean}[]>`SELECT EXISTS(SELECT FROM pg_timezone_names WHERE name=${zone}) AS ok`;
        if(!valid?.ok)throw new ApiError(422,'VALIDATION_ERROR','Invalid time zone');
      }
      const { revision, ...data } = patch;
      if (business.booksStartDay && patch.timezone && patch.timezone !== business.timezone &&
          !await localDayStart(tx, patch.timezone, business.booksStartDay)) {
        throw new ApiError(409, 'TIMEZONE_INVALID_LEDGER_START', 'The confirmed ledger start does not exist in this timezone');
      }
      if (business.booksStartDay && (patch.timezone || patch.reportingTimezone !== undefined) &&
          business.booksStartDay > earlierBusinessDay({ ...business, ...data }, new Date())) {
        throw new ApiError(409, 'TIMEZONE_BEFORE_LEDGER_START', 'Today would precede the confirmed ledger start');
      }
      const countryCode = patch.countryCode === undefined ? business.countryCode : patch.countryCode;
      if (countryCode === 'SY') data.salesTaxRate = '0';
      if (countryCode && ![countryCurrencies[countryCode], 'USD'].includes(patch.baseCurrency ?? business.baseCurrency)) {
        throw new ApiError(422, 'COUNTRY_CURRENCY_REQUIRED', 'Choose the local currency or USD');
      }
      if (patch.baseCurrency && patch.baseCurrency !== business.baseCurrency) {
        await tx.$queryRaw`SELECT id FROM businesses WHERE id=${businessId}::uuid FOR UPDATE`;
        if (await currencyLocked(tx, business)) {
          throw new ApiError(409,'CURRENCY_LOCKED','Currency is fixed after inventory or financial activity');
        }
      }
      const updated = await tx.business.updateMany({ where: { id: businessId, revision }, data: { ...data, ...(business.initialSetupPending && patch.countryCode && { initialSetupPending: false }), revision: { increment: 1 } } });
      if (!updated.count) throw conflict();
      const changes = Object.fromEntries(Object.entries(data).map(([key, after]) => [key, { before: business[key as keyof typeof data], after }]));
      await tx.authAudit.create({ data: { userId: ctx.user.id, businessId, action: 'business.updated', targetId: businessId, changes } });
      const saved=await tx.business.findUniqueOrThrow({where:{id:businessId}});
      return {...saved,timezoneLocked:await timezoneLocked(tx,saved)};
    });
  }
  async members(ctx: AuthContext, businessId: string, paging: Page) {
    return this.auth.transaction(async tx => {
      const { permissions, membership: actor } = await requireBusiness(this.auth, tx, ctx, businessId, 'team.view');
      const where = { businessId };
      const rows = await tx.membership.findMany({ where, skip: (paging.page - 1) * paging.pageSize, take: paging.pageSize, orderBy: { id: 'asc' },
        select: { locationAssignments: {select:{location:{select:{id:true,name:true,code:true,kind:true}}}}, id: true, role: true, customRoleId: true, customRole: { select: { name: true } }, disabledAt: true, revision: true, permissionOverrides: true, user: { select: { id: true, name: true, email: true, disabledAt: true } } } });
      return { ...paging, permissionKeys: permissions['team.manage'] ? permissionKeys.filter(key=>!PERMISSIONS[key].ownerOnly && (actor.role==='OWNER'||key!=='team.manage')) : [], roleDefaults: permissions['team.manage'] ? [...roleCatalog(), ...await customRoleCatalog(tx, businessId)] : [], total: await tx.membership.count({ where }), items: rows.map(row => ({
        canEdit: permissions['team.manage'] && row.role!=='OWNER' && (actor.role==='OWNER'||row.user.id!==ctx.user.id&&!effectivePermissions(row.role,row.permissionOverrides)['team.manage']),
        locations: row.locationAssignments.map(a=>a.location), allLocations: effectivePermissions(row.role,row.permissionOverrides)['locations.all'], id: row.id, userId: row.user.id, name: row.user.name, email: row.user.email, role: row.role, customRoleId: row.customRoleId, roleName: row.customRole?.name,
        active: !row.disabledAt, accountDisabled: !!row.user.disabledAt, revision: row.revision,
        // Only authorized permission administrators receive stored overrides.
        ...(permissions['team.manage'] ? { permissionOverrides: row.permissionOverrides, permissions: effectivePermissions(row.role, row.permissionOverrides) } : {}),
      })) };
    });
  }
  async updateMember(ctx: AuthContext, businessId: string, memberId: string, requestedPatch: MemberPatch) {
    return this.auth.transaction(async tx => {
      // Retries must resolve the original request, not a previously expanded role.
      let patch = requestedPatch;
      const actor = await requireBusiness(this.auth, tx, ctx, businessId, 'team.manage');
      const member = await tx.membership.findFirst({ where: { id: memberId, businessId }, include: { user: { select: { disabledAt: true } } } });
      if (!member) throw missing();
      if (member.role === 'OWNER') throw new ApiError(403, 'OWNER_PROTECTED', 'Owner membership cannot be changed here');
      // Resolve only within this tenant; never trust client-provided preset grants.
      const suppliedOverrides = patch.permissionOverrides;
      if (patch.customRoleId) {
        const selected = await customRole(tx, businessId, patch.customRoleId);
        patch = { ...patch, role: 'VIEWER', permissionOverrides: { ...roleGrants(selected.permissions), ...suppliedOverrides } };
        if (actor.membership.role !== 'OWNER' && patch.permissionOverrides?.['team.manage']) throw new ApiError(403, 'FORBIDDEN', 'Only owners may delegate administrators');
      }
      if(actor.membership.role!=='OWNER'){
        const before=effectivePermissions(member.role,member.permissionOverrides);
        if(member.userId===ctx.user.id||before['team.manage']||suppliedOverrides?.['team.manage']!==undefined)throw new ApiError(403,'FORBIDDEN','Only the owner may change delegated administrators');
        const after=effectivePermissions(patch.role??member.role,patch.permissionOverrides??(patch.role?{}:member.permissionOverrides));
        if(permissionKeys.some(key=>after[key]&&!actor.permissions[key]&&(!before[key]||patch.active&&member.disabledAt)))throw new ApiError(403,'FORBIDDEN','Cannot grant permissions beyond your own access');
      }
      if (member.revision !== patch.revision) throw conflict();
      if (patch.active && member.user.disabledAt) throw new ApiError(409, 'ACCOUNT_DISABLED', 'The platform account is disabled');
      if (patch.active && member.disabledAt) await requireMemberCapacity(tx, businessId);
      const data: Prisma.MembershipUncheckedUpdateManyInput = { revision: { increment: 1 } };
      if (patch.role) data.role = patch.role;
      if (patch.customRoleId !== undefined) data.customRoleId = patch.customRoleId;
      else if (patch.role) data.customRoleId = null;
      // Changing role resets prior overrides unless the caller explicitly supplies new ones.
      if (patch.permissionOverrides !== undefined) data.permissionOverrides = patch.permissionOverrides;
      else if (patch.role) data.permissionOverrides = {};
      if (patch.active !== undefined) data.disabledAt = patch.active ? null : new Date();
      const result = await tx.membership.updateMany({ where: { id: memberId, businessId, revision: patch.revision }, data });
      if (!result.count) throw conflict();
      const after = await tx.membership.findUniqueOrThrow({ where: { id: memberId } });
      await tx.authUser.update({ where: { id: member.userId }, data: { securityVersion: { increment: 1 } } });
      await tx.authSession.deleteMany({ where: { userId: member.userId } });
      if (patch.active === false) {
        await tx.invitation.updateMany({ where: { businessId, invitedBy: member.userId, usedAt: null, revokedAt: null }, data: { revokedAt: new Date(), initialPasswordHash: null } });
      }
      await tx.authAudit.create({ data: { userId: ctx.user.id, businessId, action: 'membership.updated', targetId: memberId,
        changes: { before: { customRoleId: member.customRoleId, role: member.role, active: !member.disabledAt, permissionOverrides: member.permissionOverrides }, after: { customRoleId: after.customRoleId, role: after.role, active: !after.disabledAt, permissionOverrides: after.permissionOverrides } } } });
      return { id: after.id, customRoleId: after.customRoleId, role: after.role, active: !after.disabledAt, revision: after.revision, permissionOverrides: after.permissionOverrides, permissions: effectivePermissions(after.role, after.permissionOverrides) };
    });
  }
  async roles(ctx: AuthContext, businessId: string) {
    return this.auth.transaction(async tx => {
      const actor = await requireBusiness(this.auth, tx, ctx, businessId, 'roles.view');
      return { permissions: PERMISSIONS, roles: [...roleCatalog(), ...await customRoleCatalog(tx, businessId)],
        canCreate: actor.permissions['team.manage'],
        grantableKeys: permissionKeys.filter(key => !PERMISSIONS[key].ownerOnly && actor.permissions[key] && (actor.membership.role === 'OWNER' || key !== 'team.manage')) };

    });
  }
  async createRole(ctx: AuthContext, businessId: string, input: { name: string; permissions: Partial<Record<Permission, boolean>> }) {
    return this.auth.transaction(async tx => {
      const actor = await requireBusiness(this.auth, tx, ctx, businessId, 'team.manage');
      const name = input.name.normalize('NFKC').trim().replace(/\s+/gu, ' '), nameKey = name.toLowerCase();
      if (name.length < 2 || name.length > 80) throw new ApiError(422, 'VALIDATION_ERROR', 'Enter a role name between 2 and 80 characters');
      if (Object.keys(input.permissions).some(key => !permissionKeys.includes(key as Permission) || PERMISSIONS[key as Permission].ownerOnly)) throw new ApiError(422, 'VALIDATION_ERROR', 'Invalid permission');
      const grants = Object.fromEntries(permissionKeys.filter(key => !PERMISSIONS[key].ownerOnly).map(key => [key, key === 'business.view' || input.permissions[key] === true])) as Partial<Record<Permission, boolean>>;
      if (permissionKeys.some(key => grants[key] && (!actor.permissions[key] || key === 'team.manage' && actor.membership.role !== 'OWNER'))) throw new ApiError(403, 'FORBIDDEN', 'Cannot grant permissions beyond your own access');
      // Serialize duplicate checks and resource bounds per tenant.
      await tx.$queryRaw`SELECT id FROM businesses WHERE id=${businessId}::uuid FOR UPDATE`;
      if (await tx.businessRole.findUnique({ where: { businessId_nameKey: { businessId, nameKey } } })) throw new ApiError(409, 'ROLE_NAME_EXISTS', 'A role with this name already exists');
      if (await tx.businessRole.count({ where: { businessId } }) >= 100) throw new ApiError(409, 'ROLE_LIMIT_REACHED', 'Custom role limit reached');
      const role = await tx.businessRole.create({ data: { businessId, name, nameKey, permissions: grants } });
      await tx.authAudit.create({ data: { userId: ctx.user.id, businessId, action: 'role.created', targetId: role.id, changes: { name, permissions: grants } } });
      return { role: role.id, name: role.name, custom: true, permissions: effectivePermissions('VIEWER', role.permissions) };
    });
  }
  async invitations(ctx: AuthContext, businessId: string, paging: Page) {
    return this.auth.transaction(async tx => {
      await requireBusiness(this.auth, tx, ctx, businessId, 'invitations.manage');
      const where = { businessId };
      const items = await tx.invitation.findMany({ where, take: paging.pageSize, skip: (paging.page - 1) * paging.pageSize, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, name: true, email: true, role: true, customRoleId: true, customRole: { select: { name: true } }, invitedBy: true, createdAt: true, expiresAt: true, usedAt: true, revokedAt: true } });
      return { ...paging, total: await tx.invitation.count({ where }), items: items.map(row => ({ ...row, roleName: row.customRole?.name, status: row.usedAt ? 'accepted' : row.revokedAt ? 'revoked' : row.expiresAt <= new Date() ? 'expired' : 'pending' })) };
    });
  }
  async revokeInvitation(ctx: AuthContext, businessId: string, invitationId: string) {
    await this.auth.transaction(async tx => {
      await requireBusiness(this.auth, tx, ctx, businessId, 'invitations.manage');
      const row = await tx.invitation.findFirst({ where: { id: invitationId, businessId } });
      if (!row) throw missing();
      if (row.usedAt) throw new ApiError(409, 'INVITATION_USED', 'Invitation has already been accepted');
      if (row.revokedAt) return;
      await tx.invitation.update({ where: { id: invitationId }, data: { revokedAt: new Date(), initialPasswordHash: null } });
      await tx.authAudit.create({ data: { userId: ctx.user.id, businessId, action: 'invitation.revoked', targetId: invitationId } });
    });
  }
  async audit(ctx: AuthContext, businessId: string, paging: Page) {
    return this.auth.transaction(async tx => {
      const access = await requireBusiness(this.auth, tx, ctx, businessId, 'audit.view');
      const where = { businessId };
      const rows = await tx.authAudit.findMany({ where, take: paging.pageSize, skip: (paging.page - 1) * paging.pageSize, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, action: true, userId: true, targetId: true, changes: true, createdAt: true } });
      const actors = await tx.authUser.findMany({ where: { id: { in: rows.flatMap(row => row.userId ? [row.userId] : []) } }, select: { id: true, name: true } });
      const names = new Map(actors.map(user => [user.id, user.name]));
      // The FIFO approval holds costs and balances for every location. Its
      // snapshot has the same owner and PIN restrictions as the FIFO review.
      const pin = ownerPinStatus(access);
      const showFifoApproval = access.permissions['migration.manage'] &&
        (!pin.enabled || (pin.unlockedUntil?.getTime() ?? 0) > Date.now());
      return { ...paging, total: await tx.authAudit.count({ where }), items: rows.map(row => ({
        ...row,
        changes: row.action === 'inventory.fifo_activated' && !showFifoApproval ? null : row.changes,
        actorName: row.userId ? names.get(row.userId) ?? null : null,
      })) };
    });
  }
}
