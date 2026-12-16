# 在 Mac 上安装云宝

准备好 macOS 14+、Swift 6 和 [构建工具](BUILD_FROM_SOURCE.md#环境)。建议使用 Git 克隆，直接下载的 ZIP 缺少正式构建核对所需的提交信息。

## 先验证，再构建

从仓库根目录执行。以下命令不会替换已安装的 App。

```bash
corepack enable
corepack pnpm install --frozen-lockfile
uv sync --project services/orchestrator --extra dev --frozen --python 3.11
./scripts/verify.sh --source
./scripts/build-macos-app.sh
```

产物位于 `apps/desktop/src-tauri/target/release/bundle/macos/云宝工作台.app`。本地构建的签名用于这台 Mac 的检查。仓库没有提供经公证的通用安装包。

## 安装或替换

先让运行、后台命令、等待批准的任务和队列自然收尾，保存未发送内容和未保存的笔记。核对当前分支、版本和目标目录，关闭自行启动的测试副本。不要同时进行用户操作或在其他工作树安装。

```bash
./scripts/install-macos-app.sh
```

安装脚本将应用放在 `/Applications/云宝工作台.app`，桌宠随主应用安装。它会核对来源、签名、进程、服务健康和安装前后的数据。已有用户数据快照位于 `~/Library/Application Support/yunbao-workstation-backups/`。失败时先保存报错与恢复记录，不要反复安装或手动删除工作目录。

## 初次启动与复查

确认主窗口能打开，服务就绪，设置能读取模型列表。在测试项目里使用自己的模型连接。升级时检查原来选择的会话、草稿、附件、笔记和收藏，再从桌宠返回同一窗口。模型连通性和结果质量需要用已获授权的模型独立验证。

安装细节、数据保护和缓存边界见[构建与安装说明](BUILD_FROM_SOURCE.md#直接安装)。
