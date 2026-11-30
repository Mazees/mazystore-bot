import { createHash } from 'node:crypto';
import { decryptPollVote, jidNormalizedUser } from 'baileys';

export class NavigationPoll {
  constructor(local,transport) { this.local=local;this.transport=transport; }
  async create(jid,menu) { return this.transport.menus.create(jid,menu); }
  async vote(message,content,buyer,socket,onChoose=null) {
    const update=content.pollUpdateMessage,id=update?.pollCreationMessageKey?.id;
    if(!id)return;
    const record=this.local.authGet(`poll:${id}`);
    const entry=buyer===this.transport.config?.adminJid ? '/admin → Pesanan & pembayaran' : '/menu atau /pesanan';
    if(!record) {
      await this.transport.text(buyer,`Data polling lama sudah tidak tersedia. Buka ${entry} untuk melanjutkan. Status pesanan tidak diubah.`,`poll:${message.key.id}:missing`);return;
    }
    if(record.owner && record.owner!==buyer)return;
    if(record.used) {
      await this.transport.text(buyer,`Pilihan polling ini sudah diproses. Buka ${entry} untuk melihat status terbaru.`,`poll:${message.key.id}:used`);return;
    }
    const creators=[...new Set([...(record.creators || []),socket.user?.id,socket.user?.lid].filter(Boolean).map(jidNormalizedUser))];
    const voters=[message.key.remoteJid,message.key.remoteJidAlt,buyer].filter(Boolean).map(jidNormalizedUser);
    let vote;
    for(const pollCreatorJid of creators) {
      for(const voterJid of voters) {
        try {vote=decryptPollVote(update.vote,{pollCreatorJid,voterJid,pollMsgId:id,pollEncKey:record.secret});break;}catch { /* PN/LID may differ from the visible chat address. */ }
      }
      if(vote)break;
    }
    if(!vote){await this.transport.text(buyer,'Pilihan belum dapat dibaca. Buka /menu atau /admin lagi.',`poll:${message.key.id}:error`);return;}
    if(vote.selectedOptions?.length!==1)return;
    const selected=record.values.find(value=>createHash('sha256').update(value).digest().equals(Buffer.from(vote.selectedOptions[0])));
    if(!selected)return;
    const selectedIndex=record.values.indexOf(selected);
    if(record.chosenIndex!==undefined && record.chosenIndex!==selectedIndex) {
      await this.transport.text(record.key.remoteJid,'Pilihan sebelumnya belum selesai. Pilih kembali opsi yang sama atau buka menu baru.','poll:'+id+':different');return;
    }
    this.local.authSet('poll:'+id,{...record,chosenIndex:selectedIndex});
    const choice=record.shown[selectedIndex];
    try {
      if(choice.page!==undefined)await this.create(record.key.remoteJid,record.menu,choice.page);
      else if(!choice.dismiss && onChoose)await onChoose(record,choice.index);
    }catch {
      await this.transport.text(record.key.remoteJid,'Pilihan belum berhasil dipastikan. Periksa status pesanan. Untuk mencoba lagi, hapus centang lalu pilih kembali opsi yang sama; jangan membuat pesanan baru.','poll:'+id+':retry');
      return;
    }
    this.local.authSet('poll:'+id,{used:true,created:Date.now(),owner:record.owner});
    try {await this.transport.send(record.key.remoteJid,{delete:record.key});}
    catch {await this.transport.text(record.key.remoteJid,'Pilihan diproses, tetapi pesan polling belum berhasil dihapus.','poll:'+id+':delete-failed');}

  }
}
