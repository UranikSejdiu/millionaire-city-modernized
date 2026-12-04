package com.millionairecity.rebuilt;

import android.content.Context;
import android.content.pm.PackageInfo;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

final class GameRuntime {
    static final String ORIGIN = "http://127.0.0.1:41880";
    static final String TOKEN = newToken();
    private static boolean started;

    private static native String startServer(String root, String save, String token, long version);

    private static String newToken() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        StringBuilder token = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) token.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return token.toString();
    }

    static synchronized void start(Context context) throws IOException {
        if (started) return;
        Context app = context.getApplicationContext();
        try {
            PackageInfo info = app.getPackageManager().getPackageInfo(app.getPackageName(), 0);
            File runtime = unpack(app, info.lastUpdateTime);
            // This is the existing Android app's save path. A signed update retains filesDir.
            File save = new File(app.getFilesDir(), "city/mcity.sqlite");
            System.loadLibrary("mcity_android");
            String error = startServer(runtime.getAbsolutePath(), save.getAbsolutePath(), TOKEN, info.getLongVersionCode());
            if (error != null) throw new IOException(error);
            started = true;
        } catch (android.content.pm.PackageManager.NameNotFoundException | LinkageError error) {
            throw new IOException("Could not start the Android game runtime.", error);
        }
    }

    private static File unpack(Context app, long build) throws IOException {
        File root = new File(app.getCodeCacheDir(), "modernized-" + build);
        Path destination = root.getCanonicalFile().toPath();
        Path ready = destination.resolve(".ready");
        if (Files.isRegularFile(ready)) return root;
        Files.createDirectories(destination);
        try (ZipInputStream bundle = new ZipInputStream(app.getAssets().open("game.zip"))) {
            for (ZipEntry entry; (entry = bundle.getNextEntry()) != null; ) {
                Path target = destination.resolve(entry.getName()).normalize();
                if (!target.startsWith(destination)) throw new IOException("Invalid bundled path.");
                if (entry.isDirectory()) {
                    Files.createDirectories(target);
                } else {
                    Files.createDirectories(target.getParent());
                    Files.copy(bundle, target, StandardCopyOption.REPLACE_EXISTING);
                }
            }
        }
        Files.createFile(ready);
        return root;
    }
}
