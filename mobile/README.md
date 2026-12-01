# 零一玩家手机跑步

原生应用保留官网同源账号和现有手机版。手机在运动期间将定位点持久保存，断网也能开始、暂停、继续、结束。安卓使用系统 GNSS 定位和带通知的前台服务，设备无需安装 Google Play 服务。iPhone 使用 Core Location 后台更新。首次使用需要联网登录，已登录的手机冷启动时若网页未能载入，会显示离线跑步界面。

## Android 真机连接本机预览

电脑先启动本项目的本地服务，在浏览器确认 `http://127.0.0.1:4186/player/` 能登录。手机打开开发者选项和 USB 调试，连接电脑并允许此次调试，执行：

```sh
adb devices
adb reverse tcp:4186 tcp:4186
adb install -r android/app/build/outputs/apk/usbTest/app-usbTest.apk
```

以上安装命令在本目录执行。打开手机中的「零一玩家」，创建独立测试账号或使用已有测试账号。USB 测试包有单独的包名，访问手机回环地址 4186，由 USB 转发至这台电脑。带 GPS 的手机可以拔掉 USB 外出跑步，回家后重新插上并再次执行 `adb reverse tcp:4186 tcp:4186`。若电脑上 `adb` 未加入 PATH，可使用 Android SDK 的 `platform-tools/adb`。试完可用 `adb reverse --remove tcp:4186` 移除转发。

源码包需要先生成 APK，再执行上面的安装命令。使用根目录 `.nvmrc` 指定的 Node 和 JDK 17，将 `JAVA_HOME` 指向该 JDK，将 `ANDROID_HOME` 指向装有 Android SDK 36 的目录，并在 Android Studio 的 SDK Manager 中接受所需工具的许可。从解压目录安装依赖并准备 Android 工程。

```sh
npm run setup
cd mobile
npm ci
npx expo prebuild --platform android --no-install
```

换机包附有原生工程和 Gradle Wrapper。Expo 会复用已有的 `android/`。在 `mobile/` 目录检查 `android/app/debug.keystore`，仅在文件缺失时用 JDK 的 `keytool` 生成本机的 debug 和 USB 测试签名。下面这条命令可在 macOS 终端或 Windows PowerShell 原样执行。

```sh
keytool -genkeypair -keystore android/app/debug.keystore -storetype JKS -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US" -storepass android -keypass android
```

在 macOS 终端构建 USB 测试包。

```sh
cd android
./gradlew :app:assembleUsbTest -PreactNativeArchitectures=arm64-v8a,x86_64
```

在 Windows PowerShell 中进入同一 `android` 目录，执行 `.\gradlew.bat :app:assembleUsbTest "-PreactNativeArchitectures=arm64-v8a,x86_64"`。原生定位模块源码在 `modules/lingyi-gnss`。

构建会按 Gradle 配置下载对应的 NDK、Build Tools 和依赖。USB 包内含离线跑步界面和 JavaScript，可独立于 Metro 运行。默认 arm64 适用于现代安卓手机，x86_64 用于模拟器。

## iPhone 与部署域名

正式 App 只载入构建时指定的 HTTPS 源的 `/player/`。默认源为 `https://shadow.01aiedu.com`，该站点需要实际部署当前手机版及相同源的账号与玩家 API。真机测试也可以使用自己的 HTTPS 测试站点，带有该站完整证书链和正确主机名。登录和同步都通过该站点的会话进行。

在 Mac 上安装完整 Xcode 和 CocoaPods，确认 `xcodebuild -version` 和 `pod --version` 均能运行。iOS 的 `.xcode.env` 从 PATH 查找 Node。如果 Xcode 图形界面找不到 Node，可以在 `ios/.xcode.env.local` 中设置本机实际的 `NODE_BINARY` 绝对路径。连接开启开发者模式的 iPhone，在本目录执行以下命令，把示例地址替换为实际承载本版的 HTTPS 地址。

```sh
export PLAYER_APP_ORIGIN=https://your-staging.example.com
npm ci
npx expo prebuild --platform ios
npx expo run:ios --device --configuration Release
```

首次安装须在 Xcode 中选择自己的开发团队与可用的 Bundle Identifier，项目默认标识为 `com.lingyiplayer.mobile`。可打开安装 Pods 后生成的 `ios/*.xcworkspace` 配置签名，在 Release 配置下构建并运行。真机需能连通所设 HTTPS 地址。

Android 的 `app/build.gradle` 当前也让 `release` 使用调试签名。发布 Android 版本前设置正式的 `PLAYER_APP_ORIGIN`，并将 `release` 改为该应用的发行或上传签名配置。发行密钥和密码由发布方独立保管。

仓库保留原生工程源码；调试签名使用 Android Gradle Plugin 默认的本机 `~/.android/debug.keystore`，首次调试构建由工具生成。密钥不进入 Git；已有本机 `android/app/debug.keystore` 仅保留在本机。

## 真机验收

1. 首次联网登录，在「健康记录」打开跑步，点「开始」。允许应用在使用期间获得准确位置，在开阔室外等首个定位点。可查看系统定位指示，安卓会显示运动通知。
2. 锁屏并沿一条已知路线跑几分钟。中途解锁暂停，暂停期间移动一小段，再继续。确认运动用时排除暂停间隔，暂停期间的位移没有连入里程。
3. 开始后关闭 Wi-Fi、移动数据。USB 测试要同时拔掉数据线，保持系统定位开启。锁屏继续跑一段，离线结束；记录显示为待同步。另可在已有登录痕迹但网络断开时重新打开应用，确认离线界面能操作当前跑步。
4. 恢复网络或 USB 转发，回到原账号，等待同步结束。确认健康周报和车库显示同一场跑步，重复刷页、再次断网重连后场次和里程仍相同。
5. 跑步中主动关闭系统定位或撤销精确位置权限，回到界面应提示已暂停，保存至本段最后有效定位。恢复系统设置后手动点「继续」。在权限和定位均正常而暂时没有卫星信号时，用时继续累计。
6. 用另一个测试账号登录，确认看不到原账号的未上传记录。切回原账号后可继续同步。删除一场前先确认使用的是测试账号。

iPhone 在同一原生进程里锁屏时正常采集。若应用进程被系统或用户终止，再次打开时以最后可靠定位封闭原段并提示手动继续。若新进程先收到真实后台定位，这些点会保存在单独的有效时段，进程间没有采集的空档不会计入。

用户主动强制停止、清后台、撤销定位权限、手机关机或系统禁用定位时，系统可能停止提供采样。保存过的点会保留，恢复时可暂停或继续。无 GPS 信号时可以记录有效用时，里程只按有效定位点累计。停车时的漂移、长时间失去定位和暂停区间不补算直线。

## 开源实现

复用 [Expo Location、TaskManager、SQLite 和 Crypto](https://github.com/expo/expo/tree/sdk-54/packages)、[React Native WebView](https://github.com/react-native-webview/react-native-webview) 与 [Turf 距离计算](https://github.com/Turfjs/turf)。这些库使用 MIT 许可。移动端与服务端共享距离计算和漂移过滤规则。Android 额外封装系统 LocationManager，轨迹先写入应用自己的 SQLite，恢复界面时批量读入运动档案。手机收到服务器保存确认，才清理对应本机待同步数据。

完成解压根目录的 `npm run setup` 和本目录的 `npm ci` 后，运行 `npm test` 可在 SQLite 上验证运动状态、跨重启保存、账户隔离及批次一致性。运行 `npm run bundle:check` 可验证 Android 和 iOS 的 JavaScript 与离线资源打包。锁屏、耗电和卫星定位精度以真机户外验收为准。
