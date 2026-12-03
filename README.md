# 海纳百川 · 电视版（m3u-tv）

Android TV 原生播放器：WebView 壳 + 原生 ExoPlayer（Media3），只保留遥控器能用的简洁界面。

- 打开即全屏播放；确认 播放/暂停，◀ ▶ 快退/快进 10 秒，▲ ▼ 在当前分类里换台
- 菜单键打开换台面板，再按一次切到换源面板
- 节目源：气象分析（实时生成）、气象分析（静态 m3u）、IPTV 国内外电视台
- 两个桌面入口（气象分析 / 看电视），编译时可以指定名字、图标、横幅
- 播放失败只提示换台，不自动跳台；不会陷入频道循环

页面在线地址：<https://andrewgoal.github.io/m3u-tv/simple.html?tv=1>

网页版播放器（完整界面 / 浏览器）在另一个仓库：
<https://github.com/AndrewGoal/m3u-player>

## 目录

```
simple.html          简洁播放器页面（换台层、换源层、暂停 / 失败提示）
player/
  simple.js          页面全部逻辑（源、分类、换台、按键、原生桥）
  simple.css         界面样式
  playlist.js        m3u / m3u8 解析器（浏览器 + Node 共用，有单测）
  sdk.js             Provider 注册表（气象实时生成）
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

## 调试

盒子上的页面默认来自 GitHub Pages，改前端不用重装 APK（记得把 `simple.html` 里的
`?v=` 版本号加一）。本地调试可以直接指定地址：

```bash
adb shell am start -n io.github.andrewgoal.m3uplayer.simple/.SimpleActivity \
  -e url "http://192.168.10.189:8080/simple.html?_=$(date +%s)"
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

## 测试

```bash
npm test        # node --test，解析器单测
```

## 许可

GPL-3.0，见 [LICENSE](LICENSE)。
