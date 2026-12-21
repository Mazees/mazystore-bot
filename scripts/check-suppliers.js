import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Suppliers } from '../src/suppliers.js';
import { profileFrom } from '../src/supplier-profile.js';
import { storeRequest } from '../src/store-service.js';
import { decryptStock } from '../src/inventory.js';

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

let balance=100000, purchases=0, checks=0, upstreamFailure=false;
const notifications=[];
const supplier=new Suppliers(db,key,async(_profile,step,params)=>{
  if (step.path==='/wallet') return {data:{balance}};
  if (step.path==='/products') return {data:{items:[
    {code:'sku-1',name:'Varian pemasok',unit:24000,fee:1000,stock:10},
    {code:'sku-2',name:'Varian lain',unit:24000,fee:1000,stock:10},
  ]}};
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
assert.equal((await supplier.get('s1')).payload.includes('fixture'),false);
const firstVariant='gpt-plus-private', secondVariant='gpt-plus-sharing';
await supplier.link(firstVariant,0,'s1','sku-1',26000);
await supplier.link(secondVariant,0,'s1','sku-2',26000);
const {variants}=await call('/catalog');
const v1=variants.find(v=>v.id===firstVariant);
const v2=variants.find(v=>v.id===secondVariant);
const quote1=await supplier.quote(v1,2);
const quote2=await supplier.quote(v2,2);
assert.equal(quote1.cost,50500);
const data=(variant,buyer,requestKey,supplierQuote)=>({
  key:requestKey,buyer,variantId:variant.id,quantity:2,qrisVersion:'test',
  expectedPrice:variant.price,expectedTerms:variant.terms,expectedDeliveryMode:'manual',supplierQuote,
});
const first=await call('/orders','POST',data(v1,'tg:101','first',quote1));
assert.equal(first.total,v1.price*2);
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
assert.match(decryptStock(parts[0].payload,key),/hasil akun 1\n\nhasil akun 2/);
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
console.log('Supplier checkout, shared balance, expiry, delivery, timeout reconciliation, and local orders passed.');
sqlite.close();
