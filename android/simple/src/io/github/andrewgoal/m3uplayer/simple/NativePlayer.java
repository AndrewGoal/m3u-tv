package io.github.andrewgoal.m3uplayer.simple;

import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.SurfaceView;

import java.io.File;
import java.io.FileOutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.Tracks;
import androidx.media3.exoplayer.DecoderReuseEvaluation;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
import androidx.media3.exoplayer.upstream.BandwidthMeter;
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter;
import androidx.media3.exoplayer.source.LoadEventInfo;
import androidx.media3.exoplayer.source.MediaLoadData;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;

/**
 * 原生播放：SurfaceView + ExoPlayer（Media3）。
 *
 * 用 ExoPlayer 一个引擎覆盖所有源：
 *   - mp4 / ts 直连
 *   - m3u8：TS 分片、fMP4（#EXT-X-MAP）都支持
 * 全部走系统 MediaCodec 硬解，不碰 WebView 的合成管线。
 *
 * ExoPlayer 是单线程对象，所有调用都在主线程；解码/下载由它自己的线程做。
 */
final class NativePlayer {

    interface Listener {
        /** type: ready / playing / paused / ended / error / buffering / audioOnly；a: 时长(ms)、1/0 或 有无视频轨(0/1) */
        void onState(String type, long a);

        /** 每 500ms 汇报一次进度和网速（字节/秒），页面不用自己轮询。 */
        void onTick(long position, long duration, boolean playing, long bytesPerSecond);
    }

    private final Context context;
    private final SurfaceView surfaceView;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());

    private ExoPlayer player;
    private long lastDuration = 0;
    private int liveRetries = 0;
    /** 当前节目有没有视频轨。false = 还没有轨道信息，或确实是纯音频。 */
    private boolean hasVideo = false;
    /** 平滑后的实际下载速度（字节/秒）：优先用带宽估算，它一有样本就更新。 */
    private volatile long speedBps = 0;
    private volatile long meterBps = 0;
    private DefaultBandwidthMeter bandwidthMeter;

    /** 断流风暴保护：90 秒内累计这么多次加载失败就先停下，别再反复冲刷解码器。 */
    private int loadErrors = 0;
    private long loadErrorWindowStart = 0;
    private static final int LOAD_ERROR_LIMIT = 8;
    private static final long LOAD_ERROR_WINDOW_MS = 90_000;
    /** 周期性日志（温度 / 内存 / 播放位置），一分钟一行。 */
    private long lastTelemetryAt = 0;

    /** 落盘日志：死机重启后还能把最后几十行捞出来（logcat 在重启后就没了）。 */
    private final File logFile;
    private static final long LOG_MAX_BYTES = 512 * 1024;

    private void log(String message) {
        try {
            if (logFile.length() > LOG_MAX_BYTES) logFile.delete();
            String line = new SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.US).format(new Date())
                    + " up=" + (SystemClock.elapsedRealtime() / 1000) + "s "
                    + message + "\n";
            FileOutputStream out = new FileOutputStream(logFile, true);
            out.write(line.getBytes("UTF-8"));
            out.flush();
            out.getFD().sync();
            out.close();
        } catch (Exception ignored) { }
    }

    /**
     * 源站坏掉时（分片 502、清单只剩一段），ExoPlayer 会一直重试、反复冲刷解码器，
     * 这台盒子的硬解在这种反复启停下最容易花屏/死机。计数超限就主动停，
     * 让页面显示「播不了」而不是无限挣扎。成功的分片会清零窗口。
     */
    private void noteLoadError() {
        long now = SystemClock.elapsedRealtime();
        if (loadErrorWindowStart == 0 || now - loadErrorWindowStart > LOAD_ERROR_WINDOW_MS) {
            loadErrorWindowStart = now;
            loadErrors = 0;
        }
        loadErrors += 1;
        if (loadErrors < LOAD_ERROR_LIMIT) return;
        loadErrors = 0;
        loadErrorWindowStart = 0;
        log("source unstable: " + LOAD_ERROR_LIMIT + " load errors within 90s, stop");
        main.post(new Runnable() {
            @Override
            public void run() {
                stopPlayback();
                emit("unstable", 0);
            }
        });
    }

    /** 一分钟一行的现场信息：死机后能看出当时温度、内存和播到哪。 */
    private void logTelemetry() {
        long now = SystemClock.elapsedRealtime();
        if (now - lastTelemetryAt < 60_000) return;
        lastTelemetryAt = now;
        long position = 0;
        int state = -1;
        if (player != null) {
            try {
                position = player.getCurrentPosition() / 1000;
                state = player.getPlaybackState();
            } catch (Exception ignored) { }
        }
        log("tick pos=" + position + "s state=" + state
                + " rss=" + rssMb() + "MB temp=" + socTemp());
    }

    private static long rssMb() {
        // /proc/self/statm 第二项是常驻页数，页大小按 4KB 算（这些盒子都是 4K 页）
        try {
            java.io.BufferedReader in = new java.io.BufferedReader(
                    new java.io.FileReader("/proc/self/statm"));
            String line = in.readLine();
            in.close();
            if (line != null) {
                String[] parts = line.trim().split("\\s+");
                if (parts.length > 1) return Long.parseLong(parts[1]) * 4 / 1024;
            }
        } catch (Exception ignored) { }
        return -1;
    }

    private static String socTemp() {
        try {
            java.io.BufferedReader in = new java.io.BufferedReader(
                    new java.io.FileReader("/sys/class/thermal/thermal_zone0/temp"));
            String line = in.readLine();
            in.close();
            if (line != null) {
                int milli = Integer.parseInt(line.trim());
                return String.format(Locale.US, "%.1fC", milli / 1000f);
            }
        } catch (Exception ignored) { }
        return "?";
    }

    private final AnalyticsListener networkStats = new AnalyticsListener() {
        @Override
        public void onLoadCompleted(EventTime eventTime, LoadEventInfo info, MediaLoadData data) {
            // 只统计媒体分片：播放列表/init 分片只有几 KB，会把速度拉低成误导性的数字
            if (info == null || info.bytesLoaded < 65536 || info.loadDurationMs <= 0) return;
            // 拿到一个像样的分片说明源这会儿是通的，断流计数清零
            loadErrors = 0;
            loadErrorWindowStart = 0;
            long sample = info.bytesLoaded * 1000 / info.loadDurationMs;
            long previous = speedBps;
            speedBps = previous == 0 ? sample : (previous * 3 + sample) / 4;
        }

        @Override
        public void onLoadError(EventTime eventTime, LoadEventInfo info, MediaLoadData data,
                                java.io.IOException error, boolean wasCanceled) {
            log("load error type=" + (data == null ? "?" : data.dataType)
                    + " " + error.getClass().getSimpleName() + ": " + error.getMessage());
            noteLoadError();
        }

        @Override
        public void onVideoInputFormatChanged(EventTime eventTime, Format format,
                                              DecoderReuseEvaluation reuse) {
            log("video " + format.codecs
                    + " " + format.width + "x" + format.height
                    + " fps=" + format.frameRate
                    + " bitrate=" + format.bitrate
                    + " color=" + format.colorInfo);
        }

        @Override
        public void onAudioInputFormatChanged(EventTime eventTime, Format format,
                                              DecoderReuseEvaluation reuse) {
            log("audio " + format.codecs + " ch=" + format.channelCount
                    + " sr=" + format.sampleRate);
        }

        @Override
        public void onVideoDecoderInitialized(EventTime eventTime, String decoderName,
                                              long initializedTimestampMs, long initializationDurationMs) {
            log("video decoder " + decoderName + " init=" + initializationDurationMs + "ms");
        }

        @Override
        public void onVideoDecoderReleased(EventTime eventTime, String decoderName) {
            log("video decoder released " + decoderName);
        }

        @Override
        public void onAudioDecoderInitialized(EventTime eventTime, String decoderName,
                                              long initializedTimestampMs, long initializationDurationMs) {
            log("audio decoder " + decoderName);
        }

        @Override
        public void onRenderedFirstFrame(EventTime eventTime, Object output, long renderTimeMs) {
            log("first frame");
        }
    };

    private final Player.Listener events = new Player.Listener() {
        @Override
        public void onTracksChanged(Tracks tracks) {
            // 纯音频（含纯 mp3 的 m3u）永远不会在 SurfaceView 上画帧，
            // 黑幕必须一直盖着，否则会露出上一台的定格画面。
            boolean video = false;
            if (tracks != null) {
                for (int i = 0; i < tracks.getGroups().size(); i++) {
                    if (tracks.getGroups().get(i).getType() == C.TRACK_TYPE_VIDEO) {
                        video = true;
                        break;
                    }
                }
            }
            if (video != hasVideo) log("tracks video=" + video);
            hasVideo = video;
            // onTracksChanged 本身只在实际换节目/轨道变化时触发，直接报告，
            // 不能只发“有变化”的（open() 已把 hasVideo 重置为 false，
            // 纯音频轨道报告 false 与重置后的初值相同，永远等不到变化）
            emit("audioOnly", video ? 0 : 1);
        }

        @Override
        public void onPlaybackStateChanged(int state) {
            log("state=" + state);
            if (state == Player.STATE_BUFFERING) {
                emit("buffering", 1);
            } else if (state == Player.STATE_READY) {
                liveRetries = 0;
                lastDuration = normalizeDuration(player == null ? 0 : player.getDuration());
                emit("ready", lastDuration);
                emit("buffering", 0);
                if (player != null && player.isPlaying()) emit("playing", 0);
            } else if (state == Player.STATE_ENDED) {
                emit("ended", 0);
            }
        }

        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            log("isPlaying=" + isPlaying);
            if (isPlaying) {
                emit("playing", 0);
                return;
            }
            // 只有「准备好之后用户按了暂停」才算暂停；
            // 起播/缓冲阶段 isPlaying 也会变 false，那是缓冲，不是暂停
            if (player == null || player.getPlaybackState() != Player.STATE_READY) return;
            boolean pausedByUser = !player.getPlayWhenReady();
            if (pausedByUser) emit("paused", 0);
        }

        @Override
        public void onPlayerError(PlaybackException error) {
            log("error code=" + error.errorCode + " " + error.getMessage());
            // 直播起播慢于分片窗口（BEHIND_LIVE_WINDOW）时，重新 prepare 会回到直播边缘。
            // 只重试一次，别把真的播不了拖成死循环。
            if (player != null
                    && error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW
                    && liveRetries < 1) {
                liveRetries += 1;
                try {
                    player.prepare();
                    player.setPlayWhenReady(true);
                    return;
                } catch (Exception ignored) { }
            }
            emit("error", 0);
        }
    };

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            if (player == null) return;
            listener.onTick(player.getCurrentPosition(), lastDuration, player.isPlaying(), bandwidthBytes());
            logTelemetry();
            main.postDelayed(this, 500);
        }
    };

    NativePlayer(Context context, SurfaceView surfaceView, Listener listener) {
        this.context = context;
        this.surfaceView = surfaceView;
        this.listener = listener;
        this.logFile = new File(context.getFilesDir(), "player.log");
    }

    /** 带宽估算优先（一直有数），没有就退回分片实测。 */
    private long bandwidthBytes() {
        return meterBps > 0 ? meterBps : speedBps;
    }

    private static long normalizeDuration(long duration) {
        return duration == C.TIME_UNSET || duration <= 0 ? 0 : duration;
    }

    /**
     * 整个进程只建一个 ExoPlayer。换台只换 MediaItem：
     * 以前每换一次台都 release 再 new，硬解在几秒内被反复初始化/释放，
     * 这个 RK3528 盒子的解码器一到这种节奏就容易花屏甚至整机挂死。
     * 复用同一个 player，同编码的台（都是 H.264 1080p）解码器可以原样续用。
     */
    private void ensurePlayer() {
        if (player != null) return;
        meterBps = 0;
        bandwidthMeter = new DefaultBandwidthMeter.Builder(context).build();
        bandwidthMeter.addEventListener(main, new BandwidthMeter.EventListener() {
            @Override
            public void onBandwidthSample(int elapsedMs, long bytes, long bitrateEstimate) {
                if (bitrateEstimate > 0) meterBps = bitrateEstimate / 8;
            }
        });

        ExoPlayer created = new ExoPlayer.Builder(context)
                .setBandwidthMeter(bandwidthMeter)
                .build();
        created.setVideoSurfaceView(surfaceView);
        created.addListener(events);
        created.addAnalyticsListener(networkStats);
        created.setVolume(1f);
        player = created;
    }

    void open(String url, boolean hls) {
        log("open hls=" + hls + " " + url);
        try {
            MediaItem.Builder item = new MediaItem.Builder().setUri(Uri.parse(url));
            if (hls) {
                item.setMimeType(MimeTypes.APPLICATION_M3U8);
                // 这个源的分片窗口只有 ~24 秒：默认从“直播边缘-3 个分片”起播（约 15 秒），
                // 网速一慢就滑到窗口外，分片过期返回 502，表现为画面来回跳。
                // 贴近直播边缘起播，给窗口留出更多余量。
                item.setLiveTargetOffsetMs(5000);
            }

            ensurePlayer();
            // 直接换 MediaItem：同编码同分辨率的台，ExoPlayer 会把已初始化的
            // 硬解续用下去，不再走 release → init 那一套
            player.setMediaItem(item.build());
            player.prepare();
            player.setPlayWhenReady(true);
            lastDuration = 0;
            speedBps = 0;
            liveRetries = 0;
            loadErrors = 0;
            loadErrorWindowStart = 0;
            hasVideo = false;   // 新节目从“未知”开始，等 onTracksChanged 报告
            main.removeCallbacks(ticker);
            main.post(ticker);
        } catch (Exception error) {
            log("open failed " + error);
            emit("error", 0);
        }
    }

    void play() {
        if (player == null) return;
        try {
            player.setPlayWhenReady(true);
        } catch (Exception ignored) { }
    }

    void pause() {
        if (player == null) return;
        try {
            player.setPlayWhenReady(false);
        } catch (Exception ignored) { }
    }

    /** 播放速度（0.25–4.0），非直播节目用。 */
    void setSpeed(float speed) {
        if (player == null) return;
        try {
            player.setPlaybackSpeed(speed);
        } catch (Exception ignored) { }
    }

    void seek(long ms) {
        if (player == null || ms < 0) return;
        try {
            long target = ms;
            if (lastDuration > 0) target = Math.min(target, lastDuration);
            player.seekTo(target);
        } catch (Exception ignored) { }
    }

    /** 停止当前节目，但保留 player 和解码器，下次换台不用重新初始化硬解。 */
    private void stopPlayback() {
        main.removeCallbacks(ticker);
        if (player == null) return;
        try {
            player.setPlayWhenReady(false);
            player.stop();
        } catch (Exception ignored) { }
    }

    void stop() {
        log("stop");
        stopPlayback();
    }

    void destroy() {
        main.removeCallbacks(ticker);
        log("destroy");
        if (player == null) return;
        try {
            player.release();
        } catch (Exception ignored) { }
        player = null;
    }

    private void emit(String type, long value) {
        listener.onState(type, value);
    }
}
