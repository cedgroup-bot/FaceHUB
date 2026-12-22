export async function createVideoThumbnailBlob(file, { timeoutMs = 8000, maxWidth = 960, quality = 0.82 } = {}) {
  if (!file || typeof file !== 'object' || typeof document === 'undefined' || typeof URL?.createObjectURL !== 'function') return null;
  let objectUrl = null, video = null;
  try {
    objectUrl = URL.createObjectURL(file); video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.preload = 'auto';
    const waitFor = name => new Promise((resolve, reject) => {
      const cleanup = () => { video.removeEventListener(name, ok); video.removeEventListener('error', fail); };
      const ok = () => { cleanup(); resolve(); }, fail = () => { cleanup(); reject(new Error('Video preview decode failed.')); };
      video.addEventListener(name, ok, { once: true }); video.addEventListener('error', fail, { once: true });
    });
    const timeout = promise => { let timer; return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Video preview timed out.')),timeoutMs);})]).finally(()=>clearTimeout(timer)); };
    const metadata=waitFor('loadedmetadata'); video.src=objectUrl; video.load(); await timeout(metadata);
    if(!Number.isFinite(video.duration)||video.duration<=0||!video.videoWidth||!video.videoHeight)return null;
    const seek=waitFor('seeked'); video.currentTime=Math.min(0.8,video.duration/3); await timeout(seek);
    const scale=Math.min(1,maxWidth/video.videoWidth),canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
    const context=canvas.getContext('2d');if(!context)return null;
    context.drawImage(video,0,0,canvas.width,canvas.height);
    return await new Promise(resolve=>canvas.toBlob(blob=>resolve(blob||null),'image/jpeg',quality));
  } catch(error){console.warn('[FaceHUB] Video thumbnail generation skipped:',error?.message||error);return null;}
  finally{if(video){video.removeAttribute('src');video.load();}if(objectUrl)URL.revokeObjectURL(objectUrl);}
}
