package uk.solarroof.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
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
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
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
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.window.OnBackInvokedDispatcher;

import com.google.android.gms.maps.CameraUpdateFactory;
import com.google.android.gms.maps.GoogleMap;
import com.google.android.gms.maps.GoogleMapOptions;
import com.google.android.gms.maps.MapView;
import com.google.android.gms.maps.UiSettings;
import com.google.android.gms.maps.model.CameraPosition;
import com.google.android.gms.maps.model.Circle;
import com.google.android.gms.maps.model.CircleOptions;
import com.google.android.gms.maps.model.Dash;
import com.google.android.gms.maps.model.Gap;
import com.google.android.gms.maps.model.LatLng;
import com.google.android.gms.maps.model.PatternItem;
import com.google.android.gms.maps.model.Polygon;
import com.google.android.gms.maps.model.PolygonOptions;
import com.google.android.gms.maps.model.Polyline;
import com.google.android.gms.maps.model.PolylineOptions;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * One screen. Underneath: the native Google map (Maps SDK for Android) when the app was built
 * with a key. On top: a see-through WebView with the controls, roof analysis and results,
 * served from https://appassets.androidplatform.net/ out of the app's assets. Without a built-in
 * key the WebView shows the web version of Google Maps instead, as before.
 */
public class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    static final String ORIGIN = "https://" + HOST + "/";
    private static final String TAG = "MySolarProject";
    private static final String MAP_STATE = "map-state";
    private static final int REQ_LOCATION = 7;
    private static final int REQ_PHOTO = 8;

    // Roof photos: the page's file input asks for one; the camera writes into the phone's Pictures
    private android.webkit.ValueCallback<Uri[]> photoCallback;
    private Uri cameraUri;

    private TouchRouter root;
    private WebView web;
    private MapView mapView;
    private GoogleMap gmap;
    private String mapStatus = "not used";
    private SharedPreferences prefs;
    private float density = 1f;
    private final ExecutorService executor = Executors.newFixedThreadPool(4);
    private final Handler main = new Handler(Looper.getMainLooper());
    private String pendingLocateId;

    // Map work that arrives before the map is ready
    private final List<JSONObject> pendingOps = new ArrayList<>();
    private JSONObject pendingCamera;
    private String mapType = "satellite";
    private final Map<String, Object> shapes = new HashMap<>();
    private long lastMoveEvent;
    private volatile String insetsJson = "{}";
    // Set by the page while corners are being placed: press and hold on the map shows a magnifier.
    private volatile boolean holdMode;
    private long holdId;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("solar-roof", MODE_PRIVATE);
        density = getResources().getDisplayMetrics().density;
        Net.init(this);
        // Look for a newer build on GitHub (also from the crash screen, as the new build may fix it)
        if (!BuildConfig.STORE) Updater.onOpen(this);   // the Play version is updated by Google Play only

        String crash = App.readCrash(this);
        if (crash != null) {
            showReport("The app stopped last time. This report says why. Take a screenshot and send it to Claude, then tap Try again.", crash);
            return;
        }

        try {
            root = new TouchRouter(this);
            root.hold = new TouchRouter.HoldListener() {
                @Override public boolean holdEnabled() { return holdMode && gmap != null; }
                @Override public void onHold(int phase, float x, float y) { mapHold(phase, x, y); }
            };
            root.setBackgroundColor(0xFF0B0F1A);

            if (BuildConfig.MAPS_API_KEY.length() > 0) {
                try {
                    GoogleMapOptions o = new GoogleMapOptions()
                            .mapType(GoogleMap.MAP_TYPE_SATELLITE)
                            .compassEnabled(false)
                            .mapToolbarEnabled(false)
                            .zoomControlsEnabled(false)
                            .rotateGesturesEnabled(false)
                            .tiltGesturesEnabled(false);
                    mapView = new MapView(this, o);
                    mapView.onCreate(savedInstanceState != null ? savedInstanceState.getBundle(MAP_STATE) : null);
                    root.addView(mapView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                    mapView.getMapAsync(this::onMapReady);
                    mapStatus = "starting";
                } catch (Throwable t) {
                    mapView = null;
                    mapStatus = "failed: " + t;
                    Log.w(TAG, "Native map unavailable", t);
                }
            }

            web = new WebView(this);
            if (mapView != null) web.setBackgroundColor(Color.TRANSPARENT);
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

                @Override
                public boolean onShowFileChooser(WebView view, android.webkit.ValueCallback<Uri[]> callback, FileChooserParams params) {
                    return choosePhoto(callback, params != null && params.isCaptureEnabled());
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
                public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                    super.onPageStarted(view, url, favicon);
                    clearShapes();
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
            root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            root.map = mapView;
            root.web = web;
            setContentView(root);
            setUpEdgeToEdge();
            if (Build.VERSION.SDK_INT >= 33) BackApi33.register(this);
            web.loadUrl(ORIGIN + "index.html");
        } catch (Throwable t) {
            web = null;
            showReport("The screen could not start (Android System WebView may be updating or switched off). Take a screenshot and send it to Claude.", App.describe(this, t));
        }
    }

    /* ------------------------------------------------------------------ lifecycle (the map needs every step) */

    @Override
    protected void onStart() {
        super.onStart();
        if (mapView != null) mapView.onStart();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (mapView != null) mapView.onResume();
    }

    @Override
    protected void onPause() {
        if (mapView != null) mapView.onPause();
        super.onPause();
    }

    @Override
    protected void onStop() {
        if (mapView != null) mapView.onStop();
        super.onStop();
    }

    @Override
    public void onLowMemory() {
        super.onLowMemory();
        if (mapView != null) mapView.onLowMemory();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (mapView != null) {
            Bundle b = out.getBundle(MAP_STATE);
            if (b == null) {
                b = new Bundle();
                out.putBundle(MAP_STATE, b);
            }
            mapView.onSaveInstanceState(b);
        }
    }

    @Override
    protected void onDestroy() {
        if (mapView != null) {
            try { mapView.onDestroy(); } catch (Throwable ignored) { }
        }
        super.onDestroy();
        executor.shutdownNow();
        if (web != null) {
            try { web.destroy(); } catch (Throwable ignored) { }
            web = null;
        }
    }

    /* ------------------------------------------------------------------ Android 15+ edge-to-edge screens */

    @SuppressWarnings("deprecation")
    private void setUpEdgeToEdge() {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            w.setDecorFitsSystemWindows(false);
        } else {
            w.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
        if (Build.VERSION.SDK_INT < 35) {
            w.setStatusBarColor(Color.TRANSPARENT);
            w.setNavigationBarColor(Color.TRANSPARENT);
        }
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            applyInsets(insets);
            return insets;
        });
        root.requestApplyInsets();
    }

    /** Tells the page how much room the status bar, navigation bar and keyboard take. */
    @SuppressWarnings("deprecation")
    private void applyInsets(WindowInsets insets) {
        int top, bottom, left, right, ime = 0;
        if (Build.VERSION.SDK_INT >= 30) {
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            android.graphics.Insets kb = insets.getInsets(WindowInsets.Type.ime());
            top = bars.top;
            bottom = bars.bottom;
            left = bars.left;
            right = bars.right;
            ime = kb.bottom;
        } else {
            top = insets.getSystemWindowInsetTop();
            bottom = insets.getSystemWindowInsetBottom();
            left = insets.getSystemWindowInsetLeft();
            right = insets.getSystemWindowInsetRight();
            int stable = insets.getStableInsetBottom();
            if (bottom > stable + 100 * density) {
                ime = bottom;
                bottom = stable;
            }
        }
        // With the keyboard up, only the web screen shrinks (so text boxes can scroll into view).
        if (web != null) {
            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) web.getLayoutParams();
            int margin = Math.max(0, ime);
            if (lp != null && lp.bottomMargin != margin) {
                lp.bottomMargin = margin;
                web.setLayoutParams(lp);
            }
        }
        try {
            JSONObject o = new JSONObject();
            o.put("top", top / density);
            o.put("bottom", (ime > 0 ? 0 : bottom) / density);
            o.put("left", left / density);
            o.put("right", right / density);
            insetsJson = o.toString();
            js("window.__insets && window.__insets(" + o.getDouble("top") + "," + o.getDouble("bottom") + ","
                    + o.getDouble("left") + "," + o.getDouble("right") + ")");
        } catch (Exception ignored) {
        }
    }

    /* ------------------------------------------------------------------ back gesture */

    /** Android 13+: the back gesture is delivered here (Android 16 no longer calls onBackPressed). */
    static final class BackApi33 {
        static void register(MainActivity a) {
            a.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, a::handleBack);
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBack();
    }

    void handleBack() {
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

    /* ------------------------------------------------------------------ native map */

    private void onMapReady(GoogleMap m) {
        gmap = m;
        mapStatus = "ready";
        try {
            UiSettings ui = m.getUiSettings();
            ui.setCompassEnabled(false);
            ui.setMapToolbarEnabled(false);
            ui.setZoomControlsEnabled(false);
            ui.setRotateGesturesEnabled(false);
            ui.setTiltGesturesEnabled(false);
            ui.setIndoorLevelPickerEnabled(false);
            m.setIndoorEnabled(false);
            m.setBuildingsEnabled(false);
        } catch (Throwable ignored) {
        }
        setMapType(mapType);
        m.setOnMapClickListener(p -> emit("click", latLngJson(p, -1, -1)));
        m.setOnCameraMoveListener(() -> {
            long now = System.currentTimeMillis();
            if (now - lastMoveEvent < 30) return;
            lastMoveEvent = now;
            emitCamera("move");
        });
        m.setOnCameraIdleListener(() -> emitCamera("idle"));
        m.setOnMapLoadedCallback(() -> {
            mapStatus = "ready, picture loaded";
            emit("loaded", "{}");
        });
        m.setOnPolygonClickListener(p -> {
            Object tag = p.getTag();
            if (tag != null) emit("shape", "{\"id\":" + JSONObject.quote(tag.toString()) + "}");
        });
        if (pendingCamera != null) {
            moveCamera(pendingCamera);
            pendingCamera = null;
        }
        for (JSONObject op : pendingOps) applyOp(op);
        pendingOps.clear();
    }

    private void emitCamera(String type) {
        if (gmap == null) return;
        CameraPosition c = gmap.getCameraPosition();
        float max = -1;
        try { max = gmap.getMaxZoomLevel(); } catch (Throwable ignored) { }
        emit(type, latLngJson(c.target, c.zoom, max));
    }

    private static String latLngJson(LatLng p, float zoom, float maxZoom) {
        try {
            JSONObject o = new JSONObject();
            o.put("lat", p.latitude);
            o.put("lng", p.longitude);
            if (zoom >= 0) o.put("zoom", zoom);
            if (maxZoom > 0) o.put("maxZoom", maxZoom);
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    /* Press and hold while placing corners: tell the page where the finger is (screen and map position),
       and send it a picture of the map at the start so it can show a magnifier. */
    private void mapHold(int phase, float x, float y) {
        if (gmap == null) return;
        float d = getResources().getDisplayMetrics().density;
        try {
            JSONObject o = new JSONObject();
            o.put("phase", phase);
            o.put("x", x / d);
            o.put("y", y / d);
            LatLng p = gmap.getProjection().fromScreenLocation(new android.graphics.Point(Math.round(x), Math.round(y)));
            if (p != null) { o.put("lat", p.latitude); o.put("lng", p.longitude); }
            emit("hold", o.toString());
        } catch (Throwable t) {
            Log.w(TAG, "hold", t);
        }
        if (phase != TouchRouter.HOLD_START) return;
        final long id = ++holdId;
        try {
            gmap.snapshot(bitmap -> {
                if (bitmap == null || id != holdId) return;
                executor.execute(() -> {
                    try {
                        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                        bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 80, out);
                        JSONObject o = new JSONObject();
                        o.put("w", bitmap.getWidth() / d);
                        o.put("h", bitmap.getHeight() / d);
                        o.put("src", "data:image/jpeg;base64," + android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP));
                        final String json = o.toString();
                        runOnUiThread(() -> { if (id == holdId) emit("holdsnap", json); });
                    } catch (Throwable t) {
                        Log.w(TAG, "hold snapshot", t);
                    }
                });
            });
        } catch (Throwable t) {
            Log.w(TAG, "hold snapshot", t);
        }
    }

    private void emit(String type, String json) {
        js("window.__map && window.__map(" + JSONObject.quote(type) + "," + JSONObject.quote(json) + ")");
    }

    private void setMapType(String t) {
        mapType = t == null ? "satellite" : t;
        if (gmap == null) return;
        int type = GoogleMap.MAP_TYPE_SATELLITE;
        if ("hybrid".equals(mapType)) type = GoogleMap.MAP_TYPE_HYBRID;
        else if ("roadmap".equals(mapType)) type = GoogleMap.MAP_TYPE_NORMAL;
        gmap.setMapType(type);
    }

    private void moveCamera(JSONObject o) {
        if (gmap == null) { pendingCamera = o; return; }
        try {
            LatLng target = new LatLng(o.getDouble("lat"), o.getDouble("lng"));
            CameraPosition pos = new CameraPosition(target, (float) o.getDouble("zoom"), 0f, 0f);
            gmap.moveCamera(CameraUpdateFactory.newCameraPosition(pos));
        } catch (Exception e) {
            Log.w(TAG, "camera", e);
        }
    }

    private static List<LatLng> points(JSONArray a) throws Exception {
        List<LatLng> out = new ArrayList<>();
        if (a == null) return out;
        for (int i = 0; i < a.length(); i++) {
            JSONObject p = a.getJSONObject(i);
            out.add(new LatLng(p.getDouble("lat"), p.getDouble("lng")));
        }
        return out;
    }

    private List<PatternItem> dashes() {
        return Arrays.asList(new Dash(8 * density), new Gap(6 * density));
    }

    /*
     * Shapes are kept in pools and reused: a shape the page removes is hidden and kept for the
     * next one, instead of being deleted from the map. Redraws happen on every change, and on some
     * phones removed polygons stayed visible; hiding and reusing avoids that and is faster.
     * After each batch the page also sends the list of shapes it still has ("sync"), and any
     * other shape is hidden, so the map can never keep shapes the page no longer has.
     */
    private final List<Polygon> polygonPool = new ArrayList<>();
    private final List<Polyline> polylinePool = new ArrayList<>();
    private final List<Circle> circlePool = new ArrayList<>();

    private void applyOp(JSONObject op) {
        if (gmap == null) { pendingOps.add(op); return; }
        try {
            String kind = op.getString("op");
            if ("remove".equals(kind)) {
                releaseShape(shapes.remove(op.getString("id")));
                return;
            }
            if ("sync".equals(kind)) {
                JSONArray ids = op.optJSONArray("ids");
                java.util.HashSet<String> keep = new java.util.HashSet<>();
                if (ids != null) for (int i = 0; i < ids.length(); i++) keep.add(ids.getString(i));
                java.util.Iterator<Map.Entry<String, Object>> it = shapes.entrySet().iterator();
                while (it.hasNext()) {
                    Map.Entry<String, Object> e = it.next();
                    if (!keep.contains(e.getKey())) {
                        releaseShape(e.getValue());
                        it.remove();
                    }
                }
                return;
            }
            JSONObject s = op.getJSONObject("s");
            String id = s.getString("id");
            Object existing = shapes.get(id);
            if (existing != null && kindOf(existing).equals(s.getString("kind"))) {
                updateShape(existing, s);
                return;
            }
            if (existing != null) releaseShape(shapes.remove(id));
            Object created = createShape(s);
            if (created != null) shapes.put(id, created);
        } catch (Exception e) {
            Log.w(TAG, "map op", e);
        }
    }

    private static String kindOf(Object shape) {
        if (shape instanceof Polygon) return "polygon";
        if (shape instanceof Polyline) return "line";
        return "circle";
    }

    /** Hides every shape (a new page is starting). */
    private void clearShapes() {
        for (Object o : shapes.values()) releaseShape(o);
        shapes.clear();
        pendingOps.clear();
    }

    private Object createShape(JSONObject s) throws Exception {
        String type = s.getString("kind");
        Object shape;
        if ("polygon".equals(type)) {
            if (points(s.optJSONArray("points")).size() < 3) return null;
            if (!polygonPool.isEmpty()) shape = polygonPool.remove(polygonPool.size() - 1);
            else shape = gmap.addPolygon(new PolygonOptions().addAll(points(s.optJSONArray("points"))).visible(false));
        } else if ("line".equals(type)) {
            if (points(s.optJSONArray("points")).size() < 2) return null;
            if (!polylinePool.isEmpty()) shape = polylinePool.remove(polylinePool.size() - 1);
            else shape = gmap.addPolyline(new PolylineOptions().addAll(points(s.optJSONArray("points"))).visible(false));
        } else if ("circle".equals(type)) {
            JSONObject c = s.getJSONObject("center");
            if (!circlePool.isEmpty()) shape = circlePool.remove(circlePool.size() - 1);
            else shape = gmap.addCircle(new CircleOptions().center(new LatLng(c.getDouble("lat"), c.getDouble("lng"))).visible(false));
        } else {
            return null;
        }
        updateShape(shape, s);
        return shape;
    }

    /** Applies every property from the page, and shows the shape. */
    private void updateShape(Object shape, JSONObject s) throws Exception {
        float width = (float) s.optDouble("width", 1) * density;
        float z = (float) s.optDouble("z", 0);
        if (shape instanceof Polygon) {
            Polygon p = (Polygon) shape;
            List<LatLng> pts = points(s.optJSONArray("points"));
            if (pts.size() >= 3) p.setPoints(pts);
            p.setStrokeColor(s.getInt("stroke"));
            p.setStrokeWidth(width);
            p.setFillColor(s.getInt("fill"));
            p.setZIndex(z);
            p.setClickable(s.optBoolean("click"));
            p.setTag(s.getString("id"));
            p.setVisible(true);
        } else if (shape instanceof Polyline) {
            Polyline l = (Polyline) shape;
            List<LatLng> pts = points(s.optJSONArray("points"));
            if (pts.size() >= 2) l.setPoints(pts);
            l.setColor(s.getInt("stroke"));
            l.setWidth(width);
            l.setZIndex(z);
            l.setPattern(s.optBoolean("dashed") ? dashes() : null);
            l.setVisible(true);
        } else if (shape instanceof Circle) {
            Circle c = (Circle) shape;
            JSONObject ctr = s.getJSONObject("center");
            c.setCenter(new LatLng(ctr.getDouble("lat"), ctr.getDouble("lng")));
            c.setRadius(s.optDouble("radius", 1));
            c.setStrokeColor(s.getInt("stroke"));
            c.setStrokeWidth(width);
            c.setFillColor(s.getInt("fill"));
            c.setZIndex(z);
            c.setVisible(true);
        }
    }

    /** Hides a shape and keeps it for reuse. */
    private void releaseShape(Object shape) {
        try {
            if (shape instanceof Polygon) {
                Polygon p = (Polygon) shape;
                p.setVisible(false);
                p.setClickable(false);
                p.setTag(null);
                polygonPool.add(p);
            } else if (shape instanceof Polyline) {
                ((Polyline) shape).setVisible(false);
                polylinePool.add((Polyline) shape);
            } else if (shape instanceof Circle) {
                ((Circle) shape).setVisible(false);
                circlePool.add((Circle) shape);
            }
        } catch (Throwable t) {
            Log.w(TAG, "hide shape", t);
        }
    }

    private String shapeCounts() {
        return shapes.size() + " shown, " + (polygonPool.size() + polylinePool.size() + circlePool.size()) + " hidden for reuse";
    }

    /** Web controls report where they are; the map keeps its Google logo just above the bottom panel. */
    private void setUiRects(String json) {
        try {
            JSONArray a = new JSONArray(json);
            float[][] r = new float[a.length()][];
            float sheetTop = -1;
            int h = root.getHeight();
            for (int i = 0; i < a.length(); i++) {
                JSONArray q = a.getJSONArray(i);
                r[i] = new float[]{(float) q.getDouble(0) * density, (float) q.getDouble(1) * density,
                        (float) q.getDouble(2) * density, (float) q.getDouble(3) * density};
                boolean touchesBottom = r[i][3] >= h - 4 * density;
                boolean fullScreen = r[i][1] <= 4 * density && touchesBottom;
                if (touchesBottom && !fullScreen) sheetTop = r[i][1];
            }
            root.setRects(r);
            if (gmap != null && h > 0) {
                // Equal top and bottom padding keeps the map centre (the crosshair) in the middle of the screen.
                int pad = sheetTop < 0 ? 0 : (int) Math.min(h - sheetTop, h * 0.45f);
                gmap.setPadding(0, pad, 0, pad);
            }
        } catch (Exception e) {
            Log.w(TAG, "ui rects", e);
        }
    }

    /** The map library's own messages, e.g. why Google refused the key (only this app's log is readable). */
    private String mapLog() {
        StringBuilder out = new StringBuilder();
        try {
            Process p = Runtime.getRuntime().exec(new String[]{"logcat", "-d", "-v", "brief", "-s",
                    "Google Android Maps SDK:*", "Google Maps Android API:*", "MapsInitializer:*"});
            List<String> keep = new ArrayList<>();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = r.readLine()) != null) {
                    if (line.startsWith("-----") || line.trim().isEmpty()) continue;
                    keep.add(line);
                }
            }
            // Authorization problems first, as they explain a grey map
            for (String l : keep) if (l.contains("Authorization") || l.contains("API Key") || l.contains("Ensure")) out.append(l).append('\n');
            if (out.length() == 0) {
                for (int i = Math.max(0, keep.size() - 6); i < keep.size(); i++) out.append(keep.get(i)).append('\n');
            }
            if (out.length() > 3000) out.setLength(3000);
            if (out.length() == 0) out.append("(no messages from the map library)");
        } catch (Throwable t) {
            out.append("log unavailable: ").append(t.getMessage());
        }
        return out.toString();
    }

    /* ------------------------------------------------------------------ assets, errors, links */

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

    /** Plain screen (no WebView) showing an error report with Try again and Share buttons. */
    private void showReport(String intro, final String report) {
        int pad = (int) (16 * getResources().getDisplayMetrics().density);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, pad * 3, pad, pad * 3);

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

    private void js(final String code) {
        main.post(() -> {
            WebView w = web;
            if (w == null) return;
            try { w.evaluateJavascript(code, null); } catch (Throwable ignored) { }
        });
    }

    /** Sends a result back to the page: window.__native(id, ok, data). */
    private void reply(final String id, final boolean ok, final String data) {
        js("window.__native && window.__native(" + JSONObject.quote(id) + "," + ok + "," + JSONObject.quote(data == null ? "" : data) + ")");
    }

    /* ------------------------------------------------------------------ roof photos */

    /*
     * Camera (when the page asks to take a photo) or the phone's photos. The camera writes a full
     * size picture into Pictures/My Solar Project (Android 10+, no storage permission needed); older
     * phones choose from their photos.
     */
    private boolean choosePhoto(android.webkit.ValueCallback<Uri[]> callback, boolean camera) {
        if (photoCallback != null) photoCallback.onReceiveValue(null);
        photoCallback = callback;
        cameraUri = null;
        try {
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType("image/*");
            Intent shoot = null;
            if (Build.VERSION.SDK_INT >= 29) {
                android.content.ContentValues cv = new android.content.ContentValues();
                cv.put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, "roof-" + System.currentTimeMillis() + ".jpg");
                cv.put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                cv.put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/My Solar Project");
                cameraUri = getContentResolver().insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
                if (cameraUri != null) {
                    shoot = new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE);
                    shoot.putExtra(android.provider.MediaStore.EXTRA_OUTPUT, cameraUri);
                    shoot.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                }
            }
            Intent go;
            if (camera && shoot != null) {
                go = shoot;
            } else {
                go = Intent.createChooser(pick, "Roof photo");
                if (shoot != null) go.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{shoot});
            }
            startActivityForResult(go, REQ_PHOTO);
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "photo", t);
            dropCameraUri();
            photoCallback.onReceiveValue(null);
            photoCallback = null;
            return true;
        }
    }

    private void dropCameraUri() {
        if (cameraUri == null) return;
        try { getContentResolver().delete(cameraUri, null, null); } catch (Throwable ignored) { }
        cameraUri = null;
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PHOTO) return;
        Uri result = null;
        if (resultCode == RESULT_OK) {
            if (data != null && data.getData() != null) result = data.getData();
            else if (cameraUri != null) result = cameraUri;
        }
        if (result == null || !result.equals(cameraUri)) dropCameraUri();
        cameraUri = null;
        if (photoCallback != null) {
            photoCallback.onReceiveValue(result != null ? new Uri[]{result} : null);
            photoCallback = null;
        }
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

    /* ------------------------------------------------------------------ address, map picture, PDF files */

    /** The address at a point, from the phone's own geocoder. */
    @SuppressWarnings("deprecation")
    private String reverseGeocode(double lat, double lng) throws Exception {
        if (!Geocoder.isPresent()) throw new IllegalStateException("no geocoder on this phone");
        List<Address> list = new Geocoder(this, Locale.UK).getFromLocation(lat, lng, 1);
        if (list == null || list.isEmpty()) throw new IllegalStateException("no address found here");
        Address a = list.get(0);
        JSONObject o = new JSONObject();
        StringBuilder label = new StringBuilder();
        for (int i = 0; i <= a.getMaxAddressLineIndex(); i++) {
            if (label.length() > 0) label.append(", ");
            label.append(a.getAddressLine(i));
        }
        o.put("label", label.toString());
        o.put("number", a.getSubThoroughfare() == null ? "" : a.getSubThoroughfare());
        o.put("street", a.getThoroughfare() == null ? "" : a.getThoroughfare());
        o.put("town", a.getLocality() == null ? "" : a.getLocality());
        o.put("postcode", a.getPostalCode() == null ? "" : a.getPostalCode());
        return o.toString();
    }

    /** Moves the camera, waits for the picture, and sends back a JPEG of the map with its shapes. */
    private void mapSnapshot(final String id, JSONObject cam) {
        if (gmap == null) { reply(id, false, "the built-in map is not in use"); return; }
        final CameraPosition before = gmap.getCameraPosition();
        final AtomicBoolean done = new AtomicBoolean(false);
        final Runnable shoot = () -> {
            if (!done.compareAndSet(false, true)) return;
            gmap.snapshot(bitmap -> {
                gmap.moveCamera(CameraUpdateFactory.newCameraPosition(before));
                if (bitmap == null) { reply(id, false, "no picture"); return; }
                executor.execute(() -> {
                    try {
                        android.graphics.Bitmap b = bitmap;
                        int max = Math.max(b.getWidth(), b.getHeight());
                        if (max > 1600) {
                            float k = 1600f / max;
                            b = android.graphics.Bitmap.createScaledBitmap(b, Math.round(b.getWidth() * k), Math.round(b.getHeight() * k), true);
                        }
                        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                        b.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, out);
                        JSONObject o = new JSONObject();
                        o.put("data", android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP));
                        o.put("width", b.getWidth());
                        o.put("height", b.getHeight());
                        reply(id, true, o.toString());
                    } catch (Throwable t) {
                        reply(id, false, String.valueOf(t.getMessage()));
                    }
                });
            });
        };
        try {
            CameraPosition pos = new CameraPosition(new LatLng(cam.getDouble("lat"), cam.getDouble("lng")), (float) cam.getDouble("zoom"), 0f, 0f);
            gmap.moveCamera(CameraUpdateFactory.newCameraPosition(pos));
        } catch (Exception e) {
            reply(id, false, String.valueOf(e.getMessage()));
            return;
        }
        gmap.setOnMapLoadedCallback(() -> main.postDelayed(shoot, 300));
        main.postDelayed(shoot, 6000);
    }

    /** Saves a PDF into Downloads/My Solar Project and returns its address (content URI). */
    private String savePdf(String name, String base64) throws Exception {
        if (Build.VERSION.SDK_INT < 29) throw new IllegalStateException("saving needs Android 10 or newer");
        byte[] bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
        android.content.ContentValues cv = new android.content.ContentValues();
        cv.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, name);
        cv.put(android.provider.MediaStore.Downloads.MIME_TYPE, "application/pdf");
        cv.put(android.provider.MediaStore.Downloads.RELATIVE_PATH, "Download/My Solar Project");
        Uri uri = getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
        if (uri == null) throw new IllegalStateException("could not create the file");
        try (java.io.OutputStream os = getContentResolver().openOutputStream(uri)) {
            if (os == null) throw new IllegalStateException("could not write the file");
            os.write(bytes);
        }
        return uri.toString();
    }

    private void openOrShare(String uri, boolean share) {
        try {
            Uri u = Uri.parse(uri);
            Intent i;
            if (share) {
                i = new Intent(Intent.ACTION_SEND);
                i.setType("application/pdf");
                i.putExtra(Intent.EXTRA_STREAM, u);
            } else {
                i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(u, "application/pdf");
            }
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(i, share ? "Share the report" : "Open the report"));
        } catch (Throwable t) {
            Log.w(TAG, "pdf", t);
        }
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
        public void setHoldMode(boolean on) {
            holdMode = on;
        }

        @JavascriptInterface
        public boolean isStore() {
            return BuildConfig.STORE;
        }

        @JavascriptInterface
        public void checkUpdate() {
            if (BuildConfig.STORE) return;
            runOnUiThread(() -> Updater.check(MainActivity.this, true));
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

        @JavascriptInterface
        public void reverseGeocode(final String id, final String json) {
            executor.execute(() -> {
                try {
                    JSONObject o = new JSONObject(json);
                    reply(id, true, MainActivity.this.reverseGeocode(o.getDouble("lat"), o.getDouble("lng")));
                } catch (Throwable t) {
                    reply(id, false, String.valueOf(t.getMessage()));
                }
            });
        }

        @JavascriptInterface
        public void mapSnapshot(final String id, final String json) {
            runOnUiThread(() -> {
                try {
                    MainActivity.this.mapSnapshot(id, new JSONObject(json));
                } catch (Throwable t) {
                    reply(id, false, String.valueOf(t.getMessage()));
                }
            });
        }

        @JavascriptInterface
        public void savePdf(final String id, final String json) {
            executor.execute(() -> {
                try {
                    JSONObject o = new JSONObject(json);
                    reply(id, true, MainActivity.this.savePdf(o.getString("name"), o.getString("data")));
                } catch (Throwable t) {
                    reply(id, false, String.valueOf(t.getMessage()));
                }
            });
        }

        @JavascriptInterface
        public void openFile(final String uri) {
            runOnUiThread(() -> openOrShare(uri, false));
        }

        @JavascriptInterface
        public void shareFile(final String uri) {
            runOnUiThread(() -> openOrShare(uri, true));
        }

        /* ---- native map ---- */

        @JavascriptInterface
        public boolean nativeMap() {
            return mapView != null;
        }

        @JavascriptInterface
        public String mapStatus() {
            return mapStatus;
        }

        @JavascriptInterface
        public String mapLog() {
            return MainActivity.this.mapLog();
        }

        @JavascriptInterface
        public String mapShapes() {
            final String[] out = {"?"};
            final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(1);
            runOnUiThread(() -> { out[0] = shapeCounts(); done.countDown(); });
            try { done.await(500, java.util.concurrent.TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) { }
            return out[0];
        }

        @JavascriptInterface
        public String insets() {
            return insetsJson;
        }

        @JavascriptInterface
        public void mapOps(final String json) {
            runOnUiThread(() -> {
                try {
                    JSONArray a = new JSONArray(json);
                    for (int i = 0; i < a.length(); i++) applyOp(a.getJSONObject(i));
                } catch (Exception e) {
                    Log.w(TAG, "map ops", e);
                }
            });
        }

        @JavascriptInterface
        public void camera(final String json) {
            runOnUiThread(() -> {
                try {
                    moveCamera(new JSONObject(json));
                } catch (Exception e) {
                    Log.w(TAG, "camera", e);
                }
            });
        }

        @JavascriptInterface
        public void mapType(final String type) {
            runOnUiThread(() -> setMapType(type));
        }

        @JavascriptInterface
        public void uiRects(final String json) {
            runOnUiThread(() -> setUiRects(json));
        }
    }
}
