package com.facehub.app;

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Button;
import android.graphics.Color;
import android.graphics.Typeface;
import android.webkit.WebView;

import androidx.annotation.NonNull;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.ads.mobile.sdk.MobileAds;
import com.google.android.libraries.ads.mobile.sdk.initialization.InitializationConfig;
import com.google.android.libraries.ads.mobile.sdk.banner.AdSize;
import com.google.android.libraries.ads.mobile.sdk.banner.AdView;
import com.google.android.libraries.ads.mobile.sdk.banner.BannerAd;
import com.google.android.libraries.ads.mobile.sdk.banner.BannerAdRequest;
import com.google.android.libraries.ads.mobile.sdk.common.AdLoadCallback;
import com.google.android.libraries.ads.mobile.sdk.common.LoadAdError;
import com.google.android.libraries.ads.mobile.sdk.nativead.NativeAd;
import com.google.android.libraries.ads.mobile.sdk.nativead.NativeAdLoader;
import com.google.android.libraries.ads.mobile.sdk.nativead.NativeAdLoaderCallback;
import com.google.android.libraries.ads.mobile.sdk.nativead.NativeAdRequest;
import com.google.android.libraries.ads.mobile.sdk.nativead.NativeAdView;
import com.google.android.libraries.ads.mobile.sdk.nativead.MediaView;

@CapacitorPlugin(name = "AdMobBanner")
public class AdMobBannerPlugin extends Plugin {
    private static final String TAG = "FaceHUB-AdMob";
    private static final String APP_ID = "ca-app-pub-4497851143738030~3873215568";
    private static final String LIVE_BANNER_ID = "ca-app-pub-4497851143738030/6485744496";
    // Google requires test ads during development. Switch to LIVE_BANNER_ID only for a reviewed production build.
    private static final boolean USE_TEST_ADS = BuildConfig.DEBUG;
    private static final String TEST_BANNER_ID = "ca-app-pub-3940256099942544/9214589741";
    private static final String LIVE_NATIVE_ID = "ca-app-pub-4497851143738030/5431683128";
    private static final String TEST_NATIVE_ID = "ca-app-pub-3940256099942544/2247696110";

    private volatile boolean initialized = false;
    private boolean bannerRequested = false;
    private AdView adView;
    private FrameLayout adContainer;
    private WebView webView;
    private int originalPaddingBottom;
    private int reservedHeightPx;
    private NativeAd nativeAd;
    private NativeAd renderedNativeAd;
    private NativeAdView renderedNativeAdView;
    private FrameLayout nativeAdContainer;
    private boolean nativeAdLoading = false;
    // Invalidates callbacks from requests that outlive a hide/cleanup operation.
    private int nativeAdRequestGeneration = 0;
    private int nativeAdX, nativeAdY, nativeAdWidth, nativeAdHeight;

    @Override
    public void load() {
        Activity activity = getActivity();
        new Thread(() -> {
            try {
                MobileAds.initialize(activity,
                    new InitializationConfig.Builder(APP_ID).build(),
                    status -> {
                        initialized = true;
                        activity.runOnUiThread(() -> {
                            if (bannerRequested) loadBannerOnUiThread();
                            if (nativeAdWidth > 0 && nativeAdHeight > 0) loadNativeAd();
                        });
                    });
            } catch (Exception error) {
                Log.e(TAG, "Google Mobile Ads initialization failed", error);
            }
        }, "facehub-admob-init").start();
    }

    @PluginMethod
    public void showBanner(PluginCall call) {
        bannerRequested = true;
        getActivity().runOnUiThread(() -> {
            if (initialized) loadBannerOnUiThread();
        });
        call.resolve();
    }

    @PluginMethod
    public void hideBanner(PluginCall call) {
        bannerRequested = false;
        getActivity().runOnUiThread(this::destroyBanner);
        call.resolve();
    }


    @PluginMethod
    public void positionNativeFeedAd(PluginCall call) {
        nativeAdX = call.getInt("x", 0);
        nativeAdY = call.getInt("y", -10000);
        nativeAdWidth = call.getInt("width", 0);
        nativeAdHeight = call.getInt("height", 0);
        getActivity().runOnUiThread(() -> {
            if (nativeAdWidth <= 0 || nativeAdHeight <= 0 ||
                nativeAdY + nativeAdHeight < 0 ||
                nativeAdY > getActivity().getResources().getDisplayMetrics().heightPixels /
                    getActivity().getResources().getDisplayMetrics().density) {
                if (nativeAdContainer != null) nativeAdContainer.setVisibility(View.GONE);
                return;
            }
            if (!ensureNativeContainer()) {
                Log.w(TAG, "Native feed ad skipped because the Capacitor WebView is unavailable.");
                return;
            }
            if (nativeAd != null) renderNativeAd();
            else if (initialized) loadNativeAd();
        });
        call.resolve();
    }

    @PluginMethod
    public void hideNativeFeedAd(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            // Invalidate in-flight requests so a late callback cannot reveal an
            // ad after its Feed or Video Feed slot has left the viewport.
            nativeAdRequestGeneration++;
            nativeAdLoading = false;
            nativeAdWidth = nativeAdHeight = 0;
            if (nativeAdContainer != null) nativeAdContainer.setVisibility(View.GONE);
        });
        call.resolve();
    }

    private boolean ensureNativeContainer() {
        // Native Feed ads must work independently of whether the banner is shown.
        // Refresh both the WebView and the Activity content root: an Activity
        // recreation can leave a previously created container attached to the old root.
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing() || getBridge() == null) return false;
        webView = getBridge().getWebView();
        if (webView == null) return false;
        View content = activity.findViewById(android.R.id.content);
        if (!(content instanceof FrameLayout)) return false;
        FrameLayout root = (FrameLayout) content;
        if (nativeAdContainer == null) {
            nativeAdContainer = new FrameLayout(activity);
            nativeAdContainer.setBackgroundColor(Color.WHITE);
            nativeAdContainer.setVisibility(View.INVISIBLE);
        }
        if (nativeAdContainer.getParent() == root) return true;
        if (nativeAdContainer.getParent() instanceof ViewGroup) {
            ((ViewGroup) nativeAdContainer.getParent()).removeView(nativeAdContainer);
        }
        root.addView(nativeAdContainer, new FrameLayout.LayoutParams(1, 1));
        return true;
    }

    private void loadNativeAd() {
        if (nativeAdLoading || nativeAd != null || !initialized) return;
        nativeAdLoading = true;
        final int requestGeneration = ++nativeAdRequestGeneration;
        NativeAdRequest request = new NativeAdRequest.Builder(
            (BuildConfig.DEBUG ? TEST_NATIVE_ID : LIVE_NATIVE_ID), java.util.Collections.singletonList(NativeAd.NativeAdType.NATIVE)).build();
        NativeAdLoader.load(request, new NativeAdLoaderCallback() {
            @Override public void onNativeAdLoaded(@NonNull NativeAd loadedAd) {
                Activity activity = getActivity();
                if (activity == null || activity.isFinishing()) {
                    loadedAd.destroy();
                    if (requestGeneration == nativeAdRequestGeneration) nativeAdLoading = false;
                    return;
                }
                activity.runOnUiThread(() -> {
                    if (requestGeneration != nativeAdRequestGeneration) {
                        loadedAd.destroy();
                        return;
                    }
                    nativeAdLoading = false;
                    if (nativeAd != null) nativeAd.destroy();
                    nativeAd = loadedAd;
                    renderNativeAd();
                });
            }
            @Override public void onAdFailedToLoad(@NonNull LoadAdError error) {
                if (requestGeneration == nativeAdRequestGeneration) nativeAdLoading = false;
                Log.w(TAG, "Native feed ad failed to load: " + error);
            }
        });
    }

    private void renderNativeAd() {
        if (nativeAd == null || nativeAdWidth <= 0 || nativeAdHeight <= 0) return;
        Activity activity = getActivity();
        if (!ensureNativeContainer()) return;
        // Scroll/resize callbacks can reposition the same placement many times.
        // Keep the registered view attached so GMA can track impressions/clicks
        // without repeatedly detaching and re-registering the same NativeAd.
        if (renderedNativeAd == nativeAd && renderedNativeAdView != null &&
            renderedNativeAdView.getParent() == nativeAdContainer) {
            updateNativeAdPosition();
            nativeAdContainer.setVisibility(View.VISIBLE);
            return;
        }
        NativeAdView adView = new NativeAdView(activity);
        adView.setBackgroundColor(Color.WHITE);
        adView.setPadding(dp(12), dp(10), dp(12), dp(10));
        LinearLayout layout = new LinearLayout(activity);
        layout.setOrientation(LinearLayout.VERTICAL);
        TextView sponsored = new TextView(activity);
        sponsored.setText("Sponsored");
        sponsored.setTextSize(11);
        sponsored.setTextColor(Color.GRAY);
        sponsored.setTypeface(null, Typeface.BOLD);
        TextView headline = new TextView(activity);
        headline.setText(nativeAd.getHeadline());
        headline.setTextSize(15);
        headline.setTextColor(Color.rgb(24, 25, 26));
        headline.setTypeface(null, Typeface.BOLD);
        TextView advertiser = new TextView(activity);
        advertiser.setText(nativeAd.getAdvertiser() == null ? "" : nativeAd.getAdvertiser());
        advertiser.setTextSize(11);
        advertiser.setTextColor(Color.DKGRAY);
        TextView body = new TextView(activity);
        body.setText(nativeAd.getBody() == null ? "" : nativeAd.getBody());
        body.setTextSize(13);
        body.setTextColor(Color.DKGRAY);
        MediaView media = new MediaView(activity);
        LinearLayout.LayoutParams mediaParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(150));
        mediaParams.topMargin = dp(8);
        Button cta = new Button(activity);
        cta.setText(nativeAd.getCallToAction() == null ? "Learn more" : nativeAd.getCallToAction());
        layout.addView(sponsored);
        layout.addView(headline);
        layout.addView(advertiser);
        layout.addView(body);
        layout.addView(media, mediaParams);
        layout.addView(cta);
        adView.addView(layout, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        adView.setHeadlineView(headline);
        adView.setAdvertiserView(advertiser);
        adView.setBodyView(body);
        adView.setCallToActionView(cta);
        adView.registerNativeAd(nativeAd, media);
        nativeAdContainer.removeAllViews();
        nativeAdContainer.addView(adView);
        renderedNativeAd = nativeAd;
        renderedNativeAdView = adView;
        updateNativeAdPosition();
        nativeAdContainer.setVisibility(View.VISIBLE);
    }

    private void updateNativeAdPosition() {
        if (nativeAdContainer == null || webView == null) return;
        int[] web = new int[2], root = new int[2];
        webView.getLocationOnScreen(web);
        getActivity().findViewById(android.R.id.content).getLocationOnScreen(root);
        float density = getActivity().getResources().getDisplayMetrics().density;
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
            Math.round(nativeAdWidth * density), Math.round(nativeAdHeight * density));
        lp.leftMargin = Math.round(nativeAdX * density) + web[0] - root[0];
        lp.topMargin = Math.round(nativeAdY * density) + web[1] - root[1];
        nativeAdContainer.setLayoutParams(lp);
    }

    private int dp(float value) {
        return Math.round(value * getActivity().getResources().getDisplayMetrics().density);
    }

    private void loadBannerOnUiThread() {
        Activity activity = getActivity();
        if (activity.isFinishing() || !bannerRequested || adView != null) return;
        View content = activity.findViewById(android.R.id.content);
        if (!(content instanceof FrameLayout)) return;
        FrameLayout root = (FrameLayout) content;
        webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView == null) return;

        float density = activity.getResources().getDisplayMetrics().density;
        AdSize size = AdSize.BANNER;
        reservedHeightPx = Math.round(50 * density);
        originalPaddingBottom = webView.getPaddingBottom();

        adContainer = new FrameLayout(activity);
        adContainer.setBackgroundColor(android.graphics.Color.WHITE);
        adContainer.setVisibility(View.GONE);
        // Position the banner above the actual rendered navigation, including its
        // safe-area inset. A fixed dp offset breaks on devices with different insets.
        FrameLayout.LayoutParams containerParams = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, reservedHeightPx, Gravity.BOTTOM);
        containerParams.bottomMargin = dp(72); // Safe fallback until the WebView reports its nav height.
        root.addView(adContainer, containerParams);
        positionBannerAboveBottomNavigation(containerParams);

        webView.setPadding(webView.getPaddingLeft(), webView.getPaddingTop(),
            webView.getPaddingRight(), originalPaddingBottom + reservedHeightPx);

        adView = new AdView(activity);
        adContainer.addView(adView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        String unitId = USE_TEST_ADS ? TEST_BANNER_ID : LIVE_BANNER_ID;
        BannerAdRequest request = new BannerAdRequest.Builder(unitId, size).build();
        adView.loadAd(request, new AdLoadCallback<BannerAd>() {
            @Override public void onAdLoaded(@NonNull BannerAd bannerAd) {
                activity.runOnUiThread(() -> {
                    if (bannerRequested && adContainer != null) adContainer.setVisibility(View.VISIBLE);
                });
                Log.i(TAG, "Banner ad loaded (test mode=" + USE_TEST_ADS + ").");
            }
            @Override public void onAdFailedToLoad(@NonNull LoadAdError error) {
                Log.w(TAG, "Banner ad failed to load: " + error);
                activity.runOnUiThread(() -> {
                    if (adContainer != null) adContainer.setVisibility(View.GONE);
                    // Do not leave an empty banner-sized gap when the request fails.
                    restoreWebViewBottomPadding();
                });
            }
        });
    }

    private void positionBannerAboveBottomNavigation(FrameLayout.LayoutParams params) {
        if (webView == null) return;
        webView.post(() -> webView.evaluateJavascript(
            "(function(){var nav=document.getElementById('bottom-nav');return nav?Math.ceil(nav.getBoundingClientRect().height):0;})()",
            value -> {
                if (adContainer == null || webView == null || value == null) return;
                try {
                    double cssHeight = Double.parseDouble(value);
                    if (cssHeight > 0) {
                        params.bottomMargin = dp((float) cssHeight);
                        adContainer.setLayoutParams(params);
                    }
                } catch (NumberFormatException error) {
                    Log.w(TAG, "Could not measure bottom navigation; using safe banner offset", error);
                }
            }));
    }

    private void restoreWebViewBottomPadding() {
        if (webView != null && reservedHeightPx > 0) {
            webView.setPadding(webView.getPaddingLeft(), webView.getPaddingTop(),
                webView.getPaddingRight(), originalPaddingBottom);
            reservedHeightPx = 0;
        }
    }

    private void destroyBanner() {
        // A late native-ad callback must not recreate views after this cleanup.
        nativeAdRequestGeneration++;
        nativeAdLoading = false;
        restoreWebViewBottomPadding();
        if (adView != null) {
            if (adView.getParent() instanceof ViewGroup) {
                ((ViewGroup) adView.getParent()).removeView(adView);
            }
            adView.destroy();
            adView = null;
        }
        if (adContainer != null) {
            if (adContainer.getParent() instanceof ViewGroup) {
                ((ViewGroup) adContainer.getParent()).removeView(adContainer);
            }
            adContainer = null;
        }
        reservedHeightPx = 0;
        // Banner visibility is independent from Feed/Video Feed native ads.
        // Keep the WebView reference; native positioning refreshes it as needed.
    }

    private void destroyNativeFeedAd() {
        nativeAdRequestGeneration++;
        nativeAdLoading = false;
        if (nativeAdContainer != null) {
            if (nativeAdContainer.getParent() instanceof ViewGroup) {
                ((ViewGroup) nativeAdContainer.getParent()).removeView(nativeAdContainer);
            }
            nativeAdContainer = null;
        }
        if (nativeAd != null) {
            nativeAd.destroy();
            nativeAd = null;
        }
        renderedNativeAd = null;
        renderedNativeAdView = null;
        nativeAdWidth = nativeAdHeight = 0;
    }

    @Override
    protected void handleOnDestroy() {
        destroyBanner();
        destroyNativeFeedAd();
        super.handleOnDestroy();
    }
}
