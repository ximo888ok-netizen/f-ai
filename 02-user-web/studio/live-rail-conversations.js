import { addReference } from './live-agent-sources.js';
import { path } from './live-ui.js';

export function railConversations(ctx,store,projects,refresh) {
  let removedActive=false;
  function current(record) {
    if(!record?.conversation)return null;
    const lookup={id:record.conversation};
    document.dispatchEvent(new CustomEvent('studio-rail-conversation',{detail:lookup}));
    return lookup.current;
  }
  return {
    busy:record=>current(record)?.busy,
    async change(record,op,values) {
      const active=current(record);
      if(active?.busy)throw Error('请等待当前对话处理完成后再操作。');
      const thread=active?.thread ?? await store.load(record.conversation,{select:false});
      if(op==='delete'){
        await store.remove(thread);
        if(active || location.hash==='#chat/thread/'+path(thread.id))removedActive=true;
        return;
      }
      const patch=op==='archive'?{archived:true}:values;
      let refs=thread.references;
      if(op==='group'){
        const project=projects.find(p=>p.id===patch.groupProjectId);
        refs=refs.filter(ref=>ref.kind!=='project');
        if(project)refs=addReference(refs,{kind:'project',id:project.id,name:project.name});
        await store.updateThread(thread,{projectId:patch.groupProjectId},refs);
      }else await store.updateThread(thread,patch,refs);
    },
    async refresh(op,tasksChanged) {
      if(removedActive){removedActive=false;ctx.go('chat/new');return;}
      await refresh(tasksChanged);
      document.dispatchEvent(new Event('studio-rail-conversations-updated'));
    },
  };
}
