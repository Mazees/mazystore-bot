import { telegramMarkdown } from './ai-markdown.js';

const inline=value=>telegramMarkdown(value,{template:true,empty:''}).join('\n').replace(/<\/?(?:pre|blockquote)>/g,'').replace(/\n+/g,'<br>');
export const richTable=(headers,rows)=>rows.length?'<table bordered striped>'+
  (headers.length?'<tr>'+headers.map(value=>'<th>'+inline(value)+'</th>').join('')+'</tr>':'')+
  rows.map(row=>'<tr>'+row.map(value=>'<td>'+inline(String(value ?? ''))+'</td>').join('')+'</tr>').join('')+'</table>':'';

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
  for(const {option,number} of shown){
    const [title,...details]=option.label.trim().split('\n').filter(Boolean);
    if(!details.length){
      const price=title.match(/^(.*?)\s*·\s*([*~]*[\d.,]+K[*~]*)(.*)$/);
      rows.push([String(number),price?price[1]:title,price?price[2]+price[3]:'']);
      continue;
    }
    for(const [index,detail] of details.entries()){
      const bare=detail.match(/^([*~]*[\d.,]+K[*~]*)(.*)$/);
      const price=detail.match(/^(.*?)\s*[·|]\s*([*~]*[\d.,]+K[*~]*)(.*)$/);
      rows.push([index===0?String(number)+' · '+title:'',price?price[1]:bare?'':detail,price?price[2]+price[3]:bare?bare[1]+bare[2]:'']);
    }
  }
  return richDescription(question)+richTable(['Menu','Pilihan / Keterangan','Harga'],rows)+
    (pageText?'<p>'+inline(pageText)+'</p>':'')+(footer?richDescription(footer):'');
}
