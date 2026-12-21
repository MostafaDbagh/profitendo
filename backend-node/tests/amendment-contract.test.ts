import { describe, it, expect } from 'vitest';
import { amendmentSchema } from '../src/operations/amendments.js';

const valid = { revision: 1, documentDate: '2024-02-29', supplierReference: ' رقم ١ ',
  notes: '  Reviewed  ', reason: '  تاريخ المورد  ', confirm: true };

describe('completed purchase correction contract', () => {
  it('preserves a real leap day and trims Arabic and English text', () => {
    expect(amendmentSchema.parse(valid)).toEqual({
      ...valid, supplierReference:'رقم ١', notes:'Reviewed', reason:'تاريخ المورد',
    });
  });
  it('allows clearing optional fields and accepts exact maximum lengths', () => {
    expect(amendmentSchema.parse({...valid, notes:' ', supplierReference:''})).toMatchObject({notes:'',supplierReference:''});
    expect(amendmentSchema.safeParse({...valid, reason:'a'.repeat(500), supplierReference:'x'.repeat(120),
      notes:'b'.repeat(2000)}).success).toBe(true);
  });
  it.each(['2025-02-29', '0000-01-01', '2026-04-31', '2026-01-01T23:00:00Z', '31/12/2026', ''])
    ('rejects invalid calendar date %s', documentDate => {
      expect(amendmentSchema.safeParse({...valid, documentDate}).success).toBe(false);
    });
  it.each(['supplierId','locationId','businessId','actorId','role','completedAt','status','lines',
    'discount','unitCost','paymentTerms','quantity','reference'])('rejects injected %s', key => {
    expect(amendmentSchema.safeParse({...valid,[key]:'forged'}).success).toBe(false);
  });
  it.each([{revision:-1},{revision:0.5},{revision:'1'},{confirm:false},{confirm:'true'},{reason:' \t\n'},
    {reason:'x'.repeat(501)},{notes:'x'.repeat(2001)},{supplierReference:'x'.repeat(121)}])
    ('rejects malformed values %#', patch => {
      expect(amendmentSchema.safeParse({...valid,...patch}).success).toBe(false);
    });
  it.each(Object.keys(valid))('requires explicit %s', key => {
    expect(amendmentSchema.safeParse({...valid,[key]:undefined}).success).toBe(false);
  });
});
