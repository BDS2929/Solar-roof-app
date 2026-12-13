package uk.solarroof.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.widget.FrameLayout;

/**
 * Holds the native map (underneath) and the web screen (on top, see-through).
 * Each touch gesture goes to one of them: to the web screen if it starts on one of its controls
 * (top bar, bottom panel, full-screen pages, reported by the page as rectangles), otherwise to
 * the map, so the map can be panned and pinched anywhere it shows.
 *
 * While corners are being placed (hold mode), pressing and holding a finger still on the map
 * takes the gesture away from the map: the page then shows a magnifier that follows the finger,
 * and the corner goes where the finger is lifted.
 */
final class TouchRouter extends FrameLayout {
    /** Phases of a press-and-hold: start, move, end (finger lifted), cancel. */
    static final int HOLD_START = 0, HOLD_MOVE = 1, HOLD_END = 2, HOLD_CANCEL = 3;

    interface HoldListener {
        boolean holdEnabled();
        void onHold(int phase, float x, float y);
    }

    View map;
    View web;
    HoldListener hold;
    private volatile float[][] rects = new float[0][];
    private View target;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final int slop;
    private static final long HOLD_DELAY_MS = 350;
    private float downX, downY, lastX, lastY;
    private boolean holding;
    private Runnable pendingHold;

    TouchRouter(Context c) {
        super(c);
        slop = ViewConfiguration.get(c).getScaledTouchSlop();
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

    private void cancelPending() {
        if (pendingHold != null) handler.removeCallbacks(pendingHold);
        pendingHold = null;
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (map == null || web == null) return super.dispatchTouchEvent(ev);
        int action = ev.getActionMasked();
        float x = ev.getX(), y = ev.getY();

        // A press-and-hold in progress: every move goes to the page, none to the map.
        if (holding) {
            if (action == MotionEvent.ACTION_MOVE) { lastX = x; lastY = y; hold.onHold(HOLD_MOVE, x, y); }
            else if (action == MotionEvent.ACTION_UP) { holding = false; target = null; hold.onHold(HOLD_END, x, y); }
            else if (action == MotionEvent.ACTION_CANCEL) { holding = false; target = null; hold.onHold(HOLD_CANCEL, lastX, lastY); }
            return true;
        }

        if (action == MotionEvent.ACTION_DOWN || target == null) {
            target = onWebControl(x, y) ? web : map;
            cancelPending();
            if (action == MotionEvent.ACTION_DOWN && target == map && hold != null && hold.holdEnabled()) {
                downX = lastX = x; downY = lastY = y;
                final long downTime = ev.getDownTime();
                pendingHold = () -> {
                    pendingHold = null;
                    if (target != map) return;
                    holding = true;
                    // The map stops following this finger.
                    MotionEvent cancel = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), MotionEvent.ACTION_CANCEL, lastX, lastY, 0);
                    map.dispatchTouchEvent(cancel);
                    cancel.recycle();
                    hold.onHold(HOLD_START, lastX, lastY);
                };
                handler.postDelayed(pendingHold, HOLD_DELAY_MS);
            }
        }
        if (pendingHold != null) {
            if (action == MotionEvent.ACTION_MOVE) {
                lastX = x; lastY = y;
                if (Math.abs(x - downX) > slop || Math.abs(y - downY) > slop) cancelPending();   // it's a pan
            } else if (action == MotionEvent.ACTION_POINTER_DOWN || action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                cancelPending();   // a pinch, or a plain tap
            }
        }
        View t = target;
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) target = null;
        t.dispatchTouchEvent(ev);
        return true;
    }
}
