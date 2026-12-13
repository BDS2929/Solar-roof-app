package uk.solarroof.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * When the app opens, asks GitHub for the latest build. If it is newer than this one, downloads
 * it and installs it over this app (same signing key, so the user's settings are kept).
 * The first time, Android asks the user to allow the app to install its own updates.
 */
final class Updater {
    private Updater() {}

    private static final String TAG = "MySolarProject";
    static final String RELEASE_API = "https://api.github.com/repos/BDS2929/Solar-roof-app/releases/tags/latest";
    static final String ASSET = "my-solar-project.apk";
    static final String PREFS = "solar-roof";
    static final String FAILED_BUILD = "updateFailedBuild";

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static boolean checkedThisRun;
    private static volatile boolean busy;
    // A downloaded update waiting for the user to allow installs from this app
    private static File pendingApk;
    private static int pendingBuild;

    /** Called when the app opens: checks once per run. */
    static void onOpen(Activity a) {
        if (checkedThisRun) return;
        checkedThisRun = true;
        check(a, false);
    }

    /** Called when the app comes back to the front, e.g. from the "install unknown apps" setting. */
    static void onResume(Activity a) {
        if (pendingApk != null && a.getPackageManager().canRequestPackageInstalls()) install(a, pendingApk, pendingBuild);
    }

    /** manual: from the Settings button, so it reports "up to date" and retries a build that failed before. */
    static void check(final Activity a, final boolean manual) {
        if (busy) {
            if (manual) toast(a, "Already checking for an update…");
            return;
        }
        busy = true;
        if (manual) toast(a, "Checking for an update…");
        new Thread(() -> {
            try {
                run(a, manual);
            } catch (Throwable t) {
                Log.w(TAG, "update check failed", t);
                if (manual) toast(a, "Couldn't check for an update: " + message(t));
            } finally {
                busy = false;
            }
        }, "updater").start();
    }

    /** "My Solar Project - build 25" → 25; 0 if there is no build number. */
    static int buildNumber(String name) {
        Matcher m = Pattern.compile("(?i)build\\s*(\\d+)").matcher(name == null ? "" : name);
        return m.find() ? Integer.parseInt(m.group(1)) : 0;
    }

    private static void run(final Activity a, boolean manual) throws Exception {
        final Context app = a.getApplicationContext();
        final int current = BuildConfig.VERSION_CODE;
        JSONObject res = new JSONObject(Net.get(RELEASE_API));
        int status = res.getInt("status");
        if (status != 200) throw new IOException("GitHub answered " + status);
        JSONObject rel = new JSONObject(res.getString("body"));
        final int latest = buildNumber(rel.optString("name", ""));
        String url = null;
        long size = -1;
        JSONArray assets = rel.optJSONArray("assets");
        for (int i = 0; assets != null && i < assets.length(); i++) {
            JSONObject x = assets.getJSONObject(i);
            if (ASSET.equals(x.optString("name", "")) && "uploaded".equals(x.optString("state", "uploaded"))) {
                url = x.optString("browser_download_url", null);
                size = x.optLong("size", -1);
            }
        }
        File dir = new File(app.getCacheDir(), "update");
        if (latest <= current || url == null) {
            deleteAll(dir, null);
            if (manual) toast(a, latest > 0 && latest <= current
                    ? "You have the latest version (build " + current + ")."
                    : "No update is ready yet. Try again in a few minutes.");
            return;
        }
        SharedPreferences p = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (!manual && p.getInt(FAILED_BUILD, 0) == latest) return; // it failed to install before: only retry from Settings

        toast(a, "Downloading the new version (build " + latest + ")…");
        final File apk = download(dir, url, size, latest);
        PackageInfo info = app.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
        if (info == null || !app.getPackageName().equals(info.packageName) || versionCode(info) <= current) {
            apk.delete();
            throw new IOException("the download is not a newer version of this app");
        }
        a.runOnUiThread(() -> install(a, apk, latest));
    }

    private static void install(final Activity a, final File apk, final int build) {
        if (a.isFinishing() || a.isDestroyed()) return;
        if (!a.getPackageManager().canRequestPackageInstalls()) {
            pendingApk = apk;
            pendingBuild = build;
            new AlertDialog.Builder(a)
                    .setTitle("Update ready: build " + build)
                    .setMessage("A new version of My Solar Project is downloaded. To install it, Android needs your permission, "
                            + "once, for this app to install its own updates.\n\nTap Allow, turn on \"Allow from this source\", then come back.")
                    .setPositiveButton("Allow", (d, w) -> {
                        try {
                            a.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + a.getPackageName())));
                        } catch (Throwable t) {
                            toast(a, "Couldn't open the setting: " + message(t));
                        }
                    })
                    .setNegativeButton("Not now", (d, w) -> pendingApk = null)
                    .setCancelable(false)
                    .show();
            return;
        }
        pendingApk = null;
        toast(a, "Installing build " + build + ". The app closes while it updates; open it again afterwards.");
        final Context app = a.getApplicationContext();
        new Thread(() -> {
            try {
                commit(app, apk, build);
            } catch (Throwable t) {
                Log.w(TAG, "update install failed", t);
                toast(a, "The update could not be installed: " + message(t));
            }
        }, "updater-install").start();
    }

    /** Hands the APK to Android's package installer. The result arrives in UpdateReceiver. */
    private static void commit(Context c, File apk, int build) throws IOException {
        PackageInstaller installer = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(c.getPackageName());
        if (Build.VERSION.SDK_INT >= 31) {
            // An app updating itself can skip the "Update this app?" question; Android still asks when it must.
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        }
        int id = installer.createSession(params);
        PackageInstaller.Session session = installer.openSession(id);
        try {
            try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite(ASSET, 0, apk.length())) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                session.fsync(out);
            }
            Intent done = new Intent(c, UpdateReceiver.class).putExtra("build", build);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            session.commit(PendingIntent.getBroadcast(c, id, done, flags).getIntentSender());
        } catch (IOException | RuntimeException e) {
            try { session.abandon(); } catch (Throwable ignored) { }
            throw e;
        } finally {
            try { session.close(); } catch (Throwable ignored) { }
        }
    }

    private static File download(File dir, String url, long size, int build) throws IOException {
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no room for the download");
        File apk = new File(dir, "my-solar-project-" + build + ".apk");
        deleteAll(dir, apk);
        if (apk.exists() && size > 0 && apk.length() == size) return apk;
        File part = new File(dir, apk.getName() + ".part");
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        try {
            h.setConnectTimeout(15000);
            h.setReadTimeout(60000);
            h.setInstanceFollowRedirects(true);
            h.setRequestProperty("User-Agent", Net.UA);
            int code = h.getResponseCode();
            if (code != 200) throw new IOException("the download failed (HTTP " + code + ")");
            try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
        } finally {
            h.disconnect();
        }
        if (size > 0 && part.length() != size) {
            part.delete();
            throw new IOException("the download was incomplete");
        }
        if (!part.renameTo(apk)) throw new IOException("the download could not be saved");
        return apk;
    }

    private static void deleteAll(File dir, File keep) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) if (keep == null || !f.equals(keep)) f.delete();
    }

    @SuppressWarnings("deprecation")
    private static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private static String message(Throwable t) {
        String m = t.getMessage();
        return m == null || m.isEmpty() ? t.getClass().getSimpleName() : m;
    }

    static void toast(Context c, String msg) {
        final Context app = c.getApplicationContext();
        MAIN.post(() -> Toast.makeText(app, msg, Toast.LENGTH_LONG).show());
    }
}
