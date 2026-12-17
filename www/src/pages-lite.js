/* FaceHUB Pages Lite — local-first Page identity and management UI.
   Remote Supabase publishing is still handled by the existing API layer. */
(function () {
  'use strict';
  const KEY = 'facehub_pages_lite_v1';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const uid = () => 'pg_' + Date.now() + '_' + Math.random().toString(36).slice(2,8);
  const base = () => ({
    activeIdentity:{type:'profile',pageId:null}, visitorMode:false, dataSaver:false,
    pages:[{id:'facehub-creator',name:'FaceHUB Creators',category:'Digital Creator',bio:'Stories, updates and community highlights from FaceHUB.',intro:'Welcome to our official creator community.',avatar:'',cover:'',followers:128,likes:96,website:'',contact:'',posts:[{id:'welcome-post',text:'Welcome to the FaceHUB Page experience! Share updates, photos and videos with your community.',media:null,createdAt:Date.now()-86400000,reactions:{Like:12,Love:3},myReaction:'',comments:[],shares:2,pinned:true,commentsEnabled:true,views:128}],inbox:[],notifications:[],following:false}],
    version:1
  });
  let data;
  try { data = Object.assign(base(), JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (_) { data = base(); }
  if (!Array.isArray(data.pages) || !data.pages.length) data.pages = base().pages;
  data.activeIdentity = data.activeIdentity || {type:'profile',pageId:null};
  let tab = 'posts', pendingMedia = null, visitor = false;
  const loadedMedia = new Set();
  const current = () => data.pages.find(p => p.id === data.activeIdentity.pageId) || data.pages[0];
  const actingPage = () => data.activeIdentity.type === 'page' && !!current();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch(e) { toast('Storage is full. Reduce photo/video size.'); } };
  const toast = (m) => { if (typeof window.showToast === 'function') window.showToast(m); else alert(m); };
  const profileName = () => (typeof state !== 'undefined' ? state : null)?.profile?.name || 'Personal Profile';
  const profileAvatar = () => (typeof state !== 'undefined' ? state : null)?.profile?.avatar || window.DEFAULT_AVATAR || '';
  const identityName = () => actingPage() ? current().name : profileName();
  const identityAvatar = () => actingPage() ? (current().avatar || profileAvatar()) : profileAvatar();
  const allPosts = () => data.pages.flatMap(p => p.posts || []);
  const metric = (p) => (p.posts||[]).reduce((a,x)=>a+(x.views||0)+(x.shares||0)+Object.values(x.reactions||{}).reduce((n,v)=>n+v,0)+(x.comments||[]).length,0);
  function switchIdentity(type, id) {
    data.activeIdentity = type === 'page' ? {type:'page',pageId:id || current().id} : {type:'profile',pageId:null};
    save(); syncIdentity(); renderPageView();
    if (typeof window.renderFeed === 'function') window.renderFeed();
    toast(type === 'page' ? 'Acting as ' + current().name : 'Switched to your personal profile');
  }
  function syncIdentity() {
    const name = identityName(), avatar = identityAvatar();
    ['composer-avatar','feed-status-avatar','menu-profile-avatar'].forEach(id => { const el=$(id); if(el) el.src=avatar; });
    const menuName=$('menu-profile-name'); if(menuName) menuName.textContent=name;
    const note=$('menu-profile-note'); if(note) note.textContent=actingPage()?'Page identity active':'Personal profile';
    const composer=$('feed-composer-text'); if(composer) composer.placeholder=actingPage()?'Publish as '+name+'…':"What's on your mind?";
    const switcher=$('fh-identity-switcher'); if(switcher) switcher.textContent=name+' ▾';
  }
  function addHeaderSwitcher() {
    const header=$('app-header'); if(!header || $('fh-identity-switcher')) return;
    const row=header.querySelector('.flex.items-center.justify-between');
    if(!row) return;
    const wrap=document.createElement('div'); wrap.className='relative shrink-0';
    wrap.innerHTML='<button id="fh-identity-switcher" class="px-2 py-1.5 rounded-full bg-blue-50 dark:bg-blue-900/30 text-fh-blue text-[10px] font-bold max-w-[100px] truncate" type="button">Profile ▾</button><div id="fh-identity-menu" class="hidden absolute right-0 top-9 z-50 w-56 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-xl p-2"></div>';
    row.appendChild(wrap);
    $('fh-identity-switcher').addEventListener('click', () => {
      const menu=$('fh-identity-menu'); menu.classList.toggle('hidden');
      menu.innerHTML='<button class="w-full text-left p-2 rounded-lg text-xs hover:bg-gray-100 dark:hover:bg-gray-800" onclick="FaceHubPages.switchIdentity(\'profile\')">👤 '+esc(profileName())+' <span class="text-gray-400">Personal profile</span></button>'+data.pages.map(p=>'<button class="w-full text-left p-2 rounded-lg text-xs hover:bg-gray-100 dark:hover:bg-gray-800" onclick="FaceHubPages.switchIdentity(\'page\',\''+p.id+'\')">📄 '+esc(p.name)+' <span class="text-gray-400">Page</span></button>').join('');
    });
  }
  function compressImage(file, max=900) {
    return new Promise((resolve,reject)=>{
      const reader=new FileReader(); reader.onerror=reject;
      reader.onload=()=>{ const img=new Image(); img.onerror=reject; img.onload=()=>{
        const scale=Math.min(1,max/Math.max(img.width,img.height)), canvas=document.createElement('canvas');
        canvas.width=Math.round(img.width*scale); canvas.height=Math.round(img.height*scale);
        canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
        resolve(canvas.toDataURL('image/jpeg',0.78));
      }; img.src=reader.result; }; reader.readAsDataURL(file);
    });
  }
  async function mediaFrom(file) {
    if(!file) return null;
    if(file.type.startsWith('image/')) return {type:'image',url:await compressImage(file)};
    if(file.type.startsWith('video/')) {
      if(file.size>8*1024*1024) throw new Error('For local storage, videos must be 8 MB or smaller. Upload larger videos through the online video service.');
      return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve({type:'video',url:r.result});r.onerror=reject;r.readAsDataURL(file);});
    }
    throw new Error('Choose an image or video file.');
  }
  function openCreatePage() {
    const html='<div id="fh-create-overlay" class="fixed inset-0 z-[90] bg-black/60 flex items-end sm:items-center justify-center p-2"><form id="fh-create-form" class="w-full max-w-md bg-white dark:bg-gray-900 rounded-2xl p-4 space-y-3 max-h-[90vh] overflow-y-auto"><div class="flex justify-between"><h3 class="font-extrabold text-base">Create a Page</h3><button type="button" onclick="FaceHubPages.closeCreate()" class="text-xl">×</button></div><input name="name" required maxlength="60" placeholder="Page name" class="w-full p-3 rounded-xl bg-gray-100 dark:bg-gray-800 text-sm"><select name="category" class="w-full p-3 rounded-xl bg-gray-100 dark:bg-gray-800 text-sm"><option>Digital Creator</option><option>Gaming</option><option>Business</option><option>Entertainment</option><option>Community</option><option>Education</option></select><textarea name="bio" maxlength="180" placeholder="Short bio / intro" class="w-full p-3 rounded-xl bg-gray-100 dark:bg-gray-800 text-sm"></textarea><label class="block text-xs">Profile photo <input name="avatar" type="file" accept="image/*" class="block mt-1 text-xs"></label><label class="block text-xs">Cover photo <input name="cover" type="file" accept="image/*" class="block mt-1 text-xs"></label><div class="flex gap-2"><button type="button" onclick="FaceHubPages.closeCreate()" class="flex-1 p-3 rounded-xl bg-gray-100 dark:bg-gray-800 text-sm font-bold">Cancel</button><button class="flex-1 p-3 rounded-xl bg-fh-blue text-white text-sm font-bold">Create Page</button></div></form></div>';
    document.body.insertAdjacentHTML('beforeend',html);
    $('fh-create-form').addEventListener('submit', async e=>{
      e.preventDefault(); const f=e.currentTarget, fd=new FormData(f), name=String(fd.get('name')||'').trim();
      if(!name) return;
      try {
        const p={id:uid(),name,category:String(fd.get('category')),bio:String(fd.get('bio')||''),intro:String(fd.get('bio')||''),avatar:'',cover:'',followers:0,likes:0,website:'',contact:'',posts:[],inbox:[],notifications:[],following:false};
        if(fd.get('avatar')?.size) p.avatar=await compressImage(fd.get('avatar'),420);
        if(fd.get('cover')?.size) p.cover=await compressImage(fd.get('cover'),1200);
        if(window.FaceHUB?.runtime?.session){p.id=await window.FaceHUB.api.createPage(p.name,p.bio);p.remote=true;const d=await window.FaceHUB.api.loadPageDashboard(p.id);p.ownedPages=d.ownedPages||[];p.followers=d.followers||0;p.posts=(d.posts||[]).map(x=>({id:x.id,text:x.text||'',media:x.media||null,createdAt:Date.parse(x.time)||Date.now(),reactions:{},comments:[],shares:0,views:0,pinned:!!x.pinned,commentsEnabled:true}));}data.pages.push(p); data.activeIdentity={type:'page',pageId:p.id}; save(); closeCreate(); tab='posts'; renderPageView(); syncIdentity(); toast(p.remote?'Page created online.':'Page created on this device.');
      } catch(err) { toast(err.message||'Could not create Page'); }
    });
  }
  function closeCreate(){ $('fh-create-overlay')?.remove(); }
  async function refreshRemotePages(){
    const api=window.FaceHUB?.api, session=window.FaceHUB?.runtime?.session;
    if(!api||!session)return;
    try{
      const first=await api.loadPageDashboard();
      const ids=(first.ownedPages||[]).map(x=>x.id);
      if(!ids.length)return;
      const dashboards=await Promise.all(ids.map(id=>api.loadPageDashboard(id)));
      data.pages=dashboards.filter(x=>x.id).map(x=>({id:x.id,remote:true,name:x.name,category:'Digital Creator',bio:x.bio||'',intro:x.bio||'',avatar:'',cover:'',followers:x.followers||0,likes:0,website:'',contact:'',posts:(x.posts||[]).map(p=>({id:p.id,text:p.text||'',media:p.media||null,createdAt:Date.parse(p.time)||Date.now(),reactions:{},comments:[],shares:0,views:0,pinned:!!p.pinned,commentsEnabled:true})),inbox:[],notifications:[],following:!!x.isFollowing,ownedPages:x.ownedPages||[]}));
      if(typeof state!=='undefined'){const remoteFeed=data.pages.flatMap(pg=>pg.posts.map(post=>({id:post.id,author:pg.name,avatar:pg.avatar||profileAvatar(),time:'Page · '+new Date(post.createdAt).toLocaleString(),text:post.text,media:post.media,likes:0,liked:false,shares:0,reposts:0,bookmarked:false,isOwn:true,pageId:pg.id,category:pg.category,comments:[]})));const ids=new Set(remoteFeed.map(x=>x.id));state.posts=(state.posts||[]).filter(x=>!x.pageId||!ids.has(x.id));state.posts.push(...remoteFeed);state.posts.sort((a,b)=>String(b.time).localeCompare(String(a.time)));state.videos=(state.videos||[]).filter(v=>!v.pageId);state.videos.push(...remoteFeed.filter(x=>x.media?.type==='video').map(x=>({id:x.id,author:x.author,avatar:x.avatar,caption:x.text,category:x.category,url:x.media.url,likes:x.likes,liked:false,shares:0,reposts:0,bookmarked:false,comments:[],pageId:x.pageId})));}
      const selected=data.activeIdentity?.pageId;
      if(!data.pages.some(p=>p.id===selected))data.activeIdentity={type:'page',pageId:data.pages[0].id};
      save();syncIdentity();if(!$('menu-sub-page')?.classList.contains('hidden'))renderPageView();
    }catch(e){console.warn('[FaceHUB] Page sync unavailable:',e);}
  }
  function renderPageView() {
    const root=$('menu-sub-page'); if(!root) return;
    const p=current(); if(!p) return;
    const admin=actingPage() && !visitor;
    const posts=[...(p.posts||[])].sort((a,b)=>(b.pinned?1:0)-(a.pinned?1:0)||b.createdAt-a.createdAt);
    const photos=posts.filter(x=>x.media?.type==='image'), videos=posts.filter(x=>x.media?.type==='video');
    const reactions=['Like','Love','Haha','Care','Wow','Sad','Angry'];
    const tabs=['posts','about','photos','videos','insights','inbox','notifications','settings'];
    let body='';
    if(tab==='posts') body=(admin?'<div class="bg-white dark:bg-fh-darkCard p-3 space-y-2"><textarea id="fh-post-text" rows="2" placeholder="Write a post as '+esc(p.name)+'…" class="w-full p-3 rounded-xl bg-gray-100 dark:bg-gray-800 text-sm"></textarea><input id="fh-post-media" type="file" accept="image/*,video/*" class="w-full text-xs"><button onclick="FaceHubPages.publish()" class="w-full p-2.5 rounded-xl bg-fh-blue text-white text-sm font-bold">Publish as Page</button></div>':'')+
      (posts.length?posts.map(x=>'<article class="bg-white dark:bg-fh-darkCard p-3.5 rounded-xl space-y-2"><div class="flex items-center gap-2"><img src="'+esc(p.avatar||profileAvatar())+'" class="w-9 h-9 rounded-full object-cover"><div class="flex-1"><b class="text-sm">'+esc(p.name)+'</b><div class="text-[10px] text-gray-500">'+new Date(x.createdAt).toLocaleString()+' · '+esc(p.category)+'</div></div>'+(admin?'<button onclick="FaceHubPages.pin(\''+x.id+'\')" class="text-xs text-amber-600">📌</button><button onclick="FaceHubPages.remove(\''+x.id+'\')" class="text-xs text-red-500">Delete</button>':'')+'</div><p class="text-sm whitespace-pre-wrap">'+esc(x.text)+'</p>'+(x.media?(x.media.type==='image'?'<img src="'+x.media.url+'" class="w-full rounded-xl max-h-80 object-cover">':'<video src="'+x.media.url+'" controls playsinline class="w-full rounded-xl max-h-80 bg-black"></video>'):'')+'<div class="flex flex-wrap gap-2 text-xs border-t pt-2">'+['Like','Love','Haha','Care','Wow','Sad','Angry'].map((r,i)=>'<button onclick="FaceHubPages.react(\''+x.id+'\',\''+r+'\')" class="px-1.5 py-1 rounded-lg '+(x.myReaction===r?'text-fh-blue font-bold':'')+'">'+['👍','❤️','😂','🤗','😮','😢','😡'][i]+' '+r+'</button>').join('')+'<button onclick="FaceHubPages.share(\''+x.id+'\')">↗ Share ('+(x.shares||0)+')</button><button onclick="FaceHubPages.comment(\''+x.id+'\')">💬 Comment ('+(x.comments||[]).length+')</button><label class="ml-auto"><input type="checkbox" '+(x.commentsEnabled?'checked':'')+' onchange="FaceHubPages.comments(\''+x.id+'\',this.checked)"> <span class="text-[10px]">Comments on</span></label></div>'+(x.comments||[]).map(c=>'<div class="ml-3 p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-xs"><b>'+esc(c.author)+'</b> <span class="text-[9px] text-blue-500">'+esc(c.identity)+'</span><p>'+esc(c.text)+'</p>'+(c.replies||[]).map(r=>'<div class="ml-3 mt-1"><b>'+esc(r.author)+'</b> <span class="text-[9px] text-blue-500">'+esc(r.identity||'')+'</span> · '+esc(r.text)+'</div>').join('')+'<button onclick="FaceHubPages.reply(\''+x.id+'\',\''+c.id+'\')" class="mt-1 text-fh-blue">Reply</button></div>').join('')+'</article>').join(''):'<div class="p-8 text-center text-xs text-gray-500 bg-white dark:bg-fh-darkCard rounded-xl">No Page posts yet.</div>');
    if(tab==='about') body='<div class="bg-white dark:bg-fh-darkCard p-4 rounded-xl space-y-3 text-sm"><h3 class="font-bold">About '+esc(p.name)+'</h3><p>'+esc(p.bio||'No intro added yet.')+'</p><p><b>Category:</b> '+esc(p.category)+'</p><p><b>Followers:</b> '+p.followers+'</p><p><b>Website:</b> '+esc(p.website||'Not added')+'</p><p><b>Contact:</b> '+esc(p.contact||'Not added')+'</p></div>';
    if(tab==='photos'||tab==='videos'){const list=tab==='photos'?photos:videos;body=list.length?'<div class="grid grid-cols-2 gap-2">'+list.map(x=>x.media.type==='image'?'<img src="'+x.media.url+'" class="w-full aspect-square object-cover rounded-xl">':'<video src="'+x.media.url+'" controls class="w-full aspect-square object-cover rounded-xl bg-black"></video>').join('')+'</div>':'<div class="p-8 text-center text-xs text-gray-500 bg-white dark:bg-fh-darkCard rounded-xl">No '+tab+' yet.</div>';}
    if(tab==='insights') body='<div class="grid grid-cols-2 gap-2">'+[['Followers',p.followers],['Page likes',p.likes],['Post reach',metric(p)],['Engagement',(p.posts||[]).reduce((a,x)=>a+Object.values(x.reactions||{}).reduce((n,v)=>n+v,0)+(x.comments||[]).length+(x.shares||0),0)],['Posts',(p.posts||[]).length],['Net new followers',p.netNew||0]].map(x=>'<div class="p-4 rounded-xl bg-white dark:bg-fh-darkCard"><b class="text-xl">'+x[1]+'</b><p class="text-xs text-gray-500">'+x[0]+'</p></div>').join('')+'</div>';
    if(tab==='notifications') body='<div class="bg-white dark:bg-fh-darkCard p-3 rounded-xl space-y-2"><h3 class="font-bold text-sm">Page notifications</h3>'+(p.notifications||[]).map(n=>'<div class="p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-xs">'+esc(n.text)+'<p class="text-[10px] text-gray-400">'+new Date(n.at).toLocaleString()+'</p></div>').join('')+'</div>';
    if(tab==='inbox') body='<div class="bg-white dark:bg-fh-darkCard p-3 rounded-xl space-y-3"><h3 class="font-bold text-sm">Page Inbox</h3>'+(p.inbox||[]).map(m=>'<div class="p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-xs"><b>'+esc(m.from)+'</b><p>'+esc(m.text)+'</p><p class="text-[10px] text-gray-400">'+esc(m.reply||'Awaiting Page reply')+'</p><button onclick="FaceHubPages.replyInbox(\''+m.id+'\')" class="text-fh-blue mt-1">Reply as Page</button></div>').join('')+'<p class="text-[10px] text-gray-500">Messages here are local Page inbox records. Connect the messaging backend for live conversations.</p></div>';
    if(tab==='settings') body='<form id="fh-edit-form" class="bg-white dark:bg-fh-darkCard p-4 rounded-xl space-y-2"><h3 class="font-bold text-sm">Edit Page Info</h3><input name="name" value="'+esc(p.name)+'" class="w-full p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-sm"><select name="category" class="w-full p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-sm">'+['Digital Creator','Gaming','Business','Entertainment','Community','Education'].map(x=>'<option '+(p.category===x?'selected':'')+'>'+x+'</option>').join('')+'</select><textarea name="bio" class="w-full p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-sm" placeholder="Bio">'+esc(p.bio)+'</textarea><input name="contact" value="'+esc(p.contact)+'" placeholder="Contact info" class="w-full p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-sm"><input name="website" value="'+esc(p.website)+'" placeholder="Website" class="w-full p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-sm"><label class="block text-xs">Profile photo <input name="avatar" type="file" accept="image/*"></label><label class="block text-xs">Cover photo <input name="cover" type="file" accept="image/*"></label><button class="w-full p-2 rounded-lg bg-fh-blue text-white text-sm font-bold">Save Page</button></form><div class="bg-white dark:bg-fh-darkCard p-3 rounded-xl text-xs space-y-2"><label class="flex justify-between">Data Saver <input type="checkbox" '+(data.dataSaver?'checked':'')+' onchange="FaceHubPages.dataSaver(this.checked)"></label><button onclick="FaceHubPages.backup()" class="w-full p-2 rounded-lg bg-blue-50 text-fh-blue font-bold">Export JSON backup</button><label class="block p-2 rounded-lg bg-gray-100 dark:bg-gray-800">Restore JSON backup <input type="file" accept="application/json" onchange="FaceHubPages.restore(event)" class="block mt-1"></label></div>';
    root.innerHTML='<div class="sticky top-0 z-10 bg-white dark:bg-fh-darkCard border-b p-2 flex items-center justify-between"><button onclick="backToMenuHome()" class="text-sm font-bold">‹ Menu</button><b class="text-sm">Pages</b><button onclick="FaceHubPages.create()" class="text-fh-blue text-xs font-bold">+ Create</button></div><div class="p-2 bg-white dark:bg-fh-darkCard"><div class="flex gap-2 items-center"><select onchange="FaceHubPages.select(this.value)" class="flex-1 p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-xs">'+data.pages.map(q=>'<option value="'+q.id+'" '+(q.id===p.id?'selected':'')+'>'+esc(q.name)+'</option>').join('')+'</select><button onclick="FaceHubPages.switchIdentity(\'profile\')" class="px-3 py-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-xs">Personal</button><button onclick="FaceHubPages.switchIdentity(\'page\',\''+p.id+'\')" class="px-3 py-2 rounded-lg bg-blue-50 text-fh-blue text-xs">Act as Page</button></div></div><div class="bg-white dark:bg-fh-darkCard"><div class="relative h-32 bg-gray-200 dark:bg-gray-800">'+(p.cover?'<img src="'+p.cover+'" class="w-full h-full object-cover">':'<div class="w-full h-full bg-gradient-to-r from-blue-700 to-sky-400"></div>')+'<img src="'+esc(p.avatar||profileAvatar())+'" class="absolute -bottom-8 left-4 w-16 h-16 rounded-full object-cover border-4 border-white dark:border-fh-darkCard"></div><div class="pt-10 px-4 pb-3"><h2 class="font-extrabold text-lg">'+esc(p.name)+'</h2><p class="text-xs text-gray-500">'+esc(p.category)+' · '+p.followers+' followers · '+p.likes+' likes</p><p class="text-xs mt-2">'+esc(p.bio)+'</p><div class="flex gap-2 mt-3">'+(admin?'<button onclick="FaceHubPages.publishFocus()" class="flex-1 p-2 rounded-lg bg-fh-blue text-white text-xs font-bold">Create Post</button><button onclick="FaceHubPages.manage()" class="flex-1 p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-xs font-bold">Professional Dashboard</button>':'<button onclick="FaceHubPages.follow()" class="flex-1 p-2 rounded-lg bg-fh-blue text-white text-xs font-bold">'+(p.following?'Following':'Like / Follow')+'</button><button onclick="FaceHubPages.message()" class="flex-1 p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-xs font-bold">Message Page</button><button onclick="FaceHubPages.invite()" class="flex-1 p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-xs font-bold">Share / Invite</button>')+'<button onclick="FaceHubPages.visitor()" class="px-3 p-2 rounded-lg bg-gray-100 dark:bg-gray-800 text-xs">'+(visitor?'Admin view':'Visitor view')+'</button></div></div></div><div class="grid grid-cols-4 sm:grid-cols-7 bg-white dark:bg-fh-darkCard border-y text-[10px] font-bold">'+tabs.map(t=>'<button onclick="FaceHubPages.tab(\''+t+'\')" class="py-3 capitalize '+(tab===t?'text-fh-blue border-b-2 border-fh-blue':'text-gray-500')+'">'+t+'</button>').join('')+'</div><div class="p-2 space-y-2">'+body+'</div>';
    const form=$('fh-edit-form'); if(form) form.addEventListener('submit',async e=>{e.preventDefault();const fd=new FormData(form);const nextName=String(fd.get('name')||p.name).trim(),nextBio=String(fd.get('bio'));if(p.remote)await window.FaceHUB.api.updatePageSettings(p.id,{name:nextName,description:nextBio});p.name=nextName;p.category=String(fd.get('category'));p.bio=nextBio;p.contact=String(fd.get('contact'));p.website=String(fd.get('website'));if(fd.get('avatar')?.size)p.avatar=await compressImage(fd.get('avatar'),420);if(fd.get('cover')?.size)p.cover=await compressImage(fd.get('cover'),1200);save();renderPageView();syncIdentity();toast(p.remote?'Page info updated online (name and bio).':'Page info saved on this device.');});
  }
  async function publish() {
    const p=current(), text=$('fh-post-text')?.value.trim(), file=$('fh-post-media')?.files?.[0];
    if(!text&&!file)return toast('Write something or attach media.');
    try {
      const media=await mediaFrom(file); if(p.remote&&window.FaceHUB?.runtime?.session){await window.FaceHUB.api.createPagePost(p.id,text,file||null);await refreshRemotePages();toast('Page post published online.');return;} const post={id:uid(),text,media,createdAt:Date.now(),reactions:{},myReaction:'',comments:[],shares:0,views:0,pinned:false,commentsEnabled:true};
      p.posts.unshift(post); p.netNew=p.netNew||0; save();
      const feedPost={id:post.id,author:p.name,avatar:p.avatar||profileAvatar(),time:'Just now · Page',text,media,likes:0,liked:false,shares:0,reposts:0,bookmarked:false,isOwn:true,comments:[],pageId:p.id,category:p.category};
      if(typeof state!=='undefined'){state.posts=state.posts||[];state.posts.unshift(feedPost);}
      if(media?.type==='video'&&typeof state!=='undefined'){state.videos=state.videos||[];state.videos.unshift({id:post.id,author:p.name,avatar:feedPost.avatar,caption:text,category:p.category,url:media.url,likes:0,liked:false,shares:0,reposts:0,bookmarked:false,comments:[]});}
      save();renderPageView();if(typeof window.renderFeed==='function')window.renderFeed();if(typeof window.renderVideos==='function')window.renderVideos();toast('Page post added to Page and Feed on this device.');
    } catch(e){toast(e.message||'Could not publish.');}
  }
  function findPost(id){return current().posts.find(x=>x.id===id);}
  function notify(text){const p=current();p.notifications=p.notifications||[];p.notifications.unshift({id:uid(),text,at:Date.now()});}
  function react(id,type){const x=findPost(id);if(!x)return;x.reactions=x.reactions||{};x.reactions[type]=(x.reactions[type]||0)+1;x.myReaction=type;notify('New '+type+' reaction on a Page post.');save();renderPageView();}
  function comment(id){const x=findPost(id);if(!x||!x.commentsEnabled)return toast('Comments are turned off.');const text=prompt('Write a comment:');if(!text?.trim())return;x.comments.push({id:uid(),author:identityName(),identity:actingPage()?'Page':'Personal profile',text:text.trim(),replies:[]});notify('New comment on a Page post.');save();renderPageView();}
  function reply(id,cid){const x=findPost(id),c=x?.comments.find(q=>q.id===cid);if(!c)return;const text=prompt('Reply to '+c.author+':');if(!text?.trim())return;c.replies.push({author:identityName(),identity:actingPage()?'Page':'Personal profile',text:text.trim()});notify('New reply on a Page conversation.');save();renderPageView();}
  function share(id){const x=findPost(id);if(!x)return;x.shares=(x.shares||0)+1;notify('A Page post was shared.');save();renderPageView();toast('Share recorded.');}
  async function pin(id){const x=findPost(id);if(!x)return;try{if(current().remote)await window.FaceHUB.api.setPagePostPinned(id,!x.pinned);x.pinned=!x.pinned;save();renderPageView();}catch(e){toast(e.message||'Could not pin post.');}}
  function commentsEnabled(id,value){const x=findPost(id);if(!x)return;x.commentsEnabled=!!value;save();renderPageView();}
  function loadMedia(id){const x=findPost(id);if(!x?.media)return;const el=document.querySelector('[data-page-media="'+id+'"]');if(!el)return;const url=el.dataset.full;el.outerHTML=x.media.type==='image'?'<img src="'+url+'" class="w-full rounded-xl max-h-80 object-cover">':'<video src="'+url+'" controls playsinline class="w-full rounded-xl max-h-80 bg-black"></video>';}
  async function remove(id){if(!confirm('Delete this Page post?'))return;const p=current();try{if(p.remote)await window.FaceHUB.api.deletePagePost(id);p.posts=p.posts.filter(x=>x.id!==id);if(typeof state!=='undefined')state.posts=state.posts.filter(x=>x.id!==id);save();renderPageView();if(window.renderFeed)window.renderFeed();}catch(e){toast(e.message||'Could not delete Page post.');}}
  function loadMedia(id){loadedMedia.add(id);renderPageView();}
  function editPost(id){const x=findPost(id);if(!x)return;const text=prompt('Edit Page post:',x.text||'');if(text===null)return;x.text=text;save();renderPageView();}
  function toggleComments(id,value){const x=findPost(id);if(!x)return;x.commentsEnabled=!!value;save();renderPageView();}
  async function follow(){const p=current();try{if(p.remote){if(p.following)await window.FaceHUB.api.unfollowPage(p.id);else await window.FaceHUB.api.followPage(p.id);}p.following=!p.following;p.followers=Math.max(0,p.followers+(p.following?1:-1));p.likes=Math.max(0,p.likes+(p.following?1:-1));save();renderPageView();}catch(e){toast(e.message||'Could not update follow.');}}
  function message(){const p=current();p.inbox.unshift({id:uid(),from:profileName(),text:prompt('Message '+p.name+':')||'',reply:''});p.inbox=p.inbox.filter(x=>x.text);save();toast('Message saved to local Page inbox.');}
  function replyInbox(id){const m=current().inbox.find(x=>x.id===id);if(!m)return;m.reply=prompt('Reply as '+current().name+':')||m.reply;save();renderPageView();}
  function backup(){const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='facehub-pages-backup.json';a.click();URL.revokeObjectURL(url);}
  function restore(e){const f=e.target.files?.[0];if(!f)return;const r=new FileReader();r.onload=()=>{try{const parsed=JSON.parse(r.result);if(!Array.isArray(parsed.pages))throw Error();data=Object.assign(base(),parsed);save();renderPageView();syncIdentity();toast('Pages backup restored.');}catch(_){toast('Invalid Pages backup file.');}};r.readAsText(f);}
  function setDataSaver(v){data.dataSaver=!!v;save();toast('Data Saver '+(v?'enabled':'disabled'));}
  function publishFocus(){tab='posts';renderPageView();setTimeout(()=>$('fh-post-text')?.focus(),0);}
  function manage(){tab='insights';renderPageView();}
  function select(id){data.activeIdentity={type:'page',pageId:id};save();renderPageView();syncIdentity();}
  function setTab(t){tab=t;renderPageView();}
  function visitorMode(){visitor=!visitor;renderPageView();}
  function switchFromMenu(sub,opt){if(sub==='page'){if(typeof window.switchTab==='function')window.switchTab('menu');$('menu-home')?.classList.add('hidden');document.querySelectorAll('#tab-menu [id^="menu-sub-"]').forEach(x=>x.classList.add('hidden'));$('menu-sub-page')?.classList.remove('hidden');renderPageView();return;} if(originalOpen) return originalOpen(sub,opt);}
  const originalOpen=window.openMenuSub;
  const originalFeedPublish=window.publishFeedPost;
  window.publishFeedPost=function(){if(actingPage()){publishFocus();toast('You are posting as '+current().name+'. Use the Page composer.');return;}if(originalFeedPublish)return originalFeedPublish();};
  let pageFeedCommentCtx=null;
  const originalToggleLike=window.toggleLikePost, originalOpenComments=window.openCommentsModal, originalSubmitComment=window.submitComment, originalShare=window.shareFeedPost;
  function pageForPost(post){return post?.pageId?data.pages.find(p=>p.id===post.pageId):null;}
  window.toggleLikePost=function(id){
    const post=(typeof state!=='undefined'?state.posts:[]).find(x=>x.id===id), page=pageForPost(post);
    if(!page){if(originalToggleLike)return originalToggleLike(id);return;}
    const item=page.posts.find(x=>x.id===id);if(!item)return;
    item.reactions=item.reactions||{};item.reactions.Like=(item.reactions.Like||0)+1;item.myReaction='Like';
    page.notifications=page.notifications||[];page.notifications.unshift({id:uid(),text:'New Like reaction on a Page post.',at:Date.now()});
    post.likes=(post.likes||0)+1;post.liked=true;save();if(window.renderFeed)window.renderFeed();
  };
  window.openCommentsModal=function(source,id){
    const post=source==='feed'?(typeof state!=='undefined'?state.posts:[]).find(x=>x.id===id):null,page=pageForPost(post);
    if(!page){if(originalOpenComments)return originalOpenComments(source,id);return;}
    const item=page.posts.find(x=>x.id===id);if(!item)return;
    pageFeedCommentCtx={page,item};$('comments-modal').classList.remove('hidden');
    const list=$('comments-list');
    list.innerHTML=(item.comments||[]).map(c=>'<div class="bg-gray-100 dark:bg-gray-800 rounded-2xl px-3.5 py-2 text-xs"><b>'+esc(c.author)+'</b> <span class="text-[9px] text-fh-blue">'+esc(c.identity)+'</span><p>'+esc(c.text)+'</p>'+(c.replies||[]).map(r=>'<p class="ml-3 mt-1"><b>'+esc(r.author)+'</b> · '+esc(r.text)+'</p>').join('')+'</div>').join('')||'<p class="text-xs text-center text-gray-400 py-6">No comments yet.</p>';
  };
  window.submitComment=function(){
    if(!pageFeedCommentCtx){if(originalSubmitComment)return originalSubmitComment();return;}
    const input=$('comment-input'),text=input.value.trim();if(!text)return;
    const {page,item}=pageFeedCommentCtx;
    item.comments=item.comments||[];item.comments.push({id:uid(),author:identityName(),identity:actingPage()?'Page':'Personal profile',text,replies:[]});
    page.notifications=page.notifications||[];page.notifications.unshift({id:uid(),text:'New comment on a Page post.',at:Date.now()});
    input.value='';save();window.openCommentsModal('feed',item.id);if(window.renderFeed)window.renderFeed();
  };
  window.shareFeedPost=function(id){
    const post=(typeof state!=='undefined'?state.posts:[]).find(x=>x.id===id),page=pageForPost(post);
    if(!page){if(originalShare)return originalShare(id);return;}
    const item=page.posts.find(x=>x.id===id);if(item){item.shares=(item.shares||0)+1;page.notifications=page.notifications||[];page.notifications.unshift({id:uid(),text:'A Page post was shared.',at:Date.now()});}
    post.shares=(post.shares||0)+1;save();if(window.renderFeed)window.renderFeed();toast('Page post shared.');
  };
  window.openMenuSub=switchFromMenu;
  window.renderPageView=renderPageView;
  function invite(){const p=current();const text='Follow '+p.name+' on FaceHUB';if(navigator.share)navigator.share({title:p.name,text}).catch(()=>{});else if(navigator.clipboard)navigator.clipboard.writeText(text).then(()=>toast('Invite text copied.'));else toast(text);}
  window.FaceHubPages={switchIdentity,create:openCreatePage,closeCreate,publish,react,comment,reply,share,pin,remove,follow,message,replyInbox,backup,restore,dataSaver:setDataSaver,publishFocus,manage,select,tab:setTab,visitor:visitorMode,invite,comments:toggleComments,loadMedia,edit:editPost};
  function init(){addHeaderSwitcher();syncIdentity();window.addEventListener('facehub:backend-ready',refreshRemotePages);window.addEventListener('facehub:auth-state',e=>{if(e.detail?.session)refreshRemotePages();});if(window.FaceHUB?.runtime?.session)refreshRemotePages();const prev=window.syncProfileRefs;window.syncProfileRefs=function(){if(prev)prev();syncIdentity();};const prevRefresh=window.faceHubRefreshFeed;if(prevRefresh&&!window.__pagesRefreshWrapped){window.faceHubRefreshFeed=async function(){await prevRefresh();await refreshRemotePages();if(typeof window.renderFeed==='function')window.renderFeed();if(typeof window.renderVideos==='function')window.renderVideos();};window.__pagesRefreshWrapped=true;}}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
  setTimeout(init,500);
})();