import { D1Rest } from '../src/d1.js';
import { AutoGoPay, verifiedStatus } from '../src/autogopay.js';
const db=new D1Rest({accountId:process.env.CLOUDFLARE_ACCOUNT_ID,databaseId:process.env.CLOUDFLARE_DATABASE_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN});
const gateway=new AutoGoPay(process.env.AUTOGOPAY_API_KEY);
const {results}=await db.prepare("SELECT p.order_id,p.transaction_id,p.provider_order_id,p.amount,p.state,o.status AS order_status FROM autogopay_payments p JOIN orders o ON o.id=p.order_id WHERE p.state='pending' ORDER BY p.created_at DESC LIMIT 10").all();
if(!results.length)console.log('Tidak ada transaksi pending AutoGoPay.');
for(const p of results){
  try {
    const raw=await gateway.status(p.transaction_id);
    const d=raw?.transaction ?? raw;
    console.log(JSON.stringify({order:p.order_id,localStatus:p.order_status,expectedAmount:p.amount,fields:Object.keys(d || {}),providerStatus:d.transaction_status ?? d.status ?? null,idMatches:(d.transaction_id ?? d.id)===p.transaction_id,providerAmount:d.amount ?? null,currency:d.currency ?? null,verifiedStatus:verifiedStatus(raw,p)}));
  }catch(e){console.log(JSON.stringify({order:p.order_id,code:e.code || 'NETWORK',httpStatus:e.status || 0}));}
}
