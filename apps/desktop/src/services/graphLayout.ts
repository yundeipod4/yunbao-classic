/**
 * 云图布局（1:1 port 自云宝 NebulaSim.NebulaLayout.compute）。
 * 主题社区检测模型：无中心 / 无 mode 环，节点按共享关键词聚团，团心力导向 + golden-angle 螺旋填团。
 * 施工蓝图见 memory/rebuild-specs/nebulasim-algorithm-blueprint.md（含每个常量与力公式）。
 *
 * 旧的 GraphLayout（center + mode 环 + skeleton 螺旋）是错模型，已整体替换。
 */

export interface NebulaRow {
  id: string; // = run_id / conversationID
  title: string;
  preview: string;
  mode: string;
  updatedAt: number; // epoch 秒
  messageCount: number;
  openCount: number;
  keywords: string[]; // 上游已取 top-N 实词
  starred: boolean;
}

export interface NebulaDot {
  id: string;
  title: string;
  preview: string;
  mode: string;
  updatedAt: number;
  messageCount: number;
  x: number;
  y: number;
  radius: number;
  recency: number;
  salience: number;
  clusterIdx: number;
  starred: boolean;
  keywords: Set<string>;
}

export type NebulaLinkKind = 'topic' | 'handoff' | 'branch' | 'reference';

export interface NebulaInputLink {
  from: string;
  to: string;
  kind: NebulaLinkKind;
  weight: number;
}

/** 点间连线：a/b = dots 下标，w = 共享具体词数（连线强度）。 */
export interface NebulaLink {
  a: number;
  b: number;
  w: number;
  kind: NebulaLinkKind;
}

/** 团：label = 主题词（单点团为空），cx/cy = 质心，radius = 团半径，members = dots 下标。 */
export interface NebulaCluster {
  label: string;
  cx: number;
  cy: number;
  radius: number;
  members: number[];
}

export interface NebulaLayout {
  dots: NebulaDot[];
  links: NebulaLink[];
  clusters: NebulaCluster[];
}

export interface GraphInsets {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

const DEFAULT_INSETS: GraphInsets = { top: 76, left: 20, bottom: 36, right: 20 };

/** 新鲜度：45 天内 1.0→0.35（越新越亮越大）。updatedAtSec = 秒级时间戳。 */
export function recencyFactor(updatedAtSec: number): number {
  const days = Math.max(0, (Date.now() / 1000 - updatedAtSec) / 86400);
  return Math.max(0.35, 1 - days / 45);
}

/** 基础显著度 0~1：0.34·新鲜 + 0.20·深度(msgCount/20封顶) + 0.30·回访(openCount/3) + 0.16·成团。 */
export function nodeSalience(
  updatedAtSec: number,
  messageCount: number,
  openCount: number,
  inCluster: boolean,
): number {
  const rec = (recencyFactor(updatedAtSec) - 0.35) / 0.65;
  const depth = Math.min(1, messageCount / 20);
  const revisit = Math.min(1, openCount / 3);
  const cluster = inCluster ? 1 : 0;
  return Math.min(1, Math.max(0, 0.34 * rec + 0.2 * depth + 0.3 * revisit + 0.16 * cluster));
}

/** 节点半径（只看消息数，[4,12]）。 */
function dotRadius(messageCount: number): number {
  return Math.min(12, Math.max(4, 4 + messageCount * 0.35));
}

/** 加权标签传播社区检测（16 轮；平票取最小 label；无连线点独立成团）。 */
function detectCommunities(n: number, links: NebulaLink[]): number[] {
  const adj: Array<Array<[number, number]>> = Array.from({ length: n }, () => []);
  for (const l of links) {
    adj[l.a].push([l.b, l.w]);
    adj[l.b].push([l.a, l.w]);
  }
  const label = Array.from({ length: n }, (_, i) => i);
  for (let it = 0; it < 16; it += 1) {
    let changed = false;
    for (let i = 0; i < n; i += 1) {
      if (adj[i].length === 0) continue;
      const sc = new Map<number, number>();
      for (const [nb, w] of adj[i]) sc.set(label[nb], (sc.get(label[nb]) ?? 0) + w);
      let mx = -1;
      for (const v of sc.values()) if (v > mx) mx = v;
      const best: number[] = [];
      for (const [k, v] of sc) if (v === mx) best.push(k);
      if (best.includes(label[i])) continue;
      const chosen = Math.min(...best);
      if (chosen !== label[i]) {
        label[i] = chosen;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return label;
}

/** 团名：团内 freq 降 → 区分度(freq/df) 降 → 字典升；取「≥2词且≥6字 或 ≤3词」。 */
function clusterLabel(members: number[], rows: NebulaRow[], df: Map<string, number>): string {
  const freq = new Map<string, number>();
  for (const m of members) for (const k of rows[m].keywords) freq.set(k, (freq.get(k) ?? 0) + 1);
  const score = (k: string) => (freq.get(k) ?? 0) / Math.max(1, df.get(k) ?? 1);
  let pool = [...freq.keys()].filter((k) => (freq.get(k) ?? 0) >= 2);
  if (pool.length === 0) pool = [...freq.keys()];
  pool.sort((a, b) => {
    const fa = freq.get(a) ?? 0;
    const fb = freq.get(b) ?? 0;
    if (fa !== fb) return fb - fa;
    const sa = score(a);
    const sb = score(b);
    if (sa !== sb) return sb - sa;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const parts: string[] = [];
  let chars = 0;
  for (const k of pool) {
    parts.push(k);
    chars += [...k].length;
    if ((parts.length >= 2 && chars >= 6) || parts.length >= 3) break;
  }
  return parts.join(' ');
}

/**
 * NebulaLayout：从对话行算出玻璃珠位置 / 连线 / 团。
 * 主循环 340 轮 Jacobi（力累加后统一写），收尾 70 轮 Gauss-Seidel（直接改质心）。
 */
export function computeNebula(
  rows: NebulaRow[],
  width: number,
  height: number,
  insets: GraphInsets = DEFAULT_INSETS,
  inputLinks: readonly NebulaInputLink[] = [],
): NebulaLayout {
  const n = rows.length;
  if (n === 0) return { dots: [], links: [], clusters: [] };

  // Keywords still label topic communities, but the backend is the only edge
  // fact source. This prevents browser and sidecar thresholds from drifting.
  const kwSet = rows.map((r) => new Set(r.keywords));
  const df = new Map<string, number>();
  for (const s of kwSet) for (const k of s) df.set(k, (df.get(k) ?? 0) + 1);
  const genericCutoff = Math.max(4, Math.trunc(n * 0.3));
  const spec = kwSet.map((s) => new Set([...s].filter((k) => (df.get(k) ?? 0) <= genericCutoff)));
  const rowIndexById = new Map(rows.map((row, index) => [row.id, index]));
  const links: NebulaLink[] = inputLinks.flatMap((link) => {
    const a = rowIndexById.get(link.from);
    const b = rowIndexById.get(link.to);
    if (a === undefined || b === undefined || a === b) return [];
    return [{
      a,
      b,
      w: Math.max(1, Number.isFinite(link.weight) ? link.weight : 1),
      kind: link.kind,
    }];
  });
  const topicLinks = links.filter((link) => link.kind === 'topic');

  // ── 社区检测 → 团分组（≥2 成正式团；<2 各成空标签单点团） ──
  const comm = detectCommunities(n, topicLinks);
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i += 1) {
    const g = groups.get(comm[i]);
    if (g) g.push(i);
    else groups.set(comm[i], [i]);
  }
  const tmp: Array<{ label: string; members: number[] }> = [];
  const loose: number[] = [];
  for (const key of [...groups.keys()].sort((a, b) => a - b)) {
    const mem = groups.get(key)!;
    if (mem.length >= 2) tmp.push({ label: clusterLabel(mem, rows, df), members: mem });
    else loose.push(...mem);
  }
  for (const s of loose) tmp.push({ label: '', members: [s] });
  tmp.sort((a, b) =>
    a.members.length !== b.members.length
      ? b.members.length - a.members.length
      : a.label < b.label
        ? -1
        : a.label > b.label
          ? 1
          : 0,
  );

  const nC = tmp.length;
  const golden = Math.PI * (3 - Math.sqrt(5));
  const crArr = tmp.map((c) => Math.min(150, 34 + Math.sqrt(c.members.length) * 24));

  // 团间关联权重 = 跨团连线条数
  const clusterOfDot = new Array<number>(n).fill(0);
  tmp.forEach((cl, k) => cl.members.forEach((m) => (clusterOfDot[m] = k)));
  const w: number[][] = Array.from({ length: nC }, () => new Array<number>(nC).fill(0));
  for (const l of topicLinks) {
    const a = clusterOfDot[l.a];
    const b = clusterOfDot[l.b];
    if (a !== b) {
      w[a][b] += 1;
      w[b][a] += 1;
    }
  }

  // 安全区中心
  const scx = (insets.left + width - insets.right) / 2;
  const scy = (insets.top + height - insets.bottom) / 2;

  // 种子：等角圆周撒团心
  const cx = new Float64Array(nC);
  const cy = new Float64Array(nC);
  const seedR = Math.min(width, height) * 0.3;
  for (let k = 0; k < nC; k += 1) {
    const ang = (2 * Math.PI * k) / Math.max(1, nC) - Math.PI / 2;
    cx[k] = scx + Math.cos(ang) * seedR;
    cy[k] = scy + Math.sin(ang) * seedR;
  }

  // 主迭代 340 轮（Jacobi）
  const iters = 340;
  const dcx = new Float64Array(nC);
  const dcy = new Float64Array(nC);
  for (let it = 0; it < iters; it += 1) {
    const cool = Math.max(0.05, 1 - it / iters);
    dcx.fill(0);
    dcy.fill(0);
    for (let i = 0; i < nC; i += 1) {
      for (let j = i + 1; j < nC; j += 1) {
        let ddx = cx[i] - cx[j];
        let ddy = cy[i] - cy[j];
        let dist = Math.hypot(ddx, ddy);
        if (dist < 0.5) {
          ddx = ((i % 5) - 2) + 0.3;
          ddy = ((j % 7) - 3) + 0.3;
          dist = Math.hypot(ddx, ddy);
        }
        const ux = ddx / dist;
        const uy = ddy / dist;
        const minSep = crArr[i] + crArr[j] + 46;
        const rep = 95000 / (dist * dist);
        dcx[i] += ux * rep;
        dcy[i] += uy * rep;
        dcx[j] -= ux * rep;
        dcy[j] -= uy * rep;
        if (dist < minSep) {
          const push = (minSep - dist) * 0.5;
          dcx[i] += ux * push;
          dcy[i] += uy * push;
          dcx[j] -= ux * push;
          dcy[j] -= uy * push;
        }
        if (w[i][j] > 0) {
          const rest = minSep + 16;
          const att = (dist - rest) * 0.012 * Math.min(3, w[i][j]);
          dcx[i] -= ux * att;
          dcy[i] -= uy * att;
          dcx[j] += ux * att;
          dcy[j] += uy * att;
        }
      }
      dcx[i] += (scx - cx[i]) * 0.004;
      dcy[i] += (scy - cy[i]) * 0.004;
    }
    for (let k = 0; k < nC; k += 1) {
      let sx = dcx[k];
      let sy = dcy[k];
      const mag = Math.hypot(sx, sy);
      if (mag > 40) {
        sx = (sx / mag) * 40;
        sy = (sy / mag) * 40;
      }
      cx[k] += sx * cool;
      cy[k] += sy * cool;
    }
  }

  // 收尾硬分离 70 轮（Gauss-Seidel）+ 安全区夹取
  for (let it = 0; it < 70; it += 1) {
    for (let i = 0; i < nC; i += 1) {
      for (let j = i + 1; j < nC; j += 1) {
        let ddx = cx[i] - cx[j];
        let ddy = cy[i] - cy[j];
        let d = Math.hypot(ddx, ddy);
        if (d < 0.5) {
          ddx = ((i % 5) - 2) + 0.4;
          ddy = ((j % 7) - 3) + 0.4;
          d = Math.hypot(ddx, ddy);
        }
        const need = crArr[i] + crArr[j] + 28;
        if (d < need) {
          const push = (need - d) * 0.5;
          const ux = ddx / d;
          const uy = ddy / d;
          cx[i] += ux * push;
          cy[i] += uy * push;
          cx[j] -= ux * push;
          cy[j] -= uy * push;
        }
      }
    }
    for (let k = 0; k < nC; k += 1) {
      cx[k] = Math.min(width - insets.right - crArr[k] - 12, Math.max(insets.left + crArr[k] + 12, cx[k]));
      cy[k] = Math.min(height - insets.bottom - crArr[k] - 12, Math.max(insets.top + crArr[k] + 12, cy[k]));
    }
  }

  // 团内 golden-angle 螺旋 → base 位置
  const base = new Array<{ x: number; y: number }>(n);
  const clusters: NebulaCluster[] = [];
  tmp.forEach((cl, k) => {
    const cnt = cl.members.length;
    const cr = crArr[k];
    const hole = cl.label === '' ? 0 : 22;
    cl.members.forEach((di, j) => {
      const rr = cnt === 1 ? 0 : hole + (cr - hole) * (Math.sqrt(j + 0.5) / Math.sqrt(cnt));
      const a = j * golden;
      base[di] = { x: cx[k] + Math.cos(a) * rr, y: cy[k] + Math.sin(a) * rr };
    });
    clusters.push({ label: cl.label, cx: cx[k], cy: cy[k], radius: cr, members: cl.members });
  });

  // 组装 dots（radius 只看消息数；salience 的 inCluster = 所属团 ≥2 成员）
  // 顺序与 rows 一致，clusterIdx 供物理步进器分团用
  const dots: NebulaDot[] = rows.map((r, i) => {
    const inCluster = tmp[clusterOfDot[i]].members.length >= 2;
    return {
      id: r.id,
      title: r.title,
      preview: r.preview,
      mode: r.mode,
      updatedAt: r.updatedAt,
      messageCount: r.messageCount,
      x: base[i].x,
      y: base[i].y,
      radius: dotRadius(r.messageCount),
      recency: recencyFactor(r.updatedAt),
      salience: nodeSalience(r.updatedAt, r.messageCount, r.openCount, inCluster),
      clusterIdx: clusterOfDot[i],
      starred: r.starred,
      keywords: spec[i],
    };
  });

  return { dots, links, clusters };
}

/**
 * NebulaSim 实时物理（1:1 云宝 NebulaSim.step，让节点"活起来"持续漂移/呼吸）。
 * 团内弹簧 + 斥力 + 内聚到动态质心 + 归位团心 + 微呼吸 + 阻尼；跨团无力（团靠 home 锚定不散）。
 * 用 requestAnimationFrame 驱动：每帧 step(t)，读 px/py 渲染。索引与 layout.dots 一致。
 */
export class NebulaPhysics {
  readonly n: number;
  readonly px: Float64Array;
  readonly py: Float64Array;
  private readonly vx: Float64Array;
  private readonly vy: Float64Array;
  private readonly homeX: Float64Array;
  private readonly homeY: Float64Array;
  private readonly phase: Float64Array;
  private readonly members: number[][];
  private readonly W: number;
  private readonly H: number;
  private readonly insets: GraphInsets;
  private lastT = 0;

  constructor(layout: NebulaLayout, width: number, height: number, insets: GraphInsets = DEFAULT_INSETS) {
    const dots = layout.dots;
    this.n = dots.length;
    this.px = new Float64Array(this.n);
    this.py = new Float64Array(this.n);
    this.vx = new Float64Array(this.n);
    this.vy = new Float64Array(this.n);
    this.homeX = new Float64Array(this.n);
    this.homeY = new Float64Array(this.n);
    this.phase = new Float64Array(this.n);
    dots.forEach((d, i) => {
      this.px[i] = d.x;
      this.py[i] = d.y;
      this.homeX[i] = d.x;
      this.homeY[i] = d.y;
      this.phase[i] = i * 0.618 * Math.PI;
    });
    this.members = layout.clusters.map((c) => c.members);
    this.W = width;
    this.H = height;
    this.insets = insets;
  }

  /** 拖拽中的节点下标（位置由 dragTo 外部控制；松手保留末速度 → 惯性甩出，弹簧拽同团跟随）。 */
  private draggedIdx = -1;

  /** 拖拽协议（1:1 云宝 NebulaSim：拖点 v = target - p; p = target）。 */
  dragTo(i: number, x: number, y: number): void {
    if (i < 0 || i >= this.n) return;
    this.draggedIdx = i;
    this.vx[i] = x - this.px[i];
    this.vy[i] = y - this.py[i];
    this.px[i] = x;
    this.py[i] = y;
  }

  /** 松手：保留 dragTo 注入的速度 → 下一帧起自然惯性 + 阻尼衰减（"用力甩"）。 */
  release(): void {
    this.draggedIdx = -1;
  }

  /** 推进一帧。t = 秒；frozen = 悬停节点下标（冻结不漂，-1 无）。 */
  step(t: number, frozen = -1): void {
    const dt = Math.min(Math.max(t - this.lastT, 0), 0.033);
    this.lastT = t;
    if (dt <= 0) return;
    const f = dt * 60;
    const { px, py, vx, vy, homeX, homeY, phase, members } = this;

    for (const mem of members) {
      const cnt = mem.length;
      if (cnt === 0) continue;
      // 动态质心（含所有成员实时位置）
      let ccx = 0;
      let ccy = 0;
      for (const m of mem) {
        ccx += px[m];
        ccy += py[m];
      }
      ccx /= cnt;
      ccy /= cnt;
      for (const i of mem) {
        if (i === this.draggedIdx) continue; // 拖拽点：位置/速度由 dragTo 控制
        if (i === frozen) {
          vx[i] = 0;
          vy[i] = 0;
          continue;
        }
        let fx = (ccx - px[i]) * 0.022 + (homeX[i] - px[i]) * 0.0045;
        let fy = (ccy - py[i]) * 0.022 + (homeY[i] - py[i]) * 0.0045;
        fx += Math.sin(t * 0.32 + phase[i]) * 0.04;
        fy += Math.cos(t * 0.28 + phase[i] * 1.3) * 0.04;
        // 团内弹簧 + 斥力
        for (const j of mem) {
          if (j === i) continue;
          let dx = px[i] - px[j];
          let dy = py[i] - py[j];
          let d2 = dx * dx + dy * dy;
          if (d2 < 1) {
            dx = ((i % 5) - 2) + 0.3;
            dy = ((j % 5) - 2) + 0.3;
            d2 = dx * dx + dy * dy;
          }
          const d = Math.sqrt(d2);
          const ux = dx / d;
          const uy = dy / d;
          const spring = (d - 78) * 0.02;
          fx -= ux * spring;
          fy -= uy * spring;
          const rep = 4500 / d2;
          fx += ux * rep;
          fy += uy * rep;
        }
        vx[i] = Math.max(-16, Math.min(16, (vx[i] + fx) * 0.86));
        vy[i] = Math.max(-16, Math.min(16, (vy[i] + fy) * 0.86));
      }
    }

    // 积分 + 安全区夹取（撞边速度归零）
    const minX = this.insets.left + 8;
    const maxX = this.W - this.insets.right - 8;
    const minY = this.insets.top + 8;
    const maxY = this.H - this.insets.bottom - 8;
    for (let i = 0; i < this.n; i += 1) {
      if (i === frozen || i === this.draggedIdx) continue;
      px[i] += vx[i] * f;
      py[i] += vy[i] * f;
      if (px[i] < minX) {
        px[i] = minX;
        vx[i] = 0;
      } else if (px[i] > maxX) {
        px[i] = maxX;
        vx[i] = 0;
      }
      if (py[i] < minY) {
        py[i] = minY;
        vy[i] = 0;
      } else if (py[i] > maxY) {
        py[i] = maxY;
        vy[i] = 0;
      }
    }
  }
}
