#!/bin/bash
# build.sh — Build the Yunbao Workstation embedded pet from repository sources.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

APP_NAME="CtyunPet"            # swift product / 可执行名 / CFBundleExecutable（= Package 产物名 CtyunPet，不随身份变）
APP_DISPLAY_NAME="${CTYUN_APP_DISPLAY_NAME:-云宝桌宠}"
BUNDLE_ID="${CTYUN_BUNDLE_ID:-com.ctyun.yunbao.companion}"
# ⚠️ 构建目录默认放 /tmp（非 iCloud）：项目在 ~/Desktop（开了 iCloud「桌面与文稿」同步），
# .build 放项目内会被 iCloud 不停同步 .o → 撞编译报 "input file … was modified during the build"
# （2026-06-13 根治）。可用 HERMES_BUILD_DIR 覆盖回项目内。详见 memory icloud_desktop_sync_build_race。
BUILD_DIR="${HERMES_BUILD_DIR:-/tmp/hermespet-build}"
APP_BUNDLE="${HERMESPET_APP_BUNDLE:-$SCRIPT_DIR/$APP_DISPLAY_NAME.app}"
ENTITLEMENTS="$SCRIPT_DIR/HermesPet.entitlements"

# Universal build 需要完整 Xcode（xcbuild）。如果当前 xcode-select 指向 CLT
# 而 Xcode.app 装在标准位置，临时通过 DEVELOPER_DIR 切过去，避免要求用户改全局
if ! [ -d "$(xcode-select -p)/SharedFrameworks/XCBuild.framework" ] \
   && [ -d "/Applications/Xcode.app/Contents/Developer" ]; then
    export DEVELOPER_DIR="/Applications/Xcode.app/Contents/Developer"
    echo "ℹ️  使用 Xcode.app 编译 universal（xcode-select 当前指向 CLT，缺 xcbuild）"
fi

# 构建架构：默认 universal（arm64 + x86_64），发版 / 直接跑 build.sh 用这个，Intel Mac 也能跑。
# 本地快速迭代可设 BUILD_ARCHS="arm64" 只编当前架构（install.sh 这么做，省掉 Intel 那遍 ≈ 一半时间）。
# 单架构不影响签名 / Hardened Runtime / entitlements 的本机复现（那些跟架构无关）。
BUILD_ARCHS="${BUILD_ARCHS:-arm64 x86_64}"
ARCH_FLAGS=""
for a in $BUILD_ARCHS; do ARCH_FLAGS="$ARCH_FLAGS --arch $a"; done

echo "🏗️  Building $APP_NAME ($BUILD_ARCHS) → $BUILD_DIR ..."
swift build -c release --disable-sandbox --scratch-path "$BUILD_DIR" $ARCH_FLAGS

echo "📦 Creating .app bundle..."
# ⚠️ 不要硬编码产物路径！不同 swift 版本 / arch 组合落点不同：
#   - 单 arch (--arch arm64) 这版 swift 落在 .build/arm64-apple-macosx/release/
#   - 多 arch 通用 二进制 落在 .build/apple/Products/Release/
# 硬编码 .build/apple/... 会在单 arch 时拷到**昨天残留的旧二进制**（曾导致改动整天没生效）。
# 用 --show-bin-path 拿当前这套 flag 的权威产物目录，最稳。
BIN_DIR="$(swift build -c release --disable-sandbox --scratch-path "$BUILD_DIR" $ARCH_FLAGS --show-bin-path 2>/dev/null)"
BINARY="$BIN_DIR/$APP_NAME"
# 兜底候选（--show-bin-path 万一为空时）：通用 二进制 路径 → 标准单 arch 路径
[ -f "$BINARY" ] || BINARY="$BUILD_DIR/apple/Products/Release/$APP_NAME"
[ -f "$BINARY" ] || BINARY="$BUILD_DIR/release/$APP_NAME"
echo "   使用产物: $BINARY"

# Clean previous bundle
rm -rf "$APP_BUNDLE"

# Create standard macOS app bundle structure
mkdir -p "$(dirname "$APP_BUNDLE")"
mkdir -p "$APP_BUNDLE/Contents/MacOS"
mkdir -p "$APP_BUNDLE/Contents/Resources"

# Copy binary
cp "$BINARY" "$APP_BUNDLE/Contents/MacOS/$APP_NAME"

# Copy Info.plist and apply app-specific values
cp "$SCRIPT_DIR/Info.plist" "$APP_BUNDLE/Contents/"
# ⭐ 用 $BUNDLE_ID / $APP_DISPLAY_NAME 覆盖 Info.plist（否则静态模板里的 com.ctyun.pet 会撞正式版）
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BUNDLE_ID" "$APP_BUNDLE/Contents/Info.plist" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string $BUNDLE_ID" "$APP_BUNDLE/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName $APP_DISPLAY_NAME" "$APP_BUNDLE/Contents/Info.plist" 2>/dev/null || true
echo "🆔 Info.plist bundle id = $BUNDLE_ID"

# Copy app icon (.icns) —— 需配合 Info.plist 里的 CFBundleIconFile = AppIcon
if [ -f "$SCRIPT_DIR/AppIcon.icns" ]; then
    cp "$SCRIPT_DIR/AppIcon.icns" "$APP_BUNDLE/Contents/Resources/AppIcon.icns"
    echo "🎨 已复制 AppIcon.icns"
fi

# Copy 云宝头像（灵动岛胶囊精灵用，Bundle.main.url(forResource:"yunbao-face") 加载）
if [ -f "$SCRIPT_DIR/Resources/yunbao-face.png" ]; then
    cp "$SCRIPT_DIR/Resources/yunbao-face.png" "$APP_BUNDLE/Contents/Resources/yunbao-face.png"
    echo "☁️  已复制云宝头像 yunbao-face.png"
fi

# === Bundle 云宝形象图（首启引导「选形象」用）===
# 服饰形态立绘与工作台选择器共用同一组资源（基础云宝复用根 Resources/yunbao-face.png，
# 不再有冗余的 forms/e_30.png —— OnboardingView.CtyunForm.base.imageName 已指向 yunbao-face）。
# 整目录拷进 .app/Contents/Resources/forms/，OnboardingView 的 FormPickerCard
# 用 Bundle.main.url(forResource:"<name>", withExtension:"png", subdirectory:"forms") 加载。
if [ -d "$SCRIPT_DIR/Resources/forms" ]; then
    rm -rf "$APP_BUNDLE/Contents/Resources/forms"
    cp -R "$SCRIPT_DIR/Resources/forms" "$APP_BUNDLE/Contents/Resources/forms"
    FORMS_FILE_COUNT="$(find "$APP_BUNDLE/Contents/Resources/forms" -type f -name '*.png' | wc -l | tr -d ' ')"
    echo "☁️  已复制云宝形象图 Resources/forms/ ($FORMS_FILE_COUNT 张)"
fi

# === Bundle 像素云宝桌宠 web 资产（CtyunPetOverlay 的 WKWebView 加载源）===
# 整个 Resources/pet/ 目录原样拷进 .app/Contents/Resources/pet/，保持相对结构：
#   pet/pet-host.html  +  pet/js/*.js  +  pet/assets/yunbao/*.png
# pet-host.html 内用相对路径 js/... 和 assets/yunbao/... 引用，结构不能变。
# CtyunPetOverlay 用 Bundle.main.url(forResource:"pet-host", withExtension:"html", subdirectory:"pet")
# loadFileURL + allowingReadAccessTo: pet 目录 → WKWebView 能读同目录下的 js/assets。
if [ -d "$SCRIPT_DIR/Resources/pet" ]; then
    rm -rf "$APP_BUNDLE/Contents/Resources/pet"
    cp -R "$SCRIPT_DIR/Resources/pet" "$APP_BUNDLE/Contents/Resources/pet"
    PET_FILE_COUNT="$(find "$APP_BUNDLE/Contents/Resources/pet" -type f | wc -l | tr -d ' ')"
    echo "☁️  已复制像素云宝桌宠资产 Resources/pet/ ($PET_FILE_COUNT 个文件)"
fi

# Only an explicitly standalone build can embed its own execution engine.
# Yunbao Classic routes every input gesture to the existing main composer.
if [ "$BUNDLE_ID" != "com.ctyun.yunbao.companion" ]; then
    OPENCODE_VENDOR_ROOT="$SCRIPT_DIR/Vendor/opencode"
    OPENCODE_VERSION="$(tr -d '[:space:]' < "$OPENCODE_VENDOR_ROOT/VERSION")"
    OPENCODE_ARCH="darwin-arm64"
    OPENCODE_VENDOR_DIR="$OPENCODE_VENDOR_ROOT/$OPENCODE_VERSION/$OPENCODE_ARCH"
    OPENCODE_BINARY="$OPENCODE_VENDOR_DIR/opencode"
    OPENCODE_SHA256_FILE="$OPENCODE_VENDOR_DIR/opencode.sha256"

    [ -x "$OPENCODE_BINARY" ] || {
        echo "❌ 缺少项目内固定引擎: $OPENCODE_BINARY"
        exit 1
    }
    [ -f "$OPENCODE_SHA256_FILE" ] || {
        echo "❌ 缺少项目内引擎校验文件: $OPENCODE_SHA256_FILE"
        exit 1
    }

    EXPECTED_OPENCODE_SHA256="$(awk '{print $1; exit}' "$OPENCODE_SHA256_FILE")"
    ACTUAL_OPENCODE_SHA256="$(shasum -a 256 "$OPENCODE_BINARY" | awk '{print $1}')"
    [ "$ACTUAL_OPENCODE_SHA256" = "$EXPECTED_OPENCODE_SHA256" ] || {
        echo "❌ 项目内引擎 SHA-256 不匹配"
        exit 1
    }

    ACTUAL_OPENCODE_VERSION="$("$OPENCODE_BINARY" --version | tr -d '[:space:]')"
    [ "$ACTUAL_OPENCODE_VERSION" = "$OPENCODE_VERSION" ] || {
        echo "❌ 项目内引擎版本不匹配: expected=$OPENCODE_VERSION actual=$ACTUAL_OPENCODE_VERSION"
        exit 1
    }

    OPENCODE_SIZE="$(du -h "$OPENCODE_BINARY" | cut -f1)"
    echo "📦 嵌入项目内固定 opencode $OPENCODE_VERSION ($OPENCODE_SIZE)"
    if ! cp -c "$OPENCODE_BINARY" "$APP_BUNDLE/Contents/Resources/opencode" 2>/dev/null; then
        rm -f "$APP_BUNDLE/Contents/Resources/opencode"
        cp "$OPENCODE_BINARY" "$APP_BUNDLE/Contents/Resources/opencode"
    fi
    chmod +x "$APP_BUNDLE/Contents/Resources/opencode"
    [ "$(shasum -a 256 "$APP_BUNDLE/Contents/Resources/opencode" | awk '{print $1}')" = "$EXPECTED_OPENCODE_SHA256" ] || {
        echo "❌ 打包后的 opencode SHA-256 不匹配"
        exit 1
    }
fi

# Create PkgInfo
echo "APPL????" > "$APP_BUNDLE/Contents/PkgInfo"

# 清理扩展属性（防止 codesign 报 "resource fork / Finder information not allowed"）
# 注意：Desktop 在 iCloud Drive 同步范围内时，.app 根目录会被自动加上
# com.apple.FinderInfo + com.apple.fileprovider.fpfs#P 这些 system 属性，
# 普通 `xattr -cr` 递归不会处理根 dir 的 system 属性。要显式 `find -exec xattr -c`
# 把每个文件单独清，再补 -d 删根目录的 system 属性。
find "$APP_BUNDLE" -exec xattr -c {} + 2>/dev/null || true
xattr -d com.apple.FinderInfo "$APP_BUNDLE" 2>/dev/null || true
xattr -d "com.apple.fileprovider.fpfs#P" "$APP_BUNDLE" 2>/dev/null || true

# 用 Developer ID（优先）/ Apple Development 证书签名 + Hardened Runtime + entitlements。
# 关键：跟分发版（make-dmg.sh）签名方式完全一致，让"本地装的 == 用户下载的"，
# 把麦克风那类"本地好好的、发出去才坏"的 Hardened Runtime 权限坑在本机就暴露出来。
# 这样既保持 TCC 权限稳定（证书 TeamID 不变），又能提前发现缺 entitlement。
# 没有可用证书时退回 ad-hoc（不开 Hardened Runtime）。
SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null \
    | awk -F\" '/Developer ID Application/{print $2; exit}')"
if [ -z "$SIGN_IDENTITY" ]; then
    SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null \
        | awk -F\" '/Apple Development/{print $2; exit}')"
fi
if [ -n "$SIGN_IDENTITY" ]; then
    echo "🔐 证书签名（Hardened Runtime + entitlements）: $SIGN_IDENTITY"
    # Desktop 在 iCloud 同步范围时，fileproviderd 会每隔几百毫秒往 .app 根目录写回
    # com.apple.FinderInfo / com.apple.fileprovider.fpfs#P → codesign 报
    # "resource fork ... detritus not allowed"。必须"清完 xattr 立刻签"，中间不能插耗时操作，
    # 否则 daemon 趁机写回。所以用单条 --deep 一次性签内嵌 opencode + 主 app
    # （--deep 会把同一份 entitlements 一并套到 opencode，而 opencode 本就需要 JIT 那几条，正合适）。
    # 最多重试 3 次抢在 daemon 写回前完成。本地构建用 --timestamp=none，离线也不卡。
    sign_ok=0
    for attempt in 1 2 3; do
        find "$APP_BUNDLE" -exec xattr -c {} + 2>/dev/null || true
        xattr -d com.apple.FinderInfo "$APP_BUNDLE" 2>/dev/null || true
        xattr -d "com.apple.fileprovider.fpfs#P" "$APP_BUNDLE" 2>/dev/null || true
        if codesign --force --deep --options runtime --timestamp=none --entitlements "$ENTITLEMENTS" \
               --sign "$SIGN_IDENTITY" "$APP_BUNDLE" 2>/dev/null; then
            sign_ok=1
            break
        fi
        sleep 0.2
    done
    if [ $sign_ok -eq 0 ]; then
        echo "❌ codesign 失败（iCloud daemon 反复写回 xattr？）"
        exit 1
    fi
else
    # 没有 Apple 证书 → 找本地自签名证书(ctyun-pet-dev)给 TCC 一个**稳定身份**：
    # 自签名证书 codesign 能用(无需信任/sudo)，重编时签名身份不变 → TCC 认 (身份+BundleID)、
    # 不再每次重编都把它当新 app 重弹权限(麦克风/截屏/辅助功能)。比 ad-hoc(指纹每次变)严格更好。
    # 不开 Hardened Runtime——自签名证书授不了 JIT 等受限 entitlement(opencode bun runtime 需要)，
    # 不开就跟 ad-hoc 一样自由、只是多了个稳定身份。仍属"未识别开发者"，首次打开右键→打开一次即可。
    SELF_SIGNED="$(security find-identity -p codesigning 2>/dev/null \
        | awk -F\" '/ctyun-pet-dev/{print $2; exit}')"
    if [ -n "$SELF_SIGNED" ]; then
        echo "🔏 本地自签名证书签名（稳定身份，重编不再重弹权限）: $SELF_SIGNED"
        find "$APP_BUNDLE" -exec xattr -c {} + 2>/dev/null || true
        if ! codesign --force --deep --sign "$SELF_SIGNED" "$APP_BUNDLE" 2>/dev/null; then
            echo "⚠️ 自签名签名失败，退回 ad-hoc"
            codesign --force --deep --sign - "$APP_BUNDLE" 2>/dev/null || true
        fi
    else
        echo "🔐 未找到可用证书，退回到 ad-hoc 签名（不开 Hardened Runtime；每次构建后可能需重新授权）"
        echo "   提示：建个自签名证书可让重编不再重弹权限 —— 见 README 或问 Claude「签名」"
        codesign --force --deep --sign - "$APP_BUNDLE" 2>/dev/null || true
    fi
fi

# 工作台构建默认只产出待嵌入 bundle，不再旁路安装第二个桌宠应用。
# 只有维护独立桌宠时显式设置 HERMESPET_INSTALL_STANDALONE=1，才复制到
# HERMESPET_INSTALL_DIR；云宝工作台正式交付始终由仓库根目录安装脚本完成。
INSTALL_DIR="${HERMESPET_INSTALL_DIR:-$HOME/Applications}"
INSTALLED_APP="$INSTALL_DIR/$APP_DISPLAY_NAME.app"
INSTALL_STANDALONE="${HERMESPET_INSTALL_STANDALONE:-0}"
if [ "${HERMESPET_SKIP_INSTALL_COPY:-0}" = "1" ]; then
    INSTALL_STANDALONE=0
fi
if [ "$INSTALL_STANDALONE" = "1" ]; then
    mkdir -p "$INSTALL_DIR"
    rm -rf "$INSTALLED_APP"
    cp -R "$APP_BUNDLE" "$INSTALLED_APP"
fi
echo ""
echo "✅ 构建完成: $APP_BUNDLE"
if [ "$INSTALL_STANDALONE" = "1" ]; then
    echo "📦 已安装到（请从这里运行，勿在 ~/Documents 下双击）: $INSTALLED_APP"
else
    echo "📦 仅生成仓库内嵌入产物；未创建独立桌宠安装副本"
fi
echo ""
if [ "$INSTALL_STANDALONE" = "1" ]; then
    echo "使用方法:"
    echo "  open \"$INSTALLED_APP\"   （首次可能需右键 → 打开 绕过 Gatekeeper）"
fi
echo ""
if [ -n "$SIGN_IDENTITY" ]; then
    echo "🔐 已用 Apple 证书签名（Hardened Runtime）：TCC 权限永久稳定。"
elif security find-identity -p codesigning 2>/dev/null | grep -qi ctyun-pet-dev; then
    echo "🔏 已用自签名证书 ctyun-pet-dev：身份固定，**重编后不再重弹权限**（首次仍需右键→打开一次绕过 Gatekeeper）。"
else
    echo "⚠️  ad-hoc 签名：每次重编指纹都变，会重弹一次权限。建个自签名证书可免（问 Claude「签名」）。"
fi
