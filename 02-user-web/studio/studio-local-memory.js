const key=ctx=>'fai.personal-notes:'+ctx.account.id+':'+ctx.workspace.id;

export const readLocalNotes=ctx=>localStorage.getItem(key(ctx))??'';
export function writeLocalNotes(ctx,content) {
  if(content)localStorage.setItem(key(ctx),content);
  else localStorage.removeItem(key(ctx));
}
