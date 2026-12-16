/**
 * 云宝定制（#71+Image#160）：窗口角色标记。
 *
 * ?notesWindow=1 = 笔记独立窗口（Tauri 第二窗口）——挂**完整 App** 但强制笔记视图，
 * 陪写对话/AI 帮写/问选段与主窗口笔记模式全链一致（v1 纯笔记壳被用户打回）。
 * 笔记窗口须闸掉的全局副作用（防双消费/双上报）统一读本标记：
 * 桌宠收件箱轮询（语音/拖文件会被双窗口抢）、窗口可见性上报（刘海门控以主窗口为准）。
 */
export const isNotesWindow = new URLSearchParams(window.location.search).has('notesWindow');
