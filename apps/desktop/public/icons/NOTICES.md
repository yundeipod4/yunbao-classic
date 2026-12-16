# 图标来源与维护

本地桌面端、安装包和公开源码使用相同的图形。应用渲染仓内两张静态表，无需读取其他应用或联机下载。

| 来源 | 用途 | 随包许可 |
| --- | --- | --- |
| [Lucide](https://lucide.dev/) · `lucide-static@0.577.0` | 操作、导航与少量代码类型 | [ISC 与 Feather MIT](./Lucide-LICENSE.txt) |
| [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) · `@iconify-json/material-icon-theme@1.2.78` | 代码语言标志 | [MIT](./Material-Icon-Theme-LICENSE.txt) |
| 云宝原创线条图形 | 局部动效和专用操作 | 见项目 MIT 许可 |

图形会按用途调整线宽、配色和分组，保留来源标记。语言和产品名仅用于识别相应工具，商标权归原权利人。

## 更新

日常构建直接使用已提交的 JSON。维护图标时，在项目外用 `npm pack` 获取表中两个指定版本，分别解包并核对完整性。第二个参数指向 Iconify 包中的 `icons.json`。从仓库根执行

```sh
services/orchestrator/.venv/bin/python scripts/import-ui-icons.py \
  /path/to/lucide/package /path/to/material/package/icons.json
```

检查 `uiIcons.json`、`markdownCodeIcons.json` 与许可的变更。用浅色、深色、键盘焦点和减少动态模式核对菜单、工具栏、消息动作和代码标题。
