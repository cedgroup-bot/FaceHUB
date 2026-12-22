/* Per-conversation FaceHUB Messenger personalization. Preferences stay local; chat messages stay in the authenticated backend. */
(function () {
  'use strict';
  const KEY='facehub.messenger.personalization.v1';
  const themes={
    ocean:{name:'Ocean Blue',accent:'#1877f2',bubble:'linear-gradient(135deg,#1877f2,#2563eb)',bg:'#eaf3ff'},
    sunset:{name:'Sunset',accent:'#f97316',bubble:'linear-gradient(135deg,#f97316,#db2777)',bg:'#fff1e8'},
    neon:{name:'Neon',accent:'#65a30d',bubble:'linear-gradient(135deg,#65a30d,#0d9488)',bg:'#efffd9'},
    midnight:{name:'Midnight',accent:'#818cf8',bubble:'linear-gradient(135deg,#3730a3,#312e81)',bg:'#17182b'},
    rose:{name:'Rose',accent:'#ec4899',bubble:'linear-gradient(135deg,#ec4899,#be185d)',bg:'#fff0f6'},
    lavender:{name:'Lavender',accent:'#8b5cf6',bubble:'linear-gradient(135deg,#8b5cf6,#6366f1)',bg:'#f3efff'},
    forest:{name:'Forest',accent:'#16a34a',bubble:'linear-gradient(135deg,#16a34a,#0f766e)',bg:'#eaf8ef'},
    graphite:{name:'Graphite',accent:'#64748b',bubble:'#475569',bg:'#eef1f5'}
  };
  const emojis=['👍','❤️','😂','🔥','🎉','😭','😍','👏','🥰','💯','🤔','🙏','✨','😎','💖','🤝'];
  const reactions=['❤️','😂','😮','😢','😡','👍'];
  const fresh=()=>({theme:'ocean',wallpaper:false,emoji:'👍',you:'',other:'',effects:{gg:'🔥',love:'❤️',congrats:'🎉'},reactions:{},notices:[]});
  let chats={},activeId=null,lastOutgoing=null;
  try{const v=JSON.parse(localStorage.getItem(KEY)||'{}');if(v.version===1&&v.chats)chats=v.chats;}catch(e){console.warn('Invalid chat personalization backup',e);}
  const idSafe=id=>String(id||'').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,100);
  const prefs=()=>{const id=idSafe(activeId);if(!chats[id])chats[id]=fresh();return chats[id];};
  const save=()=>{try{localStorage.setItem(KEY,JSON.stringify({version:1,chats:chats}));}catch(e){toast('Could not save chat settings. Device storage may be full.');}};
  const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const toast=m=>{if(typeof window.showToast==='function')window.showToast(m);else console.info('[FaceHUB]',m);};
  const chatName=()=>document.getElementById('chat-header-name')?.textContent?.trim()||'Chat';
  function addNotice(message){
    const p=prefs();p.notices=(p.notices||[]).concat([{id:String(Date.now()),text:message}]).slice(-25);save();renderNotices();
  }
  function renderNotices(){
    const box=document.getElementById('chat-messages');if(!box||!activeId)return;
    const notices=(prefs().notices||[]).slice(-8);
    const key=notices.map(item=>String(item.id||'')+'|'+String(item.text||'')).join('\n');
    const existing=Array.from(box.querySelectorAll('[data-fh-local-notice]'));
    const current=existing.map(node=>(node.dataset.fhNoticeId||'')+'|'+(node.textContent||'')).join('\n');
    if(current===key)return;
    existing.forEach(node=>node.remove());
    notices.forEach(item=>{
      const n=document.createElement('div');n.dataset.fhLocalNotice='1';n.dataset.fhNoticeId=String(item.id||'');n.className='mx-auto my-2 max-w-[90%] rounded-full px-3 py-1 text-center text-[10px]';n.style.cssText='background:rgba(100,116,139,.14);color:inherit';n.textContent=String(item.text||'');box.appendChild(n);
    });
  }
  function applyTheme(){
    const root=document.getElementById('messenger-thread-view'),box=document.getElementById('chat-messages');if(!root||!box||!activeId)return;
    const p=prefs(),t=themes[p.theme]||themes.ocean;
    root.style.setProperty('--fh-chat-accent',t.accent);root.style.setProperty('--fh-chat-sent',t.bubble);
    box.style.background=t.bg;box.dataset.fhWallpaper=p.wallpaper?'true':'false';
    box.querySelectorAll('[data-fh-sent="true"]').forEach(b=>{b.style.background=t.bubble;b.style.color='#fff';});
    const header=document.getElementById('chat-header-name');
    if(header)header.textContent=p.other.trim()||header.dataset.fhRealName||header.textContent;
    renderNotices();
  }
  function decorateMessages(){
    const box=document.getElementById('chat-messages');if(!box||!activeId)return;
    const p=prefs(),t=themes[p.theme]||themes.ocean;
    Array.from(box.children).forEach((row,i)=>{
      if(row.dataset.fhLocalNotice)return;
      const bubble=row.children&&row.children[0];if(!bubble||bubble.querySelector('[data-fh-reaction-toggle]'))return;
      const sent=row.classList.contains('justify-end');bubble.dataset.fhSent=sent?'true':'false';bubble.style.position='relative';
      if(sent){bubble.style.background=t.bubble;bubble.style.color='#fff';if(p.you.trim()){const nick=document.createElement('span');nick.textContent=p.you.trim();nick.className='block text-[9px] font-semibold opacity-75 text-right mb-0.5';bubble.prepend(nick);}}
      const deleteButton=bubble.querySelector('button[onclick*="deleteChatMessage"]');
      const match=deleteButton&&deleteButton.getAttribute('onclick').match(/'([^']+)'/);
      const msgId=row.dataset.messageId||(match?match[1]:'local-'+i);
      const bar=document.createElement('div');bar.className='flex items-center gap-1 mt-1';bar.style.position='relative';
      const toggle=document.createElement('button');toggle.type='button';toggle.dataset.fhReactionToggle='1';toggle.className='rounded-full px-2 py-0.5 text-[11px] border border-current/20';toggle.textContent=p.reactions[msgId]||'☺ React';toggle.setAttribute('aria-label','React to message');
      const picker=document.createElement('div');picker.className='hidden items-center gap-1 rounded-full border bg-white px-2 py-1 shadow-lg';picker.style.cssText='position:absolute;z-index:10;bottom:100%;right:0;color:#111827';
      reactions.forEach(emoji=>{const b=document.createElement('button');b.type='button';b.textContent=emoji;b.className='text-lg';b.addEventListener('click',()=>{p.reactions[msgId]=emoji;save();toggle.textContent=emoji;picker.classList.add('hidden');picker.classList.remove('flex');});picker.appendChild(b);});
      toggle.addEventListener('click',()=>{picker.classList.toggle('hidden');picker.classList.toggle('flex');});bar.append(toggle,picker);bubble.appendChild(bar);
    });
    applyTheme();
  }
  function burst(emoji){
    const box=document.getElementById('chat-messages');if(!box)return;
    const layer=document.createElement('div');layer.style.cssText='position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:20';
    for(let i=0;i<9;i++){const s=document.createElement('span');s.textContent=emoji;s.style.cssText='position:absolute;left:'+(8+Math.random()*84)+'%;top:'+(45+Math.random()*35)+'%;font-size:'+(22+Math.random()*22)+'px;animation:fhPersonalBurst 1.1s ease-out forwards;animation-delay:'+(Math.random()*160)+'ms';layer.appendChild(s);}
    if(getComputedStyle(box).position==='static')box.style.position='relative';box.appendChild(layer);setTimeout(()=>layer.remove(),1500);
  }
  function detectWordEffect(chat){
    if(!chat||!Array.isArray(chat.messages))return;
    const me=window.FaceHUB?.runtime?.session?.user?.id;
    const latest=[...chat.messages].reverse().find(m=>m.from==='me'||m.sender_id===me);
    if(!latest||latest.id===lastOutgoing)return;lastOutgoing=latest.id;
    const text=String(latest.text||'').toLowerCase(),effects=prefs().effects||{};
    Object.keys(effects).some(phrase=>{if(phrase.trim()&&text.includes(phrase.toLowerCase())){burst(effects[phrase]);return true;}return false;});
  }
  function quickButton(){
    const input=document.getElementById('chat-text-input');if(!input||!activeId)return;
    let b=document.getElementById('fh-chat-quick-emoji');
    if(!b){b=document.createElement('button');b.id='fh-chat-quick-emoji';b.type='button';b.className='w-9 h-9 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center text-xl shrink-0';b.title='Send quick reaction';input.parentElement.insertBefore(b,input.nextElementSibling);
      b.addEventListener('click',async()=>{try{await window.FaceHUB.api.sendMessage(activeId,prefs().emoji||'👍',null);const send=document.querySelector('#chat-text-input');if(send)send.value='';}catch(e){toast(e.message||'Could not send reaction');}});
    }
    const emoji=prefs().emoji||'👍';
    // The thread MutationObserver calls ensureButton() after DOM changes.
    // Avoid replacing the text node when the emoji is unchanged, or the
    // observer will trigger itself forever and freeze the Messenger screen.
    if(b.textContent!==emoji)b.textContent=emoji;
    const label='Send '+emoji;
    if(b.getAttribute('aria-label')!==label)b.setAttribute('aria-label',label);
  }
  function backupExport(){
    const blob=new Blob([JSON.stringify({format:'facehub-chat-personalization',version:1,exportedAt:new Date().toISOString(),chats:chats},null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='facehub-chat-personalization-backup.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function openCustomize(){
    if(!activeId)return toast('Open a conversation first.');
    const p=prefs(),overlay=document.createElement('div');overlay.id='fh-chat-customize-modal';
    overlay.style.cssText='position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.62);display:flex;align-items:flex-end;justify-content:center;padding:10px';
    overlay.innerHTML='<section role="dialog" aria-modal="true" aria-labelledby="fh-customize-title" style="width:min(100%,480px);max-height:88dvh;overflow:auto;background:#fff;color:#111827;border-radius:22px;padding:17px;box-shadow:0 20px 70px #0005"><div style="display:flex;justify-content:space-between;align-items:center"><div><h2 id="fh-customize-title" style="font-size:19px;font-weight:800">Chat Details</h2><p style="font-size:12px;color:#64748b">Personalize '+esc(chatName())+' on this device</p></div><button data-close aria-label="Close" style="font-size:24px;padding:4px 10px">×</button></div>'+
    '<h3 style="font-weight:700;margin:16px 0 8px">Appearance</h3><div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">'+Object.keys(themes).map(k=>'<button type="button" data-theme="'+k+'" style="padding:11px;border-radius:12px;background:'+themes[k].bubble+';color:white;font-weight:700;text-align:left">'+themes[k].name+(p.theme===k?' ✓':'')+'</button>').join('')+'</div>'+
    '<label style="display:flex;gap:10px;align-items:center;margin-top:12px;padding:10px;background:#f1f5f9;border-radius:12px"><input type="checkbox" data-wallpaper '+(p.wallpaper?'checked':'')+'> Wallpaper pattern</label>'+
    '<h3 style="font-weight:700;margin:16px 0 8px">Quick reaction</h3><div style="display:flex;gap:7px;flex-wrap:wrap">'+emojis.map(e=>'<button type="button" data-emoji="'+e+'" style="font-size:22px;padding:7px;border:1px solid '+(p.emoji===e?'#1877f2':'#e2e8f0')+';border-radius:10px">'+e+'</button>').join('')+'</div>'+
    '<label style="display:block;font-size:12px;font-weight:700;margin:8px 0">Custom emoji<input data-custom-emoji maxlength="8" placeholder="Paste any emoji" style="display:block;width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:10px;margin-top:5px"></label><button type="button" data-save-custom-emoji style="padding:8px 12px;border-radius:10px;background:#1877f2;color:white;font-weight:700">Use custom emoji</button>'+
        '<h3 style="font-weight:700;margin:16px 0 8px">Nicknames</h3><label style="display:block;font-size:12px;font-weight:700;margin:8px 0">Your nickname<input data-you maxlength="40" value="'+esc(p.you)+'" placeholder="Your name" style="display:block;width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:10px;margin-top:5px"></label>'+
    '<label style="display:block;font-size:12px;font-weight:700;margin:8px 0">Their nickname<input data-other maxlength="40" value="'+esc(p.other)+'" placeholder="'+esc(chatName())+'" style="display:block;width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:10px;margin-top:5px"></label>'+
    '<h3 style="font-weight:700;margin:16px 0 6px">Word effects</h3><p style="font-size:11px;color:#64748b">One phrase = one emoji per line (example: gg = 🔥).</p><textarea data-effects rows="4" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:10px">'+esc(Object.keys(p.effects||{}).map(k=>k+' = '+p.effects[k]).join('\n'))+'</textarea>'+
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px"><button data-export style="flex:1;padding:11px;border-radius:10px;background:#e2e8f0;font-weight:700">Export backup</button><button data-import style="flex:1;padding:11px;border-radius:10px;background:#e2e8f0;font-weight:700">Import backup</button><button data-reset style="padding:11px;border-radius:10px;background:#fee2e2;color:#991b1b;font-weight:700">Reset</button></div><p style="font-size:10px;color:#64748b;margin-top:10px">Messages stay in FaceHUB Messenger. This backup contains local preferences and reactions only, never credentials.</p><input data-file type="file" accept="application/json,.json" hidden></section>';
    document.body.appendChild(overlay);
    const close=()=>overlay.remove();overlay.querySelector('[data-close]').onclick=close;overlay.addEventListener('click',e=>{if(e.target===overlay)close();});
    overlay.querySelectorAll('[data-theme]').forEach(b=>b.onclick=()=>{p.theme=b.dataset.theme;save();addNotice('You changed the theme to '+themes[p.theme].name+'.');close();applyTheme();openCustomize();});
    overlay.querySelector('[data-wallpaper]').onchange=e=>{p.wallpaper=e.target.checked;save();addNotice('You '+(p.wallpaper?'enabled':'disabled')+' the chat wallpaper pattern.');applyTheme();};
    overlay.querySelectorAll('[data-emoji]').forEach(b=>b.onclick=()=>{p.emoji=b.dataset.emoji;save();addNotice('You changed the quick reaction to '+p.emoji+'.');close();quickButton();openCustomize();});
    overlay.querySelector('[data-you]').onchange=e=>{p.you=e.target.value.trim();save();addNotice('You updated your nickname.');decorateMessages();};
    overlay.querySelector('[data-other]').onchange=e=>{p.other=e.target.value.trim();save();addNotice('You updated the conversation nickname.');applyTheme();};
    overlay.querySelector('[data-effects]').onchange=e=>{const next={};e.target.value.split('\n').forEach(line=>{const m=line.match(/^\s*(.{1,40}?)\s*=\s*(\S+)\s*$/);if(m&&Array.from(m[2]).length<=4)next[m[1].trim()]=m[2];});p.effects=next;save();addNotice('You updated word effects.');};
    overlay.querySelector('[data-save-custom-emoji]').onclick=()=>{const value=overlay.querySelector('[data-custom-emoji]').value.trim();if(!value||Array.from(value).length>8){toast('Enter one emoji (or a short emoji sequence).');return;}p.emoji=value;save();addNotice('You changed the quick reaction to '+p.emoji+'.');close();quickButton();openCustomize();};
    overlay.querySelector('[data-export]').onclick=backupExport;
    const file=overlay.querySelector('[data-file]');overlay.querySelector('[data-import]').onclick=()=>file.click();
    file.onchange=async()=>{try{const data=JSON.parse(await file.files[0].text());if(data.format!=='facehub-chat-personalization'||data.version!==1||!data.chats||typeof data.chats!=='object')throw new Error('Invalid FaceHUB personalization backup.');chats=data.chats;save();close();applyTheme();decorateMessages();quickButton();toast('Chat personalization backup imported.');}catch(e){toast(e.message||'Could not import backup.');}};
    overlay.querySelector('[data-reset]').onclick=()=>{if(!confirm('Reset this conversation’s personalization?'))return;chats[idSafe(activeId)]=fresh();save();addNotice('You reset chat customization to default.');close();applyTheme();decorateMessages();quickButton();};
  }
  function ensureButton(){
    const header=document.querySelector('#messenger-thread-view > div:first-child'),actions=header&&header.lastElementChild;
    if(actions&&!document.getElementById('fh-chat-customize')){const b=document.createElement('button');b.id='fh-chat-customize';b.type='button';b.title='Chat details and customization';b.setAttribute('aria-label','Customize this chat');b.className='w-8 h-8 rounded-full hover:bg-blue-50 dark:hover:bg-blue-900/20 text-fh-blue flex items-center justify-center';b.innerHTML='<i class="fa-solid fa-palette text-sm"></i>';b.onclick=openCustomize;actions.appendChild(b);}
    quickButton();
  }
  window.FaceHUBChatPersonalization={
    afterRender:function(chat){if(!chat||!chat.id)return;const header=document.getElementById('chat-header-name');if(header&&header.dataset.fhChatId!==String(chat.id)){header.dataset.fhChatId=String(chat.id);header.dataset.fhRealName=chat.name||header.textContent;}const box=document.getElementById('chat-messages');if(box)box.dataset.conversationId=String(chat.id);activeId=String(chat.id);ensureButton();decorateMessages();detectWordEffect(chat);},
    openCustomize:openCustomize,
    exportBackup:backupExport
  };
  const style=document.createElement('style');style.textContent='@keyframes fhPersonalBurst{0%{transform:translateY(0) scale(.5);opacity:0}15%{opacity:1}100%{transform:translateY(-125px) scale(1.35) rotate(24deg);opacity:0}}#chat-messages[data-fh-wallpaper="true"]{background-image:radial-gradient(rgba(100,116,139,.14) 1px,transparent 1px)!important;background-size:18px 18px!important} #messenger-thread-view .text-fh-blue,#messenger-thread-view a{color:var(--fh-chat-accent,#1877f2)!important}#messenger-thread-view .bg-fh-blue{background:var(--fh-chat-accent,#1877f2)!important}#fh-chat-customize{color:var(--fh-chat-accent,#1877f2)}@media(max-width:380px){#fh-chat-customize-modal section{padding:13px!important}}';document.head.appendChild(style);
  const root=document.getElementById('messenger-thread-view');
  if(root)new MutationObserver(()=>{if(activeId)ensureButton();}).observe(root,{childList:true,subtree:true});
})();