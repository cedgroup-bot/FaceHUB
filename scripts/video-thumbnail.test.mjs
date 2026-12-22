import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createVideoThumbnailBlob } from '../www/src/video-thumbnail.js';

test('returns null when browser video APIs are unavailable', async () => {
  const original = globalThis.document;
  try {
    delete globalThis.document;
    assert.equal(await createVideoThumbnailBlob(new Blob(['video'])), null);
  } finally {
    if (original) globalThis.document = original;
  }
});

test('extracts a bounded JPEG frame and revokes its object URL', async () => {
  const original = globalThis.document;
  const create = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  let revoked = false;
  URL.createObjectURL = () => 'blob:facehub-test';
  URL.revokeObjectURL = value => { revoked = value === 'blob:facehub-test'; };
  class FakeVideo {
    constructor() { this.listeners = new Map(); this.duration = 12; this.videoWidth = 1920; this.videoHeight = 1080; }
    addEventListener(name, callback) { this.listeners.set(name, callback); }
    removeEventListener(name) { this.listeners.delete(name); }
    dispatch(name) { this.listeners.get(name)?.(); }
    set src(value) { this._src = value; if (value) queueMicrotask(() => this.dispatch('loadedmetadata')); }
    get src() { return this._src; }
    set currentTime(value) { queueMicrotask(() => this.dispatch('seeked')); }
    load() {}
    removeAttribute(name) { if (name === 'src') this._src = ''; }
  }
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage() {} }),
    toBlob: callback => callback(new Blob(['jpeg'], { type: 'image/jpeg' }))
  };
  globalThis.document = { createElement: type => type === 'video' ? new FakeVideo() : canvas };
  try {
    const blob = await createVideoThumbnailBlob(new Blob(['video']), { maxWidth: 960 });
    assert.equal(blob.type, 'image/jpeg');
    assert.equal(canvas.width, 960);
    assert.equal(canvas.height, 540);
    assert.equal(revoked, true);
  } finally {
    if (original) globalThis.document = original; else delete globalThis.document;
    URL.createObjectURL = create;
    URL.revokeObjectURL = revoke;
  }
});

test('video poster generation, private persistence, and Feed rendering are wired', async () => {
  const html = await readFile(new URL('../www/index.html', import.meta.url), 'utf8');
  const backend = await readFile(new URL('../www/src/backend.js', import.meta.url), 'utf8');
  assert.ok(html.includes("media.thumbnailUrl ? `poster="));
  assert.ok(backend.includes("createVideoThumbnailBlob(file)"));
  assert.ok(backend.includes("storage_path: thumbnailPath"));
  assert.ok(backend.includes("posterPathByPost"));
  assert.ok(backend.includes("signedSocialMediaBatch(feedMediaPaths)"));
});
