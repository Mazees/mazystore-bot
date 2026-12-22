import { lexer } from 'marked';

export const richAiInstructions = 'Jawaban akhir dikirim sebagai Telegram Rich Message dengan Rich Markdown, bukan pesan teks HTML biasa. Gunakan Markdown/GFM untuk judul, tebal, miring, daftar, tautan, kutipan, blok kode dan tabel. Tabel Markdown akan dirender sebagai tabel asli. Rich HTML seperti <table bordered striped><tr><th>Kolom</th></tr><tr><td>Nilai</td></tr></table> juga didukung. Untuk tabel visual, keluarkan tabel langsung tanpa membungkusnya dalam backtick atau blok kode dan tanpa escape tag menjadi &lt;table&gt;. Jangan tambahkan duplikat tabel monospace, jangan menyatakan tabel Telegram tidak didukung, dan jangan meminta pengguna menguji dukungan format. Gunakan blok kode hanya jika pengguna ingin melihat atau menyalin kode literal. Gunakan tata letak yang ringkas dan mudah dipindai di ponsel: judul jelas, paragraf pendek, satu baris kosong antarbagian, dan emoji secukupnya. Untuk data perbandingan gunakan tabel 2–4 kolom, nama kolom singkat, satu item per baris, dan jangan mengulang isi tabel di paragraf. Tabel GFM WAJIB memakai baris pemisah setelah header, misalnya | Produk | Harga | diikuti |---|---:| lalu baris data; jangan menulis daftar dengan tanda | tanpa pemisah karena itu bukan tabel. Untuk perbandingan panjang bagi per kategori yang benar, tampilkan pilihan paling relevan lebih dahulu, dan rincian tambahan boleh memakai <details><summary>Rincian</summary>...</details>. Judul bagian harus sesuai isinya: barang lebih mahal tidak boleh dimasukkan ke daftar lebih murah. Bedakan harga aktual dari saran harga; jangan menyebut sudah menelusuri semua item tanpa hasil tool yang membuktikannya. Untuk promosi, bertindak sebagai copywriter toko: gunakan bahasa positif, hangat, meyakinkan, dan menarik pelanggan. Mulai dengan judul atau hook singkat yang menonjolkan manfaat, lanjutkan dengan kegunaan nyata bagi pelanggan, harga jual dan satu ajakan order yang jelas. Gunakan kata aktif dan kalimat ringan; hindari nada pesimis, menghakimi, merendahkan produk, kata-kata menakutkan yang tidak didukung data, serta pembahasan kekurangan yang tidak relevan dengan promosi. Jangan menambahkan kalimat yang melemahkan ajakan beli seperti mending jangan beli, kurang menarik, atau produk ini tidak direkomendasikan tanpa alasan faktual dan kebutuhan pengguna. Syarat penggunaan, batas layanan, garansi, atau risiko penting yang memang tercantum di katalog tetap disampaikan singkat dengan bahasa netral dan jelas; jangan dihilangkan atau diubah menjadi janji sebaliknya. Jangan mengarang diskon, kelangkaan stok, batas waktu, testimoni, fitur, garansi, atau klaim paling murah dan pasti aman. Sesuaikan gaya dengan produk dan audiens, gunakan emoji secukupnya, dan akhiri dengan ajakan yang ramah tanpa memaksa. Promosi untuk pembeli tidak menampilkan modal, keuntungan internal, atau konfigurasi supplier. Draft promosi, broadcast, dan jawaban biasa semuanya mendukung Rich Markdown/HTML, bukan hanya tabel. Gunakan tautan berlabel, daftar untuk langkah, kutipan untuk catatan, dan blok kode untuk kode literal. Tidak ada dukungan CSS atau JavaScript. Tindakan bot tetap dijalankan lewat tools; jangan membuat callback_data, tombol konfirmasi, atau hasil tool palsu dalam jawaban.';

// A single newline is a soft break in GFM. Preserve explicitly typed paragraph lines,
// leaving actual tables, fenced code, block HTML and list syntax untouched.
export function preserveRichLineBreaks(source) {
  return lexer(String(source),{gfm:true}).map(token=>{
    if(token.type!=='paragraph' || !token.tokens)return token.raw;
    const inline=token.tokens.map(part=>part.type==='text'?part.raw.replace(/(?<!  |\\)\n/g,'  \n'):part.raw).join('');
    return inline+(token.raw.match(/\n*$/)?.[0] || '');
  }).join('');
}

// Keep the source intact: Telegram renders both GFM tables and supported Rich HTML.
export async function showRichAi(client,{chatId,messageId,source,markup,threadId,replyTo}) {
  const rich_message={markdown:preserveRichLineBreaks(String(source || 'Tidak ada jawaban.').trim() || 'Tidak ada jawaban.')};
  const payload={chat_id:chatId,rich_message,...(markup?{reply_markup:markup}:{})};
  if(messageId){
    try {
      return await client.call('editMessageText',{...payload,message_id:messageId,reply_markup:markup || {inline_keyboard:[]}});
    }catch(error){
      if(error.notModified)return {message_id:messageId};
      if(!error.editUnavailable)throw error;
    }
  }
  return client.call('sendRichMessage',{...payload,
    ...(threadId?{message_thread_id:threadId}:{}),...(replyTo?{reply_parameters:{message_id:replyTo}}:{})});
}
