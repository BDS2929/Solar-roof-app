package uk.solarroof.app;

import android.content.Context;
import android.view.MotionEvent;
import android.view.View;
import android.widget.FrameLayout;

/**
 * Holds the native map (underneath) and the web screen (on top, see-through).
 * Each touch gesture goes to one of them: to the web screen if it starts on one of its controls
 * (top bar, bottom panel, full-screen pages, reported by the page as rectangles), otherwise to
 * the map, so the map can be panned and pinched anywhere it shows.
 */
final class TouchRouter extends FrameLayout {
    View map;
    View web;
    private volatile float[][] rects = new float[0][];
    private View target;

    TouchRouter(Context c) {
        super(c);
    }

    /** Rectangles (left, top, right, bottom) in pixels where the web screen has controls. */
    void setRects(float[][] r) {
        rects = r;
    }

    private boolean onWebControl(float x, float y) {
        for (float[] r : rects) {
            if (x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]) return true;
        }
        return false;
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (map == null || web == null) return super.dispatchTouchEvent(ev);
        int action = ev.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN || target == null) {
            target = onWebControl(ev.getX(), ev.getY()) ? web : map;
        }
        View t = target;
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) target = null;
        t.dispatchTouchEvent(ev);
        return true;
    }
}
