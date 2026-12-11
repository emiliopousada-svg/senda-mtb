package com.emiliopousada.sendamtb;

import android.app.AlertDialog;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    private static final long MIN_SPLASH_DURATION_MS = 800;
    private static final long MAX_SPLASH_DURATION_MS = 15000;
    private static final long BACK_CHECK_TIMEOUT_MS = 2000;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Runnable splashTimeout = this::finishStartupSplash;
    private final Runnable splashMinimumElapsed = this::finishStartupSplash;

    private boolean backCheckPending = false;
    private long backCheckGeneration = 0;
    private Runnable pendingBackCheckTimeout;
    private boolean splashDismissed = false;
    private View startupSplashView;
    private WebViewListener startupWebViewListener;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);

        registerPlugin(BatteryInfoPlugin.class);
        registerPlugin(LocationSettingsPlugin.class);
        registerPlugin(ScreenControlPlugin.class);
        registerPlugin(SendaLocationPlugin.class);
        super.onCreate(savedInstanceState);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                handleHardwareBack();
            }
        });

        showStartupSplash();
        mainHandler.postDelayed(splashTimeout, MAX_SPLASH_DURATION_MS);

        Bridge bridge = getBridge();
        if (bridge == null || bridge.getWebView() == null) {
            finishStartupSplash();
            return;
        }

        WebView webView = bridge.getWebView();
        webView.setBackgroundResource(R.drawable.splash_full);
        startupWebViewListener = new WebViewListener() {
            @Override
            public void onPageLoaded(WebView view) {
                scheduleStartupSplashRemoval();
                mainHandler.post(MainActivity.this::detachStartupWebViewListener);
            }
        };
        bridge.addWebViewListener(startupWebViewListener);

        if (webView.getProgress() >= 100 && webView.getUrl() != null) {
            scheduleStartupSplashRemoval();
        }
    }

    private void showStartupSplash() {
        View content = findViewById(android.R.id.content);
        if (!(content instanceof ViewGroup)) return;

        View splash = LayoutInflater.from(this).inflate(
                R.layout.layout_startup_splash,
                (ViewGroup) content,
                false);
        ((ViewGroup) content).addView(splash, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        startupSplashView = splash;

        ImageView artwork = splash.findViewById(R.id.startup_splash_art);
        View indicator = splash.findViewById(R.id.startup_splash_indicator);
        View.OnLayoutChangeListener positionIndicator = (view, left, top, right, bottom,
            oldLeft, oldTop, oldRight, oldBottom) -> positionStartupSplashIndicator(
                splash, artwork, indicator);
        splash.addOnLayoutChangeListener(positionIndicator);
        splash.post(() -> positionStartupSplashIndicator(splash, artwork, indicator));
        }

        private void positionStartupSplashIndicator(View splash, ImageView artwork, View indicator) {
        if (splash.getWidth() == 0 || splash.getHeight() == 0 || indicator.getHeight() == 0) return;

        android.graphics.drawable.Drawable image = artwork.getDrawable();
        if (image == null || image.getIntrinsicWidth() <= 0 || image.getIntrinsicHeight() <= 0) return;

        float scale = Math.min(
            (float) artwork.getWidth() / image.getIntrinsicWidth(),
            (float) artwork.getHeight() / image.getIntrinsicHeight());
        float imageHeight = image.getIntrinsicHeight() * scale;
        float imageTop = (artwork.getHeight() - imageHeight) / 2f;
        float spinnerCenterY = imageTop + imageHeight * 0.638f;

        FrameLayout.LayoutParams layoutParams = (FrameLayout.LayoutParams) indicator.getLayoutParams();
        layoutParams.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        layoutParams.topMargin = Math.round(spinnerCenterY - indicator.getHeight() / 2f);
        indicator.setLayoutParams(layoutParams);
    }

    private void scheduleStartupSplashRemoval() {
        if (splashDismissed) return;
        mainHandler.removeCallbacks(splashMinimumElapsed);
        mainHandler.postDelayed(splashMinimumElapsed, MIN_SPLASH_DURATION_MS);
    }

    private void finishStartupSplash() {
        if (splashDismissed) return;
        splashDismissed = true;

        mainHandler.removeCallbacks(splashTimeout);
        mainHandler.removeCallbacks(splashMinimumElapsed);

        View splash = startupSplashView;
        startupSplashView = null;
        if (splash != null && splash.getParent() instanceof ViewGroup) {
            ((ViewGroup) splash.getParent()).removeView(splash);
        }
    }

    private void detachStartupWebViewListener() {
        Bridge bridge = getBridge();
        if (bridge != null && startupWebViewListener != null) {
            bridge.removeWebViewListener(startupWebViewListener);
        }
        startupWebViewListener = null;
    }

    @Override
    public void onDestroy() {
        mainHandler.removeCallbacks(splashTimeout);
        mainHandler.removeCallbacks(splashMinimumElapsed);
        clearPendingBackCheckTimeout();
        backCheckPending = false;
        backCheckGeneration++;
        if (startupSplashView != null) {
            ViewGroup parent = (ViewGroup) startupSplashView.getParent();
            if (parent != null) parent.removeView(startupSplashView);
            startupSplashView = null;
        }
        Bridge bridge = getBridge();
        if (bridge != null && startupWebViewListener != null) {
            bridge.removeWebViewListener(startupWebViewListener);
        }
        startupWebViewListener = null;
        super.onDestroy();
    }

    private void handleHardwareBack() {
        if (backCheckPending) return;

        Bridge bridge = getBridge();
        if (bridge != null && bridge.getWebView() != null) {
            backCheckPending = true;
            long generation = ++backCheckGeneration;
            Runnable timeout = () -> {
                if (backCheckGeneration != generation) return;
                pendingBackCheckTimeout = null;
                backCheckPending = false;
                backCheckGeneration++;
            };
            pendingBackCheckTimeout = timeout;
            mainHandler.postDelayed(timeout, BACK_CHECK_TIMEOUT_MS);

            bridge.getWebView().evaluateJavascript(
                    "(function(){return !!(window.mtbHandleHardwareBack && window.mtbHandleHardwareBack());})()",
                    result -> {
                        if (backCheckGeneration != generation) return;
                        clearPendingBackCheckTimeout();
                        backCheckPending = false;
                        backCheckGeneration++;
                        if (!"true".equals(result)) showExitDialog();
                    });

            return;
        }

        showExitDialog();
    }

    private void clearPendingBackCheckTimeout() {
        if (pendingBackCheckTimeout == null) return;
        mainHandler.removeCallbacks(pendingBackCheckTimeout);
        pendingBackCheckTimeout = null;
    }

    private void showExitDialog() {
        int padding = (int) (24 * getResources().getDisplayMetrics().density);

        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(padding, padding, padding, 0);

        TextView message = new TextView(this);
        message.setText("¿Quieres salir de senda-mtb?");
        message.setTextSize(18);
        message.setGravity(Gravity.CENTER);

        content.addView(message, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout actions = new LinearLayout(this);
        actions.setGravity(Gravity.CENTER);
        actions.setPadding(0, padding, 0, 0);

        Button exitButton = new Button(this);
        exitButton.setText("✅\nSí, salir");
        exitButton.setContentDescription("Sí, salir de la aplicación");

        actions.addView(exitButton, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));

        Button cancelButton = new Button(this);
        cancelButton.setText("❌\nNo, cancelar");
        cancelButton.setContentDescription("No, cancelar y volver a la aplicación");

        actions.addView(cancelButton, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));

        content.addView(actions, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));

        AlertDialog dialog = new AlertDialog.Builder(this)
                .setView(content)
                .create();

        exitButton.setOnClickListener(view -> {
            dialog.dismiss();

            if (getBridge() == null || getBridge().getWebView() == null) {
                finishAndRemoveTask();
                return;
            }

            getBridge().getWebView().evaluateJavascript(
                    "(function(){if(typeof window.mtbRequestAppExit!=='function')return false;window.mtbRequestAppExit(true);return true;})()",
                    result -> {
                        if (!"true".equals(result)) finishAndRemoveTask();
                    });
        });

        cancelButton.setOnClickListener(view -> dialog.dismiss());

        dialog.show();
    }
}
