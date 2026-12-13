package uk.solarroof.app;

import android.app.Application;
import android.content.Context;
import android.os.Build;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;

/** Saves any crash to a file so the next launch can show it instead of failing silently. */
public class App extends Application {
    static final String CRASH_FILE = "crash.txt";

    @Override
    public void onCreate() {
        super.onCreate();
        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        final Context app = this;
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            saveCrash(app, "Crash on thread " + thread.getName(), error);
            if (previous != null) previous.uncaughtException(thread, error);
        });
    }

    static String describe(Context c, Throwable error) {
        StringWriter sw = new StringWriter();
        error.printStackTrace(new PrintWriter(sw));
        String version = "?";
        try { version = c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; } catch (Throwable ignored) { }
        return "My Solar Project " + version + " · Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ") · "
                + Build.MANUFACTURER + " " + Build.MODEL + "\n\n" + sw;
    }

    static void saveCrash(Context c, String where, Throwable error) {
        try (FileOutputStream out = new FileOutputStream(new File(c.getFilesDir(), CRASH_FILE))) {
            out.write((where + "\n" + describe(c, error)).getBytes(StandardCharsets.UTF_8));
        } catch (Throwable ignored) {
        }
    }

    static String readCrash(Context c) {
        File f = new File(c.getFilesDir(), CRASH_FILE);
        if (!f.exists()) return null;
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] b = new byte[(int) Math.min(f.length(), 64000)];
            int n = in.read(b);
            return new String(b, 0, Math.max(n, 0), StandardCharsets.UTF_8);
        } catch (Throwable t) {
            return "A crash was recorded but could not be read: " + t;
        }
    }

    static void clearCrash(Context c) {
        try { new File(c.getFilesDir(), CRASH_FILE).delete(); } catch (Throwable ignored) { }
    }
}
