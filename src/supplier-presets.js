export function yonzappProfile(apiKey) {
  const result={
    state:'status',id:'order_id',success:'completed',pending:'processing',failed:'failed',
    delivery:'accounts',deliveryItem:'data',skipItem:'replaced',requireItemCount:true,
  };
  return {
    name:'Yonzapp',baseUrl:'https://toko.yonzapp.web.id',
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
