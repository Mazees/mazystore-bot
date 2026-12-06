import { createTool } from 'react-agent-js';
import { aiReadToolLabels } from './ai-markdown.js';
import { available } from './inventory.js';

const productQuery = {type:'string',minLength:1,maxLength:100};
const publicTelegramLink = /^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{3,31}\/?$/i;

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
    const needle = query.trim().toLowerCase();
    const {categories,variants} = await api.catalog();
    const names = new Map(categories.map(({id,name}) => [id,name]));
    return variants.filter(variant => !variant.archived && names.has(variant.category_id)
      && (names.get(variant.category_id)+' '+variant.name).toLowerCase().includes(needle))
      .slice(0,5)
      .map(variant => ({category:names.get(variant.category_id),variant}));
  };

  return [
    add('lihat_katalog','Baca nama produk, harga, dan ketentuan publik. Isi query untuk mencari produk tertentu.',
      {query:productQuery},[],async ({query = ''}) => (await products(query)).map(({category,variant}) => ({
        kategori:category,nama:variant.name,harga:variant.price,tersedia:available(variant)>0,
        ketentuan:variant.terms?.slice(0,240),
      }))),
    add('cek_stok','Cek ketersediaan stok publik dari nama produk atau varian.',
      {query:productQuery},['query'],async ({query}) => (await products(query)).map(({category,variant}) => ({
        kategori:category,nama:variant.name,tersedia:available(variant)>0,
        ...(variant.delivery_mode==='auto' ? {jumlah_tersedia:available(variant)} : {}),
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
