package uk.solarroof.app;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Plain HTTPS GET used for the Google Solar API and PVGIS. */
final class Net {
    private Net() {}

    static final String UA = "SolarRoof/1.0 (Android)";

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
                // Lets a key restricted to the app's web address work for these calls too.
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
