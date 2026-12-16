// Bundled in a private scope with BezBrowser's page driver and cursor.
(() => {
const script = document.currentScript;
const project = script?.dataset.project;
if (!project || !/^[\w-]{1,64}$/.test(project) || document.querySelector('site-assistant-widget')) return;
const api = new URL(`/v1/${project}/`, script.src);
const driver = globalThis.BezBrowserWebMCP;
const uuid = () => crypto.randomUUID();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const key = `sa:${api.origin}:${project}`;
const storage = {
  get(k) { try { return sessionStorage.getItem(key+k) } catch { return null } },
  set(k,v) { try { sessionStorage.setItem(key+k,v) } catch {} },
  remove(k) { try { sessionStorage.removeItem(key+k) } catch {} }
};
const visit = storage.get(':visit') || uuid();
storage.set(':visit',visit);
const mount = document.createElement('site-assistant-widget');
const root = mount.attachShadow({mode:'open'});
const $ = s => root.querySelector(s);
const send = async (route,data,signal) => {
  const res = await fetch(new URL(route,api),{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(data),credentials:'omit',referrerPolicy:'no-referrer',signal,keepalive:route==='events'});
  if (!res.ok) throw Error(res.status===429?'Достигнут лимит или модель занята. Попробуйте позже.':
    res.status===403?'Помощник отключён владельцем.':'Нет подтверждения от помощника. Проверьте страницу.');
  return res.json();
};
const privateControl = el => el.closest('[data-sa-private],[inert],[aria-hidden=true],[aria-disabled=true]') ||
  el.matches('input[type=password],input[type=file],input[type=hidden],[autocomplete^="cc-"],[autocomplete*=password],[autocomplete=one-time-code]') ||
  /password|passwd|otp|cvc|cvv|credit.?card|card.?number|парол|пин.?код|номер карты|код подтверждения/i.test([el.id,el.name,el.placeholder,el.autocomplete,el.getAttribute('aria-label'),el.labels?.[0]?.textContent].join(' '));
const tag = (node, fallback) => /^[a-z][\w-]{0,47}$/i.test(node?.dataset.saId||'') ? node.dataset.saId : fallback;
function metricId(el) {
  if(!el) return 'none';
  const path=[];
  for(let n=el;n && path.length<8;n=n.parentElement) path.unshift(n.localName+':'+Array.prototype.indexOf.call(n.parentElement?.children||[],n));
  let hash=0;
  for(const c of path.join('/'))hash=Math.imul(hash^c.charCodeAt(0),16777619);
  return tag(el,`el_${(hash>>>0).toString(36)}`);
}
let config, active, issuing, queue=[], consent=script.dataset.analytics!=='off'&&storage.get(':consent')!=='off', flushed;
function flush(){
  clearTimeout(flushed);
  if(!queue.length || !consent)return;
  const batch=queue.splice(0,40);
  send('events',batch).catch(()=>{});
  if(queue.length)flushed=setTimeout(flush,250);
}
function event(kind,author,el,task=active?.task){
  if(!config?.analytics||!consent)return;
  const item={kind,author,visit,id:uuid(),target:metricId(el),screen:tag(document.body,'page'),task:task||'none'};
  queue.push(item);
  if(queue.length===1)flushed=setTimeout(flush,300);
  if(queue.length>=40)flush();
  mount.dispatchEvent(new CustomEvent('site-assistant:event',{detail:{...item}}));
}
function observe(){
  const map=new Map();
  const {nodes}=driver.snapshot(document);
  for(const n of nodes){
    const el=document.querySelector(n.selector);
    if(!el||privateControl(el)||el.matches(':disabled,[readonly],[aria-readonly=true]'))continue;
    const role=el.matches('input[type=checkbox],input[type=radio],[role=checkbox],[role=switch]')?'check':
      el.matches('select')?'select':el.matches('a[href],[role=link]')?'link':
      el.matches('button,summary,[role=button],input[type=submit],input[type=button]')?'button':
      el.matches('input:not([type]),input[type=text],input[type=search],input[type=email],input[type=number],input[type=tel],input[type=url],textarea,[contenteditable=true]')?'text':'';
    if(!role||n.disabled)continue;
    const labelled=el.getAttribute('aria-labelledby')?.split(/\s+/).map(id=>document.getElementById(id)?.textContent).join(' ');
    const name=(el.getAttribute('aria-label')||labelled||el.labels?.[0]?.innerText||el.placeholder||el.title||
      (role==='button'||role==='link'?el.innerText:'')||el.name||'').replace(/\s+/g,' ').trim().slice(0,100);
    if(!name)continue;
    const node={id:map.size+1,role,name};
    if(role==='check')node.checked=el.checked??(el.getAttribute('aria-checked')==='true');
    if(role==='select')node.options=[...el.options].filter(o=>!o.disabled).slice(0,40).map(o=>o.label.slice(0,100));
    map.set(node.id,{node,el,selector:n.selector,initial:stateOf(el,role)});
    if(map.size===120)break;
  }
  return map;
}
const checked = el => el.checked??(el.getAttribute('aria-checked')==='true');
function stateOf(el,role){
  switch(role){
    case 'check': return checked(el);
    case 'select': return el.selectedOptions[0]?.label;
    case 'text': return el.isContentEditable?el.textContent:el.value;
    case 'link': return el.href;
    default:return el.formAction;
  }
}
function matches({el,node},value){return value!=null&&stateOf(el,node.role)===value;}
function current(t, address){
  if(location.href!==address||!t.el.isConnected||document.querySelector(t.selector)!==t.el||stateOf(t.el,t.node.role)!==t.initial)return false;
  return [...observe().values()].some(x=>x.el===t.el&&x.node.name===t.node.name&&x.node.role===t.node.role);
}
function say(text,who='assistant'){
  const line=document.createElement('div');line.className=who;line.textContent=text;
  $('#feed').append(line);$('#feed').scrollTop=$('#feed').scrollHeight;return line;
}
function setOpen(on){
  $('#panel').hidden=!on;$('#launcher').hidden=on;
  if(on)$('#goal').focus();else $('#launcher').focus();
}
function status(text){$('#status').textContent=text;}
function stop(reason='Остановлено',kind='stop'){
  if(!active)return;
  event(kind,'widget');flush();active.controller.abort();active=null;storage.remove(':resume');
  $('#question').hidden=true;$('#send').disabled=false;$('#stop').hidden=true;$('#mode').disabled=false;status(reason);
}
function human(e){
  if(e.composedPath().includes(mount)||!(e.target instanceof Element))return;
  const el=e.target.closest('button,input,select,textarea,summary,a,[role=button],[role=checkbox],[data-sa-id]');
  // Native checkbox input/change can be trusted even during a scripted click.
  if(issuing && (issuing===el||issuing.contains(e.target)))return;
  if(e.isTrusted&&active&&!active.guide)stop('Управление у вас. Уточните задачу, чтобы продолжить.','paused');
  if(!el||privateControl(el))return;
  if(e.type==='click')event('click',e.isTrusted?'human':'unknown',el);
  if(e.type==='change'&&!el.matches('[type=checkbox],[type=radio]'))event('change',e.isTrusted?'human':'unknown',el);
  if(e.isTrusted&&active?.guide?.el===el)active.guide.check(e.type);
}
function assertRunning(run){if(active!==run||!mount.isConnected||document.hidden)throw Error('Остановлено');}
function waitHuman(run,t,value,guide){
  const question=$('#question');question.hidden=false;
  const label=typeof value==='boolean'?(value?'Включить':'Выключить'):value;
  $('#prompt').textContent=guide?`Ваш шаг: ${t.node.name}${label!=null?' → '+label:''}`:
    t.node.role==='text'?value?`Заменить содержимое поля «${t.node.name}» на «${value}»?`:`Очистить поле «${t.node.name}»?`:`Нажать «${t.node.name}»?`;
  $('#yes').hidden=guide;
  return new Promise((resolve,reject)=>{
    const finish=()=>{question.hidden=true;run.guide=null;resolve()};
    if(guide)run.guide={el:t.el,check:kind=>{if(value==null?kind==='click':matches(t,value))finish()}};
    $('#yes').onclick=finish;
    run.controller.signal.addEventListener('abort',()=>reject(Error('Остановлено')),{once:true});
  });
}
async function perform(run,t,step,address,more){
  const {el,node,selector}=t, value=step.value;
  if(!current(t,address))throw Error('Страница изменилась. Действие отменено.');
  if(matches(t,value))return;
  const click=['button','link','check'].includes(node.role);
  const navigates=['link','button'].includes(node.role);
  if(el.matches('a[href]')&&(el.origin!==location.origin||el.target&&el.target!=='_self'||el.hasAttribute('download')))throw Error('Переход за пределы этой вкладки доступен вручную.');
  if(el.matches('input[type=radio]')&&value===false)throw Error('Для смены варианта выберите другой ответ.');
  el.scrollIntoView({block:'nearest',behavior:'instant'});
  const box=el.getBoundingClientRect();
  const x=(Math.max(0,box.left)+Math.min(innerWidth,box.right))/2,y=(Math.max(0,box.top)+Math.min(innerHeight,box.bottom))/2;
  paintCursor('move',x,y);
  status(node.name);
  if(run.mode==='show')return waitHuman(run,t,value,true);
  const replace=node.role==='text'&&t.initial!=='';
  if(replace||navigates&&(config.confirm||el.matches('[type=submit],button:not([type])')&&el.form))await waitHuman(run,t,value,false);
  await delay(370);assertRunning(run);
  if(!current(t,address))throw Error('Выбранный элемент изменился. Проверьте страницу.');
  if(more&&navigates)storage.set(':resume',JSON.stringify({task:run.task,goal:run.goal,mode:run.mode,done:[...run.done,node.name],expires:Date.now()+45000}));
  const before=location.href;
  issuing=el;
  try{
    paintCursor(click?'click':'type',x,y);
    event(click?'click':'change','agent',el);
    if(node.role==='select'){
      const choices=[...el.options].filter(o=>!o.disabled&&o.label===value);
      if(choices.length!==1)throw Error('Вариант не найден однозначно.');
      el.selectedIndex=choices[0].index;
      for(const type of ['input','change'])el.dispatchEvent(new Event(type,{bubbles:true}));
    }else await driver.localAction(document,click?'click':'type',{selector,text:value,clear:true,submit:false});
  }finally{issuing=null;}
  await delay(navigates?500:100);assertRunning(run);
  if(navigates){
    if(!more)run.unknown=true;
    if(more&&before===location.href&&el.isConnected&&el.matches('a[href]'))throw Error('Переход не подтверждён. Проверьте страницу.');
  }else if(!el.isConnected||!matches(t,value))throw Error('Не удалось подтвердить изменение. Проверьте поле.');
}
async function start({goal,mode,task=uuid(),done=[]}){
  if(active||!goal.trim())return;
  const run=active={goal,mode,task,done,controller:new AbortController()};
  const edits=[];
  $('#send').disabled=true;$('#stop').hidden=false;$('#mode').disabled=true;
  say(goal,'user');if(!done.length)event('start','widget');
  try{
    for(let round=0;round<config.steps;round++){
      if(run.done.length>=config.steps)throw Error('Достигнут лимит шагов');
      status('Читаю страницу…');const address=location.href, targets=observe();
      const {plan,input,output}=await send('plan',{task,operation:uuid(),mode,goal,nodes:[...targets.values()].map(t=>t.node),done},run.controller.signal);
      assertRunning(run);
      $('#usage').textContent=input!=null&&output!=null?`${input+output} токенов за запрос`:'';
      if(!plan.steps.length){say(plan.message);stop('Ответ получен','answer');return;}
      for(const step of plan.steps){
        assertRunning(run);
        const t=targets.get(step.id);if(!t)throw Error('Цель больше не доступна.');
        if(done.includes(t.node.name)&&['link','button'].includes(t.node.role))throw Error('Повторное нажатие отменено. Проверьте результат.');
        await perform(run,t,step,address,plan.more);assertRunning(run);
        if(['text','select','check'].includes(t.node.role))edits.push([t,step.value]);
        done.push(t.node.name);say(`${run.unknown?'Нажатие':'✓'} ${t.node.name}`,'step');
      }
      storage.remove(':resume');
      if(!plan.more){
        if(run.unknown){say('Нажатие отправлено. Проверьте результат на сайте.');stop('Требуется проверка','unknown');}
        else{
          if(!edits.length||edits.some(([t,value])=>!t.el.isConnected||!matches(t,value)))throw Error('Поля изменились. Проверьте результат.');
          say('Проверил состояние полей на странице.');stop('Проверено','verified');
        }
        return;
      }
    }
    throw Error('Достигнут лимит шагов');
  }catch(e){if(active===run){say(e.message);stop('Остановлено','failed');}}
}

async function install(){
  if(!document.body)await new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true}));
  if(document.querySelector('site-assistant-widget'))return;
  document.body.append(mount);
  try{config=await send('config',{});}catch{mount.remove();return;}
  root.innerHTML=`<style>
  :host{all:initial;position:fixed;z-index:2147483645;right:20px;bottom:20px;font:15px/1.45 system-ui,sans-serif;color:#152b37;color-scheme:light}
  *{box-sizing:border-box} [hidden]{display:none!important} button,textarea,select{font:inherit;color:inherit}button{border:0;cursor:pointer;background:#edf2f4;padding:9px 13px;border-radius:12px}button:disabled{opacity:.55;cursor:default}
  button:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid #19b7a3;outline-offset:2px}
  #launcher,#send,#yes{background:#124b47;color:white}#launcher{box-shadow:0 6px 22px #183f4240;font-weight:600;padding:15px 22px;border-radius:30px}
  #panel{width:min(365px,calc(100vw - 40px));height:min(560px,calc(100dvh - 40px));display:flex;flex-direction:column;background:white;border-radius:22px;box-shadow:0 12px 54px #152b3733;border:1px solid #dae3e5;overflow:auto}
  header,footer,#question{padding:15px 17px}header,nav{display:flex;align-items:center;justify-content:space-between;gap:8px}header{border-bottom:1px solid #e8edee}#feed{flex:1;overflow:auto;padding:14px;min-height:70px;overflow-wrap:anywhere;white-space:pre-wrap}
  .assistant,.user{border-radius:14px;padding:12px;margin:5px 0 14px}.assistant{background:#f2f6f7;margin-right:20px}.user{background:#def6ed;margin-left:20px}.step{color:#24625c;font-size:14px;margin:5px}
  textarea{resize:vertical;width:100%;min-height:64px;background:white;border:1px solid #b3c5c7;border-radius:12px;padding:11px;margin:9px 0}select{max-width:122px;border:0;background:white}#status,#usage{font-size:12px;color:#47656b}#stop{color:#a92c2c}#question{background:#fff5db}#prompt{margin:0 0 6px}
  </style><button id="launcher" aria-label="Открыть помощника">✦ <span></span></button>
  <section id="panel" role="region" aria-label="Site Assistant" hidden><header><strong></strong><button id="close" aria-label="Свернуть">×</button></header>
  <div id="feed" role="log"></div><div id="question" hidden><p id="prompt"></p><button id="yes">Подтвердить</button></div>
  <footer><form><nav><span id="status" role="status">Готов помочь</span><span id="usage"></span></nav><textarea id="goal" aria-label="Задача" maxlength="1200" required placeholder="Что нужно сделать?"></textarea>
  <nav><select id="mode" aria-label="Режим"><option value="do">Сделай</option><option value="show">Покажи</option><option value="explain">Объясни</option></select>
  <button id="stop" type="button" hidden>Стоп</button><button id="send">Отправить</button></nav></form></footer></section>`;
  $('strong').textContent=$('#launcher span').textContent=config.name;
  say('Могу объяснить, показать нужные поля или заполнить их по вашей просьбе.');
  $('#launcher').onclick=()=>setOpen(true);$('#close').onclick=()=>setOpen(false);
  $('#stop').onclick=()=>stop();
  $('form').onsubmit=e=>{e.preventDefault();if(active)return;const goal=$('#goal').value;$('#goal').value='';start({goal,mode:$('#mode').value});};
  root.addEventListener('keydown',e=>{if(e.key==='Escape'){if(active)stop();else setOpen(false)}if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.target===$('#goal')){e.preventDefault();$('form').requestSubmit();}});
  for(const type of ['pointerdown','keydown','click','input','change'])document.addEventListener(type,human,true);
  window.addEventListener('pagehide',flush);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)flush()});
  mount.addEventListener('site-assistant:consent',e=>{consent=e.detail===true;storage.set(':consent',consent?'on':'off');if(!consent)queue=[];});
  const saved=storage.get(':resume');storage.remove(':resume');
  if(saved){try{const next=JSON.parse(saved);if(next.expires>Date.now()){setOpen(true);start(next)}}catch{}}
}
install().catch(()=>mount.remove());
})();
