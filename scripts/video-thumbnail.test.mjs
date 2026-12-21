import test from 'node:test';
import assert from 'node:assert/strict';
import { createVideoThumbnailBlob } from '../www/src/video-thumbnail.js';

test('returns null when browser video APIs are unavailable', async () => {
  const originalDocument = globalThis.document;
  try {
    delete globalThis.document;
    assert.equal(await createVideoThumbnailBlob(new Blob(['video'])), null);
  } finally {
    if (originalDocument) globalThis.document = originalDocument;
  }
});

test('extracts a bounded JPEG frame from the selected local video', async () => {
  const originalDocument = globalThis.document;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  let revoked = false;
  URL.createObjectURL = () => 'blob:facehub-test';
  URL.revokeObjectURL = value => { revoked = value === 'blob:facehub-test'; };

  class FakeVideo {
    constructor() {
      this.listeners = new Map();
      this.duration = 12;
      this.videoWidth = 1920;
      this.videoHeight = 1080;
    }
    addEventListener(name, fn) { this.listeners.set(name, fn); }
    removeEventListener(name) { this.listeners.delete(name); }
    dispatch(name) { this.listeners.get(name)?.(); }
    set src(value) { this._src = value; if (value) queueMicrotask(() => this.dispatch('loadedmetadata')); }
    get src() { return this._src; }
    set currentTime(value) { this._currentTime = value; queueMicrotask(() => this.dispatch('seeked')); }
    load() {}
    removeAttribute(name) { if (name === 'src') this._src = ''; }
  }
  const drawn = [];
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage: (...args) => drawn.push(args) }),
    toBlob: callback => callback(new Blob(['jpeg'], { type: 'image/jpeg' }))
  };
  globalThis.document = { createElement: tag => tag === 'video' ? new FakeVideo() : canvas };

  try {
    const result = await createVideoThumbnailBlob(new Blob(['video']), { maxWidth: 960 });
    assert.equal(result.type, 'image/jpeg');
    assert.equal(canvas.width, 960);
    assert.equal(canvas.height, 540);
    assert.equal(drawn.length, 1);
    assert.equal(revoked, true);
  } finally {
    globalThis.document = originalDocument;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});
