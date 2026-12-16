/**
 * 天翼云「场景系统」前端注册表（port 自桌宠 CtyunScenario.swift）。
 *
 * 场景 = 一层轻量 system prompt 注入，让内置云宝助手按场景进入专业角色。
 * 引擎（哪个模型）⊥ 场景（注入哪套提示），两者正交——切场景不换引擎。
 *
 * 前端只持 id / 中文名 / 图标，**真正注入的 prompt 单源放后端**
 * （`services/orchestrator/src/main.py` 的 `SCENARIO_PROMPTS`），避免两处漂移。
 * 当前场景存 localStorage['ctyun_scenario']（输入栏选择器与云宝设置面板共用同键、双向互通）。
 */

export interface CtyunScenario {
  /** 与 Swift enum rawValue / 后端 SCENARIO_PROMPTS 键一致 */
  id: string;
  /** 中文显示名 */
  name: string;
  /** Yunbao semantic icon registry name */
  icon: string;
}

export const CTYUN_SCENARIOS: CtyunScenario[] = [
  { id: 'general', name: '通用', icon: 'forum' },
  { id: 'cloudNative', name: 'AI 云原生', icon: 'cloud' },
  { id: 'ops', name: '运维', icon: 'handyman' },
  { id: 'research', name: '科研', icon: 'science' },
  { id: 'agentDev', name: 'Agent 开发', icon: 'deployed_code' },
  { id: 'fde', name: 'Cloud FDE', icon: 'shield_check' },
];

export const SCENARIO_STORAGE_KEY = 'ctyun_scenario';

/** 读当前场景 id（默认 general；localStorage 不可用时兜底 general）。 */
export function getStoredScenario(): string {
  try {
    return localStorage.getItem(SCENARIO_STORAGE_KEY) || 'general';
  } catch {
    return 'general';
  }
}

/** 写当前场景 id 并广播，供其它已挂载的场景消费者（如设置面板）同步。 */
export function setStoredScenario(id: string): void {
  try {
    localStorage.setItem(SCENARIO_STORAGE_KEY, id);
    window.dispatchEvent(new CustomEvent('ctyun:scenario-changed', { detail: id }));
  } catch {
    /* localStorage 不可用时静默 */
  }
}

export function scenarioById(id: string): CtyunScenario {
  return CTYUN_SCENARIOS.find((s) => s.id === id) ?? CTYUN_SCENARIOS[0];
}
