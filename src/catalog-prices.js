import { available } from './inventory.js';

export const hasSupplierMarkup = variant => variant.supplier_id && variant.supplier_markup!=null;

export const supplierPrices = (api,variants) => variants.some(hasSupplierMarkup)
  ? api.suppliers.previews(variants) : new Map();

export const listedPrice = (variant,prices) => {
  if (!hasSupplierMarkup(variant)) return variant.price;
  const quote=prices.get(variant.id);
  return quote?.total>0 ? quote.total : null;
};

export const listedStock = (variant,prices) => {
  if (!hasSupplierMarkup(variant)) return available(variant);
  return variant.ready && listedPrice(variant,prices)!==null ? prices.get(variant.id).stock : 0;
};

// Manual fulfillment has availability, not a counted inventory.
export const catalogTableRow = (variant,prices) => {
  const price=listedPrice(variant,prices),stock=listedStock(variant,prices);
  return {name:variant.name,price:price==null?'Harga belum tersedia':'Rp'+Number(price).toLocaleString('id-ID'),
    stock:!(stock>0)?'❌':variant.supplier_id || variant.delivery_mode==='auto'?String(stock):'✅'};
};
