import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createVideoThumbnailBlob } from '../www/src/video-thumbnail.js';

test('returns null when browser video APIs are unavailable', async () => {
 const original=globalThis.document;try{delete globalThis.document;assert.equal(await createVideoThumbnailBlob(new Blob(['video'])),null);}finally{if(original)globalThis.document=original;}
});
test('extracts a bounded JPEG frame and revokes its object URL', async () => {
 const original=globalThis.document,create=URL.createObjectURL,revoke=URL.revokeObjectURL;let revoked=false;
 URL.createObjectURL=()=> 'blob:facehub-test';URL.revokeObjectURL=v=>{revoked=v==='blob:facehub-test';};
 class FakeVideo{constructor(){this.listeners=new Map();this.duration=12;this.videoWidth=1920;this.videoHeight=1080;}addEventListener(n,f){this.listeners.set(n,f);}removeEventListener(n){this.listeners.delete(n);}dispatch(n){this.listeners.get(n)?.();}set src(v){this._src=v;if(v)queueMicrotask(()=>this.dispatch('loadedmetadata'));}get src(){return this._src;}set currentTime(v){queueMicrotask(()=>this.dispatch('seeked'));}load(){}removeAttribute(n){if(n==='src')this._src='';}}
 const canvas={width:0,height:0,getContext:()=>({drawImage(){}}),toBlob:cb=>cb(new Blob(['jpeg'],{type:'image/jpeg'}))};globalThis.document={createElement:t=>t==='video'?new FakeVideo():canvas};
 try{const b=await createVideoThumbnailBlob(new Blob(['video']),{maxWidth:960});assert.equal(b.type,'image/jpeg');assert.equal(canvas.width,960);assert.equal(canvas.height,540);assert.equal(revoked,true);}finally{globalThis.document=original;URL.createObjectURL=create;URL.revokeObjectURL=revoke;}
});
test('Feed and Reels preserve persisted posters', async () => {
 const html=await readFile(new URL('../www/index.html',import.meta.url),'utf8');
 const backend=await readFile(new URL('../www/src/backend.js',import.meta.url),'utf8');
 const backend=await readFile(new URL('../www/src/backend.js',import.meta.url),'utf8');
 assert.match(html,/function captureFaceHubVideoThumbnail\(player\)[\s\S]*?if \(!player \|\| player\.dataset\.thumbnailAttempted === 'true' \|\| player\.poster\) return;/);
 assert.match(html,/media\.thumbnailUrl \? `poster="\$\{esc\(media\.thumbnailUrl\)\}"/);
 assert.match(html,/v\.thumbnailUrl \? `poster="\$\{esc\(v\.thumbnailUrl\)\}"/);
});
 assert.match(backend,/createVideoThumbnailBlob\\(file\\)/);
 assert.match(backend,/storage_path: thumbnailPath/);
 assert.match(backend,/posterPathByPost/);