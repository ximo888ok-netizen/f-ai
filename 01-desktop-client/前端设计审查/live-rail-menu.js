import { h, uid } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { positionPopover } from './live-popover.js';

export function railMenu(label,body) {
  const id='rail-menu-'+uid();
  return '<button type="button" class="rail-action rail-menu-trigger" popovertarget="'+id+'" aria-label="'+h(label)+'" title="'+h(label)+'">'+
    studioIcon('more')+'</button><div id="'+id+'" class="rail-menu" popover aria-label="'+h(label)+'">'+body+'</div>';
}

export function railAction(label,icon,attrs) {
  return '<button type="button" '+attrs+'>'+studioIcon(icon)+'<span>'+h(label)+'</span></button>';
}

export function bindRailMenus(root,signal) {
  const position=panel=>positionPopover(panel.previousElementSibling,panel,{preferBelow:true});
  root.addEventListener('beforetoggle',event=>{
    if(event.newState==='open'&&event.target.matches('.rail-menu'))delete event.target.dataset.positioned;
  },{capture:true,signal});
  root.addEventListener('toggle',event=>{
    if(event.target.matches('.rail-menu:popover-open'))position(event.target);
  },{capture:true,signal});
  root.addEventListener('contextmenu',event=>{
    const row=event.target.closest('[data-task-row],.wb-rail-folder-row');
    const trigger=row?.querySelector('.rail-menu-trigger');
    if(!trigger || event.target.closest('.rail-menu'))return;
    event.preventDefault();
    trigger.focus({preventScroll:true});
    const panel=trigger.nextElementSibling;
    panel.showPopover({source:trigger});
    position(panel);
    panel.querySelector(':is(button:not(:disabled),a)')?.focus({preventScroll:true});
  },{signal});
  root.addEventListener('click',event=>{
    const panel=event.target.closest('.rail-menu');
    if(panel && event.target.closest('button:not(:disabled),a'))panel.hidePopover();
  },{signal});
  const reposition=()=>{for(const panel of root.querySelectorAll('.rail-menu:popover-open'))position(panel);};
  window.addEventListener('resize',reposition,{signal});
  document.addEventListener('scroll',event=>{if(event.target!==root.querySelector('.rail-menu:popover-open'))reposition();},
    {capture:true,passive:true,signal});
}
