import assert from 'node:assert/strict';
import { validateSupplierDraft, readAgentFile, supplierProposalKey } from '../src/admin/supplier-ai-docs.js';
import { supplierExampleProfile, SupplierWorkflow } from '../src/admin/supplier-workflow.js';
import { adminAiTools } from '../src/admin-ai-tools.js';

const profile={...supplierExampleProfile,apiKey:''};
const sources=['openapi.yaml'];
const valid=validateSupplierDraft({profile,sources});
assert.equal(valid.profile.apiKey,'');
assert.deepEqual(valid.sources,sources);
assert.throws(()=>validateSupplierDraft({profile:{...profile,apiKey:'test-secret'},sources}),/apiKey/);
assert.throws(()=>validateSupplierDraft({profile:{...profile,balance:{...profile.balance,headers:{Authorization:'Bearer test-secret'}}},sources}),/kredensial/);
assert.throws(()=>validateSupplierDraft({profile:{...profile,balance:{...profile.balance,path:'/saldo?api_key=secret'}},sources}),/kredensial/);
assert.throws(()=>validateSupplierDraft({profile:{...profile,balance:{...profile.balance,path:'/saldo?sku={{unsupported}}'}},sources}),/Placeholder/);
assert.throws(()=>validateSupplierDraft({profile:{...profile,balance:{...profile.balance,other:'x'}},sources}),/tidak didukung/);
assert.throws(()=>validateSupplierDraft({profile:{...profile,balance:{...profile.balance,method:'POST',path:profile.purchase.path}},sources}),/endpoint POST pembelian/);

const data=new Map();
const local={authGet:key=>data.get(key),authSet:(key,value)=>data.set(key,value)};
const drafts=new SupplierWorkflow(local);
drafts.begin('1',valid.profile,valid.id,undefined,true);
assert.equal(drafts.get('1',valid.id).tested,false);
const tested=drafts.configured('1',valid.id);
drafts.markTested('1',valid.id,tested);
assert.equal(drafts.get('1',valid.id).tested,true);
drafts.replaceField('1',valid.id,'connection','apiKey','sample');
assert.equal(drafts.get('1',valid.id).tested,false);
assert.throws(()=>drafts.markTested('1',valid.id,tested),/berubah/);

const files={download:async()=>Buffer.from('openapi: 3.0.0')};
const part=await readAgentFile(files,{file_name:'openapi.yaml'},AbortSignal.timeout(1000));
assert.match(part.text,/openapi: 3.0.0/);
const fakePdf=await readAgentFile({download:async()=>Buffer.from('%PDF-fixture')},{file_name:'fixture.pdf'},AbortSignal.timeout(1000));
assert.equal(fakePdf.type,'input_file');
const sent=[];
const web=adminAiTools({admin:{local},config:{adminId:'tg:1'},client:{call:async(...args)=>sent.push(args)},
  transport:{client:{me:{username:'example_bot'}}},assistant:{}});
for(const name of ['ringkasan_toko','search_web','browser','read_file','draft_supplier'])assert(web.definitions.has(name));
assert.equal((await web.definitions.get('draft_supplier').execute({profile,sources})).status,'valid_belum_diuji');
assert.equal(sent[0][1].chat_id,'1');
const proposal=local.authGet(supplierProposalKey('tg:1'));
assert.match(sent[0][1].reply_markup.inline_keyboard[0][0].url,new RegExp(proposal.id+'$'));
const {searchWeb,searchReferences}=await import('../src/admin/web-search.js');
const signal=AbortSignal.timeout(1000);
const response=(data)=>new Response(JSON.stringify(data));
const results=await searchWeb({query:'UPN Jawa Timur'},signal,async url=>{
  assert.equal(url.hostname,'id.wikipedia.org');
  assert.equal(url.searchParams.get('q'),'UPN Jawa Timur');
  return response({pages:[{title:'UPN Jawa Timur',key:'UPN_Jawa_Timur',excerpt:'<mark>UPN</mark> Jawa Timur'}]});
});
assert.equal(results.results[0].summary,'UPN Jawa Timur');
const refs=await searchReferences({article:results.results[0].title},signal,async()=>response({query:{pages:[{extlinks:[
  {url:'https://example.com/source'},{url:'http://www.example.org/'},{url:'file:///private'},{url:'https://www.example.org/'},
]}]}}));
assert.deepEqual(refs.urls,['https://www.example.org/','https://example.com/source']);
console.log('Supplier draft validation, test invalidation, attachments, combined tools, and review link passed.');

const writes=[];
const current={id:'supplier-1',name:'Pemasok CapCut',revision:7};
const suppliers={
  list:async()=>[current],
  get:async id=>id===current.id?current:null,
  decode:()=>({...profile,apiKey:'private-dummy-key'}),
  catalogOptions:async()=>[{sku:'item-1',name:'CapCut · 30 Hari',cost:6000}],
  link:async(...args)=>writes.push(['link',...args]),
  setMarkup:async(...args)=>writes.push(['markup',...args]),
  save:async(...args)=>writes.push(['save',...args]),
  remove:async(...args)=>writes.push(['remove',...args]),
};
const api={suppliers,catalog:async()=>({
  variants:[{id:'v1',category_id:1,name:'1 MONTH',delivery_mode:'manual',version:4,supplier_id:current.id}],
  categories:[{id:1,name:'CAPCUT PRO'}],
})};
const defs=adminAiTools({admin:{local,api},config:{adminId:'tg:1'},client:{call:async(...args)=>sent.push(args)},
  transport:{client:{me:{username:'example_bot'}}},assistant:{}}).definitions;
assert(!JSON.stringify(await defs.get('list_suppliers').execute({supplierId:current.id})).includes('private-dummy-key'));
assert.equal((await defs.get('find_supplier_items').execute({supplierId:current.id,query:'capcut'})).items[0].cost,6000);
const tool=defs.get('manage_variant_supplier');
const link={action:'link',variantId:'v1',supplierId:current.id,sku:'item-1',markup:10000};
await assert.rejects(tool.execute(link,{}),/Konfirmasi/);
const approval=await tool.confirm(link);
assert.match(approval.text,/CAPCUT PRO › 1 MONTH.*Pemasok CapCut/);
assert.match(approval.text,/Rp6\.000.*Rp10\.000/);
await tool.execute(link,approval);
assert.deepEqual(writes.at(-1),['link','v1',4,current.id,'item-1',10000,7]);
for(const arg of [{action:'unlink',variantId:'v1'},{action:'markup',variantId:'v1',markup:0}]){
  await tool.execute(arg,await tool.confirm(arg));
}
assert.deepEqual(writes.at(-2),['link','v1',4,null,null,null]);
assert.deepEqual(writes.at(-1),['markup','v1',4,0]);
const manage=defs.get('manage_supplier');
const rename={action:'rename',supplierId:current.id,name:'Nama baru'};
await manage.execute(rename,await manage.confirm(rename));
assert.equal(JSON.parse(writes.at(-1)[2]).name,'Nama baru');
const remove={action:'delete',supplierId:current.id};
await manage.execute(remove,await manage.confirm(remove));
assert.deepEqual(writes.at(-1),['remove',current.id,7]);
await defs.get('draft_supplier').execute({profile,sources,supplierId:current.id});
assert.equal(local.authGet(supplierProposalKey('tg:1')).supplierId,current.id);
assert.equal(local.authGet(supplierProposalKey('tg:1')).revision,7);
assert.equal(local.authGet(supplierProposalKey('tg:1')).profile.apiKey,'');
const {variantDetails,money}=await import('../src/admin/render.js');
assert.deepEqual([0,1,500,16000,29930,1250000].map(money),['Rp0','Rp1','Rp500','Rp16.000','Rp29.930','Rp1.250.000']);
const {telegramMarkdown,telegramPlain}=await import('../src/ai-markdown.js');
assert.match(telegramPlain(telegramMarkdown(variantDetails({name:'1 MONTH',supplier_id:current.id},16000,71,current.name))[0]),/Supplier: Pemasok CapCut/);
console.log('Agent supplier lookup, approved catalog link, unlink, markup, rename, deletion and update draft passed.');

const liveVariant={id:'v1',category_id:1,name:'1 MONTH',delivery_mode:'manual',version:7,
  supplier_id:current.id,supplier_markup:10000,price:30000};
let quote;
let mutationResult=liveVariant;
const pricingTools=adminAiTools({admin:{api:{
  catalog:async()=>({variants:[liveVariant],categories:[{id:1,name:'CAPCUT PRO'}]}),
  variant:async({value})=>({...mutationResult,name:value,version:8}),
  suppliers:{previews:async rows=>{
    assert.equal(rows[0].id,liveVariant.id);
    if(quote instanceof Error)throw quote;
    return quote===undefined?new Map():new Map([[liveVariant.id,{total:quote}]]);
  }},
}}}).definitions;
const renameVariant={action:'name',variantId:'v1',name:'30 DAY'};
quote=16000;
assert.equal((await pricingTools.get('lihat_katalog').execute({query:'capcut'})).variants[0].price,16000);
const updated=await pricingTools.get('kelola_varian').execute(renameVariant,{});
assert.equal(updated.name,'30 DAY');
assert.equal(updated.price,16000);
assert.equal(updated.harga_tampil,'Rp16.000');
assert.equal(liveVariant.price,30000);
quote=undefined;
assert.equal((await pricingTools.get('kelola_varian').execute(renameVariant,{})).price,null);
quote=new Error('supplier offline');
assert.equal((await pricingTools.get('kelola_varian').execute(renameVariant,{})).price,null);
mutationResult={...liveVariant,supplier_id:null,supplier_markup:null};
assert.equal((await pricingTools.get('kelola_varian').execute(renameVariant,{})).price,30000);
console.log('Variant mutation returns live supplier price or unavailable, and preserves local pricing.');

const catalogCalls=[];
const category={id:6,name:'CAPCUT PRO',version:3,group_id:null};
const agentGroup={id:9,name:'Video & Editing',version:2};
const groupedTools=adminAiTools({admin:{local,api:{
  catalog:async()=>({categories:[category],variants:[],groups:[agentGroup]}),
  category:async args=>{catalogCalls.push(['addCatalog',args]);return category;},
  categoryAction:async (id,args)=>catalogCalls.push(['catalogAction',id,args]),
  catalogGroup:async args=>catalogCalls.push(['addGroup',args]),
  catalogGroupAction:async (id,args)=>catalogCalls.push(['groupAction',id,args]),
}}}).definitions;
const groupsTool=groupedTools.get('kelola_grup_katalog');
const catalogTool=groupedTools.get('kelola_katalog');
assert.deepEqual((await groupedTools.get('lihat_katalog').execute({query:'Video'})).groups,[agentGroup]);
await groupsTool.execute({action:'add',name:'AI & Produktivitas'},{key:'agent-group'});
await catalogTool.execute({action:'add',name:'CapCut',groupId:9},{key:'agent-catalog'});
const groupChange={action:'group',categoryId:6,groupId:9};
await assert.rejects(catalogTool.execute(groupChange,{}),/Konfirmasi/);
await catalogTool.execute(groupChange,await catalogTool.confirm(groupChange));
const groupDelete={action:'delete',groupId:9};
await groupsTool.execute(groupDelete,await groupsTool.confirm(groupDelete));
assert.deepEqual(catalogCalls[1][1],{name:'CAPCUT',key:'agent-catalog',groupId:9});
assert.deepEqual(catalogCalls[2],['catalogAction',6,{mode:'group',groupId:9,expectedVersion:3}]);
assert.deepEqual(catalogCalls[3],['groupAction',9,{mode:'delete',name:undefined,expectedVersion:2}]);
console.log('Agent catalog and group tools are available together and honor confirmation.');
let deliveryMutation;
const deliveryTools=adminAiTools({admin:{api:{
  catalog:async()=>({variants:[liveVariant],categories:[]}),
  variant:async args=>{deliveryMutation=args;return {...liveVariant,delivery_template:args.value};},
  suppliers:{previews:async()=>new Map()},
}}}).definitions;
const setDelivery={action:'delivery_template',variantId:'v1',delivery_template:'Terima kasih membeli {produk}'};
const confirmation=await deliveryTools.get('kelola_varian').confirm(setDelivery);
assert(confirmation.text.includes('Pesan Penyerahan'));
await deliveryTools.get('kelola_varian').execute(setDelivery,confirmation);
assert.equal(deliveryMutation.value,setDelivery.delivery_template);
assert.equal(deliveryMutation.mode,'delivery_template');
await deliveryTools.get('kelola_varian').execute({...setDelivery,delivery_template:''},confirmation);
assert.equal(deliveryMutation.value,'');
console.log('AI agent can set and reset supplier delivery captions with confirmation.');

const failedNotice=adminAiTools({admin:{local},config:{adminId:'tg:1'},client:{call:async()=>{throw new Error('Telegram unavailable');}},transport:{client:{me:{username:'example_bot'}}},assistant:{}}).definitions;
const savedDespiteNotice=await failedNotice.get('draft_supplier').execute({profile,sources});
assert.equal(savedDespiteNotice.status,'valid_belum_diuji');
assert.equal(savedDespiteNotice.noticeSent,false);
assert.equal(local.authGet(supplierProposalKey('tg:1')).id,savedDespiteNotice.draftId);
assert(savedDespiteNotice.reviewUrl.endsWith(savedDespiteNotice.draftId));
console.log('Supplier draft notifications normalize Telegram IDs and retain reviewable drafts after notification failures.');
