import {
  DIRECT_DIST_ICON_SIZES,
  G2IconGlyph,
  type G2IconName,
} from './G2IconGlyph';
import { G2Spinner, type G2SpinnerSize } from './G2Spinner';

// One semantic outlet. G2 names preserve intent and the 14 / 16 / 20 scale.
// Geometry and attribution come from the same licensed set in every build.
export const YUNBAO_G2_ICON_MAP = {
  "key-enter": "key-enter",
  "key-command": "key-command",
  "key-plus": "key-plus",
  "zoom_in": "zoom-in",
  "zoom_out": "zoom-out",
  "account_tree": "git-fork",
  "activity_circle": "monitoring",
  "add": "add",
  "add_circle": "add",
  "alternate_email": "at",
  "api": "plug",
  "archive": "archive",
  "arrow_back": "arrow-left",
  "arrow_forward": "arrow-right",
  "arrow_upward": "send",
  "attach_file": "attachment",
  "bolt": "bolt",
  "bookmark_add": "bookmark",
  "cancel": "close",
  "calendar-close": "calendar-close",
  "calendar-schedule": "calendar-schedule",
  "calendar-todo": "calendar-todo",
  "chat": "comment",
  "chat_bubble": "comment",
  "check": "check",
  "check_box": "checkbox",
  "check_box_outline_blank": "checkbox-empty",
  "check_circle": "circle-check",
  "circle-check-filled": "circle-check-filled",
  "circle-empty": "circle-empty",
  "circle": "circle",
  "chevron_left": "arrow-left",
  "chevron_right": "chevron-right",
  "cloud": "cloud",
  "close": "close",
  "clock": "clock",
  "code": "code",
  "coffee": "coffee",
  "construction": "tool",
  "create_new_folder": "folder-plus",
  "delete": "delete",
  "delete_sweep": "delete-sweep",
  "drag_indicator": "grip",
  "deploy": "rocket",
  "deployed_code": "rocket",
  "description": "file-text",
  "difference": "edit",
  "drive_file_move": "file-transfer",
  "edit": "pencil",
  "edit_document": "edit",
  "edit_note": "edit",
  "error": "warning",
  "eye": "eye",
  "eye-off": "eye-off",
  "extension": "puzzle",
  "flag": "flag",
  "open_in_new": "external-link",
  "public": "globe",
  "push_pin": "pin",
  "language": "globe",
  "reply": "reply",
  "figma_api_connect": "palette",
  "file": "file",
  "file_plus": "file-plus",
  "folder": "folder",
  "folder_open": "folder-open",
  "folder_search": "search",
  "folder_shared": "folder",
  "folder_special": "folder-closed",
  "folder_special_open": "folder",
  "glob": "glob",
  "fullscreen": "expand",
  "fullscreen_exit": "collapse",
  "fork_right": "git-fork",
  "forum": "forum",
  "front_hand": "hand",
  "gavel": "auction",
  "hand": "hand",
  "handyman": "tool",
  "help": "question",
  "help-circle": "question",
  "hub": "node-tree",
  "museum": "museum",
  "history": "history",
  "all_inclusive": "infinity",
  "approval": "auction",
  "arrow_downward": "arrow-down",
  "auto_awesome": "gen-title",
  "auto_fix_high": "gen-title",
  "content_copy": "copy",
  "download": "download",
  "expand_more": "chevron-down",
  "expand_less": "chevron-up",
  "format_bold": "bold",
  "format_italic": "italic",
  "format_list_bulleted": "list",
  "format_list_numbered": "list-ordered",
  "format_quote": "quote",
  "hourglass_top": "hourglass",
  "ink_highlighter": "highlighter",
  "more_horiz": "more",
  "rate_review": "comment",
  "refresh": "restart",
  "schedule": "clock",
  "panel_left_close": "left-panel",
  "panel_left_open": "left-panel-expand",
  "side_panel": "right-panel",
  "share": "node-tree",
  "strikethrough_s": "strikethrough",
  "swap_horiz": "swap",
  "upload": "upload",
  "image": "image",
  "info": "info",
  "insert_drive_file": "file",
  "keyboard_arrow_down": "chevron-down",
  "checklist": "todo",
  "label": "tag",
  "label_important": "warning",
  "layers": "stack",
  "link": "link",
  "mail": "mail",
  "list_tree": "node-tree",
  "list": "list",
  "tree-view": "node-tree",
  "view_list": "list",
  "layer_compress": "collapse",
  "light_mode": "light-mode",
  "lightbulb": "lightbulb",
  "newspaper": "newspaper",
  "lock": "lock",
  "markdown": "markdown",
  "map_pin": "map-pin",
  "message": "comment",
  "memory": "box",
  "mic": "mic",
  "monitoring": "monitoring",
  "remove": "minus",
  "movie": "film",
  "palette": "palette",
  "pause": "pause",
  "person": "user",
  "play_arrow": "play",
  "pencil": "pencil",
  "progress_activity": "circle",
  "quote": "quote",
  "restart_alt": "restart",
  "save": "save",
  "search": "search",
  "send": "send",
  "schema": "layout-grid",
  "sparkles": "task",
  "segment": "align-left",
  "call_split": "git-fork",
  "school": "school",
  "science": "flask",
  "settings": "setting",
  "summarize": "list",
  "shield_check": "shield-check",
  "smart_toy": "robot",
  "sprout": "seedling",
  "new_task": "add-conversation",
  "stop": "stop",
  "sync": "restart",
  "table_chart": "table",
  "target": "target",
  "terminal": "terminal",
  "title": "brackets",
  "thinking": "thinking",
  "tune": "sliders",
  "translate": "translate",
  "travel_explore": "globe",
  "upload_file": "upload",
  "undo": "undo",
  "sort": "sort",
  "verified_user": "shield-check",
  "visibility": "eye",
  "visibility_off": "eye-off",
  "volume_off": "volume-mute",
  "warning": "warning",
  "git-pull-request": "git-pull-request",
  "ac_unit": "snowflake",
  "alert-triangle": "warning",
  "file-pen-line": "edit",
  "shield-check": "shield-check",
} as const satisfies Record<string, G2IconName>;

export type YunbaoIconName = keyof typeof YUNBAO_G2_ICON_MAP;

export const YUNBAO_ICON_NAMES = Object.freeze(
  Object.keys(YUNBAO_G2_ICON_MAP) as YunbaoIconName[],
);

export function isLegacyIconMapped(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(YUNBAO_G2_ICON_MAP, name);
}

/** Resolve dynamic product metadata at the UI boundary without widening icon props to string. */
export function resolveYunbaoIconName(
  name: string | null | undefined,
  fallback: YunbaoIconName = 'help',
): YunbaoIconName {
  return name && isLegacyIconMapped(name) ? (name as YunbaoIconName) : fallback;
}

export type YunbaoIconRole = 'metadata' | 'control' | 'navigation' | 'empty';

const YUNBAO_ICON_SIZES: Readonly<Record<YunbaoIconRole, number>> = Object.freeze({
  metadata: DIRECT_DIST_ICON_SIZES.small,
  control: DIRECT_DIST_ICON_SIZES.medium,
  navigation: DIRECT_DIST_ICON_SIZES.medium,
  empty: DIRECT_DIST_ICON_SIZES.large,
});

export function yunbaoIconSize(role: YunbaoIconRole): number {
  return YUNBAO_ICON_SIZES[role];
}

export function YunbaoIcon({
  name,
  role = 'control',
  className = '',
  spin = false,
  label,
}: {
  name: YunbaoIconName;
  role?: YunbaoIconRole;
  className?: string;
  spin?: boolean;
  label?: string;
}) {
  const size = yunbaoIconSize(role);
  const isSpinner = name === 'progress_activity';
  const spinClass = !isSpinner && spin ? ' is-spinning' : '';
  const extraClass = className ? ` ${className}` : '';

  const commonProps = {
    'aria-hidden': label ? undefined : true,
    'aria-label': label,
    role: label ? 'img' : undefined,
    'data-icon-name': name,
    'data-icon-role': role,
    className: `yunbao-icon${spinClass}${extraClass}`,
  } as const;

  if (isSpinner) {
    const spinnerSize: G2SpinnerSize = role === 'metadata'
      ? 'sm'
      : role === 'empty'
        ? 'lg'
        : 'md';
    return (
      <G2Spinner
        {...commonProps}
        size={spinnerSize}
        label={label}
      />
    );
  }

  return (
    <G2IconGlyph
      {...commonProps}
      name={YUNBAO_G2_ICON_MAP[name]}
      size={size}
    />
  );
}
