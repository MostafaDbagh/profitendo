import {deleteProduct,deleteProductSchema} from './delete-product.js';
import {addReceiptProducts,receiptProductsSchema} from './receipt-products.js';
import {productInsights} from './insights.js';
import { mismatchQuery, movementMismatches, movementQuery, movementSearch, movementSearchQuery, productMovements } from './product-movements.js';
import { ReferenceService, referenceSchema } from './references.js';
import { PackService, packSchema, conversionSchema } from './packs.js';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { AuthService } from '../auth/service.js';
import { authHttp } from '../auth/http.js';
import { ApiError, validateBody } from '../errors.js';
import { CatalogueService } from './service.js';
import { positive } from '../operations/contracts.js';
import { barcode, productSchema, patchSchema, importMatchSchema } from './contracts.js';
const createProductSchema=productSchema.extend({
  unit:productSchema.shape.unit.default('PIECE'),
  sku:productSchema.shape.sku.optional(),
  clientKey:z.uuid().optional(),
  openingStock:z.object({locationId:z.uuid(),quantity:positive,confirm:z.literal(true)}).strict().optional(),
}).refine(input=>!input.openingStock || (input.active && !!input.clientKey));
export function catalogueRouter(auth:AuthService){
  const router=Router({mergeParams:true}),service=new CatalogueService(auth),{ctx,origin,attach,full,csrf}=authHttp(auth);
  const bid=(req:Request)=>String(req.params.businessId);
  const uuid=(value:unknown)=>{const id=z.string().uuid().safeParse(value);if(!id.success)throw new ApiError(400,'INVALID_ID','Invalid identifier');return id.data;};
  router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});router.use(origin,attach,full);
  router.use((req,res,next)=>req.method==='GET'?next():csrf(req,res,next));
  router.use((req,_res,next)=>{if(!z.string().uuid().safeParse(bid(req)).success)throw new ApiError(400,'INVALID_ID','Invalid business identifier');next();});
  router.param('productId',(_req,_res,next,id)=>{if(!z.string().uuid().safeParse(id).success)throw new ApiError(400,'INVALID_ID','Invalid product identifier');next();});
  router.get('/',async(req,res)=>{
    const q=z.object({page:z.coerce.number().int().min(1).max(10000).default(1),search:z.string().trim().max(160).optional(),state:z.enum(['active','inactive','all','deleted']).default('active')}).strict().safeParse(req.query);
    if(!q.success)throw new ApiError(422,'VALIDATION_ERROR','Invalid catalogue filters');res.json(await service.list(ctx(res),bid(req),q.data));
  });
  router.get('/insights',async(req,res)=>{const q=z.object({page:z.coerce.number().int().min(1).max(10000).default(1),search:z.string().trim().max(160).optional(),state:z.enum(['active','inactive','all']).default('active'),filter:z.enum(['all','low','top']).default('all'),lang:z.enum(['ar','en']).default('en'),export:z.enum(['true','false']).default('false').transform(v=>v==='true')}).strict().safeParse(req.query);if(!q.success)throw new ApiError(422,'VALIDATION_ERROR','Invalid filters');res.json(await productInsights(auth,ctx(res),bid(req),q.data));});
  router.post('/insights/export',validateBody(z.object({
    productIds:z.array(z.uuid()).min(1).max(10000),lang:z.enum(['ar','en']).default('en'),
  }).strict()),async(req,res)=>{
    const {productIds,lang}=req.body;
    res.json(await productInsights(auth,ctx(res),bid(req),{page:1,state:'all',filter:'all',export:true,lang,productIds}));
  });
  router.get('/barcode',async(req,res)=>{
    const q=z.object({value:barcode}).strict().safeParse(req.query);if(!q.success)throw new ApiError(422,'VALIDATION_ERROR','Invalid barcode');
    res.json(await service.get(ctx(res),bid(req),{barcode:q.data.value}));
  });
  router.post('/import-matches',validateBody(importMatchSchema),async(req,res)=>{
    res.json(await service.importMatches(ctx(res),bid(req),req.body.keys));
  });
  router.post('/receipt-items',validateBody(receiptProductsSchema),async(req,res)=>{
    res.json(await addReceiptProducts(auth,ctx(res),bid(req),req.body.items));
  });
  const references=new ReferenceService(auth);
  router.get('/references',async(req,res)=>res.json(await references.list(ctx(res),bid(req))));
  router.post('/references',validateBody(referenceSchema),async(req,res)=>res.status(201).json(await references.create(ctx(res),bid(req),req.body)));
  router.patch('/references/:referenceId',validateBody(z.object({revision:z.number().int().nonnegative(),active:z.boolean()}).strict()),async(req,res)=>{
    const id=uuid(req.params.referenceId);res.json(await references.state(ctx(res),bid(req),id,req.body.revision,req.body.active));
  });
  const packs=new PackService(auth);
  router.get('/movements/search', async (req,res) => {
    const query = movementSearchQuery.safeParse(req.query);
    if (!query.success) throw new ApiError(422,'VALIDATION_ERROR','Invalid movement product search');
    res.json(await movementSearch(auth,ctx(res),bid(req),query.data));
  });
  router.get('/movements/mismatches', async (req,res) => {
    const query = mismatchQuery.safeParse(req.query);
    if (!query.success) throw new ApiError(422,'VALIDATION_ERROR','Invalid reconciliation filters');
    res.json(await movementMismatches(auth,ctx(res),bid(req),query.data));
  });
  router.get('/:productId/movements', async (req,res) => {
    const query = movementQuery.safeParse(req.query);
    if (!query.success) throw new ApiError(422,'VALIDATION_ERROR','Invalid product movement filters');
    res.json(await productMovements(auth,ctx(res),bid(req),String(req.params.productId),query.data));
  });
  router.post('/:productId/packs/:packId/retire',validateBody(z.object({confirm:z.literal(true)}).strict()),async(req,res)=>res.json(await packs.retire(ctx(res),bid(req),String(req.params.productId),uuid(req.params.packId))));
  router.get('/:productId/packs',async(req,res)=>{res.json(await packs.list(ctx(res),bid(req),String(req.params.productId)));});
  router.post('/:productId/packs',validateBody(packSchema),async(req,res)=>{res.status(201).json(await packs.create(ctx(res),bid(req),String(req.params.productId),req.body));});
  router.post('/:productId/packs/:packId/convert',validateBody(conversionSchema),async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.packId);
    if(!id.success)throw new ApiError(400,'INVALID_ID','Invalid pack identifier');
    res.json(await packs.convert(ctx(res),bid(req),String(req.params.productId),id.data,req.body.quantity));
  });
  router.get('/:productId',async(req,res)=>{res.json(await service.get(ctx(res),bid(req),{id:String(req.params.productId)}));});
  router.post('/',validateBody(createProductSchema),async(req,res)=>{res.status(201).json(await service.create(ctx(res),bid(req),req.body));});
  router.delete('/:productId',validateBody(deleteProductSchema),async(req,res)=>{
    res.json(await deleteProduct(auth,ctx(res),bid(req),String(req.params.productId),req.body));
  });
  router.patch('/:productId',validateBody(patchSchema),async(req,res)=>{res.json(await service.update(ctx(res),bid(req),String(req.params.productId),req.body));});
  return router;
}
