# Android TV 壳

两个变体，都是全屏 WebView 壳，可以同时安装：

| 变体 | 包名 | 默认桌面名 | APK |
| --- | --- | --- | --- |
| 简洁版 | `io.github.andrewgoal.m3uplayer.simple` | 气象分析 | `m3u-tv-simple.apk` |
| 看电视 | `io.github.andrewgoal.m3uplayer.tv` | 看电视 | `m3u-tv.apk` |

两个包**代码相同**（`TvActivity extends SimpleActivity`），只有包名、入口 Activity、
默认名字/图标不同。桌面每个包只显示一个图标，所以用两个包做两个入口；
名字、图标、横幅可以在 `build.sh` 里用 `--name` / `--icon` / `--banner` 覆盖。

两个 APK 是两个独立应用，localStorage 也各存各的：节目源、启动台、最后观看互不影响。
入口通过 URL 的 `profile` 区分（`SimpleActivity` 用 `simple`，`TvActivity` 用 `tv`），
这样即使同源也不会串。

壳只做播放之外的事情（全屏、常亮、自动播放、按键转发），共用 `ShellActivity`：

- 页面打包在 APK 的 `assets/web/`，启动时由 `shouldInterceptRequest` 从本地返回；
  加载地址仍是 `https://andrewgoal.github.io/m3u-tv/simple.html?tv=1`，这样 localStorage
  的 origin 不变，升级后节目源 / 启动台 / 最后观看不会丢
- 全屏、常亮、无标题栏；返回键先交给网页，网页不要了才退出
- 允许无手势自动播放（电视上没法先点一下）
- 遥控器播放/暂停/快进/上一台/下一台转发给网页
- 画面和声音走 **ExoPlayer（Media3）**：SurfaceView 硬解，网页层不参与播放
- 返回键连按两次退出（防误触）

## 依赖

- JDK 17（build-tools 34 的 d8 在 JDK 21+ 会崩，脚本会自动切到 17）
- Android SDK：`build-tools;34.0.0` + `platforms;android-34`
- ExoPlayer：`./fetch-deps.sh` 把 14 个 jar 抓到 `vendor/`（约 14MB，不进仓库），
  `build.sh` 首次构建会自动调用

## 构建 / 安装

```bash
./build.sh                     # 简洁版：android/m3u-tv-simple.apk
./build.sh --tv                # 看电视：android/m3u-tv.apk
./build.sh --install           # 构建并 adb install -r
./build.sh --simple --launch   # 构建、安装、启动
SERIAL=192.168.10.128:5555 ./build.sh --launch
```

没有 Gradle：`aapt2` 编译资源 → `javac` 编译 → `d8` 转 dex → `zipalign` → `apksigner`。

`--name` / `--icon` / `--banner` 见仓库根 README。

## 换地址

默认地址在 `SimpleActivity.DEFAULT_URL`，但它指向的页面其实来自本地 assets。调试时用
intent extra 覆盖成局域网地址（host 不同，不会被拦截），不改 APK：

```bash
adb shell am start -n io.github.andrewgoal.m3uplayer.simple/.SimpleActivity \
  -e url "http://192.168.10.189:8080/simple.html?tv=1&profile=simple&_=$(date +%s)"
adb shell am start -n io.github.andrewgoal.m3uplayer.tv/.TvActivity \
  -e url "http://192.168.10.189:8080/simple.html?tv=1&profile=tv&_=$(date +%s)"
```

## 说明

- `build.sh` 会把仓库根的 `simple.html` + `player/` 复制到 `assets/web/` 再打包，
  所以改前端要重新构建安装
- `player/weather-provider.js` 是从 `cctv_weather_forecasting_m3u` vendor 过来的，
  上游更新后跑 `tools/sync-weather-provider.sh`
- `usesCleartextTraffic="true"`：部分老 IPTV 源还是 `http://`
- 签名密钥不进仓库
