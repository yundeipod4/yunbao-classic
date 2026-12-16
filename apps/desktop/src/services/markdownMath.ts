/** Kimi Web 2.1.1 inline-math lexical rules, adapted to the existing React
 * renderer. No MarkdownIt/Vue runtime. Native parity is exercised against dist. */
type InlineMatch = { content: string; end: number };
type InlineMatcher = (pos: number, lastEnd?: number) => InlineMatch | null;

function isEscaped(e: string, t: number) {
  let n = 0,
    i = t - 1;
  for (; i >= 0 && e[i] === "\\";) n++, i--;
  return n % 2 === 1;
}
const WHITE_SPACE = /\s/,
  DIGIT = /\p{Nd}/u;
function codePointAt(e: string, t: number) {
  const n = e.codePointAt(t);
  return n === void 0 ? void 0 : String.fromCodePoint(n);
}
function previousCodePoint(e: string, t: number) {
  if (t <= 0) return;
  const n = e.charCodeAt(t - 1),
    i = n >= 56320 && n <= 57343 && t > 1 ? t - 2 : t - 1,
    o = e.codePointAt(i);
  return o === void 0 ? void 0 : String.fromCodePoint(o);
}
function isWhitespace(e: string | undefined) {
  return e !== void 0 && WHITE_SPACE.test(e);
}
function isDigit(e: string | undefined) {
  return e !== void 0 && DIGIT.test(e);
}
function startsWithNumber(e: string, t: number) {
  const n = e[t + 1];
  return isDigit(codePointAt(e, t + 1)) ? !0 : (n === "-" || n === "+" || n === "." || n === "−" || n === "＋" || n === "－") && isDigit(codePointAt(e, t + 2));
}
function isUppercaseAscii(e: string | undefined) {
  return e !== void 0 && e >= "A" && e <= "Z";
}
const CURRENCY_CODES = new RegExp(String.raw`^(?:AED|AFN|ALL|AMD|ANG|AOA|ARS|AUD|AWG|AZN|BAM|BBD|BDT|BGN|BHD|BIF|BMD|BND|BOB|BRL|BSD|BTN|BWP|BYN|BZD|CAD|CDF|CHF|CLF|CLP|CNY|COP|CRC|CUC|CUP|CVE|CZK|DJF|DKK|DOP|DZD|EGP|ERN|ETB|EUR|FJD|FKP|GBP|GEL|GHS|GIP|GMD|GNF|GTQ|GYD|HKD|HNL|HRK|HTG|HUF|IDR|ILS|INR|IQD|IRR|ISK|JMD|JOD|JPY|KES|KGS|KHR|KMF|KPW|KRW|KWD|KYD|KZT|LAK|LBP|LKR|LRD|LSL|LYD|MAD|MDL|MGA|MKD|MMK|MNT|MOP|MRU|MUR|MVR|MWK|MXN|MYR|MZN|NAD|NGN|NIO|NOK|NPR|NZD|OMR|PAB|PEN|PGK|PHP|PKR|PLN|PYG|QAR|RON|RSD|RUB|RWF|SAR|SBD|SCR|SDG|SEK|SGD|SHP|SLE|SLL|SOS|SRD|SSP|STN|SVC|SYP|SZL|THB|TJS|TMT|TND|TOP|TRY|TTD|TWD|TZS|UAH|UGX|USD|UYU|UZS|VED|VES|VND|VUV|WST|XAF|XCD|XOF|XPF|YER|ZAR|ZMW|ZWL|HK|US|SG|AU|CA|NZ|NT|TW|RMB|MEX|TT|BZ|EU|UK)$`);
function hasCurrencyPrefix(e: string, t: number) {
  if (!isUppercaseAscii(e[t - 1])) return !1;
  let n = t - 1;
  for (; n > 0 && isUppercaseAscii(e[n - 1]);) n--;
  return CURRENCY_CODES.test(e.slice(n, t)) || isDigit(codePointAt(e, t + 1)) ? !0 : t - n <= 2 && !/[\p{L}\p{Nd}]/u.test(e[n - 1] ?? "") && !/\p{L}/u.test(codePointAt(e, t + 1) ?? "");
}
function endsWithCurrency(e: string, t: number) {
  if (!isUppercaseAscii(e[t - 1])) return !1;
  let n = t - 1;
  for (; n > 0 && isUppercaseAscii(e[n - 1]);) n--;
  return CURRENCY_CODES.test(e.slice(n, t)) ? !0 : t - n <= 2 && !/[\p{L}\p{Nd}]/u.test(e[n - 1] ?? "");
}
const SIGNED_NUMBER_SEPARATOR = /^[-–—,，、;；:：~～(（[【/／]$/;
function isSignedNumberAfterSeparator(e: string, t: number) {
  const n = e[t + 1];
  if (n !== "-" && n !== "+" && n !== "." || !isDigit(codePointAt(e, t + 2))) return !1;
  const i = e[t - 1];
  return i !== void 0 && SIGNED_NUMBER_SEPARATOR.test(i);
}
function isNumberList(e: string){const t=String.raw`[、,，;；:：~～\-–—至到/／\s（）()=*×＝]|和|跟|与|及|或|and|or`;let n=e.replace(new RegExp(String.raw`^(?:${t})+`,"u"),"");for(;;){const c=n.replace(new RegExp(String.raw`^\p{L}+(?:${t})+`,"u"),"").replace(/^[\p{L}][\p{L} ]*(?=\p{Nd})/u,"");if(c===n)break;n=c}if(!/\p{Nd}/u.test(n))return!1;const i=1,o=2,s=4,r=8,a=16,l=new Uint8Array(n.length+1);l[0]=i;for(let c=0;c<n.length;){const u=codePointAt(n,c)!,d=c+u.length,f=l[c],h=isDigit(u),m=/\p{L}/u.test(u);if((f&(i|s|a))!==0&&h&&(l[d]|=o),(f&(i|a))!==0&&(u==="-"||u==="+")&&(l[d]|=s),(f&o)!==0&&(h||",.'’".includes(u))&&(l[d]|=o),(f&(o|r))!==0&&m&&(l[d]|=r),(f&(o|r|a))!==0){/[、,，;；:：~～\-–—至到/／\s（）()=*×＝和跟与及或]/u.test(u)&&(l[d]|=a);for(const g of["and","or"])n.startsWith(g,c)&&(l[c+g.length]|=a)}c=d}return(l[n.length]&(o|r))!==0}
const NO_POSITION = -1,
  IGNORED_DOLLAR = 1,
  NON_CLOSING_DOLLAR = 2,
  CLOSING_DOLLAR = 3;
export function createInlineMathMatcher(e: string): InlineMatcher {
  const t = e.length,
    n = new Uint8Array(t),
    i = new Int32Array(t + 1).fill(NO_POSITION),
    o = new Int32Array(t + 1),
    s = new Int32Array(t + 1),
    r: [number, number][] = [],
    l: [number, number][] = [];
  {
    const z: [number, number][] = [];
    for (let ne = 0; ne < t; ne++) if (e[ne] === "`") {
      if (isEscaped(e, ne)) continue;
      let G = ne + 1;
      for (; G < t && e[G] === "`";) G++;
      z.push([ne, G]), ne = G - 1;
    }
    const W: Map<number, number[]> = new Map();
    for (let ne = 0; ne < z.length; ne++) {
      const G = z[ne]![1] - z[ne]![0],
        te = W.get(G);
      te ? te.push(ne) : W.set(G, [ne]);
    }
    const $: Map<number, number> = new Map();
    let K = 0;
    for (; K < z.length;) {
      const [ne, G] = z[K]!,
        te = G - ne,
        le = W.get(te)!;
      let ie = $.get(te) ?? 0;
      for (; ie < le.length && le[ie]! <= K;) ie++;
      $.set(te, ie), ie < le.length ? (l.push([ne, z[le[ie]!]![1]]), K = le[ie]! + 1) : K++;
    }
  }
  let a = 0;
  const u = (z: number) => {
      for (; a < l.length && z >= (l[a]?.[1] ?? 0);) a++;
      const W = l[a];
      return W !== void 0 && z >= W[0];
    },
    c = new Set(' 	\n\r)。，、；：！？"<>`「」『』【】〔〕（）*—–“”‘’'),
    d: number[] = [];
  for (const z of e.matchAll(/\b(?:https?:\/\/|ftp:\/\/|mailto:|www\.)/gi)) d.push(z.index);
  for (const z of e.matchAll(/\b(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|[\w-]+(?:\.[\w-]+)*\.[a-zA-Z]{2,})(?=(?:\/|\?|:\d))/gi)) d.push(z.index);
  for (const z of e.matchAll(/(?:\.{1,2})?\/[\p{L}\p{Nd}._-]+(?:\/[\p{L}\p{Nd}._-]*)*\?/gu)) (z.index === 0 || !/[\w~/.-]/.test(e[z.index - 1]!)) && d.push(z.index);
  d.sort((z, W) => z - W);
  let f = -1;
  for (const z of d) {
    if (z < f) continue;
    let W = z,
      $ = 0,
      K = 0,
      ne = 0;
    for (; W < t;) {
      const G = e[W]!;
      if (G === "(") $++;else if (G === ")") {
        if ($ === 0) break;
        $--;
      } else if (G === "[") K++;else if (G === "]") {
        if (K === 0) break;
        K--;
      } else if (G === "{") ne++;else if (G === "}") {
        if (ne === 0) break;
        ne--;
      } else {
        if (c.has(G)) break;
        if ((G === "," || G === ";" || G === "!" || G === "?") && !/[A-Za-z0-9$]/.test(e[W + 1] ?? "")) break;
        if (G === ":" && K === 0 && W > z + 7 && !/[\w/?#@~.+&=%-]/.test(e[W + 1] ?? "")) break;
      }
      W++;
    }
    r.push([z, W]), f = W;
  }
  const h: [number, number][] = [];
  for (let z = 0; z < t; z++) {
    if (e[z] !== "<" || e[z + 1] === void 0 || !/[a-zA-Z/]/.test(e[z + 1]!)) continue;
    let W = z + 1;
    const $ = e[W] === "/";
    $ && W++;
    const K = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(e.slice(W));
    if (!K) continue;
    W += K[0].length;
    const ne = e[W];
    if (ne === void 0 || !/[\s/>]/.test(ne)) continue;
    let G = W,
      te = NO_POSITION,
      le = NO_POSITION;
    for (; G < t;) {
      const ie = e[G]!;
      if (ie === ">") {
        le = G;
        break;
      }
      if (!$ && ie === "/" && e[G + 1] === ">") {
        le = G + 1;
        break;
      }
      if (!/\s/.test(ie)) {
        te = G;
        break;
      }
      for (; G < t && /\s/.test(e[G]!);) G++;
      const _e = e[G];
      if (_e === void 0) break;
      if (_e === ">") {
        le = G;
        break;
      }
      if ($) {
        te = G;
        break;
      }
      if (_e === "/" && e[G + 1] === ">") {
        le = G + 1;
        break;
      }
      const Z = /^[a-zA-Z_:][\w:.-]*/.exec(e.slice(G));
      if (!Z) {
        te = G;
        break;
      }
      G += Z[0].length;
      let se = G;
      for (; se < t && /\s/.test(e[se]!);) se++;
      if (e[se] === "=") {
        for (se++; se < t && /\s/.test(e[se]!);) se++;
        const he = e[se];
        if (he === '"' || he === "'") {
          const Y = e.indexOf(he, se + 1);
          if (Y === -1) {
            te = se;
            break;
          }
          G = Y + 1;
        } else {
          const Y = /^[^\s"'=<>`]+/.exec(e.slice(se));
          if (!Y) {
            te = se;
            break;
          }
          G = se + Y[0].length;
        }
      }
    }
    if (le !== NO_POSITION) h.push([z, le + 1]), z = le;else if (te !== NO_POSITION) {
      const ie = e.indexOf("<", z + 1);
      z = (ie !== -1 && ie < te ? ie : te) - 1;
    } else break;
  }
  let m = !0,
    g = !0,
    y = !0,
    k = !0;
  for (let z = 0; z < t; z++) {
    if (e[z] !== "<") continue;
    const W = e[z + 1];
    let $ = !1;
    if (W === "?" && g) {
      const te = e.indexOf("?>", z + 2);
      te === -1 ? g = !1 : (h.push([z, te + 2]), z = te + 1, $ = !0);
    } else if (W === "!") {
      if (e[z + 2] === "-" && e[z + 3] === "-") {
        if (m) {
          const te = e.indexOf("-->", z + 4);
          te === -1 ? m = !1 : (h.push([z, te + 3]), z = te + 2, $ = !0);
        }
      } else if (e.startsWith("[CDATA[", z + 2)) {
        if (y) {
          const te = e.indexOf("]]>", z + 9);
          te === -1 ? y = !1 : (h.push([z, te + 3]), z = te + 2, $ = !0);
        }
      } else if (k && /[A-Z]/.test(e[z + 2] ?? "")) {
        const te = e.indexOf(">", z + 3);
        te === -1 ? k = !1 : (h.push([z, te + 1]), z = te, $ = !0);
      }
    }
    if ($) continue;
    if (W !== void 0 && /[a-zA-Z]/.test(W)) {
      const te = /^[a-zA-Z][a-zA-Z0-9+.-]{1,31}:/.exec(e.slice(z + 1));
      if (te) {
        let le = z + 1 + te[0].length;
        for (; le < t && e[le] !== ">" && e[le] !== "<" && !/\s/.test(e[le]!);) le++;
        if (e[le] === ">") {
          h.push([z, le + 1]), z = le;
          continue;
        }
      }
    }
    if (W === void 0 || !/[\w.!#$%&'*+/=?^`{|}~-]/.test(W)) continue;
    let K = z + 1;
    for (; K < t && /[\w.!#$%&'*+/=?^`{|}~-]/.test(e[K]!);) K++;
    if (e[K] !== "@") continue;
    K++;
    const ne = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?/;
    let G = ne.exec(e.slice(K));
    if (G) {
      for (K += G[0].length; e[K] === "." && (G = ne.exec(e.slice(K + 1)), !!G);) K += 1 + G[0].length;
      e[K] === ">" && (h.push([z, K + 1]), z = K);
    }
  }
  h.sort((z, W) => z[0] - W[0]);
  const v: [number, number][] = [];
  for (const [z, W] of h) {
    const $ = v[v.length - 1];
    $ && z <= $[1] ? $[1] = Math.max($[1], W) : v.push([z, W]);
  }
  r.push(...v);
  let C = 0;
  const w = (z: number) => {
      for (; C < v.length && z >= (v[C]?.[1] ?? 0);) C++;
      const W = v[C];
      return W !== void 0 && z >= W[0];
    },
    M: number[] = [];
  let L: string | null = null,
    E = 0,
    S = !1;
  for (let z = 0; z < t; z++) if (e[z] === "\\") z++;else if (S) e[z] === ">" && (S = !1);else if (!(u(z) || w(z))) {
    if (L !== null) e[z] === L && (L = null);else if (M.length > 0 && (e[z] === '"' || e[z] === "'") && z > 0 && /\s/.test(e[z - 1]!)) L = e[z]!;else if (e[z] === "[") E++;else if (e[z] === "]") E > 0 && e[z + 1] === "(" && (M.push(z), S = e[z + 2] === "<", z++), E = Math.max(0, E - 1);else if (e[z] === "(" && M.length > 0) M.push(-1);else if (e[z] === ")" && M.length > 0) {
      const W = M.pop();
      if (W !== void 0 && W >= 0) {
        const $ = e.slice(W + 2, z);
        (/\s/.exec($) === null || $.startsWith("<") && /^<(?:\\[<>]|[^<>])*>$/.test($) || /^[^\s]*\s+("([^"\\]|\\.)*"|'([^'\\]|\\.)*'|\(([^()\\]|\\.)*\))$/.test($)) && r.push([W, z + 1]);
      }
    }
  }
  r.sort((z, W) => z[0] - W[0]);
  const x: [number, number][] = [];
  for (const [z, W] of r) {
    const $ = x[x.length - 1];
    $ && z <= $[1] ? $[1] = Math.max($[1], W) : x.push([z, W]);
  }
  const A = (z: number) => {
      let W = 0,
        $ = x.length - 1;
      for (; W <= $;) {
        const K = W + $ >> 1,
          ne = x[K];
        if (ne === void 0) return !1;
        if (z < ne[0]) $ = K - 1;else if (z >= ne[1]) W = K + 1;else return !0;
      }
      return !1;
    },
    T = new Uint8Array(t);
  {
    let z = -1,
      W = !1,
      $ = !1,
      K = 0;
    for (let ne = 0; ne <= t; ne++) {
      const G = ne < t && e[ne] === "`";
      if (ne === t || G) {
        if (G && z !== -1 && $ && !W && K === 0) for (let le = z + 1; le < ne; le++) T[le] = 1;
        z = ne, W = !1, $ = !1, K = 0;
        continue;
      }
      if (z === -1) continue;
      const te = e[ne];
      te === "$" ? isEscaped(e, ne) || (e[ne + 1] === "{" ? ($ = !0, K++, ne++) : K === 0 && (W = !0)) : K > 0 && (te === "{" ? K++ : te === "}" && K--);
    }
  }
  for (let z = 0; z < t; z++) s[z + 1] = (s[z] ?? 0) + (e[z] === "`" && !isEscaped(e, z) ? 1 : 0), e[z] === "$" && (isEscaped(e, z) || A(z) || T[z] === 1 ? n[z] = IGNORED_DOLLAR : isWhitespace(e[z - 1]) || isDigit(codePointAt(e, z + 1)) || isSignedNumberAfterSeparator(e, z) ? n[z] = NON_CLOSING_DOLLAR : n[z] = CLOSING_DOLLAR), o[z + 1] = (o[z] ?? 0) + (n[z] === NON_CLOSING_DOLLAR ? 1 : 0);
  let I = NO_POSITION;
  for (let z = t - 1; z >= 0; z--) n[z] === CLOSING_DOLLAR && (I = z), i[z] = I;
  const O = /^[\p{L}\p{Nd}\\|{([+.¬°-±×÷′-″←-⇿∀-⋿^_<>=-]$/u,
    H = /[^\p{L}\p{Nd}\s]$/u,
    R = /[^\s\u0020-\u007E\u0370-\u03FF\u{1D400}-\u{1D7FF}\p{Nd}¬°-±×÷′-″←-⇿∀-⋿]/u,
    F = /(?:^|\s)[a-z]{2,}/,
    P = (z: number, W: string) => {
      const $ = codePointAt(e, z + 1);
      if ($ === void 0 || !O.test($)) return !1;
      const K = i[z + 1] ?? NO_POSITION;
      if (K !== NO_POSITION) {
        const ne = e.slice(z + 1, K);
        return !(ne.length === ((ne.codePointAt(0) ?? 0) > 65535 ? 2 : 1)) && R.test(ne) || /[,;:!?]$/.test(ne) || /^[a-z]{2,}$/.test(ne) ? !1 : (o[K] ?? 0) - (o[z + 1] ?? 0) === 0 && (s[K] ?? 0) - (s[z + 1] ?? 0) === 0;
      }
      return H.test(W) || R.test(W) || F.test(W);
    };
  return (z, W = -1) => {
    if (e[z] !== "$" || n[z] === IGNORED_DOLLAR || e[z + 1] === "$" || e[z - 1] === "$" && W !== z || hasCurrencyPrefix(e, z) || z + 1 >= t || isWhitespace(e[z + 1])) return null;
    const $ = i[z + 1] ?? NO_POSITION;
    if ($ === NO_POSITION || (o[$] ?? 0) - (o[z + 1] ?? 0) > 0 || (s[$] ?? 0) - (s[z + 1] ?? 0) > 0) return null;
    const K = e.slice(z + 1, $);
    return /^\{[A-Z_][A-Z0-9_]*(?:\}$|[:-])/.test(K) || e[$ + 1] === "{" && /^\{[A-Za-z_][A-Za-z0-9_]*(?:[:-][^{}]*)?\}$/.test(K) || isDigit(previousCodePoint(e, z)) && isNumberList(K) || startsWithNumber(e, z) && (P($, K) || endsWithCurrency(e, $) || /\s/.test(K) && /\p{Nd}$/u.test(K) && !/[+\-*/^=_<>|\\¬°-±×÷′-″←-⇿∀-⋿]/.test(K) || e[$ + 1] === "$" && !/\p{L}/u.test(K) && /[^\p{L}\p{Nd}\s]$/u.test(K)) ? null : {
      content: K,
      end: $ + 1
    };
  };
}
