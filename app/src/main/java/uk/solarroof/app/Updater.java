package uk.solarroof.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * When the app opens, asks GitHub for the latest build. If it is newer than this one, offers it;
 * "Update" downloads it in the browser, which installs it over this app (same signing key, so
 * settings are kept). The app itself never installs anything, so it needs no install permission
 * (Play Protect treats sideloaded apps that can install apps as harmful).
 */
final class Updater {
    private Updater() {}

    private static final String TAG = "MySolarProject";
    static final String RELEASE_API = "https://api.github.com/repos/BDS2929/Solar-roof-app/releases/tags/latest";
    static final String ASSET = "my-solar-project.apk";

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static boolean checkedThisRun;
    private static volatile boolean busy;

    /** Called when the app opens: checks once per run. */
    static void onOpen(Activity a) {
        if (checkedThisRun) return;
        checkedThisRun = true;
        check(a, false);
    }

    /** manual: from the Settings button, so it also says when the app is up to date. */
    static void check(final Activity a, final boolean manual) {
        if (busy) return;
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
        // Downloads left by build 26, which installed updates itself
        deleteAll(new File(a.getApplicationContext().getCacheDir(), "update"));
        final int current = BuildConfig.VERSION_CODE;
        JSONObject res = new JSONObject(Net.get(RELEASE_API));
        int status = res.getInt("status");
        if (status != 200) throw new IOException("GitHub answered " + status);
        JSONObject rel = new JSONObject(res.getString("body"));
        final int latest = buildNumber(rel.optString("name", ""));
        String url = null;
        JSONArray assets = rel.optJSONArray("assets");
        for (int i = 0; assets != null && i < assets.length(); i++) {
            JSONObject x = assets.getJSONObject(i);
            if (ASSET.equals(x.optString("name", "")) && "uploaded".equals(x.optString("state", "uploaded"))) {
                url = x.optString("browser_download_url", null);
            }
        }
        if (latest <= current || url == null || !url.startsWith("https://")) {
            if (manual) toast(a, latest > 0 && latest <= current
                    ? "You have the latest version (build " + current + ")."
                    : "No update is ready yet. Try again in a few minutes.");
            return;
        }
        final String link = url;
        a.runOnUiThread(() -> offer(a, current, latest, link));
    }

    private static void offer(final Activity a, int current, int latest, final String url) {
        if (a.isFinishing() || a.isDestroyed()) return;
        new AlertDialog.Builder(a)
                .setTitle("Update available: build " + latest)
                .setMessage("You have build " + current + ". Tap Update: your browser downloads the new version. "
                        + "Open the download and tap Update. Your settings are kept.")
                .setPositiveButton("Update", (d, w) -> {
                    try {
                        a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Throwable t) {
                        toast(a, "Couldn't open the browser: " + message(t));
                    }
                })
                .setNegativeButton("Later", null)
                .show();
    }

    private static void deleteAll(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) f.delete();
        dir.delete();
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
