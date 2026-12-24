import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../native-android/src/main/java/com/facehub/app/AdMobBannerPlugin.java', import.meta.url), 'utf8');
const appEntry = readFileSync(new URL('../www/src/main.js', import.meta.url), 'utf8');
assert.doesNotMatch(appEntry, /AdMobBanner\\.(?:showBanner|hideBanner)\\(/, 'the persistent bottom banner must stay disabled');
assert.match(appEntry, /positionNativeFeedAd/, 'native Feed ad placement remains available');
function section(start, end) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `missing method: ${start}`);
  const to = source.indexOf(end, from + start.length);
  return source.slice(from, to < 0 ? source.length : to);
}

const ensure = section('private boolean ensureNativeContainer()', 'private void loadNativeAd()');
assert.match(ensure, /webView = getBridge\(\)\.getWebView\(\)/);
assert.match(ensure, /nativeAdContainer\.getParent\(\) == root/);
assert.match(ensure, /removeView\(nativeAdContainer\)/);
assert.match(ensure, /root\.addView\(nativeAdContainer/);

const render = section('private void renderNativeAd()', 'private void updateNativeAdPosition()');
assert.match(render, /renderedNativeAd == nativeAd/);
assert.match(render, /renderedNativeAdView\.getParent\(\) == nativeAdContainer/);
assert.match(render, /updateNativeAdPosition\(\)/);

const bannerCleanup = section('private void destroyBanner()', 'private void destroyNativeFeedAd()');
assert.doesNotMatch(bannerCleanup, /nativeAd\.destroy\(\)/);
assert.doesNotMatch(bannerCleanup, /nativeAdContainer/);
assert.doesNotMatch(bannerCleanup, /nativeAdRequestGeneration|nativeAdLoading/);

const nativeCleanup = section('private void destroyNativeFeedAd()', '@Override\n    protected void handleOnDestroy()');
assert.match(nativeCleanup, /nativeAdContainer/);
assert.match(nativeCleanup, /nativeAd\.destroy\(\)/);

const teardown = section('protected void handleOnDestroy()', '\n    }\n}');
assert.match(teardown, /destroyBanner\(\)/);
assert.match(teardown, /destroyNativeFeedAd\(\)/);

console.log('Native AdMob banner/feed lifecycle regression checks passed.');
