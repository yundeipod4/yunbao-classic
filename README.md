# 云宝工作台

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="apps/desktop/src/assets/brand/yunbao-mark.png">
    <img src="docs/images/yunbao-hello.png" width="100" alt="桌面上的云宝挥手打招呼">
  </picture>
  <br>
  <strong>Yunbao Classic · 把一段对话做成一件可以接着办的事</strong>
</p>

<p align="center">
  <a href="#quickstart">本地运行</a>　·　
  <a href="#companion">桌面云宝</a>　·　
  <a href="docs/BUILD_FROM_SOURCE.md">构建应用</a>　·　
  <a href="CONTRIBUTING.md">参与开发</a>
</p>

云宝是一款以项目为单位的桌面 AI 工作台。你可以从一份材料开始，请专家分析，跟进执行过程，再从结论回到原话、工具结果和文件。

![左侧切换项目，中间保留对话，右侧查看任务脉络并定位原文](docs/images/yunbao-workspace.png)

<sub>工作台界面 · 使用仓库内的匿名简报样例。右侧的橙色支线标出了追加材料里尚未核实的数据口径。</sub>

## 试着完成一份简报

1. **选好工作目录。** 把三份方案放进同一项目，用 `@` 引用文件。先让云宝列出每项成本的原始出处。
2. **中途改变要求。** 假如受众变成了负责人，把“只保留两页，访谈数据单列”补充给当前任务。补充在模型或工具返回时接收。想单独做的事可以排到下一轮。
3. **找回当时的判断。** 在任务记录里切到「脉络」，点开支线，再定位到原对话。下次接手时，就能区分已经核实的事实和仍需确认的条件。

| 工作时 | 云宝提供的入口 |
| --- | --- |
| 需要专业判断 | 从专家集合选人，查看方法与适用范围。也可以组队，保留成员的交付和待确认事项。 |
| 想弄清一步做了什么 | 展开工具回执，查看调用结果、文件和变更。在侧聊里追问一处细节。 |
| 下次还要用这份材料 | 笔记支持 Markdown、插图和查找替换。博物馆可收藏任务记录、经验、网页与图片。 |

<a id="companion"></a>

## 桌面云宝

切到其他窗口，仍能看到云宝在读资料、编辑，还是等你确认。**双击云宝回到工作台，拖入文件补到草稿，右键打开专家、笔记或博物馆。** 材料由你核对后发送。

![云宝图鉴中的打字、思考、翻书、举牌和等待等原生动作](docs/images/yunbao-motion.png)

动作图鉴收录 **48 种动作与变化**。可以暂停查看细节，也能按桌面尺寸和深浅背景预览。耳机随头部动作，检修时安全帽与扳手各有自己的运动轨迹。系统减少动效或需要安静时，可在设置里调整桌宠。

<p align="center">
  <img src="docs/images/yunbao-island.png" width="580" alt="桌宠的刘海进度卡，含读取、执行、等待、结束、失败与停止状态">
</p>

刘海卡片和桌宠共用主任务状态。清单里的 **3/7** 只表示这一轮已完成三项。没有可核对的清单时，只显示阶段。批准操作始终留在主窗口。

[使用说明与设计](apps/desktop-pet/README.md)　·　[动作源码](apps/desktop-pet/Resources/pet/js/pixelbao.js)　·　[任务状态映射](apps/desktop-pet/Sources/WorkstationActivityProjection.swift)

<a id="quickstart"></a>

## 本地运行

桌面版面向 **macOS 14+**。先准备 Git、Node.js 22、Corepack、Python 3.11、[uv](https://docs.astral.sh/uv/) 和 [ripgrep](https://github.com/BurntSushi/ripgrep)。完整桌面版还需 [Rust](https://rustup.rs/) 与 Swift 6 开发工具。

```bash
git clone https://github.com/yundeipod4/yunbao-classic.git
cd yunbao-classic
corepack enable
corepack pnpm install --frozen-lockfile
uv sync --project services/orchestrator --extra dev --frozen --python 3.11
```

**先在浏览器里看看。** 从仓库根目录打开两个终端。第一个启动独立的数据目录和本机服务。

```bash
export YUNBAO_STORAGE_DIR="$PWD/.local-workspace"
export YUNBAO_USE_KEYCHAIN=0
cd services/orchestrator
uv run --frozen uvicorn src.main:app --host 127.0.0.1 --port 8124
```

第二个终端运行 `pnpm dev`，再打开 [127.0.0.1:3000](http://127.0.0.1:3000)。首次使用可选择一个空目录，在设置里配置你自己的模型连接。该目录已列入 Git 忽略项。无钥匙串模式只适合临时试用，**请勿在其中保存长期密钥**。只在本机运行这两个服务。

**使用完整桌面版。** 结束上面的开发进程后，按[构建说明](docs/BUILD_FROM_SOURCE.md)准备工具链。从干净的 Git 检出运行以下命令。

```bash
./scripts/verify.sh --source
./scripts/build-macos-app.sh
```

输出位于 `apps/desktop/src-tauri/target/release/bundle/macos/云宝工作台.app`。构建不会替换已安装版本。需要安装时先保存工作，再按[安装说明](docs/INSTALL.md)更新 `/Applications/云宝工作台.app`。桌宠已随包附带。

> 模型、联网工具与外部 CLI 可能向对应服务发送你选中的内容，并产生费用。开始前先核对项目授权、模型和执行权限。详见[数据与隐私](docs/DATA_AND_PRIVACY.md)。

## 代码从哪里读

| 目录 | 职责 |
| --- | --- |
| [apps/desktop](apps/desktop) | React 工作台、对话、卡片、编辑器和 Tauri 宿主 |
| [apps/desktop-pet](apps/desktop-pet) | Swift 桌宠、刘海卡片和动作图鉴 |
| [services/orchestrator](services/orchestrator) | Python 本机服务、会话、模型、工具和执行恢复 |
| [packages/shared-types](packages/shared-types) | 工作台与服务共用的类型定义 |
| [vendor/pragma](vendor/pragma) | 专家团队所用 SDK 的固定源码、补丁和本机适配 |
| [e2e](e2e) · [scripts](scripts) | 界面回归、构建、安装与数据保护检查 |

## 贡献与许可

欢迎提交可复现的问题和小范围改进。请先读[贡献指南](CONTRIBUTING.md)和[安全报告流程](SECURITY.md)。

云宝自有代码沿用 [MIT](LICENSE)。云宝形象保留品牌权，允许随本项目使用与分发，详见[品牌说明](BRAND.md)。桌宠上游、Pragma SDK、图标和字体各有许可，请在再分发前查看[第三方说明](THIRD_PARTY_NOTICES.md)。
