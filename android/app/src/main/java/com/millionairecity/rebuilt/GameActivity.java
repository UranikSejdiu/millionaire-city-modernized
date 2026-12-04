package com.millionairecity.rebuilt;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

public final class GameActivity extends Activity {
    private static final int PICK_FILE = 1;
    private static final int SAVE_FILE = 2;
    private static final int MAX_SAVE_BYTES = 16 * 1024 * 1024;
    private static final int GAME_BACKGROUND = 0xff1d2a1f;
    private WebView game;
    private GameUpdates updates;
    private ValueCallback<Uri[]> fileCallback;
    private byte[] pendingExport;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        showStatus("Loading your city…");
        new Thread(() -> {
            try {
                GameRuntime.start(this);
                runOnUiThread(() -> {
                    if (!isDestroyed()) openGame();
                });
            } catch (IOException error) {
                Log.e("MillionaireCity", "Game startup failed", error);
                runOnUiThread(() -> {
                    if (!isDestroyed()) showStatus(error.getMessage());
                });
            }
        }, "mcity-startup").start();
    }

    private void showStatus(String message) {
        TextView text = new TextView(this);
        text.setText(message);
        text.setGravity(Gravity.CENTER);
        text.setTextColor(0xffffffff);
        text.setBackgroundColor(GAME_BACKGROUND);
        setContentView(text);
    }

    private static boolean isGameUrl(Uri uri) {
        return "http".equals(uri.getScheme()) && "127.0.0.1".equals(uri.getHost()) && uri.getPort() == 41880;
    }

    private void openGame() {
        FrameLayout content = new FrameLayout(this);
        content.setBackgroundColor(GAME_BACKGROUND);
        // Let the map draw behind the camera cutout. The WebView exposes its safe insets to CSS.
        WindowManager.LayoutParams layout = getWindow().getAttributes();
        layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        getWindow().setAttributes(layout);
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        enterFullscreen();
        game = new WebView(this);
        game.setBackgroundColor(GAME_BACKGROUND);
        game.setOverScrollMode(View.OVER_SCROLL_NEVER);
        game.getSettings().setJavaScriptEnabled(true);
        game.getSettings().setDomStorageEnabled(true);
        game.getSettings().setAllowFileAccess(false);
        game.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isGameUrl(request.getUrl());
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isGameUrl(uri) || "blob".equals(uri.getScheme()) || "data".equals(uri.getScheme())) return null;
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
                    Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
        });
        game.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), PICK_FILE);
                } catch (ActivityNotFoundException error) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                }
                return true;
            }
        });
        game.addJavascriptInterface(new SaveExport(), "MillionaireCityFiles");
        updates = new GameUpdates(this);
        game.addJavascriptInterface(updates, "MillionaireCityUpdates");
        content.addView(game, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(content);
        CookieManager.getInstance().setCookie(GameRuntime.ORIGIN,
            "mcity_app=" + GameRuntime.TOKEN + "; Path=/; HttpOnly; SameSite=Strict", accepted -> {
                if (isDestroyed()) return;
                if (Boolean.TRUE.equals(accepted)) game.loadUrl(GameRuntime.ORIGIN + "/");
                else showStatus("Could not open your city.");
            });
    }

    private final class SaveExport {
        @JavascriptInterface
        public void exportCity(String filename, String save) {
            if (save == null || save.length() > MAX_SAVE_BYTES || filename == null
                    || !filename.matches("Millionaire-City-\\d{4}-\\d{2}-\\d{2}\\.mcity-save")) {
                showExportResult("Could not export your city.");
                return;
            }
            byte[] bytes = save.getBytes(StandardCharsets.UTF_8);
            if (bytes.length > MAX_SAVE_BYTES) {
                showExportResult("This save is too large to export.");
                return;
            }
            runOnUiThread(() -> {
                if (isDestroyed() || pendingExport != null) return;
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("application/octet-stream");
                intent.putExtra(Intent.EXTRA_TITLE, filename);
                pendingExport = bytes;
                try {
                    startActivityForResult(intent, SAVE_FILE);
                } catch (ActivityNotFoundException error) {
                    pendingExport = null;
                    showExportResult("No file picker is available.");
                }
            });
        }
    }

    private void showExportResult(String message) {
        runOnUiThread(() -> {
            if (isDestroyed() || game == null) return;
            game.evaluateJavascript("window.dispatchEvent(new CustomEvent('mcity-save-export-result',{detail:"
                + JSONObject.quote(message) + "}))", null);
        });
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK_FILE && fileCallback != null) {
            ValueCallback<Uri[]> callback = fileCallback;
            fileCallback = null;
            callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        } else if (request == SAVE_FILE && pendingExport != null) {
            byte[] save = pendingExport;
            pendingExport = null;
            Uri destination = result == RESULT_OK && data != null ? data.getData() : null;
            if (destination == null) {
                showExportResult("Export canceled.");
                return;
            }
            new Thread(() -> {
                try (OutputStream output = getContentResolver().openOutputStream(destination, "wt")) {
                    if (output == null) throw new IOException("Could not open the export file.");
                    output.write(save);
                } catch (IOException | SecurityException error) {
                    showExportResult("Could not save the export.");
                    return;
                }
                showExportResult("City save exported.");
            }, "mcity-save-export").start();
        }
    }

    private void enterFullscreen() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller == null) return;
            controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            controller.hide(WindowInsets.Type.systemBars());
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && game != null) enterFullscreen();
    }

    @Override
    protected void onPause() {
        if (game != null) game.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (game != null) game.onResume();
    }

    @Override
    protected void onDestroy() {
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        if (game != null) {
            game.removeJavascriptInterface("MillionaireCityFiles");
            game.removeJavascriptInterface("MillionaireCityUpdates");
            ((FrameLayout) game.getParent()).removeView(game);
            game.destroy();
        }
        if (updates != null) updates.close();
        super.onDestroy();
    }
}
