/**
 * 云宝形象画廊资源（port 自桌宠 Resources/forms/ + yunbao-face.png）。
 * 原形象 + 新的探索／交付形象，仍供设置与专家共用。
 * id / 顺序 / 名称忠于桌宠 CtyunForm.all（云宝 IP 规范），供头像设置里「选一个云宝形象作头像」。
 * Vite 把 png 默认导出解析成打包后的 URL 字符串，可直接 fetch→base64 存进 user_avatar。
 */
import base from './yunbao-face.png';
import f00 from './f_00.png';
import f01 from './f_01.png';
import f02 from './f_02.png';
import f03 from './f_03.png';
import f04 from './f_04.png';
import f05 from './f_05.png';
import f10 from './f_10.png';
import f11 from './f_11.png';
import f12 from './f_12.png';
import f21 from './f_21.png';

export interface YunbaoForm {
  id: string;
  /** 中文显示名（tooltip / a11y） */
  name: string;
  /** 打包后 png URL */
  src: string;
  /** Static normalization of this resource's transparent margin; no runtime pixel measurement. */
  artHeightScale?: number;
}

export const YUNBAO_FORMS: YunbaoForm[] = [
  { id: 'base', name: '基础云宝', src: base },
  { id: 'f_00', name: '工人云宝', src: f00, artHeightScale: 394 / 371 },
  { id: 'f_01', name: '律师云宝', src: f01 },
  { id: 'f_02', name: '宇航员云宝', src: f02, artHeightScale: 383 / 360 },
  { id: 'f_03', name: '探索云宝', src: f03, artHeightScale: 414 / 390 },
  { id: 'f_04', name: '云息云宝', src: f04, artHeightScale: 416 / 392 },
  { id: 'f_05', name: '交付云宝', src: f05, artHeightScale: 347 / 323 },
  { id: 'f_10', name: '艺术家云宝', src: f10, artHeightScale: 397 / 374 },
  { id: 'f_11', name: '医生云宝', src: f11 },
  { id: 'f_12', name: '老师云宝', src: f12, artHeightScale: 374 / 351 },
  { id: 'f_21', name: '经理云宝', src: f21, artHeightScale: 416 / 393 },
];

/** id → URL 速查（仿 services/brandLogos.ts registry）。 */
export const FORM_SRC: Record<string, string> = Object.fromEntries(
  YUNBAO_FORMS.map((f) => [f.id, f.src]),
);
