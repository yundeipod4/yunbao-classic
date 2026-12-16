"""reasoning/think 剥离（借鉴云宝，修 </think> 泄漏）。"""

from __future__ import annotations

import pytest

from src.reasoning_filter import strip_reasoning_content


@pytest.mark.parametrize(
    "raw,expected",
    [
        # 完整块（单段/多段/跨行）
        ("答案<think>思考过程</think>正文", "答案正文"),
        ("<think>先想想</think>你好", "你好"),
        ("a<think>x</think>b<think>y</think>c", "abc"),
        ("<think>多行\n思考\n内容</think>结论", "结论"),
        # 孤立 </think>（用户实测场景：开标签被吞，前面全是 reasoning）
        ("先看看 cli-kyzs 的命令：</think>当前账户下没有开发机", "当前账户下没有开发机"),
        ("现在查各区规格来比价。</think>规格拉到了。", "规格拉到了。"),
        # 未闭合尾部（流式中断）
        ("这是答案<think>思考中还没说完…", "这是答案"),
        # 大小写 + thinking 变体
        ("答案<THINK>x</THINK>正文", "答案正文"),
        ("答案<thinking>x</thinking>正文", "答案正文"),
        # 无 think → 原样返回
        ("完全正常的一段回复。", "完全正常的一段回复。"),
        ("", ""),
    ],
)
def test_strip_reasoning(raw: str, expected: str) -> None:
    assert strip_reasoning_content(raw) == expected


def test_idempotent() -> None:
    once = strip_reasoning_content("答案<think>x</think>正文")
    assert strip_reasoning_content(once) == once
