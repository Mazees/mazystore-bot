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
  transport:{client:{me:{username:'example_bot'}}},assistant:{},web:true});
assert.deepEqual([...web.definitions.keys()],['browser','read_file','draft_supplier']);
assert.equal((await web.definitions.get('draft_supplier').execute({profile,sources})).status,'valid_belum_diuji');
const proposal=local.authGet(supplierProposalKey('1'));
assert.match(sent[0][1].reply_markup.inline_keyboard[0][0].url,new RegExp(proposal.id+'$'));
console.log('Supplier draft validation, test invalidation, attachments, isolated tools, and review link passed.');
