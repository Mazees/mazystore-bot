import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Suppliers } from '../src/suppliers.js';
import { profileFrom, supplierTemplate } from '../src/supplier-profile.js';
import { storeRequest } from '../src/store-service.js';
import { decryptStock } from '../src/inventory.js';
import { supplierExampleProfile, supplierFields } from '../src/admin/supplier-workflow.js';

import { supplierPrices, listedPrice } from '../src/catalog-prices.js';
import { StoreApi } from '../src/api.js';
import { AutoPayment } from '../src/auto-payment.js';
import { PaymentExpiry } from '../src/payment-expiry.js';
import { supplierFieldHelp } from '../src/admin/supplier-help.js';

assert.doesNotThrow(()=>profileFrom(JSON.stringify(supplierExampleProfile)));
for (const [block,fields] of Object.entries(supplierFields)) {
  for (const name of Object.keys(fields)) assert.ok(supplierFieldHelp(block,name),name);
}

const sqlite=new DatabaseSync(':memory:');
const migrations=new URL('../worker/migrations/',import.meta.url);
for (const file of readdirSync(migrations).sort()) sqlite.exec(readFileSync(new URL(file,migrations),'utf8'));

const db={
  prepare(query) {
    return {
      bind(...params) {
        const statement=sqlite.prepare(query);
        const all=async()=>{
          if (statement.columns().length) return {results:statement.all(...params),meta:{changes:0}};
          return {results:[],meta:statement.run(...params)};
        };
        return {all,run:all,first:async()=>(await all()).results[0] ?? null};
      },
      all() {return this.bind().all();},
      first() {return this.bind().first();},
      run() {return this.bind().run();},
    };
  },
  async batch(statements) {
    sqlite.exec('BEGIN');
    try {
      const result=[];
      for (const statement of statements) result.push(await statement.all());
      sqlite.exec('COMMIT');
      return result;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  },
};
const call=(path,method='GET',body)=>storeRequest(db,path,method,body);
const key='41'.repeat(32);
const profile={
  name:'Dummy wallet',baseUrl:'https://supplier.example.com',apiKey:'fixture',
  balance:{method:'GET',path:'/wallet',amount:'data.balance'},
  catalog:{method:'GET',path:'/products',items:'data.items',sku:'code',name:'name',price:'unit',stock:'stock',unitFee:'fee'},
  purchase:{method:'POST',path:'/orders',body:{ref:'{{reference}}'},state:'status',id:'id',delivery:'items',success:'done',pending:'waiting',failed:'rejected'},
  status:{method:'GET',path:'/status?ref={{reference}}',state:'status',delivery:'items',success:'done',pending:'waiting',failed:'rejected'},
  orderFee:500,
};
assert.throws(()=>profileFrom(JSON.stringify({...profile,baseUrl:'https://127.0.0.1'})),/origin HTTPS/);

let balance=100000, purchases=0, checks=0, upstreamFailure=false, liveUnit=24000, catalogRequests=0;
const notifications=[];
const supplier=new Suppliers(db,key,async(_profile,step,params)=>{
  if (step.path==='/wallet') return {data:{balance}};
  if (step.path==='/products') {
    catalogRequests++;
    return {data:{items:[
      {code:'sku-1',name:'Varian pemasok',unit:liveUnit,fee:1000,stock:10},
      {code:'sku-2',name:'Varian lain',unit:liveUnit,fee:1000,stock:10},
    ]}};
  }
  assert.match(params.reference,/^MZ-/);
  if (step.path==='/orders') {
    purchases++;
    if (upstreamFailure) throw Error('Timeout after purchase');
    return {status:'done',id:'upstream-1',items:['hasil akun 1','hasil akun 2']};
  }
  checks++;
  return {status:'done',items:'hasil dari rekonsiliasi'};
});
await supplier.save('s1',JSON.stringify(profile));
await supplier.save('unused-fixture',JSON.stringify({...profile,name:'Unused supplier'}));
await assert.rejects(supplier.remove('unused-fixture',1),/sudah berubah/);
await supplier.remove('unused-fixture',0);
assert.equal(await supplier.get('unused-fixture'),null);
assert.equal((await supplier.get('s1')).payload.includes('fixture'),false);
const firstVariant='gpt-plus-private', secondVariant='gpt-plus-sharing';
await supplier.link(firstVariant,0,'s1','sku-1',5000);
await supplier.link(secondVariant,0,'s1','sku-2',5000);
await assert.rejects(supplier.remove('s1',0),/terhubung ke varian/);
const {variants}=await call('/catalog');
const v1=variants.find(v=>v.id===firstVariant);
const v2=variants.find(v=>v.id===secondVariant);
const quote1=await supplier.quote(v1,2);
const quote2=await supplier.quote(v2,2);
assert.equal(quote1.cost,50500);
assert.deepEqual((await supplier.catalogOptions('s1'))[0],{sku:'sku-1',name:'Varian pemasok',cost:25500});
const data=(variant,buyer,requestKey,supplierQuote)=>({
  key:requestKey,buyer,variantId:variant.id,quantity:2,qrisVersion:'test',
  expectedPrice:variant.price,expectedTotal:supplierQuote?.total,expectedTerms:variant.terms,expectedDeliveryMode:'manual',supplierQuote,
});
const requestsBefore=catalogRequests;
assert.equal(listedPrice(v1,await supplierPrices({suppliers:supplier},[v1,v2])),30500);
assert.equal(catalogRequests,requestsBefore+1);
liveUnit=25000;
assert.equal(listedPrice(v1,await supplierPrices({suppliers:supplier},[v1,v2])),31500);
assert.equal(sqlite.prepare('SELECT price FROM variants WHERE id=?').get(v1.id).price,v1.price);
const store=new StoreApi({dataKey:key});
store.db=db;
store.suppliers=supplier;
await assert.rejects(store.createOrder(data(v1,'tg:101','stale-price',quote1),v1),{code:'SUPPLIER_PRICE_CHANGED'});
liveUnit=24000;
const first=await call('/orders','POST',data(v1,'tg:101','first',quote1));
liveUnit=25000;
assert.equal(listedPrice(v1,await supplierPrices({suppliers:supplier},[v1])),31500);
assert.equal((await call('/orders/'+first.id)).total,60500);
liveUnit=24000;
assert.equal(first.total,60500);
assert.equal(first.unit_price,30000);
assert.equal(first.supplier_unit_cost,24000);
assert.equal(first.supplier_cost,50500);
assert.deepEqual(await supplier.viewBalance('s1'),{balance:100000,reserved:50500,available:49500});
await assert.rejects(call('/orders','POST',data(v2,'tg:102','second',quote2)),{code:'SUPPLIER_UNAVAILABLE'});
await assert.rejects(call('/orders','POST',data(v2,'tg:102','bypass',undefined)),{status:409});
assert.equal((await call('/orders','POST',data(v1,'tg:101','first',quote1))).id,first.id);
assert.equal(purchases,0);
sqlite.prepare("UPDATE orders SET created_at=datetime('now','-11 minutes') WHERE id=?").run(first.id);
await call('/orders/'+first.id+'/actions','POST',{key:'expire-one',actor:'admin',action:'expire_payment'});
assert.equal((await supplier.viewBalance('s1')).reserved,0);

const second=await call('/orders','POST',data(v2,'tg:102','second',quote2));
const notify=async(order,message)=>notifications.push({id:order.id,message});
for (const [action,actor] of [['done',second.buyer],['submit_proof',second.buyer],['approve','admin']]) {
  await call('/orders/'+second.id+'/actions','POST',{key:`second:${action}`,actor,action});
}
const processing=await call('/orders/'+second.id);
await supplier.prepare(processing,notify);
await supplier.prepare(processing,notify);
assert.equal(purchases,1);
const {parts}=await call('/deliveries/'+second.id);
assert.equal(parts.length,1);
assert.equal(JSON.parse(decryptStock(parts[0].payload,key)).segments[0].item,'hasil akun 1\n\nhasil akun 2');
await call('/deliveries/'+second.id,'POST',{mode:'start',part:0});
await call('/deliveries/'+second.id,'POST',{mode:'sent',waId:parts[0].wa_id});
assert.equal((await call('/deliveries/'+second.id,'POST',{mode:'finish'})).order.status,'completed');
assert.equal((await supplier.viewBalance('s1')).reserved,0);
await assert.rejects(call('/orders','POST',data(v1,'tg:103','stale',quote1)),{code:'SUPPLIER_UNAVAILABLE'});

const third=await call('/orders','POST',data(v1,'tg:103','third',await supplier.quote(v1,2)));
sqlite.prepare("UPDATE orders SET status='processing' WHERE id=?").run(third.id);
upstreamFailure=true;
await supplier.prepare(await call('/orders/'+third.id),notify);
assert.equal((await call('/orders/'+third.id)).supplier_state,'uncertain');
assert.equal((await supplier.viewBalance('s1')).reserved,50500);
await assert.rejects(call('/orders/'+third.id+'/actions','POST',{key:'refund-unknown',actor:'admin',action:'refund',reason:'Test'}),{status:409});
sqlite.prepare("UPDATE orders SET supplier_checked_at=datetime('now','-60 seconds') WHERE id=?").run(third.id);
await supplier.prepare(await call('/orders/'+third.id),notify);
assert.equal(purchases,2);
assert.equal(checks,1);
assert.equal((await call('/orders/'+third.id)).supplier_state,'delivered');

const fourth=await call('/orders','POST',data(v1,'tg:104','fourth',await supplier.quote(v1,2)));
await supplier.setMarkup(v1.id,v1.version,7000);
const repriced=(await call('/catalog')).variants.find(v=>v.id===v1.id);
assert.equal((await supplier.preview(repriced,2)).total,64500);
assert.equal((await call('/orders/'+fourth.id)).total,60500);

sqlite.prepare("UPDATE orders SET status='processing' WHERE id=?").run(fourth.id);
balance=50000;
await supplier.prepare(await call('/orders/'+fourth.id),notify);
assert.equal((await call('/orders/'+fourth.id)).supplier_state,'attention');
assert.equal(purchases,2);
await assert.rejects(supplier.quote(v1,2),{code:'SUPPLIER_UNAVAILABLE'});
const legacy=variants.find(v=>v.id==='gemini-plus-6bln');
sqlite.prepare('UPDATE variants SET ready=1 WHERE id=?').run(legacy.id);
const localOrder=await call('/orders','POST',data(legacy,'tg:105','local',undefined));
assert.equal(localOrder.supplier_id,null);
function nestedProfile(apiKey) {
  const result={
    state:'status',id:'order_id',success:'completed',pending:'processing',failed:'failed',
    delivery:'accounts',deliveryItem:'data',skipItem:'replaced',requireItemCount:true,
  };
  return {
    name:'Nested fixture',baseUrl:'https://nested.example.com',
    authHeader:'Authorization',authPrefix:'Bearer ',apiKey,maxQuantity:20,
    balance:{method:'GET',path:'/v1/me',amount:'balance'},
    catalog:{
      method:'GET',path:'/v1/products',items:'products',children:'variants',parentName:'name',
      sku:'variant_id',name:'name',price:'price',stock:'stock',
      tiers:'tiers',tierQuantity:'min_qty',tierPrice:'price',
    },
    purchase:{
      ...result,method:'POST',path:'/v1/order',
      body:{variant_id:'{{numericSku}}',qty:'{{quantity}}',max_price:'{{maxUnitPrice}}',ref:'{{reference}}'},
      replayOnMissingId:true,rejectedStatuses:[400,401,403,404,409],
    },
    status:{...result,method:'GET',path:'/v1/order/{{providerId}}'},
  };
}

const nested=profileFrom(JSON.stringify(nestedProfile('fixture')));
const upstreamBodies=[];
let upstreamCalls=0;
let statusCalls=0;
let mode='timeout';
const nestedSupplier=new Suppliers(db,key,async(profile,step,params)=>{
  upstreamCalls++;
  const {url,payload}=supplierTemplate(profile,step,params);
  if (url.pathname==='/v1/me') return {balance:300000};
  if (url.pathname==='/v1/products') return {products:[{
    name:'Contoh',variants:[{variant_id:21,name:'1 Bulan',price:15000,stock:34,tiers:[{min_qty:5,price:13000}]}],
  }]};
  if (url.pathname==='/v1/order') {
    upstreamBodies.push(payload);
    if (mode==='timeout') {
      mode='processing';
      throw Error('Putus setelah supplier menerima permintaan');
    }
    if (mode==='reject') throw Object.assign(Error('Stok habis'),{upstreamStatus:409});
    return {order_id:'IY1301',status:'processing',duplicate:true};
  }
  assert.equal(url.pathname,'/v1/order/IY1301');
  statusCalls++;
  return {order_id:'IY1301',status:'completed',accounts:[
    {data:'Barang lama',replaced:true},
    ...Array.from({length:5},(_,i)=>({data:'Barang '+(i+1)})),
  ]};
});
assert.deepEqual(await nestedSupplier.testProfile(nested),{balance:300000,count:1});
assert.equal(upstreamCalls,2);
assert.equal(upstreamBodies.length,0);
await nestedSupplier.save('nested',JSON.stringify(nested));
await nestedSupplier.link(legacy.id,legacy.version,'nested','21',3000);
const linked=(await call('/catalog')).variants.find(item=>item.id===legacy.id);
assert.equal((await nestedSupplier.quote(linked,5)).cost,65000);
await assert.rejects(nestedSupplier.quote(linked,21),{code:'SUPPLIER_QUANTITY'});
const yOrder=await call('/orders','POST',{...data(linked,'tg:106','nested-order',await nestedSupplier.quote(linked,5)),quantity:5});
sqlite.prepare("UPDATE orders SET status='processing' WHERE id=?").run(yOrder.id);
const nextPoll=()=>sqlite.prepare("UPDATE orders SET supplier_checked_at=datetime('now','-60 seconds') WHERE id=?").run(yOrder.id);
await nestedSupplier.prepare(await call('/orders/'+yOrder.id),notify);
assert.equal((await call('/orders/'+yOrder.id)).supplier_state,'uncertain');
nextPoll();
await nestedSupplier.prepare(await call('/orders/'+yOrder.id),notify);
assert.deepEqual(JSON.parse(upstreamBodies[0]),{variant_id:21,qty:5,max_price:13000,ref:yOrder.id});
assert.equal(upstreamBodies[0],upstreamBodies[1]);
assert.equal((await call('/orders/'+yOrder.id)).supplier_ref,'IY1301');
nextPoll();
await nestedSupplier.prepare(await call('/orders/'+yOrder.id),notify);
assert.equal(upstreamBodies.length,2);
assert.equal(statusCalls,1);
const {parts:yParts}=await call('/deliveries/'+yOrder.id);
const delivery=JSON.parse(decryptStock(yParts[0].payload,key)).segments[0].item;
assert.match(delivery,/Barang 1\n\nBarang 2/);
assert.equal(delivery.includes('Barang lama'),false);
mode='reject';
const yFail=await call('/orders','POST',data(linked,'tg:107','nested-fail',await nestedSupplier.quote(linked,2)));
sqlite.prepare("UPDATE orders SET status='processing' WHERE id=?").run(yFail.id);
await nestedSupplier.prepare(await call('/orders/'+yFail.id),notify);
assert.equal((await call('/orders/'+yFail.id)).supplier_state,'attention');
assert.equal((await nestedSupplier.viewBalance('nested')).reserved,0);
const tokenProfile=profileFrom(JSON.stringify({
  ...profile,authHeader:undefined,
  prepare:[{method:'POST',path:'/session',bodyType:'form',body:{key:'{{apiKey}}'},capture:{token:'data.token'}}],
  balance:{...profile.balance,headers:{Authorization:'Bearer {{vars.token}}'},
    before:[{method:'GET',path:'/account',headers:{Authorization:'Bearer {{vars.token}}'},capture:{account:'id'}}],
    query:{account:'{{vars.account}}'}},
}));
const reads=[];
const chained=new Suppliers(db,key,async (profile,step,params)=>{
  const {url,payload,headers}=supplierTemplate(profile,step,params);
  reads.push(url.pathname);
  if (url.pathname==='/session') {
    assert.equal(payload,'key=fixture');
    assert.equal(headers['content-type'],'application/x-www-form-urlencoded');
    return {data:{token:'signed-token'}};
  }
  assert.equal(headers.authorization,'Bearer signed-token');
  if (url.pathname==='/account') return {id:'account &=1'};
  assert.equal(url.searchParams.get('account'),'account &=1');
  return {data:{balance:'45000'}};
});
assert.equal(await chained.readBalance(tokenProfile),45000);
assert.deepEqual(reads,['/session','/account','/wallet']);
assert.throws(()=>profileFrom(JSON.stringify({...nested,purchase:{...nested.purchase,body:{...nested.purchase.body,sku:'{{vars.token}}'}}})),/payload tetap sama/);
sqlite.exec('UPDATE payment_settings SET enabled=1');
balance=100000;
const paymentNotices=[];
const paymentTransport={config:{adminId:'tg:900'},text:async(...args)=>paymentNotices.push(args)};
const payment=new AutoPayment(store,paymentTransport,{adminId:'tg:900'});
const paymentExpiry=new PaymentExpiry(store,payment,paymentTransport,()=>{});
const newPayment=async buyer=>{
  const order=await store.createOrder(data(v2,buyer,'qr:'+buyer,await supplier.quote(v2,2)),v2);
  sqlite.prepare("INSERT INTO autogopay_payments(order_id,amount,state,transaction_id,provider_order_id,qr_string) VALUES (?,?,'pending',?,?,?)")
    .run(order.id,order.total,'txn:'+order.id,'provider:'+order.id,'fixture');
  return order;
};
const cancel=(order)=>payment.cancel(order,{action:'cancel',actor:order.buyer,key:'cancel:'+order.id,expectedVersion:order.version});

let cancelCalls=0;
payment.gateway={
  status:async()=>{throw Error('status offline');},
  cancel:async id=>{cancelCalls++;return {transaction_id:id,transaction_status:'cancel'};},
};
const direct=await newPayment('tg:201');
assert.equal((await cancel(direct)).status,'cancelled');
assert.equal(cancelCalls,1);

const delayed=await newPayment('tg:202');
payment.gateway.cancel=async()=>{throw Error('cancel offline');};
const pending=await cancel(delayed);
assert.equal(pending.status,'awaiting_payment');
assert.equal(pending.cancel_requested,1);
assert.equal((await payment.payment(delayed.id)).state,'pending');
assert.equal((await supplier.viewBalance('s1')).reserved,50500);
payment.gateway.status=async id=>({transaction_id:id,transaction_status:'pending'});
payment.gateway.cancel=async id=>({transaction_id:id,transaction_status:'cancel'});
await paymentExpiry.reconcileExpired();
assert.equal((await store.order(delayed.id)).status,'cancelled');
assert.equal((await store.order(delayed.id)).cancel_requested,0);
assert.equal((await supplier.viewBalance('s1')).reserved,0);
assert.equal(paymentNotices.some(([jid,text])=>jid===delayed.buyer && text.includes('Pembatalan QRIS terkonfirmasi')),true);

const settled=await newPayment('tg:203');
payment.gateway={
  status:async id=>({transaction_id:id,transaction_status:'settlement'}),
  cancel:async()=>{throw Error('settled transaction must not be cancelled');},
};
assert.equal((await cancel(settled)).status,'processing');
assert.equal((await store.order(settled.id)).cancel_requested,0);
console.log('Supplier checkout, shared balance, expiry, delivery, timeout reconciliation, nested profiles, chained requests, local orders, and QRIS cancellation passed.');

const {catalogEntries}=await import('../src/catalog-groups.js');
const group=await call('/catalog-groups','POST',{name:'Video & Editing',key:'catalog-group-video'});
const aiGroup=await call('/catalog-groups','POST',{name:'AI & Produktivitas',key:'catalog-group-ai'});
assert.deepEqual(await call('/catalog-groups','POST',{name:group.name,key:'catalog-group-video'}),group);
await assert.rejects(call('/catalog-groups','POST',{name:'video & editing',key:'duplicate-group'}),/sudah ada/);
const capcut=await call('/categories','POST',{name:'CapCut Group Test',key:'group-capcut-fixture',groupId:group.id});
const canva=await call('/categories','POST',{name:'Canva Group Test',key:'group-canva-fixture'});
await call('/variants','POST',{mode:'add',id:'v-group-fixture',categoryId:capcut.id,name:'30 DAY',terms:'Fixture',price:16000});
let catalog=await call('/catalog');
assert.deepEqual(catalogEntries(catalog.categories.filter(row=>[capcut.id,canva.id].includes(row.id)),catalog.groups)
  .map(row=>row.name),[aiGroup.name,canva.name,group.name]);
assert.deepEqual(catalogEntries(catalog.categories,catalog.groups,group.id).map(row=>row.id),[capcut.id]);
const moved=await call('/categories/'+canva.id,'POST',{mode:'group',groupId:group.id,expectedVersion:canva.version});
assert.equal(moved.group_id,group.id);
await assert.rejects(call('/categories/'+canva.id,'POST',{mode:'group',groupId:null,expectedVersion:canva.version}),/berubah/);
const detached=await call('/categories/'+canva.id,'POST',{mode:'group',groupId:null,expectedVersion:moved.version});
assert.equal(detached.group_id,null);
const renamed=await call('/catalog-groups/'+group.id,'POST',{mode:'rename',name:'Studio Video',expectedVersion:group.version});
await assert.rejects(call('/catalog-groups/'+group.id,'POST',{mode:'delete',expectedVersion:group.version}),/berubah/);
await call('/catalog-groups/'+group.id,'POST',{mode:'delete',expectedVersion:renamed.version});
catalog=await call('/catalog');
assert.equal(catalog.categories.find(row=>row.id===capcut.id).group_id,null);
assert.equal(catalog.categories.find(row=>row.id===capcut.id).version,capcut.version+1);
assert(catalog.variants.some(row=>row.id==='v-group-fixture' && row.category_id===capcut.id));
console.log('Catalog groups: alphabetical peers, assignment, concurrency and non-destructive deletion passed.');
const templateVariant=(await call('/catalog')).variants.find(v=>v.supplier_id);
const changedTemplate=await call('/variants','POST',{id:templateVariant.id,mode:'delivery_template',value:'{item}\nTerima kasih membeli {produk}',expectedVersion:templateVariant.version});
assert.equal(changedTemplate.delivery_template,'{item}\nTerima kasih membeli {produk}');
await assert.rejects(call('/variants','POST',{id:templateVariant.id,mode:'delivery_template',value:'{item} {item}',expectedVersion:changedTemplate.version}),/maksimal satu/);
await assert.rejects(call('/variants','POST',{id:templateVariant.id,mode:'delivery_template',value:'{tidak_ada}',expectedVersion:changedTemplate.version}),/Placeholder/);
const plainVariant=(await call('/catalog')).variants.find(v=>!v.supplier_id);
await assert.rejects(call('/variants','POST',{id:plainVariant.id,mode:'delivery_template',value:'test',expectedVersion:plainVariant.version}),/hanya untuk varian supplier/);
await assert.rejects(call('/variants','POST',{id:templateVariant.id,mode:'delivery_template',value:'test',expectedVersion:templateVariant.version}),/berubah/);
const clearedTemplate=await call('/variants','POST',{id:templateVariant.id,mode:'delivery_template',value:'',expectedVersion:changedTemplate.version});
assert.equal(clearedTemplate.delivery_template,'');
console.log('Supplier-only delivery templates, validation, reset and version checks passed.');
sqlite.close();
