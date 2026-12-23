import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import DocumentEditor from './DocumentEditor';
import {LanguageProvider} from '../../context/LanguageContext';
import {operationsCopy} from './copy';
jest.mock('@/lib/quantity',()=>jest.requireActual('../../lib/quantity'),{virtual:true});
jest.mock('@/lib/utils',()=>jest.requireActual('../../lib/utils'),{virtual:true});
jest.mock('@/components/CopyableCode',()=>({__esModule:true,default:({children})=><span>{children}</span>}),{virtual:true});
jest.mock('react-router-dom',()=>({useNavigate:()=>()=>{}}),{virtual:true});
jest.mock('../ui/dialog',()=>({Dialog:({children})=><div role="dialog">{children}</div>,DialogContent:({children})=><div>{children}</div>,DialogTitle:({children})=><h2>{children}</h2>,DialogDescription:({children})=><p>{children}</p>}));
global.IS_REACT_ACT_ENVIRONMENT=true;
let host,root,api,done;
const product={id:'product',productId:'product',name:'Milk',sku:'MILK',unit:'PIECE',baseQuantity:'1',quantity:'1',unitCost:'3',purchasePrice:'3'};
const doc={id:'receipt',revision:0,locationId:'shop',locationName:'Shop',supplierId:'supplier',supplierName:'Supplier',documentDate:'2026-11-23',lines:[product]};
beforeEach(()=>{Object.defineProperty(window,'crypto',{configurable:true,value:{randomUUID:()=> 'test-uuid'}});host=document.createElement('div');document.body.append(host);root=createRoot(host);api=jest.fn(async()=>doc);done=jest.fn();});
afterEach(()=>{act(()=>root.unmount());host.remove();jest.restoreAllMocks();});
async function render(lang='en',permissions={},editorProps={}){localStorage.setItem('profitlens_lang',lang);await act(async()=>root.render(<LanguageProvider><DocumentEditor context={{business:{id:'business',baseCurrency:'USD'},permissions:{'catalogue.cost':true,'receiving.confirm':true,...permissions}}} api={api} c={key=>operationsCopy[lang][key]||key} lang={lang} kind="RECEIPT" document={doc} close={()=>{}} done={done} {...editorProps}/></LanguageProvider>));}
jest.mock('./SupplierSearch',()=>({onSelect})=><button type="button" onClick={()=>onSelect({id:'supplier'})}>Supplier</button>);
let mockPostStock;
jest.mock('./ReceiptCsv',()=>props=>{mockPostStock=props.postStock;return null;});
jest.mock('../business-v2/LocationChips',()=>function Location({onChange}){
 return <button type="button" onClick={()=>onChange({id:'shop'})}>Shop</button>;
});
beforeEach(async()=>{
 await render('ar',{}, {document:null});
 await act(async()=>[...host.querySelectorAll('button')].find(el=>el.textContent==='Shop').click());
 await expect(mockPostStock([product],'same-key')).rejects.toThrow('CREDIT_SUPPLIER_REQUIRED');
 expect(api).not.toHaveBeenCalled();
 await act(async()=>[...host.querySelectorAll('button')].find(el=>el.textContent==='Supplier').click());
});

test.each([['CASH',1],['CREDIT',1],['CASH',0]])('blocks credit import replay with terms %s and revision %i',async(paymentTerms,revision)=>{
 api.mockResolvedValue({...doc,status:'DRAFT',revision,paymentTerms});
 await expect(mockPostStock([product],'same-key')).rejects.toThrow('REVISION_CONFLICT');
 expect(api).toHaveBeenCalledWith(expect.stringMatching(/purchases$/),expect.objectContaining({body:expect.objectContaining({paymentTerms:'CREDIT'})}));
 expect(api).not.toHaveBeenCalledWith(expect.stringMatching(/status$/),expect.anything());
});

test.each(['DRAFT','COMPLETED'])('only posts an untouched credit import once (%s)',async status=>{
 api.mockResolvedValueOnce({...doc,status,paymentTerms:'CREDIT',revision:status==='DRAFT'?0:1})
  .mockResolvedValueOnce({status:'COMPLETED'});
 await act(async()=>mockPostStock([product],'same-key'));
 expect(api.mock.calls.filter(([path])=>path.endsWith('/status'))).toHaveLength(status==='DRAFT'?1:0);
});
