# 云宝工作台技术架构

## 从一次请求读懂代码

1. 在 [React 工作台](../apps/desktop/src/App.tsx) 选择项目和会话。草稿中的文字、附件、模型和专家选择属于待提交内容。
2. [桌面宿主](../apps/desktop/src-tauri/src/lib.rs) 提供本机窗口、文件和服务生命周期。开发网页通过本机代理访问同一类服务接口。浏览器测试不能代替原生拖放和重开。
3. [Python 服务](../services/orchestrator/src/main.py) 接受请求、推送事件并保存状态。界面按稳定的消息、工具与轮次标识显示结果。阅读历史和打开原文不会自动执行任务。
4. 单专家与团队使用 [Pragma SDK](../vendor/pragma/README.md) 的固定源码与工作台适配。已接受任务的身份、批准和后续材料沿原任务恢复。切换新草稿中的角色不会改写旧任务。
5. [桌宠状态映射](../apps/desktop-pet/Sources/WorkstationActivityProjection.swift) 把同一任务的状态交给桌面形象与刘海。回到工作台、添加文件和语音输入仍交给原输入框。桌宠不会启动第二个任务执行器。

对外接口类型见 [shared-types](../packages/shared-types)。调试时先区分展示、持久化和真实执行，保护[个人数据](DATA_AND_PRIVACY.md)。复现构建见[构建说明](BUILD_FROM_SOURCE.md)。
