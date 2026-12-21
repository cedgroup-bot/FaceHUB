// Generate a durable JPEG preview from a locally selected video file.
// The source is a Blob URL, so canvas extraction does not require remote CORS.
export async function createVideoThumbnailBlob(file, { timeoutMs = 8000, maxWidth = 960, quality = 0.82 } = {}) {
  if (!file || typeof file !== 'object' || typeof document === 'undefined' || typeof URL?.createObjectURL !== 'function') return null;
  let objectUrl = null;
  let video = null;
  try {
    objectUrl = URL.createObjectURL(file);
    video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const waitFor = eventName => new Promise((resolve, reject) => {
      const cleanup = () => {
        video.removeEventListener(eventName, onSuccess);
        video.removeEventListener('error', onFailure);
      };
      const onSuccess = () => { cleanup(); resolve(); };
      const onFailure = () => { cleanup(); reject(new Error('Video preview could not be decoded.')); };
      video.addEventListener(eventName, onSuccess, { once: true });
      video.addEventListener('error', onFailure, { once: true });
    });
    const withTimeout = promise => {
      let timer;
      return Promise.race([
        promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Video preview timed out.')), timeoutMs); })
      ]).finally(() => clearTimeout(timer));
    };

    const metadata = waitFor('loadedmetadata');
    video.src = objectUrl;
    video.load();
    await withTimeout(metadata);
    if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight) return null;

    const seeked = waitFor('seeked');
    video.currentTime = Math.min(0.8, video.duration / 3);
    await withTimeout(seeked);
    const scale = Math.min(1, maxWidth / video.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise(resolve => canvas.toBlob(blob => resolve(blob || null), 'image/jpeg', quality));
  } catch (error) {
    console.warn('[FaceHUB] Video thumbnail generation skipped:', error?.message || error);
    return null;
  } finally {
    if (video) {
      video.removeAttribute('src');
      video.load();
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}
