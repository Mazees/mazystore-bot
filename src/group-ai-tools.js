import { money } from './admin/render.js';
import { createTool } from 'react-agent-js';
import { aiReadToolLabels } from './ai-markdown.js';
import { hasSupplierMarkup, supplierPrices, listedPrice, listedStock } from './catalog-prices.js';

const productQuery = {type:'string',minLength:1,maxLength:100};
const publicTelegramLink = /^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{3,31}\/?$/i;
const words = text => text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

export function groupAiTools({api, socialLinks, testimonials, progress}) {
  const add = (name, description, properties, required, read) => createTool({
    name,description,
    inputSchema:{type:'object',properties,required,additionalProperties:false},
    execute:async args => {
      await progress(aiReadToolLabels[name]);
      try { return await read(args); }
      catch { return {error:'Informasi ini belum dapat dibaca. Arahkan pengguna ke admin.'}; }
    },
  });
  const products = async query => {
    const needle = query.trim().normalize('NFKC').toLowerCase();
    const tokens = words(needle);
    const {categories,variants} = await api.catalog();
    const names = new Map(categories.map(({id,name}) => [id,name]));
    const matches=variants.filter(variant => {
      if (variant.archived || !names.has(variant.category_id)) return false;
      const name = (names.get(variant.category_id)+' '+variant.name).normalize('NFKC').toLowerCase();
      if (name.includes(needle)) return true;
      const nameWords = new Set(words(name));
      return tokens.length > 0 && tokens.every(token=>nameWords.has(token));
    }).slice(0,5);
    const prices=await supplierPrices(api,matches);
    return matches.map(variant=>({category:names.get(variant.category_id),variant,price:listedPrice(variant,prices),stock:listedStock(variant,prices)}));
  };

  return [
    add('lihat_katalog','Baca harga dan deskripsi lengkap varian dari katalog saat ini, termasuk garansi dan risiko. Cari dengan nama produk atau nama varian.',
      {query:productQuery},[],async ({query = ''}) => (await products(query)).map(({category,variant,price,stock}) => ({
        kategori:category,nama:variant.name,harga:price,harga_tampil:price===null?'Harga belum tersedia':money(price),tersedia:stock>0,
        ketentuan:variant.terms || '',
      }))),
    add('cek_stok','Cek ketersediaan stok publik dari nama produk atau varian.',
      {query:productQuery},['query'],async ({query}) => (await products(query)).map(({category,variant,stock}) => ({
        kategori:category,nama:variant.name,tersedia:stock>0,
        ...(variant.delivery_mode==='auto' || hasSupplierMarkup(variant) ? {jumlah_tersedia:stock} : {}),
      }))),
    add('lihat_link_toko','Lihat tautan toko dan sosial media yang ditampilkan di menu pembeli.',
      {},[],() => socialLinks.list().slice(0,10).map(({title,url}) => ({nama:title,tautan:url}))),
    add('lihat_channel_grup','Lihat tautan publik ke channel dan grup toko.',
      {},[],() => testimonials.settings({persistMigration:false}).targets
        .filter(({link})=>publicTelegramLink.test(link)).slice(0,10)
        .map(({name,link}) => ({nama:name,tautan:link}))),
    add('status_bot','Cek apakah layanan toko tersedia.',
      {},[],async () => ({tersedia:Boolean(await api.health())})),
  ];
}
