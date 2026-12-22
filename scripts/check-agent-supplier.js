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
const web=adminAiTools({admin:{local},config:{adminId:'1'},client:{call:async(...args)=>sent.push(args)},
  transport:{client:{me:{username:'example_bot'}}},assistant:{}});
for(const name of ['ringkasan_toko','search_web','browser','read_file','draft_supplier'])assert(web.definitions.has(name));
assert.equal((await web.definitions.get('draft_supplier').execute({profile,sources})).status,'valid_belum_diuji');
const proposal=local.authGet(supplierProposalKey('1'));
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
