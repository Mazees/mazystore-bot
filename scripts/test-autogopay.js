import assert from 'node:assert/strict';
import { AutoGoPay, verifiedStatus } from '../src/autogopay.js';
const p={transaction_id:'tx1',provider_order_id:'order1',amount:1};
assert.equal(verifiedStatus({transaction_id:'tx1',transaction_status:'settlement'},p),'settlement');
assert.equal(verifiedStatus({transaction_id:'tx1',transaction_status:'settlement',amount:2},p),null);
assert.equal(verifiedStatus({transaction_id:'tx2',transaction_status:'settlement'},p),null);
assert.equal(verifiedStatus({status:'settlement'},p),null);
assert.equal(verifiedStatus({status:'pending'},p),'pending');
assert.equal(verifiedStatus({status:'cancel'},p),'cancel');
const api=new AutoGoPay('test-key',async (url,options)=>{
  assert.equal(url,'https://v1-gateway.autogopay.site/qris/status');
  assert.deepEqual(JSON.parse(options.body),{transaction_id:'tx1'});
  return {ok:true,status:200,json:async()=>({success:true,data:{transaction_id:'tx1',transaction_status:'settlement'}})};
});
assert.equal(verifiedStatus(await api.status('tx1'),p),'settlement');
console.log('AutoGoPay mock checks passed');
