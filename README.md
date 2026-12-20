# 好运加速器双端源码

本仓库保存 2026-12-20 的 Android 与电脑端源码快照，包含当前工作树中的定制实现、测试、构建配置、资源以及本地修改的内核依赖。

## 源码目录

| 平台或组件 | 目录 | 当前版本或基线 |
| --- | --- | --- |
| Android 移动端 | [APP](APP) | 0.1.2 / versionCode 3 |
| Electron 电脑端 | [clash-party](clash-party) | 2.0.7 |
| 电脑端 Mihomo 当前源码 | [clash-party-validation/mihomo-src](clash-party-validation/mihomo-src) | 上游基线 af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0，包含本地修改 |

Android 工程内的 `core/vendor/mihomo`、`core/vendor/gvisor`、`core/vendor/luckycore` 及其 `third_party/sing-quic` 与 `core/go.mod` 中的本地 replace 配套。电脑端 LuckyCore 位于 `clash-party/cores/luckycore`，Windows 服务源码位于 `clash-party/services/windows`。

## 构建准备

Android 工程使用 JDK 17、Android SDK 36、NDK r28c 和 Gradle 9.1.0。Gradle wrapper 位于 `APP/gradlew` 与 `APP/gradlew.bat`。原生构建入口为 `APP/scripts/build_core.ps1`。该脚本读取 `clash-party-validation/go/bin/go.exe` 和 `APP/.tools/android-ndk-r28c` 中的本地工具链，这些工具不随源码提交。Gradle 的 SDK 路径和本机签名配置也需自行准备。

电脑端使用 `pnpm@11.8.0`，命令以 `clash-party/package.json` 为准。构建所需的 sidecar 和依赖由工程准备流程提供。`scripts/build-luckycore.mjs` 的固定 revision 检查需要匹配的上游 Git checkout。随库的 Mihomo 目录保存当前源文件，目录提交为普通源码文件，不含 `.git`。构建该核心时，应使用脚本要求的基线版本，核对其中的 `adapter/outbound/http.go` 和 `adapter/outbound/http_reader_test.go` 与上传源码一致，再按项目脚本运行。

各环境自行管理工具链、本机配置、个人订阅和签名身份。第三方源码的许可与上游说明保留在各自目录。

## 完整性清单

[SOURCE_MANIFEST.json](SOURCE_MANIFEST.json) 记录 3,651 个原始源码及工程输入文件的路径、字节数、Git 文件模式与 SHA-256。源码同步验收采用完整文件集合与远端 Git 对象的内容校验。构建和运行结果需要按各平台实际环境验证。
