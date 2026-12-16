"""剥离内置 LLM 回复里的 reasoning/think 内容（借鉴云宝 sanitizeAssistantVisibleContent）。

工作台默认引擎 OpenCode Zen DeepSeek V4 会把思考过程包在 <think>…</think> 里；
云宝走 ReasoningProxy 服务端过滤 + 客户端剥离双保险，工作台内置引擎原来完全没处理，
导致 `</think>` 泄漏进正文（用户实测："查开发机列表：</think>当前账户下没有开发机"）。

纯函数、零依赖，便于单测。覆盖三种泄漏形态：
1. 完整块 <think>…</think>（可多段、跨行）
2. 孤立 </think>（开标签在流式早期被吞）→ 取最后一个 </think> 之后的内容
3. 未闭合尾部 <think>…（流式中断，思考未结束）
"""

from __future__ import annotations

import re

_THINK_BLOCK = re.compile(r"<think(?:ing)?>.*?</think(?:ing)?>", re.DOTALL | re.IGNORECASE)
_CLOSE_TAG = re.compile(r"</think(?:ing)?>", re.IGNORECASE)
_TRAILING_OPEN = re.compile(r"<think(?:ing)?>.*$", re.DOTALL | re.IGNORECASE)


def strip_reasoning_content(text: str) -> str:
    """剥离 think/reasoning 标签及其内容，返回给用户可见的干净正文。"""
    if not text:
        return text
    lowered = text.lower()
    if "<think" not in lowered and "</think" not in lowered:
        return text
    # 1) 先去掉所有配对的完整块
    s = _THINK_BLOCK.sub("", text)
    # 2) 孤立 </think>（开标签被吞）：其之前全是 reasoning，取最后一个闭标签之后
    closes = list(_CLOSE_TAG.finditer(s))
    if closes:
        s = s[closes[-1].end():]
    # 3) 未闭合尾部 <think>…（流式中断）：整段丢弃
    s = _TRAILING_OPEN.sub("", s)
    return s.strip()
