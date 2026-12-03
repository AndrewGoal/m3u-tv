package io.github.andrewgoal.m3uplayer.tv;

import io.github.andrewgoal.m3uplayer.simple.SimpleActivity;

/**
 * 「看电视」入口：和简洁版共用同一个播放器，但启动台、最后观看各自独立
 * （网页按 URL 里的 profile 区分）。
 *
 * 之所以单独打包，是因为这台盒子的桌面（com.hisight.mslauncher）对每个包只显示
 * 一个图标，同一个 APK 里放两个 LAUNCHER 只会顶掉原来那个。
 */
public class TvActivity extends SimpleActivity {

    @Override
    protected String profileId() {
        return "tv";
    }
}
