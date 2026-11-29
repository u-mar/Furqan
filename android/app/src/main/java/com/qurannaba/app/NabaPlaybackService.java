package com.qurannaba.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import com.getcapacitor.JSObject;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Listen and Nature mode with the phone locked or another app open: the "Now playing" service.
 *
 * While the app is open the audio plays in the page (lib/listen-player.ts, lib/nature-sounds.ts)
 * and this only shows it: a media notification, and the player on the lock screen, through an
 * Android media session. Its buttons go back to the page.
 *
 * When the app is left or the phone locked, the page hands the playing over to here
 * (`handoff`): Android's own media player (ExoPlayer) carries on from the same place, with the next
 * surahs, the sleep timer and the nature loops. A page in the background gets too little of the
 * processor to keep its audio steady, which is heard as crackling; this player does not. When the
 * app is opened again the page takes it back (`takeBack`) from where it got to.
 */
public class NabaPlaybackService extends Service {

    static final String EXTRA_TITLE = "title";
    static final String EXTRA_TEXT = "text";
    static final String EXTRA_PLAYING = "playing";
    static final String EXTRA_PAUSE = "pauseLabel";
    static final String EXTRA_PLAY = "playLabel";
    static final String EXTRA_STOP = "stopLabel";
    static final String EXTRA_NEXT = "nextLabel";
    static final String EXTRA_PREVIOUS = "previousLabel";
    static final String EXTRA_CHANNEL = "channelName";
    static final String EXTRA_POSITION = "positionMs";
    static final String EXTRA_DURATION = "durationMs";
    static final String EXTRA_RATE = "rate";
    static final String EXTRA_ARTWORK = "artwork";
    static final String EXTRA_CAN_SKIP = "canSkip";

    private static final String ACTION_TOGGLE = "com.qurannaba.app.playback.TOGGLE";
    private static final String ACTION_STOP = "com.qurannaba.app.playback.STOP";
    private static final String ACTION_NEXT = "com.qurannaba.app.playback.NEXT";
    private static final String ACTION_PREVIOUS = "com.qurannaba.app.playback.PREVIOUS";
    private static final String CHANNEL = "playback-1";
    private static final int NOTIFICATION_ID = 7301;
    /** As the page does: once the sleep time is up, everything fades out over this long. */
    private static final long SLEEP_FADE_MS = 8000;
    /** Back past this far into a surah goes to its start; nearer the start, to the surah before. */
    private static final long RESTART_WITHIN_MS = 3000;
    private static final int MAX_RETRIES = 4;

    /** The running service, so the plugin can update it without starting it again from the background. */
    @Nullable static NabaPlaybackService running;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService pictures = Executors.newSingleThreadExecutor();

    private Intent last;
    private boolean foreground;
    private PowerManager.WakeLock cpu;
    private WifiManager.WifiLock wifi;
    private MediaSessionCompat session;

    // What the notification and lock screen show.
    private String title = "";
    private String text = "";
    private boolean playing;
    private long positionMs;
    private long durationMs;
    private float rate = 1f;
    private boolean canSkip;
    @Nullable private String artworkUrl;
    @Nullable private Bitmap artwork;
    @Nullable private String artworkLoaded;

    // ---- played here, after a handoff
    private boolean handedOff;
    @Nullable private ExoPlayer recitation;
    private final List<JSONObject> items = new ArrayList<>();
    private int index;
    private boolean autoNext;
    private float recitationVolume = 1f;
    private boolean ended;
    private boolean startedReported;
    private int retries;
    private final List<NatureLoop> nature = new ArrayList<>();
    private float natureVolume = 0.6f;
    private long fadeMs = 6000;
    private boolean naturePlaying;
    private long sleepEndsAt;
    private boolean sleepEndOfSurah;
    private boolean sleepDone;
    private float sleepFade = 1f;

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        session = new MediaSessionCompat(this, "Naba");
        session.setCallback(
            new MediaSessionCompat.Callback() {
                @Override
                public void onPlay() {
                    if (!playing) toggle();
                }

                @Override
                public void onPause() {
                    if (playing) toggle();
                }

                @Override
                public void onStop() {
                    stopAll();
                }

                @Override
                public void onSkipToNext() {
                    skip(1);
                }

                @Override
                public void onSkipToPrevious() {
                    skip(-1);
                }

                @Override
                public void onSeekTo(long pos) {
                    seek(pos);
                }
            }
        );
        session.setSessionActivity(openApp());
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_TOGGLE.equals(action)) {
            toggle();
            return START_NOT_STICKY;
        }
        if (ACTION_STOP.equals(action)) {
            stopAll();
            return START_NOT_STICKY;
        }
        if (ACTION_NEXT.equals(action)) {
            skip(1);
            return START_NOT_STICKY;
        }
        if (ACTION_PREVIOUS.equals(action)) {
            skip(-1);
            return START_NOT_STICKY;
        }
        show(intent != null ? intent : last);
        return START_NOT_STICKY;
    }

    /* ----------------------------------------------------------- what is showing */

    /** From the page, while it plays: the notification and lock screen follow. */
    void show(@Nullable Intent state) {
        if (state == null) return;
        last = state;
        // Played here for now: the page's own (paused) state is not what is happening.
        if (handedOff) return;
        title = orEmpty(state.getStringExtra(EXTRA_TITLE));
        text = orEmpty(state.getStringExtra(EXTRA_TEXT));
        playing = state.getBooleanExtra(EXTRA_PLAYING, false);
        positionMs = state.getLongExtra(EXTRA_POSITION, 0);
        durationMs = state.getLongExtra(EXTRA_DURATION, 0);
        rate = state.getFloatExtra(EXTRA_RATE, 1f);
        canSkip = state.getBooleanExtra(EXTRA_CAN_SKIP, false);
        setArtwork(state.getStringExtra(EXTRA_ARTWORK));
        publish();
    }

    /** The session, the notification and the locks, from the fields above. */
    private void publish() {
        MediaMetadataCompat.Builder meta = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, text)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, "Naba");
        if (durationMs > 0) meta.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, durationMs);
        if (artwork != null) meta.putBitmap(MediaMetadataCompat.METADATA_KEY_ART, artwork);
        session.setMetadata(meta.build());

        long actions = PlaybackStateCompat.ACTION_PLAY
            | PlaybackStateCompat.ACTION_PAUSE
            | PlaybackStateCompat.ACTION_PLAY_PAUSE
            | PlaybackStateCompat.ACTION_STOP;
        if (durationMs > 0) actions |= PlaybackStateCompat.ACTION_SEEK_TO;
        if (canSkip) actions |= PlaybackStateCompat.ACTION_SKIP_TO_NEXT | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS;
        session.setPlaybackState(
            new PlaybackStateCompat.Builder()
                .setActions(actions)
                .setState(
                    playing ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED,
                    positionMs,
                    playing ? rate : 0f,
                    SystemClock.elapsedRealtime()
                )
                .build()
        );
        session.setActive(true);

        Notification notification = build();
        if (!foreground) {
            // Once, as it starts (the person has just pressed play, with the app open).
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0
            );
            foreground = true;
        } else {
            // After that only the notification changes, which is allowed with the app in the background too.
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) manager.notify(NOTIFICATION_ID, notification);
        }
        holdAwake(playing);
    }

    private Notification build() {
        ensureChannel(last != null ? last.getStringExtra(EXTRA_CHANNEL) : null);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_naba)
            .setColor(ContextCompat.getColor(this, R.color.naba_gold))
            .setContentTitle(title)
            .setContentText(text)
            .setLargeIcon(artwork)
            .setContentIntent(openApp())
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setShowWhen(false)
            .setOnlyAlertOnce(true)
            // Swiped away only once it is paused; while playing it stays, as a music app's does.
            .setOngoing(playing)
            .setDeleteIntent(command(ACTION_STOP, 3));
        int compact = 0;
        if (canSkip) {
            builder.addAction(android.R.drawable.ic_media_previous, label(EXTRA_PREVIOUS, "Previous"), command(ACTION_PREVIOUS, 4));
            compact = 1;
        }
        builder.addAction(
            playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
            label(playing ? EXTRA_PAUSE : EXTRA_PLAY, playing ? "Pause" : "Play"),
            command(ACTION_TOGGLE, 1)
        );
        if (canSkip) builder.addAction(android.R.drawable.ic_media_next, label(EXTRA_NEXT, "Next"), command(ACTION_NEXT, 5));
        builder.addAction(android.R.drawable.ic_menu_close_clear_cancel, label(EXTRA_STOP, "Stop"), command(ACTION_STOP, 2));
        // The player Android shows on the lock screen and in the pull-down.
        androidx.media.app.NotificationCompat.MediaStyle style = new androidx.media.app.NotificationCompat.MediaStyle()
            .setMediaSession(session.getSessionToken());
        if (canSkip) style.setShowActionsInCompactView(0, 1, 2);
        else style.setShowActionsInCompactView(0);
        builder.setStyle(style);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
        }
        return builder.build();
    }

    /** The reciter's picture, fetched once, for the lock screen. */
    private void setArtwork(@Nullable String url) {
        artworkUrl = url;
        if (url == null || url.isEmpty()) {
            artwork = null;
            artworkLoaded = null;
            return;
        }
        if (url.equals(artworkLoaded)) return;
        artworkLoaded = url;
        artwork = null;
        pictures.execute(() -> {
            Bitmap picture = null;
            try {
                HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(8000);
                try (InputStream in = connection.getInputStream()) {
                    picture = BitmapFactory.decodeStream(in);
                } finally {
                    connection.disconnect();
                }
            } catch (Exception ignored) {
                // The lock screen shows the app's own picture instead.
            }
            Bitmap loaded = picture;
            main.post(() -> {
                if (!url.equals(artworkUrl) || loaded == null) return;
                artwork = loaded;
                if (running == this && foreground) publish();
            });
        });
    }

    /* ------------------------------------------------------- the buttons */

    private void toggle() {
        if (!handedOff) {
            NabaPlaybackPlugin.emit("toggle", null);
            return;
        }
        boolean on = !playing;
        if (recitation != null) {
            if (on && ended) {
                ended = false;
                recitation.seekTo(0);
            }
            if (on) sleepDone = false;
            recitation.setPlayWhenReady(on);
        }
        if (!nature.isEmpty() && (recitation == null || naturePlaying != on)) {
            naturePlaying = on;
            for (NatureLoop loop : nature) loop.setPlaying(on);
        }
        if (recitation == null) {
            playing = on;
            publish();
        }
    }

    private void skip(int step) {
        if (!handedOff) {
            NabaPlaybackPlugin.emit(step > 0 ? "next" : "previous", null);
            return;
        }
        if (recitation == null || items.isEmpty()) return;
        if (step < 0 && recitation.getCurrentPosition() > RESTART_WITHIN_MS) {
            recitation.seekTo(0);
            return;
        }
        index = (index + step + items.size()) % items.size();
        loadItem(0, true);
    }

    private void seek(long pos) {
        if (!handedOff) {
            JSObject extra = new JSObject();
            extra.put("positionMs", pos);
            NabaPlaybackPlugin.emit("seek", extra);
            positionMs = pos;
            publish();
            return;
        }
        if (recitation != null) recitation.seekTo(Math.max(0, pos));
    }

    /** Stop pressed (or the notification swiped away while paused): everything ends. */
    private void stopAll() {
        if (handedOff) releasePlayers();
        handedOff = false;
        NabaPlaybackPlugin.emit("stop", null);
        finish();
    }

    /* ------------------------------------------------------- the handoff */

    /** From the page as the app is left: plays on from here, as the page was. */
    void handoff(JSONObject plan) {
        releasePlayers();
        handedOff = true;
        ended = false;
        sleepDone = false;
        startedReported = false;
        retries = 0;
        sleepFade = 1f;
        JSONObject sleep = plan.optJSONObject("sleep");
        sleepEndsAt = sleep != null ? sleep.optLong("endsAt", 0) : 0;
        sleepEndOfSurah = sleep != null && sleep.optBoolean("endOfSurah", false);
        long elapsed = Math.max(0, System.currentTimeMillis() - plan.optLong("at", System.currentTimeMillis()));

        JSONObject surah = plan.optJSONObject("surah");
        if (surah != null) {
            items.clear();
            JSONArray list = surah.optJSONArray("items");
            if (list != null) for (int i = 0; i < list.length(); i++) {
                JSONObject item = list.optJSONObject(i);
                if (item != null) items.add(item);
            }
            index = Math.max(0, Math.min(items.size() - 1, surah.optInt("index", 0)));
            rate = (float) surah.optDouble("rate", 1);
            recitationVolume = (float) surah.optDouble("volume", 1);
            autoNext = surah.optBoolean("autoNext", false);
            canSkip = items.size() > 1;
            if (!items.isEmpty()) {
                boolean on = surah.optBoolean("playing", true);
                long from = surah.optLong("positionMs", 0) + (on ? (long) (elapsed * rate) : 0);
                recitation = newPlayer(true);
                recitation.addListener(recitationListener);
                recitation.setPlaybackParameters(new PlaybackParameters(rate));
                loadItem(from, on);
            }
        }

        JSONObject sounds = plan.optJSONObject("nature");
        if (sounds != null) {
            natureVolume = (float) sounds.optDouble("volume", 0.6);
            fadeMs = sounds.optLong("fadeMs", 6000);
            naturePlaying = sounds.optBoolean("playing", false);
            JSONArray urls = sounds.optJSONArray("urls");
            if (urls != null) for (int i = 0; i < urls.length(); i++) {
                NatureLoop loop = new NatureLoop(urls.optString(i));
                nature.add(loop);
                if (naturePlaying) loop.setPlaying(true);
            }
            if (recitation == null) {
                title = sounds.optString("title", title);
                text = sounds.optString("text", text);
                playing = naturePlaying;
                positionMs = 0;
                durationMs = 0;
                canSkip = false;
                setArtwork(null);
                if (!startedReported && naturePlaying) {
                    startedReported = true;
                    NabaPlaybackPlugin.emit("started", null);
                }
                publish();
            }
        }
        main.removeCallbacks(tick);
        main.post(tick);
    }

    /** Back to the page, as the app is opened: where it got to, and the players here let go. */
    JSObject takeBack() {
        JSObject result = new JSObject();
        if (!handedOff) {
            result.put("handedOff", false);
            return result;
        }
        if (recitation != null && !items.isEmpty()) {
            JSObject surah = new JSObject();
            surah.put("surahId", items.get(index).optInt("surahId"));
            surah.put("positionMs", ended ? 0 : recitation.getCurrentPosition());
            surah.put("playing", recitation.getPlayWhenReady() && !ended);
            surah.put("ended", ended);
            result.put("surah", surah);
        }
        if (!nature.isEmpty()) {
            JSObject sounds = new JSObject();
            sounds.put("playing", naturePlaying);
            result.put("nature", sounds);
        }
        result.put("handedOff", true);
        result.put("sleepDone", sleepDone);
        releasePlayers();
        handedOff = false;
        return result;
    }

    private ExoPlayer newPlayer(boolean takesFocus) {
        ExoPlayer player = new ExoPlayer.Builder(this).build();
        player.setAudioAttributes(
            new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(),
            // The recitation answers calls and other apps; the nature loops follow it.
            takesFocus
        );
        player.setWakeMode(C.WAKE_MODE_NETWORK);
        return player;
    }

    private void loadItem(long fromMs, boolean on) {
        ExoPlayer player = recitation;
        if (player == null || items.isEmpty()) return;
        JSONObject item = items.get(index);
        ended = false;
        player.setMediaItem(MediaItem.fromUri(item.optString("url")), Math.max(0, fromMs));
        player.setVolume(recitationVolume * sleepFade);
        player.prepare();
        player.setPlayWhenReady(on);
        title = item.optString("title", "");
        text = item.optString("artist", "");
        setArtwork(item.optString("artwork", null));
        positionMs = Math.max(0, fromMs);
        durationMs = 0;
        playing = on;
        publish();
    }

    private final Player.Listener recitationListener = new Player.Listener() {
        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            ExoPlayer player = recitation;
            if (player == null) return;
            if (isPlaying) {
                retries = 0;
                if (!startedReported) {
                    // The page's own audio stops only now, so there is no gap between the two.
                    startedReported = true;
                    NabaPlaybackPlugin.emit("started", null);
                }
            }
            syncFromPlayer();
        }

        @Override
        public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
            // Paused by a call or another app: the nature sounds under it pause too.
            if (!playWhenReady && naturePlaying) {
                naturePlaying = false;
                for (NatureLoop loop : nature) loop.setPlaying(false);
            }
            syncFromPlayer();
        }

        @Override
        public void onPlaybackStateChanged(int state) {
            ExoPlayer player = recitation;
            if (player == null) return;
            if (state == Player.STATE_READY) {
                long duration = player.getDuration();
                if (duration != C.TIME_UNSET) durationMs = duration;
                syncFromPlayer();
            }
            if (state == Player.STATE_ENDED) onItemEnded();
        }

        @Override
        public void onPlayerError(PlaybackException error) {
            ExoPlayer player = recitation;
            if (player == null) return;
            // The stream broke (a weak signal, a network change): picked up again where it was.
            if (retries >= MAX_RETRIES) {
                playing = false;
                publish();
                return;
            }
            long at = Math.max(0, player.getCurrentPosition() - 1000);
            retries++;
            main.postDelayed(() -> {
                if (recitation == player) loadItem(at, true);
            }, 2000L * retries);
        }
    };

    /** As the page does at the end of a surah: on to the next only while a sleep timer runs. */
    private void onItemEnded() {
        ExoPlayer player = recitation;
        if (player == null) return;
        if (sleepEndOfSurah) {
            sleepEndOfSurah = false;
            sleepDone = true;
            ended = true;
            player.setPlayWhenReady(false);
            naturePlaying = false;
            for (NatureLoop loop : nature) loop.setPlaying(false);
            syncFromPlayer();
            return;
        }
        if (autoNext && sleepEndsAt > 0 && items.size() > 1) {
            index = (index + 1) % items.size();
            loadItem(0, true);
            return;
        }
        ended = true;
        player.setPlayWhenReady(false);
        syncFromPlayer();
    }

    private void syncFromPlayer() {
        ExoPlayer player = recitation;
        if (player == null) return;
        playing = player.getPlayWhenReady() && !ended;
        positionMs = player.getCurrentPosition();
        long duration = player.getDuration();
        if (duration != C.TIME_UNSET) durationMs = duration;
        publish();
    }

    /** Twice a second: the nature loops' overlaps, and the sleep timer. */
    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!handedOff) return;
            for (NatureLoop loop : nature) loop.check();
            if (sleepEndsAt > 0) {
                long over = System.currentTimeMillis() - sleepEndsAt;
                if (over >= 0) {
                    sleepFade = Math.max(0f, 1f - over / (float) SLEEP_FADE_MS);
                    applyVolumes();
                    if (over >= SLEEP_FADE_MS) {
                        sleepEndsAt = 0;
                        sleepDone = true;
                        sleepFade = 1f;
                        if (recitation != null) recitation.setPlayWhenReady(false);
                        naturePlaying = false;
                        for (NatureLoop loop : nature) loop.setPlaying(false);
                        applyVolumes();
                        if (recitation == null) {
                            playing = false;
                            publish();
                        }
                    }
                }
            }
            main.postDelayed(this, 500);
        }
    };

    private void applyVolumes() {
        if (recitation != null) recitation.setVolume(recitationVolume * sleepFade);
        for (NatureLoop loop : nature) loop.applyVolume();
    }

    private void releasePlayers() {
        main.removeCallbacks(tick);
        if (recitation != null) {
            recitation.removeListener(recitationListener);
            recitation.release();
            recitation = null;
        }
        for (NatureLoop loop : nature) loop.release();
        nature.clear();
        items.clear();
    }

    /**
     * One nature sound: two players taking turns, as in the page. Each loop has a fade baked into
     * its ends; the next copy starts as this one fades, so the two add up to a steady sound.
     */
    private final class NatureLoop {
        private final ExoPlayer[] players = new ExoPlayer[2];
        private int lead;
        private boolean on;

        NatureLoop(String url) {
            for (int i = 0; i < 2; i++) {
                ExoPlayer player = newPlayer(false);
                player.setMediaItem(MediaItem.fromUri(url));
                player.prepare();
                players[i] = player;
            }
            applyVolume();
        }

        void setPlaying(boolean play) {
            on = play;
            if (play) {
                players[lead].play();
            } else {
                for (ExoPlayer player : players) player.pause();
            }
        }

        void check() {
            if (!on) return;
            ExoPlayer current = players[lead];
            long duration = current.getDuration();
            boolean nearEnd = duration != C.TIME_UNSET && duration > fadeMs && current.getCurrentPosition() >= duration - fadeMs;
            if (nearEnd || current.getPlaybackState() == Player.STATE_ENDED) {
                lead = 1 - lead;
                ExoPlayer next = players[lead];
                next.seekTo(0);
                next.play();
            }
        }

        void applyVolume() {
            for (ExoPlayer player : players) player.setVolume(natureVolume * sleepFade);
        }

        void release() {
            for (ExoPlayer player : players) player.release();
        }
    }

    /* ------------------------------------------------------- service */

    void finish() {
        releasePlayers();
        handedOff = false;
        holdAwake(false);
        foreground = false;
        session.setActive(false);
        // Something played again straight after stopping starts a new service, not this ending one.
        if (running == this) running = null;
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private String label(String key, String fallback) {
        String value = last != null ? last.getStringExtra(key) : null;
        return value != null && !value.isEmpty() ? value : fallback;
    }

    private static String orEmpty(@Nullable String value) {
        return value != null ? value : "";
    }

    private PendingIntent command(String action, int request) {
        Intent intent = new Intent(this, NabaPlaybackService.class).setAction(action);
        return PendingIntent.getService(this, request, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** Back to the app, as it was. */
    private PendingIntent openApp() {
        Intent intent = new Intent(this, MainActivity.class)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private void ensureChannel(@Nullable String name) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel existing = manager.getNotificationChannel(CHANNEL);
        String shown = name != null && !name.isEmpty() ? name : "Now playing";
        if (existing != null && shown.contentEquals(existing.getName())) return;
        // Quiet: it only shows what is playing and lets it be paused.
        NotificationChannel channel = new NotificationChannel(CHANNEL, shown, NotificationManager.IMPORTANCE_LOW);
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    @SuppressWarnings("deprecation")
    private void holdAwake(boolean on) {
        if (on) {
            if (cpu == null) {
                PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (power != null) {
                    cpu = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "naba:playback");
                    cpu.setReferenceCounted(false);
                }
            }
            if (cpu != null && !cpu.isHeld()) cpu.acquire();
            // Older phones may let Wi-Fi doze with the screen off; from Android 14 this lock is ignored, so it is not asked for.
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                if (wifi == null) {
                    WifiManager manager = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                    if (manager != null) {
                        wifi = manager.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "naba:playback");
                        wifi.setReferenceCounted(false);
                    }
                }
                if (wifi != null && !wifi.isHeld()) wifi.acquire();
            }
            return;
        }
        if (cpu != null && cpu.isHeld()) cpu.release();
        if (wifi != null && wifi.isHeld()) wifi.release();
    }

    /** The app swiped away from recent apps: the page, and its audio, are gone too. */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        finish();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        releasePlayers();
        holdAwake(false);
        session.release();
        pictures.shutdownNow();
        if (running == this) running = null;
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
