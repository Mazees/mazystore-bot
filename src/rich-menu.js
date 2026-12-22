import { telegramMarkdown } from './ai-markdown.js';

const inline=value=>telegramMarkdown(value,{template:true,empty:''}).join('\n').replace(/<\/?(?:pre|blockquote)>/g,'').replace(/\n+/g,'<br>');
export const richTable=(headers,rows)=>rows.length?'<table bordered striped>'+
  (headers.length?'<tr>'+headers.map((value,index)=>'<th'+(index===0 && headers[0]==='Menu'?' align="center"':'')+'>'+ inline(value)+'</th>').join('')+'</tr>':'')+
  rows.map(row=>'<tr>'+row.map((value,index)=>'<td'+(index===0 && headers[0]==='Menu'?' align="center"':'')+'>'+ inline(String(value ?? ''))+'</td>').join('')+'</tr>').join('')+'</table>':'';

export function richDescription(source) {
  const lines=source.split('\n').filter(line=>!/^\s*[┏┗━─]/.test(line)).map(line=>line.replace(/^┃\s*/, ''));
  let result='',rows=[],paragraph=[];
  const flushRows=()=>{result+=richTable([],rows);rows=[];};
  const flushParagraph=()=>{if(paragraph.length)result+='<p>'+inline(paragraph.join('\n'))+'</p>';paragraph=[];};
  for(const line of lines){
    const pair=line.match(/^([^:\n]{1,55}):\s+(.+)$/);
    if(pair){flushParagraph();rows.push([pair[1],pair[2]]);}
    else if(!line.trim()){flushRows();flushParagraph();}
    else{flushRows();paragraph.push(line);}
  }
  flushRows();flushParagraph();
  return result;
}

export function richMenu(question,shown,footer,pageText) {
  const rows=[];
  const catalog=shown.some(({option})=>option.type!=='category' && option.catalogRows?.length);
  for(const {option,number} of shown){
    const [title,...details]=option.label.trim().split('\n').filter(Boolean);
    if(option.type==='category'){
      rows.push([String(number),title,'',...(catalog?['']:[])]);
      continue;
    }
    if(catalog){
      if(option.catalogRows?.length){
        for(const [index,row] of option.catalogRows.entries())rows.push([
          index===0?String(number):'',row.name,row.price,row.stock]);
      }else rows.push([String(number),title,'','']);
      continue;
    }
    if(!details.length){
      const price=title.match(/^(.*?)\s*·\s*([*~]*Rp[\d.,]+[*~]*)(.*)$/);
      rows.push([String(number),price?price[1]:title,price?price[2]+price[3]:'']);
      continue;
    }
    for(const [index,detail] of details.entries()){
      const bare=detail.match(/^([*~]*Rp[\d.,]+[*~]*)(.*)$/);
      const price=detail.match(/^(.*?)\s*[·|]\s*([*~]*Rp[\d.,]+[*~]*)(.*)$/);
      rows.push([index===0?String(number)+' · '+title:'',price?price[1]:bare?'':detail,price?price[2]+price[3]:bare?bare[1]+bare[2]:'']);
    }
  }
  const priced=rows.some(row=>row[2]);
  const headers=catalog?['Menu','Produk','Harga','Stok']:priced?['Menu','Pilihan / Keterangan','Harga']:['Menu','Pilihan / Keterangan'];
  return richDescription(question)+richTable(headers,!catalog && !priced?rows.map(row=>row.slice(0,2)):rows)+
    (pageText?'<p>'+inline(pageText)+'</p>':'')+(footer?richDescription(footer):'');
}
