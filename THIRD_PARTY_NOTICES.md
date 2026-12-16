# 代码、形象与第三方许可

云宝工作台经典版独立维护。请按目录和文件中保留的许可再分发，根目录的 MIT 许可不改变第三方的许可或商标权。

| 组成 | 来源与适配 | 许可与说明 |
| --- | --- | --- |
| 工作台与自有扩展 | 沿用 Clutch 的部分宿主、会话和工具能力。云宝维护产品界面、项目管理、笔记、博物馆及集成。 | [MIT，保留原版权声明](LICENSE) |
| 云宝形象 | 图标、服饰、桌宠图层、动作及展示图 | [品牌使用说明](BRAND.md)，允许随本项目使用与分发 |
| 桌面伴侣 | [HermesPet](https://github.com/basionwang-bot/HermesPet) 的独立修改版。云宝改接主窗口、任务、素材、设置和打包流程。 | [Apache 2.0](apps/desktop-pet/LICENSE) · [原作者及变更说明](apps/desktop-pet/NOTICE) |
| 科研计算 | 内置方法和采用的 `cli-kyzs` 源码 | [采用记录](services/orchestrator/src/builtin_skills/ctyun-research/ADOPTION.md) · [MIT](LICENSE) |
| 专家团队 | [Pragma](https://github.com/pqpo/pragma) 的固定 SDK 源码、差异补丁和本机接口 | [AGPL-3.0-only](vendor/pragma/LICENSE) · [NOTICE](vendor/pragma/NOTICE) · [商标](vendor/pragma/TRADEMARKS.md) |
| 导航与代码图标 | Lucide、Feather、Material Icon Theme、云宝自绘 | [版本、原始许可及生成方法](apps/desktop/public/icons/NOTICES.md) |
| 界面字体 | Schibsted Grotesk、Noto Sans SC、JetBrains Mono | [SIL OFL 1.1 与来源](apps/desktop/public/fonts/NOTICES.md) |

## 复现专家组件

[输入清单](vendor/pragma/UPSTREAM.json)记录 SDK 版本和补丁顺序。[上游源码归档](vendor/pragma/pragma-sdk-source.tar.gz)、[补丁目录](vendor/pragma/patches)、[适配代码](vendor/pragma/host)与[构建步骤](docs/BUILD_FROM_SOURCE.md#pragma-sdk-build)一起提供。使用对应提交构建，保留该版本的源码和修改说明。分发包含该组件的程序或提供相应网络服务时，请结合实际组合方式核对 [AGPL 第 5、6、13 条](vendor/pragma/LICENSE) 的适用要求。

## 依赖与分发

前端、服务端和宿主版本分别由 [pnpm](pnpm-lock.yaml)、[uv](services/orchestrator/uv.lock) 和 [Cargo](apps/desktop/src-tauri/Cargo.lock) 锁定。构建过程还会取得 Node.js 等运行依赖。若要分发自行生成的二进制，请针对该次构建核对完整的依赖清单、版权、通知和源码提供要求。本仓库的首发交付物为源码。

第三方产品名仅说明兼容或来源。仓库没有附带 Kimi 应用、官方 Web 资源包或个人模型账号。
