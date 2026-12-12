package uk.solarroof.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.location.Address;
import android.location.Geocoder;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * One screen: a WebView showing the app (map, roof analysis, results).
 * The page is served from https://appassets.androidplatform.net/ out of the app's assets, so it has a
 * proper web address that Google Maps accepts and that an API key can be restricted to.
 */
public class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    static final String ORIGIN = "https://" + HOST + "/";
    private static final String TAG = "SolarRoof";
    private static final int REQ_LOCATION = 7;

    private WebView web;
    private SharedPreferences prefs;
    private final ExecutorService executor = Executors.newFixedThreadPool(4);
    private final Handler main = new Handler(Looper.getMainLooper());
    private String pendingLocateId;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("solar-roof", MODE_PRIVATE);

        String crash = App.readCrash(this);
        if (crash != null) {
            showReport("The app stopped last time. This report says why. Take a screenshot and send it to Claude, then tap Try again.", crash);
            return;
        }

        try {
            web = new WebView(this);
            setContentView(web);
            WebSettings s = web.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setAllowFileAccess(false);
            s.setAllowContentAccess(false);
            web.setWebChromeClient(new WebChromeClient() {
                @Override
                public boolean onConsoleMessage(ConsoleMessage m) {
                    Log.d(TAG, m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
                    return true;
                }
            });
            web.setWebViewClient(new WebViewClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    Uri u = request.getUrl();
                    if (HOST.equals(u.getHost())) return serveAsset(u.getPath());
                    return null;
                }

                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    Uri u = request.getUrl();
                    if (HOST.equals(u.getHost())) return false;
                    openExternal(u);
                    return true;
                }

                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    try {
                        ViewGroup parent = (ViewGroup) view.getParent();
                        if (parent != null) parent.removeView(view);
                        view.destroy();
                    } catch (Throwable ignored) {
                    }
                    web = null;
                    recreate();
                    return true;
                }
            });
            web.addJavascriptInterface(new Bridge(), "Android");
            web.loadUrl(ORIGIN + "index.html");
        } catch (Throwable t) {
            web = null;
            showReport("The screen could not start (Android System WebView may be updating or switched off). Take a screenshot and send it to Claude.", App.describe(this, t));
        }
    }

    /** Serves files from the app's assets folder for the appassets web address. */
    private WebResourceResponse serveAsset(String path) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        headers.put("Access-Control-Allow-Origin", ORIGIN.substring(0, ORIGIN.length() - 1));
        if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
        String name = path.startsWith("/") ? path.substring(1) : path;
        if (name.contains("..")) return notFound(headers);
        try {
            InputStream in = getAssets().open(name);
            return new WebResourceResponse(mimeFor(name), "UTF-8", 200, "OK", headers, in);
        } catch (Exception e) {
            return notFound(headers);
        }
    }

    private static WebResourceResponse notFound(Map<String, String> headers) {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers,
                new ByteArrayInputStream("Not found".getBytes(StandardCharsets.UTF_8)));
    }

    private static String mimeFor(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".js")) return "text/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    @Override
    public void onBackPressed() {
        final WebView w = web;
        if (w == null) { finish(); return; }
        try {
            w.evaluateJavascript("(window.onBack && window.onBack()) ? 'yes' : 'no'", value -> {
                if (value == null || !value.contains("yes")) finish();
            });
        } catch (Throwable t) {
            finish();
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        executor.shutdownNow();
        if (web != null) {
            try { web.destroy(); } catch (Throwable ignored) { }
            web = null;
        }
    }

    /** Plain screen (no WebView) showing an error report with Try again and Share buttons. */
    private void showReport(String intro, final String report) {
        int pad = (int) (16 * getResources().getDisplayMetrics().density);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, pad * 2, pad, pad);

        TextView head = new TextView(this);
        head.setText(intro);
        head.setTextSize(16);
        box.addView(head);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        Button retry = new Button(this);
        retry.setText("Try again");
        retry.setOnClickListener(v -> {
            App.clearCrash(this);
            recreate();
        });
        Button share = new Button(this);
        share.setText("Share report");
        share.setOnClickListener(v -> {
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("text/plain");
            send.putExtra(Intent.EXTRA_TEXT, report);
            try { startActivity(Intent.createChooser(send, "Share crash report")); } catch (Throwable ignored) { }
        });
        buttons.addView(retry);
        buttons.addView(share);
        box.addView(buttons);

        TextView body = new TextView(this);
        body.setText(report);
        body.setTextSize(12);
        body.setTypeface(Typeface.MONOSPACE);
        body.setTextIsSelectable(true);
        body.setPadding(0, pad, 0, 0);
        box.addView(body);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(box, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        setContentView(scroll);
    }

    private void openExternal(Uri u) {
        String scheme = u.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme)) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Throwable ignored) { }
    }

    /** Sends a result back to the page: window.__native(id, ok, data). */
    private void reply(final String id, final boolean ok, final String data) {
        final String code = "window.__native && window.__native(" + JSONObject.quote(id) + "," + ok + "," + JSONObject.quote(data == null ? "" : data) + ")";
        main.post(() -> {
            WebView w = web;
            if (w == null) return;
            try { w.evaluateJavascript(code, null); } catch (Throwable ignored) { }
        });
    }

    /* ------------------------------------------------------------------ location */

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void startLocate(final String id) {
        if (!hasLocationPermission()) {
            pendingLocateId = id;
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
            return;
        }
        final LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (lm == null) { reply(id, false, "no location service"); return; }

        Location last = null;
        try {
            for (String p : lm.getProviders(true)) {
                Location l = lm.getLastKnownLocation(p);
                if (l != null && (last == null || l.getTime() > last.getTime())) last = l;
            }
        } catch (SecurityException ignored) {
        }
        if (last != null && System.currentTimeMillis() - last.getTime() < 10 * 60 * 1000) {
            replyLocation(id, last);
            return;
        }

        String provider = null;
        if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) provider = LocationManager.NETWORK_PROVIDER;
        else if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) provider = LocationManager.GPS_PROVIDER;
        if (provider == null) {
            if (last != null) replyLocation(id, last);
            else reply(id, false, "location is switched off");
            return;
        }

        final AtomicBoolean done = new AtomicBoolean(false);
        final Location fallback = last;
        final LocationListener listener = new LocationListener() {
            @Override
            public void onLocationChanged(Location location) {
                if (location != null && done.compareAndSet(false, true)) replyLocation(id, location);
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onStatusChanged(String p, int status, Bundle extras) { }

            @Override
            public void onProviderEnabled(String p) { }

            @Override
            public void onProviderDisabled(String p) { }
        };
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                lm.getCurrentLocation(provider, null, getMainExecutor(), location -> {
                    if (location != null && done.compareAndSet(false, true)) replyLocation(id, location);
                });
            } else {
                requestSingle(lm, provider, listener);
            }
        } catch (SecurityException e) {
            reply(id, false, "location permission missing");
            return;
        }
        main.postDelayed(() -> {
            if (done.compareAndSet(false, true)) {
                try { lm.removeUpdates(listener); } catch (Throwable ignored) { }
                if (fallback != null) replyLocation(id, fallback);
                else reply(id, false, "could not get a fix, try again outdoors");
            }
        }, 15000);
    }

    @SuppressWarnings("deprecation")
    private void requestSingle(LocationManager lm, String provider, LocationListener listener) {
        lm.requestSingleUpdate(provider, listener, Looper.getMainLooper());
    }

    private void replyLocation(String id, Location l) {
        try {
            JSONObject o = new JSONObject();
            o.put("lat", l.getLatitude());
            o.put("lng", l.getLongitude());
            o.put("accuracy", l.getAccuracy());
            reply(id, true, o.toString());
        } catch (Exception e) {
            reply(id, false, String.valueOf(e.getMessage()));
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_LOCATION || pendingLocateId == null) return;
        String id = pendingLocateId;
        pendingLocateId = null;
        if (hasLocationPermission()) startLocate(id);
        else reply(id, false, "location permission was refused");
    }

    /* ------------------------------------------------------------------ geocoding */

    @SuppressWarnings("deprecation")
    private String geocode(String query) throws Exception {
        if (!Geocoder.isPresent()) throw new IllegalStateException("no geocoder on this phone");
        Geocoder g = new Geocoder(this, Locale.UK);
        List<Address> list = g.getFromLocationName(query, 5, 49.8, -8.7, 60.9, 1.9);
        if (list == null || list.isEmpty()) list = g.getFromLocationName(query, 5);
        JSONArray out = new JSONArray();
        if (list != null) {
            for (Address a : list) {
                if (!a.hasLatitude() || !a.hasLongitude()) continue;
                StringBuilder label = new StringBuilder();
                for (int i = 0; i <= a.getMaxAddressLineIndex(); i++) {
                    if (label.length() > 0) label.append(", ");
                    label.append(a.getAddressLine(i));
                }
                JSONObject o = new JSONObject();
                o.put("lat", a.getLatitude());
                o.put("lng", a.getLongitude());
                o.put("label", label.length() > 0 ? label.toString() : query);
                out.put(o);
            }
        }
        return out.toString();
    }

    /* ------------------------------------------------------------------ bridge */

    final class Bridge {
        @JavascriptInterface
        public String getPref(String name) {
            return prefs.getString(name, "");
        }

        @JavascriptInterface
        public void setPref(String name, String value) {
            prefs.edit().putString(name, value).apply();
        }

        @JavascriptInterface
        public String buildKey() {
            return BuildConfig.MAPS_API_KEY;
        }

        @JavascriptInterface
        public String version() {
            return BuildConfig.VERSION_NAME;
        }

        @JavascriptInterface
        public void open(String url) {
            if (url != null && url.startsWith("https://")) runOnUiThread(() -> openExternal(Uri.parse(url)));
        }

        @JavascriptInterface
        public void http(final String id, final String url) {
            executor.execute(() -> {
                try {
                    reply(id, true, Net.get(url));
                } catch (Throwable t) {
                    reply(id, false, t.getClass().getSimpleName() + ": " + t.getMessage());
                }
            });
        }

        @JavascriptInterface
        public void geocode(final String id, final String query) {
            executor.execute(() -> {
                try {
                    reply(id, true, MainActivity.this.geocode(query));
                } catch (Throwable t) {
                    reply(id, false, String.valueOf(t.getMessage()));
                }
            });
        }

        @JavascriptInterface
        public void locate(final String id) {
            runOnUiThread(() -> {
                try {
                    startLocate(id);
                } catch (Throwable t) {
                    reply(id, false, String.valueOf(t.getMessage()));
                }
            });
        }
    }
}
