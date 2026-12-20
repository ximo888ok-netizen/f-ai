import { dispatchOpsSchedules } from './ops/ops-scheduler.js';
import { dispatchVideoBatch } from './enterprise-video.js';

// One serial render slot per process, rotated across databases so a large tenant
// cannot starve the others. Schedule dispatch has an independent, lightweight lane.
export function startEnterpriseWorkers(groups,log, {
  video = dispatchVideoBatch, operations = dispatchOpsSchedules, videoMs = 5000, opsMs = 20000,
} = {}) {
  let stopped = false;
  function lane(name,dispatch,idleMs) {
    let timer, running, cursor = 0;
    async function cycle() {
      let busy = false;
      for (let i=0; i<groups.length && !stopped; i++) {
        const group = groups[cursor];
        cursor = (cursor+1)%groups.length;
        try {
          const db = group.resolveDatabase ? await group.resolveDatabase() : group.db;
          if (!db || stopped) continue;
          const work = await dispatch({db,identityDb:group.identityDb ?? db,videoDelivery:group.videoDelivery});
          if (work && name==='video') { busy=true; break; }
        } catch {
          log.warn({lane:name}, 'Enterprise worker unavailable, retrying after interval');
        }
      }
      if (!stopped) schedule(busy ? 100 : idleMs);
    }
    function schedule(delay) {
      timer = setTimeout(()=>{running=cycle();}, delay);
      timer.unref();
    }
    if (groups.length) schedule(0);
    return async ()=>{ clearTimeout(timer); await running; };
  }
  const stopVideo = lane('video',video,videoMs);
  const stopOps = lane('operations',operations,opsMs);
  return async ()=>{ stopped=true; await Promise.all([stopVideo(),stopOps()]); };
}
