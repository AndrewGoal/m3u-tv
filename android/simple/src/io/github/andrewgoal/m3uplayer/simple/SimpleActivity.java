package io.github.andrewgoal.m3uplayer.simple;

import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import android.widget.FrameLayout;

import io.github.andrewgoal.m3uplayer.ShellActivity;

/**
 * 简洁版壳：网页负责菜单 / 进度条 / 按键，画面交给原生 MediaPlayer。
 *
 * 布局：SurfaceView（底层，硬解出画） + 透明 WebView（上层，只画界面）。
 *
 *   方向键 / OK 直接进网页处理
 *   菜单键 → 换源层
 *   返回键 → 先关面板；没面板时要连按两次才退出（防误触）
 *   媒体键 → 播放/暂停、上一台/下一台、快进/快退
 *
 * 网页通过 TVShell.* 控制播放；原生播放器通过 window.__nativeEvent / __nativeTick 回报状态。
 */
public class SimpleActivity extends ShellActivity {

    // 页面已经打进 assets/web；这个地址只是加载地址，ShellActivity 会按
    // PAGE_HOST + /m3u-tv/ 把它拦截到本地。改 host 的话两边要一起改。
    private static final String DEFAULT_URL = "https://andrewgoal.github.io/m3u-tv/simple.html?tv=1";
    private static final long EXIT_WINDOW_MS = 1600;

    private SurfaceView surfaceView;
    /** 没画面时盖住 SurfaceView，避免把上一帧定格画面留在界面后面 */
    private View blackout;
    private NativePlayer player;
    private long lastBackAt = 0;
    /** 原生播放器报告：当前节目是否纯音频（没有视频轨）。 */
    private boolean audioOnly = false;
    /** 原生播放器最近一次报告的播放状态（playing / paused / 其他）。 */
    private String playerState = "";

    /** 网页据此区分两个桌面入口的启动台 / 最后观看 */
    protected String profileId() {
        return "simple";
    }

    @Override
    protected String defaultUrl() {
        // 每次启动都带一个时间戳：页面现在来自本地 assets，时间戳留着只是为了
        // 不撞 WebView 缓存；css/js 的 ?v= 同理。
        String url = DEFAULT_URL + "&profile=" + profileId() + "&_=" + System.currentTimeMillis();
        // 调试入口：adb am start -e m3u <地址> 直接指定自定义 m3u。
        // 单独走一个 extra，避免 am 命令行对带 & 的 URL 参数做截断。
        Intent intent = getIntent();
        if (intent != null) {
            String m3u = intent.getStringExtra("m3u");
            if (m3u != null && !m3u.trim().isEmpty()) {
                url += "&m3u=" + Uri.encode(m3u.trim());
            }
        }
        return url;
    }

    /** 有视频轨且正在播/暂停才让出 SurfaceView；纯音频全程黑幕，不留旧帧。 */
    private void reconcileBlackout() {
        if (blackout == null) return;
        boolean picture = ("playing".equals(playerState) || "paused".equals(playerState)) && !audioOnly;
        blackout.setVisibility(picture ? View.GONE : View.VISIBLE);
    }

    @Override
    protected void onRootCreated(FrameLayout container) {
        container.setBackgroundColor(Color.TRANSPARENT);
        getWindow().setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));

        surfaceView = new SurfaceView(this);
        surfaceView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        container.addView(surfaceView);

        blackout = new View(this);
        blackout.setBackgroundColor(Color.BLACK);
        blackout.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        container.addView(blackout);

        player = new NativePlayer(this, surfaceView, new NativePlayer.Listener() {
            @Override
            public void onState(final String type, final long value) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if ("audioOnly".equals(type)) {
                            // 纯音频没有帧可画，黑幕必须一直盖着；
                            // 轨道信息可能晚于 playing 到达，这里重算一次
                            audioOnly = value != 0;
                            reconcileBlackout();
                        } else {
                            playerState = type;
                            if ("error".equals(type)) audioOnly = false;
                            reconcileBlackout();
                        }
                        js("window.__nativeEvent && window.__nativeEvent('" + type + "'," + value + ")");
                    }
                });
            }

            @Override
            public void onTick(final long position, final long duration, final boolean playing,
                               final long bytesPerSecond) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        js("window.__nativeTick && window.__nativeTick(" + position + "," + duration + ","
                                + (playing ? "1" : "0") + "," + bytesPerSecond + ")");
                    }
                });
            }
        });
    }

    @Override
    protected void onWebViewCreated(WebView view) {
        view.setBackgroundColor(Color.TRANSPARENT);
        view.addJavascriptInterface(new Bridge(), "TVShell");
    }

    /** 网页调用的原生播放接口（JS 线程 → 主线程）。 */
    private class Bridge {
        @JavascriptInterface
        public void playerOpen(final String url, final boolean hls) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (blackout != null) blackout.setVisibility(View.VISIBLE);
                    if (player != null) player.open(url, hls);
                }
            });
        }

        @JavascriptInterface
        public void playerPlay() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (player != null) player.play();
                }
            });
        }

        @JavascriptInterface
        public void playerPause() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (player != null) player.pause();
                }
            });
        }

        @JavascriptInterface
        public void playerSetSpeed(final float speed) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (player != null) player.setSpeed(speed);
                }
            });
        }

        @JavascriptInterface
        public void playerSeek(final long ms) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (player != null) player.seek(ms);
                }
            });
        }

        @JavascriptInterface
        public void playerStop() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (player != null) player.stop();
                }
            });
        }
    }

    @Override
    protected void onShellPause() {
        if (player != null) player.pause();
    }

    @Override
    protected void onDestroy() {
        if (player != null) {
            player.destroy();
            player = null;
        }
        super.onDestroy();
    }

    @Override
    protected boolean handleShellKey(int keyCode, KeyEvent event) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_MENU:
            case KeyEvent.KEYCODE_SETTINGS:
                return sendKeyToPage("__simpleKey", "menu");
            case KeyEvent.KEYCODE_MEDIA_PLAY:
                return sendKeyToPage("__simpleKey", "play");
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_STOP:
                return sendKeyToPage("__simpleKey", "pause");
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_HEADSETHOOK:
                return sendKeyToPage("__simpleKey", "toggle");
            case KeyEvent.KEYCODE_MEDIA_NEXT:
            case KeyEvent.KEYCODE_CHANNEL_UP:
                return sendKeyToPage("__simpleKey", "next");
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS:
            case KeyEvent.KEYCODE_CHANNEL_DOWN:
                return sendKeyToPage("__simpleKey", "prev");
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                return sendKeyToPage("__simpleKey", "ff");
            case KeyEvent.KEYCODE_MEDIA_REWIND:
                return sendKeyToPage("__simpleKey", "rew");
            default:
                return false;
        }
    }

    /** 返回键：页面先关面板；页面没事干时连按两次才退出。 */
    @Override
    protected boolean handleShellBack() {
        if (webView == null) {
            finish();
            return true;
        }
        webView.evaluateJavascript(
                "(function(){try{return !!(window.__simpleBack && window.__simpleBack());}catch(e){return false;}})()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(final String value) {
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                if ("true".equals(value)) {
                                    // 关掉了一个面板，不算退出动作
                                    lastBackAt = 0;
                                    return;
                                }
                                long now = SystemClock.elapsedRealtime();
                                if (lastBackAt != 0 && now - lastBackAt <= EXIT_WINDOW_MS) {
                                    finish();
                                    return;
                                }
                                lastBackAt = now;
                                // 和页面里的提示保持一致，用同一套 toast
                                js("window.__simpleToast && window.__simpleToast('再按一次【后退】退出')");
                            }
                        });
                    }
                });
        return true;
    }
}
