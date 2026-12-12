# 海纳百川 · 电视版（m3u-tv）

Android TV 原生播放器：WebView 壳 + 原生 ExoPlayer（Media3），只保留遥控器能用的简洁界面。

- 打开即全屏播放；【确认】暂停，再按【确认】打开换台界面；【◀ ▶】快退/快进 10 秒，【▲ ▼】在当前分类里换台
- 暂停层按【后退】恢复播放；换台界面里对着当前台按【确认】也恢复播放
- 换台 / 缓冲等待中按【确认】呼出提示层（再按【确认】进换台界面，【后退】收起提示）；【菜单】键随时可呼出换台面板
- 【菜单】键打开换台面板，再按一次切到换源面板
- 纯音频节目（mp3 等）：黑屏提示层 + 常驻进度条当作虚拟画面；【确认】暂停，【后退】连按两下退出，【◀ ▶】可快进退；播完自动接下一个，最后一个播完回到第一个
- 非直播节目（音频/视频文件）：【菜单】键打开播放速度选择（0.5–2 倍速），换台后保持上次的倍速；倍速不为 1 时右上角显示角标；播完自动接下一个，末尾回到第一个
- 暂停面板：按键说明为 4 行 × 3 列表格（当前界面 / 通用 / 播放界面），菜单键在非直播节目里是播放速度
- 启动台：换台面板里对着某个台连按两下【▶】设置（防误触）；有星标，再按一次取消
- 节目源：气象分析（实时生成）、气象分析（静态 m3u）、IPTV 国内外电视台、柔和谦卑（音频）、电视节目（国内）；可添加 / 改名 / 删除
- 两个桌面入口（气象分析 / 看电视），编译时可以指定名字、图标、横幅
- 播放失败按【确认】直接打开换台界面换台，不自动跳台；不会陷入频道循环

## 下载

最新 APK：<https://github.com/AndrewGoal/m3u-tv/releases/latest>

| APK | 桌面入口 |
| --- | --- |
| `m3u-tv-simple.apk` | 气象分析 |
| `m3u-tv.apk` | 看电视 |

两个包代码相同，只是包名、入口 Activity、默认名字 / 图标不同，可以同时安装；
节目源、启动台、最后观看各自独立。

## 效果图

| 播放 | 换台 |
|:---:|:---:|
| ![](docs/playback.jpg) | ![](docs/channels.jpg) |

| 换源 | 暂停 / 遥控器说明 |
|:---:|:---:|
| ![](docs/sources.jpg) | ![](docs/pause.jpg) |

页面不单独发布：构建时由 `build.sh` 打进 APK 的 `assets/web/`，壳用
`shouldInterceptRequest` 从本地加载，不依赖 GitHub Pages。

网页版播放器（完整界面 / 浏览器）在另一个仓库：
<https://github.com/AndrewGoal/m3u-player>

## 目录

```
simple.html          简洁播放器页面（换台层、换源层、操作层、输入层、暂停 / 失败提示）
player/
  simple.js          页面全部逻辑（源、分类、换台、按键、启动台、原生桥）
  simple.css         界面样式
  tv-config.js       配置 / 启动台 / 源管理（纯函数，浏览器 + Node 共用，有单测）
  playlist.js        m3u / m3u8 解析器（浏览器 + Node 共用，有单测）
  sdk.js             Provider 注册表（气象实时生成）
  weather-provider.js  气象实时生成 Provider，从 cctv_weather_forecasting_m3u 同步
tools/
  sync-weather-provider.sh  更新上面的 weather-provider.js
docs/                 README 效果图（播放 / 换台 / 换源 / 暂停）
android/
  build.sh           aapt2 + javac + d8 + apksigner，不用 Gradle
  simple/            简洁版壳（包名 ...m3uplayer.simple）
  tv/                看电视壳（包名 ...m3uplayer.tv，复用简洁版实现）
  src/               两个变体共用的 ShellActivity（WebView / 全屏 / 按键）
test/                解析器单测
```

## 构建

需要 JDK 17、Android SDK `build-tools;34.0.0` + `platforms;android-34`。

```bash
cd android
./build.sh --simple            # android/m3u-tv-simple.apk（默认名：气象分析）
./build.sh --tv                # android/m3u-tv.apk（默认名：看电视）
SERIAL=192.168.10.128:5555 ./build.sh --simple --install
```

`--tv` 和 `--simple` 的代码完全一样，只是包名、入口 Activity、默认名字/图标不同：
这台盒子的桌面每个包只显示一个图标，所以用两个包做两个桌面入口。

两个 APK 是**两个独立的 Android 应用**，WebView 的 localStorage 也各存各的。所以
「气象分析」和「看电视」的节目源、启动台、最后观看都互不影响；相同的是代码和界面。

编译时换名字、图标、横幅：

```bash
./build.sh --simple --name "气象分析" --icon weather.png --banner weather-banner.png
./build.sh --tv     --name "看电视"   --icon tv.png      --banner tv-banner.png
```

- `--icon`：方图，会覆盖 `res/drawable/icon.png`
- `--banner`：Android TV 桌面横幅，320×180，会覆盖 `res/drawable/banner.png`
- 不带参数时用各变体仓库里的默认图

首次构建会在 `~/.config/m3u-player-tv/tv.jks` 生成签名密钥（密码 `m3u-player-tv`），
换机器时记得一起带走，否则只能卸载重装。

## 页面打包

`simple.html` 和 `player/` 是唯一源码；`build.sh` 构建时把它们复制到
`build/<变体>/assets/web/`，再由 `aapt2 link -A` 打进 APK。

- 壳仍然用 `https://andrewgoal.github.io/m3u-tv/simple.html?tv=1` 作为加载地址，
  但 `ShellActivity.shouldInterceptRequest` 会把这个 host 下的 `/m3u-tv/` 请求
  直接映射到本地 assets。保留原 origin 是为了让 localStorage 里的节目源、
  启动台、最后观看在升级后不丢。
- 页面和 APK 永远同一版本，启动也不经过网络。
- 改前端要重新 `./build.sh --install`；临时调试仍可用 `-e url` 指向局域网地址，
  host 不同不会被拦截。
- `weather-provider.js` 已经 vendor 进仓库；上游更新后跑
  `./tools/sync-weather-provider.sh`，再重新构建。

## 启动台 / 节目源

启动台是**全局两态**设置：要么固定一个台，要么跟随「最后观看」。

- 换台面板里，把焦点放在右边的频道上按 **【▶】**：设为启动台（★ 标记，标题栏显示
  `启动：台名`）；在同一个台上再按一次 ▶ 取消，回到「最后观看」。
- 固定台的身份按 **源 + 分类名 + 台名 + 当前分类下的频道序号** 严格相等，不做 URL
  兜底、不去后缀、不忽略空格。最后一级序号用来区分同一分类里的重名台（不同线路的
  同名频道）：序号对不上（源里插台 / 删台）时退回本分类第一个同名台；台名也找不到
  时按阶梯回落：本分类第一个台 → 本分类所在源的第一个分类 → 第一个源的第一个台。
- 「最后观看」在原生播放器吐出**第一帧**时落盘，播不出来的台不会记录；它也用同一套
  身份（含分类内序号），重名台不会记串。两个桌面入口的启动规则完全一致：设了启动台就
  开启动台，否则接「最后观看」；都没设时从第一个源的第一个台开始，目标找不到同样按
  上面的阶梯回落。
- 启动台和最后观看都存在 `m3u-tv:config:v1` 里，重启、断电都不丢。

节目源面板：

- 五个内置源固定在最前，**不能删除，也不能改名**；数据被手改坏了也会在加载时还原。
- 最后一行「＋ 添加节目源」：确认后用**盒子自带的输入法**输入 m3u 地址（http/https）。
  新源默认取一个随机四字成语作名字。
- 对着自定义源按 ▶ 可以改名（任意中文）或删除；删掉正在用的源会自动切到第一个源。
- URL 里的 `?m3u=` 只是临时调试源，只在内存里，不写配置、不参与启动台。

## 调试

盒子上的页面默认来自 APK 自带的 `assets/web/`，改前端要重新构建安装。本地调试可以
直接指定地址（记得带上 `profile`，否则两个入口的启动台会混在一起）：

```bash
adb shell am start -n io.github.andrewgoal.m3uplayer.simple/.SimpleActivity \
  -e url "http://192.168.10.189:8080/simple.html?tv=1&profile=simple&_=$(date +%s)"
adb shell am start -n io.github.andrewgoal.m3uplayer.tv/.TvActivity \
  -e url "http://192.168.10.189:8080/simple.html?tv=1&profile=tv&_=$(date +%s)"
```

或者用 `build.sh` 的环境变量：

```bash
TV_URL="http://192.168.10.189:8080/simple.html" SERIAL=192.168.10.128:5555 \
  ./build.sh --simple --launch
```

页面 `console.log` 会进 logcat：

```bash
adb logcat | grep M3UPlayerTV
```

原生播放器还会把状态写进应用私有目录的 `player.log`（换台、缓冲、解码器、视频编码、
加载错误、播放结束，最多 512KB）。盒子死机重启后 logcat 没了，这个文件还在：

```bash
adb root
adb shell cat /data/data/io.github.andrewgoal.m3uplayer.tv/files/player.log
adb shell cat /data/data/io.github.andrewgoal.m3uplayer.simple/files/player.log
```

每分钟还有一行 `tick pos=… state=… rss=…MB temp=…C`：死机前温度、内存和播放位置都能
看到。源站 90 秒内连续 8 次加载失败时，播放器会主动停下并写一行
`source unstable: …`，页面显示「这个源一直断流」，不再无限重试冲刷解码器。

## 测试

```bash
npm test        # node --test：解析器 + 配置 / 启动台单测
```

## 许可

GPL-3.0，见 [LICENSE](LICENSE)。
