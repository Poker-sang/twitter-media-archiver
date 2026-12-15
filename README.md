# Twitter Media Archiver

TypeScript + Playwright 的本地串行媒体采集工具。读取外部 YAML，逐个浏览指定用户的媒体页，将勾选的照片/视频保存到本地。不修改 Twitter Web Exporter v1.4.3 原版脚本，不需要油猴扩展或 C#。

## 运行

要求 Node.js 22+。Windows 优先使用已安装的 Microsoft Edge，并使用独立登录配置，不接管日常浏览器。

```powershell
cd C:\WorkSpace\twitter-media-archiver
npm install
npm run vendor:prepare
# 没有安装 Edge 时，才需要：npm run browser:install

npm start -- check
.\login.ps1
.\run.ps1
```

`login` 直接启动不带自动化/远程调试参数的普通独立浏览器。手动完成 X 登录后，先关闭该独立浏览器的全部窗口，再在终端按回车；程序随后短暂读取该配置并只保存 X 的登录状态。第三方账号登录不会在 Playwright 浏览器内进行。`run` 逐个处理用户。也可以编译后用 `node dist/cli.js run --config ...` 运行，不依赖 tsx。

默认读取外部配置 `D:\WebCrawler\config.yaml`，CLI 和 PowerShell 启动脚本使用同一路径。可以通过 CLI 的 `--config 路径` 或启动脚本的 `-Config 路径` 指定其他配置。

配置文件不会被编译进程序。登录凭据、独立浏览器配置和运行日志默认放在 `D:\WebCrawler\runtime\`（指定其他配置时放在该配置旁的 `runtime/`），不要上传或分享 session.json。当前源码目录不放实际用户配置。

## 配置

必需的顶层配置是 `outputs`，每组包含一个输出目录和对应的用户列表：

```yaml
outputs:
  - output: 'D:\TempExt'
    users:
      - username: 'example_user'
      - username: 'another_user'

  - output: 'E:\Photos'
    users:
      - username: 'photos_only'
        photos: true
        videos: false
```

按分组顺序依次处理，每个目录分别去重。同一用户可以放进不同输出组；同组用户名、输出目录不能重复。登录状态仍共用配置文件旁的 runtime。

- `username`：X 的 @用户名，必须用字符串，不是显示名或数字 user_id。例如主页链接 https://x.com/example_user 对应 username 为 example_user。
- `folder`：可选，目标目录下的用户子目录，默认 `[username]`。这是目录名，不影响文件名中的作者宏。
- `photos`：默认 false；`videos`：默认 true，含 animated_gif 视频。
- 两项都为 false 时完全跳过，不启动该用户任务。
- 可选顶层 `filename`：默认 `{screen_name}_{id}_{type}_{num}_{date}.{ext}`。
- 可选顶层 `stopAfterExisting`：连续遇到多少个本地已有媒体后停止采集，默认 5，正整数；遇到新媒体则重新计数。

文件名直接展开原版基本宏：`screen_name`、`name`、`id`、`type`、`num`、`index`、`date`、`time`、`ext`。其中 num 从 1 开始，index 从 0 开始，保留推文中的原始媒体位置；不会把混合推文中的第 2 个视频重新编号为 1。date/time 与原版一样使用运行机器的本地时区。尚不支持原版的任意对象属性路径宏。

filename 必须保留 id 和 num/index，以免文件覆盖；目录穿越和 Windows 非法路径会报错。配置中的未知字段会报错，避免拼错选项却悄悄使用默认值。

## 去重与停止

每个用户采用两个阶段：先从最新向旧采集完整个增量区间，所有勾选标签采集完成后关闭该用户浏览器页面，再合并照片/视频按发布时间从旧到新串行下载。采集失败时不会下载不完整的队列。

只用文件系统，没有本地索引数据库。开始处理一个用户时扫描该用户目录，记录非空正式文件；排除 .part/.tmp/.crdownload。由原版宏生成预计文件名，按完整路径精确匹配，无需从文件名反向解析正则。

按时间线顺序遇到连续 5 个不同且在任务开始时已经存在的所选媒体，就停止继续翻页。新媒体会清零计数，即使下载随后失败；同一媒体重复响应不重复计数，本次刚下载的文件也不计入已有连续数。

新版媒体页可能只显示当前类别的一个标签：视频为 `/media`，照片为 `/media?filter=photo`。程序按用户选择分别进入对应页面，并核对视频/照片接口类型，每个类别独立计算连续已有阈值；不因当前页未显示另一标签而跳过所选类别。旧版混合媒体页则只处理所选类型。

历史文件只有改名、日期时区不同或采用其他命名规则时，精确文件名去重可能失效；不做内容哈希或模糊匹配。非空历史文件被认为已有，不额外判断能否播放。连续已有是用户选择的增量停止策略，不保证补齐所有历史缺口。

## 采集与恢复

终端按保存目录、作者和阶段分层，显示作者序号及文件夹链接。采集阶段显示动态指示条；下载阶段用两行原地更新，分别显示加长的粗进度条、总进度，以及当前文件百分比、大小和传输速度。窄窗口自动缩短进度条，本轮结束后显示成功/失败用户数和耗时。每个文件完成不另起一行，只有阶段完成、重试或错误会保留提示。接口名、文件名和技术细节只写入配置文件旁的 `runtime/progress.log`。重定向输出时不输出动态进度；NO_COLOR 可关闭颜色。下载优先使用 HTTP_PROXY/HTTPS_PROXY 环境变量，否则自动读取 Windows 手动系统代理；PAC 自动代理暂需自行提供 HTTPS_PROXY。

- 原版脚本和 @require 依赖在页面启动前注入；GM 接口适配器独立于原版源码。
- 网络监听只识别媒体响应中的推文 ID、错误和结束标志；数据从原版解析后写入的临时浏览器 IndexedDB 读取。每个用户使用新浏览器上下文，关闭后不保留这份临时数据库。
- 视频选择最高 bitrate 的 MP4，图片使用原图 URL；不把 HLS 或封面图当成视频下载。
- 文件写到 `.part`，成功且通过可用的长度检查后再改名。下载中断会保留临时文件和 `.resume.tmp` 续传信息，自动重试或重新运行时通过 HTTP Range / If-Range 从已有字节继续，进度包含已下载部分，无需额外配置。服务器必须提供强 ETag 或 Last-Modified 用于验证文件版本；缺少版本标识、URL 改变、不支持范围请求或远端文件改变时，会安全地重新下载。旧版本遗留的临时文件没有续传信息，也会重新下载。续传信息不是数据库，完成后自动清理，且不计入已有文件去重。
- 失败有限次数退避重试；最终失败会停止该用户后续较新文件的下载，避免留下被新文件遮住的缺口；其他用户仍可继续，程序退出码为 1。
- 页面访问失败重试；60 秒无新增时等待并重新打开，最多重试 3 次。限流遵循可用的 Retry-After。
- 登录/验证跳转暂停并提示人工处理；不自动处理验证码。
- 只有明确接口结束或连续已有达到阈值才标记结束。不把无数据响应或停滞假报为抓完。
- 重新运行会重新采集增量区间，再依据现有文件跳过已下载内容，从最旧的未完成文件继续。没有新增数据库或持久化任务清单，不保存或重放分页游标。

## 验证与边界

```powershell
npm run build
npm test
```

测试覆盖用户开关、原版宏/原始序号、视频清晰度、去重计数、临时文件排除、下载落盘、真实浏览器中未修改脚本的 XHR 捕获、跨用户隔离，以及五个已有视频后的实际停止流程。浏览器测试使用本地拦截的模拟 X 页面，不连接真实账号。

已使用实际登录状态验证媒体接口捕获和视频下载；其余异常路径仍主要依赖模拟测试。X 页面标签、接口结构、登录检测或反自动化措施变化可能需要适配。原版只捕获 XHR，如果网站改用 fetch，检测不到落库时会报错，不会假报采集成功。

## 第三方来源

`vendor/twitter-web-exporter.user.js` 是 Greasy Fork 发布的 1.4.3 原文件；许可证见 `vendor/LICENSE.twitter-web-exporter`。源码依据：<https://github.com/prinsss/twitter-web-exporter/tree/v1.4.3>。

`vendor/dependencies.json` 记录原版 @require 的依赖 URL 和 SHA-256；注入前校验依赖缓存。src/media.ts 的媒体访问和命名逻辑依据原版 MIT 实现适配，原版解析脚本没有修改。


## 更新上游发布产物

```powershell
# 只下载候选版本和依赖，不改当前 vendor，可在采集期间执行。
.\update-upstream.ps1

# 采集结束后执行：重新获取发布版本、备份旧版、安装并跑兼容性测试。
.\update-upstream.ps1 -Apply
```

来源为 Greasy Fork 的正式发布脚本，不构建上游源码。脚本会更新 @require 依赖、记录 SHA-256 并检查 JS 语法。候选版本位于 work/upstream-updates；原版许可证从对应 GitHub tag 获取。

- 默认只准备候选文件，不替换当前运行产物。
- -Apply 检测到正在运行的采集 CLI 时会拒绝替换，不会关闭浏览器或终止任务。安装期间不要另行启动采集。
- 安装后使用模拟页面测试兼容性；失败自动恢复旧版，成功也保留 vendor-backups 中的旧版。
- 语法和模拟测试不能保证 X 实时接口兼容；上游新增依赖来源或结构不兼容时需要进一步适配。
- 不会修改用户 YAML、登录状态和媒体目录，也不会自动升级 npm 包或浏览器。

## 许可证

Copyright (c) 2026 Poker-sang

本项目的原创代码采用 [GNU 通用公共许可证第 3 版](LICENSE)（仅限第 3 版，`GPL-3.0-only`）。

[Twitter Web Exporter](vendor/LICENSE.twitter-web-exporter) 及其衍生部分保留原作者的 MIT 许可证声明。其他第三方组件各自遵循其原有许可证。
