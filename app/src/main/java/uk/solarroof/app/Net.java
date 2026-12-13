package uk.solarroof.app;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

/** Plain HTTPS GET used for the Google Solar API and PVGIS. */
final class Net {
    private Net() {}

    static final String UA = "MySolarProject/1.0 (Android)";
    private static String androidPackage;
    private static String androidCert;

    /** Remembers the app's package name and signing certificate, sent to Google with each request. */
    static void init(Context c) {
        androidPackage = c.getPackageName();
        androidCert = signingSha1(c);
    }

    /** SHA-1 of the app's signing certificate, upper-case hex without colons. */
    @SuppressWarnings("deprecation")
    static String signingSha1(Context c) {
        try {
            PackageManager pm = c.getPackageManager();
            byte[] cert;
            if (Build.VERSION.SDK_INT >= 28) {
                PackageInfo pi = pm.getPackageInfo(c.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
                Signature[] signers = pi.signingInfo.getApkContentsSigners();
                cert = signers[0].toByteArray();
            } else {
                PackageInfo pi = pm.getPackageInfo(c.getPackageName(), PackageManager.GET_SIGNATURES);
                cert = pi.signatures[0].toByteArray();
            }
            byte[] d = MessageDigest.getInstance("SHA-1").digest(cert);
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format(Locale.ROOT, "%02X", b));
            return sb.toString();
        } catch (Throwable t) {
            return null;
        }
    }

    /** Returns {"status": code, "body": text}. Throws only if the request could not be made at all. */
    static String get(String url) throws Exception {
        if (url == null || !url.startsWith("https://")) throw new IllegalArgumentException("Only https addresses are allowed");
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(15000);
            c.setReadTimeout(45000);
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "application/json");
            String host = c.getURL().getHost();
            if (host != null && host.endsWith("googleapis.com")) {
                // Lets a key restricted to this Android app (package + SHA-1) work for these calls,
                // and a key restricted to the app's web address too.
                if (androidPackage != null) c.setRequestProperty("X-Android-Package", androidPackage);
                if (androidCert != null) c.setRequestProperty("X-Android-Cert", androidCert);
                c.setRequestProperty("Referer", MainActivity.ORIGIN + "index.html");
            }
            int code = c.getResponseCode();
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            String body = in == null ? "" : read(in);
            JSONObject o = new JSONObject();
            o.put("status", code);
            o.put("body", body);
            return o.toString();
        } finally {
            c.disconnect();
        }
    }

    private static String read(InputStream in) throws Exception {
        try (InputStream s = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = s.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > 8_000_000) throw new IllegalStateException("Response too large");
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
