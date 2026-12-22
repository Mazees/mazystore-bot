const collator=new Intl.Collator('id-ID',{sensitivity:'base',numeric:true});

export function catalogEntries(categories,groups,groupId) {
  const entries=groupId==null ? [
    ...groups.map(group=>({...group,type:'catalogGroup'})),
    ...categories.filter(category=>category.group_id==null).map(category=>({...category,type:'category'})),
  ] : categories.filter(category=>category.group_id===groupId).map(category=>({...category,type:'category'}));
  return entries.sort((a,b)=>collator.compare(a.name,b.name));
}
