package com.millionairecity.rebuilt;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.provider.Settings;
import android.util.Log;
import android.webkit.JavascriptInterface;
import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;

/** User-initiated updates for the Android APK distributed in GitHub Releases. */
final class GameUpdates {
    private static final String REPO = "UranikSejdiu/millionaire-city-modernized";
    private static final String RELEASES = "https://github.com/" + REPO + "/releases/";
    private static final String DOWNLOAD = RELEASES + "download/";
    private static final Pattern TAG = Pattern.compile("v(0|[1-9][0-9]{0,3})\\.(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})");
    private static final long MAX_APK_BYTES = 1024L * 1024 * 1024;
    private static final int MAX_RELEASE_BYTES = 512 * 1024;
    private static final int PACKAGE_FLAGS = PackageManager.GET_SIGNING_CERTIFICATES;

    private final GameActivity activity;
    private final PackageInfo installed;
    private final boolean preview;
    private final File directory;
    private final File apk;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean();
    private volatile Release release;
    private volatile boolean ready;
    private volatile String status = "{}";

    private static final class Release {
        final String version;
        final long versionCode;
        final String url;
        final String digest;
        final long size;
        final String notes;

        Release(String version, long versionCode, String url, String digest, long size, String notes) {
            this.version = version;
            this.versionCode = versionCode;
            this.url = url;
            this.digest = digest;
            this.size = size;
            this.notes = notes;
        }
    }

    GameUpdates(GameActivity activity) {
        this.activity = activity;
        try {
            installed = activity.getPackageManager().getPackageInfo(activity.getPackageName(), PACKAGE_FLAGS);
        } catch (PackageManager.NameNotFoundException e) {
            throw new IllegalStateException(e);
        }
        preview = activity.getPackageName().endsWith(".preview");
        directory = new File(activity.getCacheDir(), "installer");
        apk = new File(directory, "millionaire-city-update.apk");
        report("idle", "", 0);
    }

    @JavascriptInterface
    public String getStatus() {
        return status;
    }

    @JavascriptInterface
    public void check() {
        if (!busy.compareAndSet(false, true)) return;
        report("checking", "Checking for updates…", 0);
        worker.execute(() -> {
            try {
                release = fetchRelease();
                ready = false;
                if (release == null) report("current", "You have the latest version.", 0);
                else report("available", preview
                    ? "A release is available. Preview builds install separately."
                    : "An update is ready to download.", 0);
            } catch (Exception e) {
                Log.w("MillionaireCity", "Update check failed", e);
                // Leave any already verified download available for installing after a network error.
                report(ready && apk.isFile() ? "ready" : "error", "Could not check for updates. Try again when you're online.", 0);
            } finally {
                busy.set(false);
            }
        });
    }

    @JavascriptInterface
    public void download() {
        Release selected = release;
        if (preview || selected == null || !busy.compareAndSet(false, true)) return;
        ready = false;
        report("downloading", "Downloading update…", 0);
        worker.execute(() -> {
            File partial = new File(directory, "download.part.apk");
            try {
                if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Cannot create update directory");
                if (apk.isFile() && !apk.delete()) throw new IOException("Cannot replace cached installer");
                downloadApk(selected, partial);
                report("verifying", "Verifying update…", 100);
                verifyPackage(partial, selected);
                if (!partial.renameTo(apk)) throw new IOException("Cannot save verified installer");
                ready = true;
                report("ready", "Download complete. Install over your current game to keep your city.", 100);
            } catch (Exception e) {
                Log.w("MillionaireCity", "Update download failed", e);
                report("available", "Download or verification failed. Try downloading again.", 0);
            } finally {
                if (partial.isFile()) partial.delete();
                busy.set(false);
            }
        });
    }

    @JavascriptInterface
    public void install() {
        activity.runOnUiThread(() -> {
            if (activity.isDestroyed() || preview || busy.get() || !ready) return;
            if (!apk.isFile()) {
                ready = false;
                report("available", "The cached installer was removed. Download the update again.", 0);
                return;
            }
            try {
                if (!activity.getPackageManager().canRequestPackageInstalls()) {
                    report("ready", "Allow this app to install updates in Android settings, then tap Install update again.", 100);
                    activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName())));
                    return;
                }
                Uri file = FileProvider.getUriForFile(activity, activity.getPackageName() + ".updates", apk);
                Intent installer = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(file, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                activity.startActivity(installer);
            } catch (ActivityNotFoundException | SecurityException e) {
                report("ready", "Android could not open the installer. Check your device's installation settings.", 100);
            }
        });
    }

    void close() {
        // Let an active transfer finish its cleanup. The bridge can no longer be called once the WebView is destroyed.
        worker.shutdown();
    }

    private void report(String state, String message, int progress) {
        try {
            JSONObject out = new JSONObject()
                .put("version", installed.versionName).put("preview", preview).put("state", state)
                .put("message", message).put("progress", progress);
            Release current = release;
            if (current != null) out.put("latest", current.version).put("notes", current.notes).put("size", current.size);
            status = out.toString();
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    private Release fetchRelease() throws IOException, JSONException {
        String tag = latestTag();
        Matcher version = TAG.matcher(tag);
        if (!version.matches()) throw new IOException("Unexpected release tag");
        long code = Long.parseLong(version.group(1)) * 1000000
            + Long.parseLong(version.group(2)) * 1000 + Long.parseLong(version.group(3)) - 999;
        if (code <= installed.getLongVersionCode()) return null;
        HttpsURLConnection request = openAsset(DOWNLOAD + tag + "/update.json");
        try {
            if (request.getResponseCode() != 200) throw new IOException("GitHub HTTP " + request.getResponseCode());
            ByteArrayOutputStream data = new ByteArrayOutputStream();
            try (InputStream input = request.getInputStream()) {
                byte[] buffer = new byte[8192];
                for (int n; (n = input.read(buffer)) != -1; ) {
                    if (data.size() + n > MAX_RELEASE_BYTES) throw new IOException("Release metadata is too large");
                    data.write(buffer, 0, n);
                }
            }
            JSONObject json = new JSONObject(new String(data.toByteArray(), StandardCharsets.UTF_8));
            if (!tag.equals(json.getString("tag_name"))) {
                throw new IOException("Unexpected release metadata");
            }
            String name = "Millionaire-City-" + tag.substring(1) + "-Android-universal.apk";
            String url = DOWNLOAD + tag + "/" + name;
            JSONArray assets = json.getJSONArray("assets");
            for (int i = 0; i < assets.length(); i++) {
                JSONObject asset = assets.getJSONObject(i);
                if (!name.equals(asset.optString("name"))) continue;
                String digest = asset.optString("digest");
                long size = asset.optLong("size");
                if (!url.equals(asset.optString("browser_download_url")) || !"uploaded".equals(asset.optString("state"))
                    || !digest.matches("sha256:[a-f0-9]{64}") || size < 1 || size > MAX_APK_BYTES) break;
                String notes = json.optString("body", "").trim();
                if (notes.length() > 24000) notes = notes.substring(0, 24000);
                return new Release(tag.substring(1), code, url, digest.substring(7), size, notes);
            }
            throw new IOException("No verified APK is listed for " + tag);
        } finally {
            request.disconnect();
        }
    }

    private static String latestTag() throws IOException {
        HttpsURLConnection request = connect(RELEASES + "latest");
        try {
            String prefix = RELEASES + "tag/";
            String location = redirect(request).toString();
            if (!location.startsWith(prefix)) throw new IOException("Unexpected latest release URL");
            return location.substring(prefix.length());
        } finally {
            request.disconnect();
        }
    }

    private static boolean redirects(int response) {
        return response == 301 || response == 302 || response == 303 || response == 307 || response == 308;
    }

    private static URL redirect(HttpsURLConnection request) throws IOException {
        String location = request.getHeaderField("Location");
        if (!redirects(request.getResponseCode()) || location == null) {
            throw new IOException("Missing GitHub release redirect (HTTP " + request.getResponseCode() + ")");
        }
        return new URL(request.getURL(), location);
    }

    private static HttpsURLConnection connect(String url) throws IOException {
        HttpsURLConnection request = (HttpsURLConnection) new URL(url).openConnection();
        request.setConnectTimeout(10000);
        request.setReadTimeout(15000);
        request.setInstanceFollowRedirects(false);
        request.setRequestProperty("User-Agent", "Millionaire-City-Updater");
        return request;
    }

    private static HttpsURLConnection openAsset(String url) throws IOException {
        HttpsURLConnection request = connect(url);
        boolean keep = false;
        try {
            if (!redirects(request.getResponseCode())) {
                keep = true;
                return request;
            }
            URL redirected = redirect(request);
            if (!"https".equals(redirected.getProtocol()) || redirected.getUserInfo() != null
                || (redirected.getPort() != -1 && redirected.getPort() != 443)
                || !Arrays.asList("release-assets.githubusercontent.com", "objects.githubusercontent.com").contains(redirected.getHost())) {
                throw new IOException("Unexpected release download host");
            }
            return connect(redirected.toString());
        } finally {
            if (!keep) request.disconnect();
        }
    }

    private void downloadApk(Release selected, File destination) throws Exception {
        HttpsURLConnection request = openAsset(selected.url);
        try {
            if (request.getResponseCode() != 200) throw new IOException("Installer HTTP " + request.getResponseCode());
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream in = request.getInputStream(); FileOutputStream out = new FileOutputStream(destination)) {
                byte[] buffer = new byte[65536];
                long total = 0;
                int lastProgress = 0;
                for (int n; (n = in.read(buffer)) != -1; ) {
                    total += n;
                    if (total > selected.size) throw new IOException("Installer exceeds release size");
                    digest.update(buffer, 0, n);
                    out.write(buffer, 0, n);
                    int progress = (int) (100 * total / selected.size);
                    if (progress != lastProgress) {
                        report("downloading", "Downloading update…", progress);
                        lastProgress = progress;
                    }
                }
                if (total != selected.size || !selected.digest.equals(hex(digest.digest()))) {
                    throw new IOException("Installer size or SHA-256 does not match the release");
                }
            }
        } finally {
            request.disconnect();
        }
    }

    private void verifyPackage(File file, Release selected) throws IOException {
        PackageInfo candidate = activity.getPackageManager().getPackageArchiveInfo(file.getAbsolutePath(), PACKAGE_FLAGS);
        if (candidate == null || !installed.packageName.equals(candidate.packageName)
            || candidate.getLongVersionCode() != selected.versionCode
            || !selected.version.equals(candidate.versionName)
            || candidate.getLongVersionCode() <= installed.getLongVersionCode()
            || !signers(installed).equals(signers(candidate))) {
            throw new IOException("Downloaded APK does not match the installed app and release version");
        }
    }

    private static HashSet<Signature> signers(PackageInfo info) throws IOException {
        if (info.signingInfo == null || info.signingInfo.getApkContentsSigners().length == 0) {
            throw new IOException("APK has no signing certificate");
        }
        return new HashSet<>(Arrays.asList(info.signingInfo.getApkContentsSigners()));
    }

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            result.append(Character.forDigit((b & 0xff) >>> 4, 16));
            result.append(Character.forDigit(b & 0xf, 16));
        }
        return result.toString();
    }
}
