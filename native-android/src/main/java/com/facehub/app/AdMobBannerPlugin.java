package com.facehub.app;

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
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

@CapacitorPlugin(name = "AdMobBanner")
public class AdMobBannerPlugin extends Plugin {
    private static final String TAG = "FaceHUB-AdMob";
    private static final String APP_ID = "ca-app-pub-4497851143738030~3873215568";
    private static final String LIVE_BANNER_ID = "ca-app-pub-4497851143738030/6485744496";
    // Google requires test ads during development. Switch to LIVE_BANNER_ID only for a reviewed production build.
    private static final boolean USE_TEST_ADS = true;
    private static final String TEST_BANNER_ID = "ca-app-pub-3940256099942544/9214589741";

    private volatile boolean initialized = false;
    private boolean bannerRequested = false;
    private AdView adView;
    private FrameLayout adContainer;
    private WebView webView;
    private int originalPaddingBottom;
    private int reservedHeightPx;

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

    private void loadBannerOnUiThread() {
        Activity activity = getActivity();
        if (activity.isFinishing() || !bannerRequested || adView != null) return;
        View content = activity.findViewById(android.R.id.content);
        if (!(content instanceof FrameLayout)) return;
        FrameLayout root = (FrameLayout) content;
        webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView == null) return;

        float density = activity.getResources().getDisplayMetrics().density;
        int widthDp = Math.max(320, (int) (activity.getResources().getDisplayMetrics().widthPixels / density));
        AdSize size = AdSize.getLargeAnchoredAdaptiveBannerAdSize(activity, widthDp);
        reservedHeightPx = Math.round(50 * density);
        originalPaddingBottom = webView.getPaddingBottom();

        adContainer = new FrameLayout(activity);
        adContainer.setBackgroundColor(android.graphics.Color.WHITE);
        adContainer.setVisibility(View.GONE);
        FrameLayout.LayoutParams containerParams = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, reservedHeightPx, Gravity.BOTTOM);
        root.addView(adContainer, containerParams);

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
                });
            }
        });
    }

    private void destroyBanner() {
        if (webView != null && reservedHeightPx > 0) {
            webView.setPadding(webView.getPaddingLeft(), webView.getPaddingTop(),
                webView.getPaddingRight(), originalPaddingBottom);
        }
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
        webView = null;
    }
}
