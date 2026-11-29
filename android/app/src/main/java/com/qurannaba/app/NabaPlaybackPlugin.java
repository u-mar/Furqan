package com.qurannaba.app;

import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The page's side of NabaPlaybackService (components/NativePlayback.tsx).
 *
 * `show` with what is playing starts the service, or updates it; `hide` ends it. `handoff` gives
 * the playing to Android's own player as the app is left, and `takeBack` returns it (and where it
 * got to) as the app is opened. The notification's and lock screen's buttons come back as an
 * "action" event: "toggle", "stop", "next", "previous", "seek" (with positionMs), and "started" once
 * a handed-off recitation is playing.
 */
@CapacitorPlugin(name = "NabaPlayback")
public class NabaPlaybackPlugin extends Plugin {

    @Nullable private static NabaPlaybackPlugin instance;
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override
    public void load() {
        instance = this;
    }

    /** From the service, to the page. */
    static void emit(String action, @Nullable JSObject extra) {
        NabaPlaybackPlugin plugin = instance;
        if (plugin == null) return;
        JSObject event = extra != null ? extra : new JSObject();
        event.put("action", action);
        plugin.notifyListeners("action", event);
    }

    @PluginMethod
    public void show(PluginCall call) {
        Double rate = call.getDouble("rate", 1.0);
        Intent state = new Intent(getContext(), NabaPlaybackService.class)
            .putExtra(NabaPlaybackService.EXTRA_TITLE, call.getString("title", ""))
            .putExtra(NabaPlaybackService.EXTRA_TEXT, call.getString("text", ""))
            .putExtra(NabaPlaybackService.EXTRA_PLAYING, Boolean.TRUE.equals(call.getBoolean("playing", false)))
            .putExtra(NabaPlaybackService.EXTRA_PAUSE, call.getString("pauseLabel"))
            .putExtra(NabaPlaybackService.EXTRA_PLAY, call.getString("playLabel"))
            .putExtra(NabaPlaybackService.EXTRA_STOP, call.getString("stopLabel"))
            .putExtra(NabaPlaybackService.EXTRA_NEXT, call.getString("nextLabel"))
            .putExtra(NabaPlaybackService.EXTRA_PREVIOUS, call.getString("previousLabel"))
            .putExtra(NabaPlaybackService.EXTRA_CHANNEL, call.getString("channelName"))
            .putExtra(NabaPlaybackService.EXTRA_POSITION, call.getLong("positionMs", 0L))
            .putExtra(NabaPlaybackService.EXTRA_DURATION, call.getLong("durationMs", 0L))
            .putExtra(NabaPlaybackService.EXTRA_RATE, rate != null ? rate.floatValue() : 1f)
            .putExtra(NabaPlaybackService.EXTRA_ARTWORK, call.getString("artwork"))
            .putExtra(NabaPlaybackService.EXTRA_CAN_SKIP, Boolean.TRUE.equals(call.getBoolean("canSkip", false)));
        NabaPlaybackService running = NabaPlaybackService.running;
        // Already running (perhaps with the app in the background): updated in place. Starting a
        // foreground service from the background is not allowed, and it is not needed.
        if (running != null) {
            main.post(() -> running.show(state));
            call.resolve();
            return;
        }
        try {
            ContextCompat.startForegroundService(getContext(), state);
            call.resolve();
        } catch (RuntimeException e) {
            // Android refused it (the app was already in the background): it plays on without.
            call.reject("Could not start playback in the background", e);
        }
    }

    @PluginMethod
    public void hide(PluginCall call) {
        NabaPlaybackService running = NabaPlaybackService.running;
        if (running != null) main.post(running::finish);
        call.resolve();
    }

    /** The plan (see NabaPlaybackService.handoff); refused when the service is not running. */
    @PluginMethod
    public void handoff(PluginCall call) {
        NabaPlaybackService running = NabaPlaybackService.running;
        if (running == null) {
            call.reject("Not running");
            return;
        }
        JSObject plan = call.getData();
        main.post(() -> {
            try {
                running.handoff(plan);
                call.resolve();
            } catch (RuntimeException e) {
                call.reject("Could not hand over", e);
            }
        });
    }

    @PluginMethod
    public void takeBack(PluginCall call) {
        NabaPlaybackService running = NabaPlaybackService.running;
        if (running == null) {
            JSObject none = new JSObject();
            none.put("handedOff", false);
            call.resolve(none);
            return;
        }
        main.post(() -> call.resolve(running.takeBack()));
    }
}
