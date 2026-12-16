/*
 * 云宝桌宠 (PixelBao) —— 用户原图(底图无眼+对齐眼层) + 场景道具系统。
 * 使用 window.YB_PET 的 200 × 172 坐标。眼心 y=93，手腕 y=155，下巴 y=139。
 * 手持道具随手腕，穿戴随头，桌面和地面独立。
 * 眼层=对齐的真实眼(noeyes 底图 + eyes 层, .yb-track 眼随 > blink 眨眼, 原点=真实眼心);
 * 去 image-rendering:pixelated(平滑 PNG 防糊); 场景道具淡入(防硬切)。每实例唯一前缀。
 */
(function (global) {
  var UID = 0;
  var INK = '#1a1a1a', RED = '#e0202f', BLU = '#3a4f8a', GRN = '#5fe08a', YEL = '#ffd24d', GRY = '#9aa3b8';
  // 物料调色板(语义常量, 一致性 pass 抽出): 浅蓝高亮/橙/粉族 + 设备暗色族 + 木陶族 + 杂项
  var BLU2 = '#7fb0ff', ORANGE = '#ff9d3a', PINK = '#ff6fae', PINK_LITE = '#ff85a0', PINK_BODY = '#ff5b7f', WATER = '#5aa6f0';
  var SCREEN = '#1e2233', SCREEN_DK = '#0c0f18', DEVICE = '#33384a', DEVICE_DK = '#2b2e3d';
  var WOOD_L = '#d8a368', WOOD = '#c08a4a', WOOD_D = '#b07d44', CLAY_D = '#a85f38', COFFEE = '#5b3a22';
  var GREIGE = '#cbb89a', CREAM = '#efe9df', PAPER = '#fff7e6', SMOKE = '#d6dae3', GRY2 = '#6a7185', SKIN = '#f8e3de', BULB = '#e0a200';
  var BASE = 'assets/yunbao/yunbao-base.png', HANDL = 'assets/yunbao/yunbao-hand-l.png', HANDR = 'assets/yunbao/yunbao-hand-r.png', EYES = 'assets/yunbao/yunbao-eyes.png';

  function rect(x, y, w, h, f, rx) {
    return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + f + '"' + (rx ? ' rx="' + rx + '"' : '') + '/>';
  }
  function star(cx, cy, r, f, cls) {   // 4 角闪光, Q 顶点过控制点(圆润, pet-forge #10)
    var k = r * 0.34;
    return '<path' + (cls ? ' class="' + cls + '"' : '') + ' d="M' + cx + ' ' + (cy - r) +
      ' Q' + (cx + k) + ' ' + (cy - k) + ' ' + (cx + r) + ' ' + cy +
      ' Q' + (cx + k) + ' ' + (cy + k) + ' ' + cx + ' ' + (cy + r) +
      ' Q' + (cx - k) + ' ' + (cy + k) + ' ' + (cx - r) + ' ' + cy +
      ' Q' + (cx - k) + ' ' + (cy - k) + ' ' + cx + ' ' + (cy - r) + ' Z" fill="' + f + '"/>';
  }

  // The anchors in YB_PET describe the wrist. The centre of the painted
  // mitten sits six units below it. Fit props to the painted area.
  function paw(layer, wrist, x, y, angle) {
    return `<g transform="translate(${x} ${y}) rotate(${angle}) translate(${-wrist[0]} ${-wrist[1]-6})">${layer}</g>`;
  }

  function build(opts) {
    opts = opts || {};
    var P = global.YB_PET || { w: 200, h: 172, cx: 100, eyeCx: 100, eyeCy: 92, eyeL: [70, 92], eyeR: [130, 92], nose: [100, 114], chin: 139, handL: [52, 155], handR: [149, 155], footBottom: 172, shadowCy: 178 };
    var IW = P.w, IH = P.h, FH = IH + 14, HEAD = 32, TH = FH + HEAD;   // HEAD=头顶余量(防感叹号/火箭/灯泡等头顶道具被 viewBox 裁切)
    var CX = P.cx, CHIN = P.chin, FOOT = P.footBottom || P.chin, ECX = P.eyeCx, ECY = P.eyeCy, HR = P.handR, HEADTOP = 0;
    var HL = P.handL, HRp = P.handR;   // 手锚点提前声明(hero 场景分支需在 handMode 段之前用)
    var h = opts.h || 120, scene = opts.scene || 'idle', tier = opts.tier || 0, p = 'm' + (++UID);
    var living = scene === 'idle';

    var img = '<image href="' + BASE + '" xlink:href="' + BASE + '" x="0" y="0" width="' + IW + '" height="' + IH + '"/>';
    // The exported base retains the old eye outlines and two empty paws.
    // Hide the seams only in the renderer; the original art stays unchanged.
    img = `<defs><clipPath id="${p}-helmet"><rect width="200" height="142"/></clipPath></defs>
      <path d="M33 137H167V142H162V147H155V152H144V157H132V162H121V166H79V162H68V157H56V152H45V147H38V142H33Z" fill="#fff" stroke="#34241c" stroke-width="5" stroke-linejoin="round"/>
      <path d="M52 147q49 18 96 0l-6 7h-13v5h-10v4H81v-4H71v-5H58Z" fill="${SKIN}"/>
      <g clip-path="url(#${p}-helmet)">${img}</g>
      <path fill="${SKIN}" d="M55 75h31v36H55zm61 0h31v36h-31z"/>`;
    var handLg = '<g class="' + p + '-pl"><image href="' + HANDL + '" xlink:href="' + HANDL + '" x="0" y="0" width="' + IW + '" height="' + IH + '"/></g>';   // 左爪(可绕腕旋转)
    var handRg = '<g class="' + p + '-pr"><image href="' + HANDR + '" xlink:href="' + HANDR + '" x="0" y="0" width="' + IW + '" height="' + IH + '"/></g>';   // 右爪
    var eyesL = '<g class="yb-track ' + p + '-track"><g class="' + p + '-bl"><image href="' + EYES + '" xlink:href="' + EYES + '" x="0" y="0" width="' + IW + '" height="' + IH + '"/></g></g>';

    var brDur = '2.8s', hop = true, hopDur = '4.4s', eyesClosed = false;
    var inBody = '', floatFx = '', fx = '', behindBody = '', held = '';
    var eyeDir = null, headTilt = 0, pose = '', expr = '';   // expr=表情(矢量眼/嘴覆盖)：laugh/happy/angry/cry/pout/wink — 做情绪
    var walkWrap = '', enterWrap = '', customHandCss = '', sceneW = 0, bgProp = '';   // hero opt-in: 走位/进场/动画手 / sceneW=右扩画框 / bgProp=场景背景层(地面/桌子,渲染在桌宠后面)。空=旧路径不变
    var flipX = false;   // 整场水平镜像：桌宠+手持道具+眼神一起翻 → 道具到左侧/桌宠面朝左(增加方向变化)。仅用于无文字场景(文字会被镜像反)

    // Place both mittens and the prop under a single transform so breathing,
    // a lift and a tilt never pull them apart.
    function grip(name, object, spread, y, angle) {
      held = `<g class="${p}-${name}">${object}
        ${paw(handLg, HL, CX-spread, y, angle)}
        ${paw(handRg, HRp, CX+spread, y, -angle)}</g>`;
      handLg = handRg = '';
    }

    if (living) { hop = false; brDur = '3.2s'; }    // idle 不跳，连续微表演提供生命感（呼吸独立 3.2s）
    // 道具锚位
    var HANDMID_Y = CHIN + 8;    // 双手之间身前(托举道具中心)
    var TOPY = HEADTOP;          // 头顶

    if (scene === 'thinking') {                              // 思考: 灯泡(头顶上方)
      brDur = '3.3s'; hop = false; eyeDir = [4, -4]; headTilt = -5;
      floatFx = `<g class="${p}-idea" stroke="#483425" stroke-width="3" stroke-linecap="round">
        <path d="M170 8a15 15 0 1 1 22 13l-2 6h-11l-2-6q-7-5-7-13Z" fill="#ffcf4e"/>
        <path d="M180 31h9m-7 4h5" fill="none"/>
        <path d="M176 8q1-6 7-7" fill="none" stroke="#fff4c4"/>
        <path class="${p}-rays" d="M159 9h5m-1-16 5 3m17-17v6m19 9-5 4m3 12h3"
          fill="none" stroke="#dd9d33"/></g>`;
      fx = `.${p}-idea{transform-origin:185px 21px;animation:${p}-idea 3.3s ease-in-out infinite}
        .${p}-rays{transform-origin:185px 9px;animation:${p}-rays 3.3s ease-in-out infinite}
        @keyframes ${p}-idea{0%,55%,100%{transform:none}32%{transform:translateY(-3px) rotate(7deg)}}
        @keyframes ${p}-rays{0%,8%,52%,100%{opacity:.25;transform:scale(.9)}
          31%{opacity:1;transform:scale(1.06)}}`;
    } else if (scene === 'teleport') {                      // ⭐ 瞬移姿态：被传送门吐出(旋出穿越感) — 缩小旋转弹入 + 冷色星星环绕迸发 + 虫洞青白光环脉冲（CtyunPetOverlay.teleport 切到此场景淡入，配合门 transitPhase 加速旋转）
      hop = false; brDur = '2s'; eyeDir = [0, -2];
      // 调色与传送门门一致：远空蓝/能量紫/虫洞青白/白/浅蓝 —— 冷色递进，与火焰红告别
      var tsc = [BLU, BLU2, '#94c8ff', YEL, '#7fb0ff'];
      floatFx = '<g class="' + p + '-fx">' + [0, 1, 2, 3, 4].map(function (i) {
        var ang = i * 72 * Math.PI / 180, sx = CX + Math.cos(ang) * 50, sy = (TOPY + 42) + Math.sin(ang) * 38;
        return '<g class="' + p + '-tw" style="--td:' + (-i * 0.22).toFixed(2) + 's;transform-box:fill-box;transform-origin:center">' + star(sx, sy, 8, tsc[i % 5], '') + '</g>';
      }).join('') + '</g>';
      // 主色呼吸光环：虫洞青白（与门核心同色），旋出时云宝被冷色能量环短暂包裹
      var haloCol = '#94c8ff';
      floatFx += '<circle class="' + p + '-halo" cx="' + CX + '" cy="' + (TOPY + 42) + '" r="46" fill="none" stroke="' + haloCol + '" stroke-width="3" stroke-linecap="round"/>';
      enterWrap = '.' + p + '-enter{transform-box:fill-box;transform-origin:center;animation:' + p + '-tp .6s cubic-bezier(.2,.8,.42,1) both}@keyframes ' + p + '-tp{0%{transform:scale(.15) rotate(-190deg);opacity:0}50%{transform:scale(.7) rotate(-35deg);opacity:1}82%{transform:scale(.97) rotate(0)}100%{transform:scale(1) rotate(0);opacity:1}}';
      fx = '.' + p + '-tw{transform-box:fill-box;transform-origin:center;animation:' + p + '-tw 1s var(--td,0s) ease-out infinite}@keyframes ' + p + '-tw{0%{opacity:0;transform:scale(.3)}25%{opacity:1}100%{opacity:0;transform:scale(1.15) translateY(-8px)}}' +
        '.' + p + '-halo{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-halo .6s ease-out both}@keyframes ' + p + '-halo{0%{opacity:.9;transform:scale(.35) rotate(-90deg)}60%{opacity:.6}100%{opacity:0;transform:scale(1.25) rotate(20deg)}}';
    } else if (scene === 'suckUp') {                         // ⭐ teleportDramatic 吸入段：桌宠从【自己中心】均匀缩小(origin=桌宠几何中心，不偏不歪) + 整体平移到【星云中心】(translateY -82) = 中心吸入到中心；后段猛缩，无旋转
      hop = false; brDur = '2s'; eyeDir = [0, -5];           // 抬头看头顶星云
      enterWrap = '.' + p + '-enter{transform-origin:' + CX + 'px 86px;animation:' + p + '-su .56s cubic-bezier(.5,0,.82,.6) both}@keyframes ' + p + '-su{0%{transform:translateY(0) scaleY(1) scaleX(1);opacity:1}22%{transform:translateY(-8px) scaleY(1.1) scaleX(.84);opacity:1}50%{transform:translateY(-13px) scaleY(1.14) scaleX(.48);opacity:1}70%{transform:translateY(-37px) scaleY(.82) scaleX(.26);opacity:.85}100%{transform:translateY(-65px) scaleY(.04) scaleX(.03);opacity:0}}';
      // ⭐ 消散粒子：吸入时云宝身上冒青蓝粒子，向头顶星云飞散+渐隐（传送解体感）
      floatFx = '<g>' + [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15].map(function(i){ var a=i*2.3999; var bx=CX+Math.cos(a)*(22+(i%3)*9); var by=(ECY+24)+Math.sin(a)*(34+(i%4)*8); var dx=Math.cos(a)*16; var dy=-(58+(i%5)*9); var r=(1.6+(i%3)*0.9); return '<circle class="'+p+'-dsp" cx="'+bx.toFixed(0)+'" cy="'+by.toFixed(0)+'" r="'+r.toFixed(1)+'" fill="'+(i%2?'#94c8ff':'#bfe0ff')+'" style="--dx:'+dx.toFixed(0)+'px;--dy:'+dy+'px;--dd:'+(i*0.018).toFixed(3)+'s"/>'; }).join('') + '</g>';
      fx = '.'+p+'-dsp{transform-box:fill-box;transform-origin:center;opacity:0;animation:'+p+'-dsp .5s var(--dd,0s) ease-out both}@keyframes '+p+'-dsp{0%{opacity:0;transform:translate(0,0) scale(1)}22%{opacity:.95}100%{opacity:0;transform:translate(var(--dx),var(--dy)) scale(.12)}}';
    } else if (scene === 'dropIn') {                         // ⭐ teleportDramatic 喷出段：从星云中心小点 → 放大冒出(从小到大)→ 猛坠落 → 落地砸扁高弹；origin 脚底(落地)，起点对齐星云中心(idle 尺寸)，无旋转
      hop = false; brDur = '2s'; eyeDir = [0, 3];            // 落地低头
      enterWrap = '.' + p + '-enter{transform-origin:' + CX + 'px ' + FOOT + 'px;animation:' + p + '-dp .86s cubic-bezier(.45,.05,.55,1) both}@keyframes ' + p + '-dp{0%{transform:translateY(-100px) scaleY(.05) scaleX(.03);opacity:0}12%{transform:translateY(-90px) scaleY(.42) scaleX(.2);opacity:1}26%{transform:translateY(-76px) scaleY(.66) scaleX(.5)}40%{transform:translateY(-60px) scaleY(.78) scaleX(.84)}57%{transform:translateY(2px) scaleY(1.10) scaleX(.92)}68%{transform:translateY(0) scaleY(.76) scaleX(1.15)}80%{transform:translateY(-18px) scaleY(1.02) scaleX(.83)}89%{transform:translateY(0) scaleY(.91) scaleX(1.09)}96%{transform:translateY(-5px) scaleY(1.03) scaleX(.98)}100%{transform:translateY(0) scaleY(1) scaleX(1)}}';
    } else if (scene === 'working' && tier >= 2) {
      // The hat shares the breathing pose. The wrench and the hand turn
      // together around the stationary fastener, not around the wrist.
      hop = false; sceneW = 78; brDur = '2.8s'; headTilt = 4; eyeDir = [5, 4];
      inBody = `<g stroke="#492e20" stroke-width="3.8" stroke-linejoin="round" stroke-linecap="round">
        <path d="M22 40Q26 -17 99 -17Q169 -17 177 40Z" fill="#ffca42"/>
        <path d="M25 38Q29 4 62 -8Q35 8 39 36M162 37Q160 5 132 -12Q170 0 174 38" stroke="none" fill="#eda22c"/>
        <path d="M43 14Q50 3 65 0" fill="none" stroke="#fff1ae" stroke-width="6"/>
        <path d="M87 30L91 -16Q92 -22 99 -22H108Q114 -22 115 -15L119 29" fill="#ffda60" stroke-width="3.4"/>
        <path d="M99 -13L97 15" fill="none" stroke="#fff2ae" stroke-width="4"/>
        <path d="M36 47Q99 36 168 48L164 53Q110 44 39 54Z" stroke="none" fill="#6d361c" opacity=".18"/>
        <path data-brim="" d="M17 37Q91 19 174 34L186 41Q191 46 184 49L166 49Q100 36 21 51Q13 52 13 45V42Q13 39 17 37Z" fill="#ffb72a"/>
        <path d="M23 41Q92 26 169 39" stroke="#ffe587" fill="none" stroke-width="3"/>
      </g>`;
      bgProp = `<ellipse cx="236" cy="177" rx="43" ry="5" fill="#758096" opacity=".16"/>
        <rect x="201" y="101" width="70" height="73" rx="10" fill="${DEVICE}" stroke="${INK}" stroke-width="3"/>
        <path d="M211 113H260M245 129h15m-15 9h15m-15 9h15" stroke="${GRY2}" stroke-width="4" stroke-linecap="round"/>
        <rect x="211" y="157" width="16" height="5" rx="2.5" fill="${YEL}"/>`;
      floatFx = `<g transform="translate(222 135)">
        <g class="${p}-turn">
          <g data-socket="">
            <path d="M-65 9L-11 -3a12 12 0 1 1 3 12l-55 11a6 6 0 0 1 -2 -11" fill="#e1e6f0" stroke="${INK}" stroke-width="3"/>
            <path d="M-44 10L-23 5" stroke="${GRY}" stroke-width="4" stroke-linecap="round"/>
          </g>
          <path data-nut="" d="M-6 0L-3 -5H3L6 0L3 5H-3Z" fill="${GRY2}" stroke="${INK}" stroke-width="2"/>
          <g transform="translate(-207 -143)">${handRg}</g>
        </g>
        <path class="${p}-ping" d="M-16 -20l-4 -5m15 2v-7" stroke="${YEL}" stroke-width="4" stroke-linecap="round"/>
      </g>`;
      handRg = '';
      fx = `.${p}-turn{animation:${p}-torque 2.8s ease-in-out infinite;transform-origin:0 0}
        @keyframes ${p}-torque{0%,15%,100%{transform:rotate(-11deg)}
          34%,41%{transform:rotate(12deg)}54%{transform:rotate(-8deg)}
          66%,73%{transform:rotate(15deg)}}
        .${p}-ping{opacity:0;animation:${p}-click 2.8s ease-out infinite}
        @keyframes ${p}-click{0%,32%,64%,100%{opacity:0;transform:translateY(3px)}
          35%,67%{opacity:1;transform:translateY(0)}44%,78%{opacity:0;transform:translateY(-5px)}}`;
    } else if (scene === 'working') {
      // Read the screen, type two short bursts, then look back. There is no
      // percentage here: only the runner knows how much work is complete.
      sceneW = 145; hop = false; headTilt = 6; eyeDir = [5, 1]; brDur = '3.6s';
      var D = brDur;
      bgProp = workDesk(p);
      customHandCss = '.' + p + '-pr{transform-origin:' + HRp[0] + 'px ' + HRp[1] + 'px;animation:' + p + '-keys ' + D + ' ease-in-out infinite}' +
        '@keyframes ' + p + '-keys{0%,20%,65%,100%{transform:translate(6px,-3px)}30%,48%{transform:translate(19px,-13px) rotate(-13deg)}37%,54%{transform:translate(21px,-4px)}}';
      fx = '.' + p + '-track{animation:' + p + '-read ' + D + ' ease-in-out infinite}' +
        '@keyframes ' + p + '-read{0%,18%,74%,100%{transform:translate(6px,-1px)}28%,52%{transform:translate(4px,6px)}}' +
        '.' + p + '-type{transform-origin:240px 100px;animation:' + p + '-type ' + D + ' ease-in-out infinite}' +
        '@keyframes ' + p + '-type{0%,20%{transform:scaleX(.18);opacity:.2}35%,45%{transform:scaleX(.54);opacity:1}55%,88%{transform:scaleX(1);opacity:1}96%,100%{transform:scaleX(1);opacity:0}}' +
        '.' + p + '-cursor{animation:' + p + '-cursor ' + D + ' steps(1) infinite}' +
        '@keyframes ' + p + '-cursor{0%,62%,83%{opacity:0}55%,72%{opacity:1}}';
      fx += `.${p}-litkey{animation:${p}-litkey 3.6s ease infinite}
        @keyframes ${p}-litkey{0%,32%,44%,50%,61%,100%{opacity:0}37%,54%{opacity:1}}
        .${p}-keypress{animation:${p}-keypress 3.6s ease-out infinite}
        @keyframes ${p}-keypress{
          0%,35%,52%,100%{opacity:0;transform:translateY(4px)}
          38%,55%{opacity:1;transform:translateY(0)}
          45%,62%{opacity:0;transform:translateY(-5px)}
        }`;
      if (tier === 1) { inBody += headphones(p); fx += grooveCss(p); }
    } else if (scene === 'juggling') {                       // 多子任务: 三球(轴心 CX, 不越界) + 边跳边抛
      brDur = '1.6s'; hopDur = '1.3s'; eyeDir = [0, -3];
      if (tier >= 1) {
        // Three-ball cascade. One shared clock: each throw travels five
        // beats, rests in the receiving paw for one, then crosses back.
        // Generate the short parabolas once and let the compositor play.
        hop = false; brDur = '3.36s';
        var trajectory = [];
        for (var leg = 0; leg < 2; leg++) {
          var direction = leg === 0 ? 1 : -1;
          for (var i = 0; i <= 30; i++) {
            var t = i / 30, x = CX + direction * (-70 + t * 172);
            trajectory.push(`${(leg * 50 + t * 500 / 12).toFixed(3)}%{transform:translate(${x.toFixed(2)}px,${(118 - 523 * t * (1-t)).toFixed(2)}px)}`);
          }
          trajectory.push(`${leg * 50 + 45.833}%{transform:translate(${CX + direction * 86}px,128px)}`);
        }
        trajectory.push('100%{transform:translate(30px,118px)}');
        inBody = [RED, YEL, BLU2].map(function (color, i) {
          return `<g style="animation:${p}-toss 3.36s -${i * 1120}ms linear infinite">
            <circle r="10.5" fill="${color}" stroke="#34241c" stroke-width="2.8"/>
            <path d="M-5 -3L-2 -5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
          </g>`;
        }).join('');
        fx = `@keyframes ${p}-toss{${trajectory.join('')}}
          .${p}-track{animation:${p}-follow 1.12s ease-in-out infinite}
          @keyframes ${p}-follow{0%,100%{transform:translate(-5px,0)}25%,75%{transform:translate(0,-5px)}50%{transform:translate(5px,0)}}`;
        customHandCss = `.${p}-pl{animation:${p}-scoopL 1.12s linear infinite}
          .${p}-pr{animation:${p}-scoopR 1.12s -.56s linear infinite}
          @keyframes ${p}-scoopL{0%,100%{transform:translate(-22px,-17px)}
            24%{transform:translate(-25px,-9px)}75%{transform:translate(-45px,-21px)}
            87.5%{transform:translate(-38px,-7px)}}
          @keyframes ${p}-scoopR{0%,100%{transform:translate(21px,-17px)}
            24%{transform:translate(24px,-9px)}75%{transform:translate(44px,-21px)}
            87.5%{transform:translate(37px,-7px)}}`;
      } else {
        hop = false; brDur = '1.2s'; sceneW = 62;
        bgProp = musicNotes(p);
        inBody += headphones(p);
        fx = grooveCss(p) + `
          .${p}-sound{animation:${p}-sound 2.4s ease-in-out infinite;transform-box:fill-box;transform-origin:center}
          @keyframes ${p}-sound{0%,100%{opacity:0;transform:translate(0,14px) scale(.5)}
            24%{opacity:1;transform:translate(-5px,-1px) scale(1.05) rotate(-8deg)}
            55%{opacity:1;transform:translate(3px,-9px) scale(.95) rotate(9deg)}
            82%{opacity:0;transform:translate(2px,-22px) scale(.65) rotate(-5deg)}}
          .${p}-tl{transform-origin:100px 196px;animation:${p}-groove 2.4s ease-in-out infinite}
          @keyframes ${p}-groove {
            0%,100%{transform:rotate(-5deg)}
            24%{transform:rotate(-1deg) translateY(3px) scaleY(.975)}
            50%{transform:rotate(5deg)}
            74%{transform:rotate(1deg) translateY(3px) scaleY(.975)}
          }`;
      }
    } else if (scene === 'happy') {
      hop = false; brDur = '1.65s'; expr = 'happy';
      inBody = `<g class="${p}-glint">${star(30,18,11,YEL,'')}${star(167,7,14,YEL,'')}${star(186,19,6,ORANGE,'')}</g>`;
      fx = `.${p}-tl{animation:${p}-nod 1.65s ease-in-out infinite}
        @keyframes ${p}-nod{0%,68%,100%{transform:none}13%,35%{transform:translateY(-5px) rotate(3deg)}
          24%,47%{transform:scale(1.02,.96) rotate(-1deg)}}
        .${p}-glint{transform-origin:100px 40px;animation:${p}-glint 1.65s ease-out infinite}
        @keyframes ${p}-glint{0%,17%,38%,73%,100%{opacity:0;transform:scale(.88)}
          25%,49%{opacity:1;transform:scale(1.03)}}`;
    } else if (scene === 'celebrate') {
      hop = false; brDur = '2.4s'; hopDur = '2.4s'; expr = 'happy';
      grip('cup', `<g stroke="#523922" stroke-linejoin="round" stroke-width="3">
        <path d="M80 132H67v6q0 11 19 11m34-17h13v6q0 11-19 11" fill="none" stroke="#dc9726" stroke-width="6"/>
        <path d="M95 147h10v13h10v7H85v-7h10z" fill="#d58a26"/>
        <path d="M77 128h46l-4 14q-4 12-19 12t-19-12Z" fill="${YEL}"/>
        <rect x="76" y="126" width="48" height="6" rx="3" fill="#ffe59e"/>
        <path d="M84 136l3 7" stroke="#fff0b1" stroke-linecap="round"/>
        </g>${star(100,141,7,'#fff8dd','')}`, 37, 146, 26);
      floatFx = `<g class="${p}-prize">${star(24,22,10,YEL,'')}${star(174,14,12,YEL,'')}
        ${star(190,38,5,ORANGE,'')}${star(13,42,5,BLU2,'')}</g>`;
      fx = `.${p}-pose{transform-origin:100px 171px;animation:${p}-jump 2.4s ease-in-out infinite}
        @keyframes ${p}-jump{0%,8%,63%,100%{transform:none}19%{transform:scale(1.06,.92)}
          32%{transform:translateY(-18px) scale(.98,1.04)}38%{transform:translateY(-20px)}
          51%{transform:scale(1.06,.93)}56%{transform:translateY(-2px)}}
        .${p}-cup{animation:${p}-lift 2.4s ease-in-out infinite}
        @keyframes ${p}-lift{0%,18%,74%,100%{transform:none}35%,47%{transform:translateY(-12px)}}
        .${p}-prize{animation:${p}-burst 2.4s ease-out infinite}
        @keyframes ${p}-burst{0%,23%,62%,100%{opacity:0}33%{opacity:1}55%{opacity:0;transform:translateY(-12px)}}`;
    } else if (scene === 'alert') {                          // 提醒: 感叹号(头顶上方)
      hop = false; brDur = '3.3s'; eyeDir = [4,-5]; headTilt = -5;
      floatFx = `<g class="${p}-alert">
        <path d="M172 18a19 19 0 1 1 11 6l-12 5Z" fill="${RED}" stroke="#50232a" stroke-width="3"/>
        <path d="M186 -5v11m0 8v.4" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/>
      </g>`;
      fx = `.${p}-alert{transform-origin:172px 27px;animation:${p}-pop 3s ease-in-out infinite}
        @keyframes ${p}-pop{0%,30%,100%{transform:none}10%{transform:rotate(8deg) scale(1.07)}
          18%{transform:rotate(-4deg)}}`;
    } else if (scene === 'error') {
      // Keep the face visible and let one small warning settle into place.
      hop = false; brDur = '4.4s'; headTilt = -4; eyeDir = [4, -2]; sceneW = 120; pose = 'translateX(7px)';
      inBody = rect(83,103,34,25,SKIN,4) + '<path d="M91 120q9-8 18 0" fill="none" stroke="#493430" stroke-width="3.4" stroke-linecap="round"/>';
      floatFx = '<g transform="translate(24 0)"><g class="' + p + '-warn">' +
        '<path d="M225 47Q238 25 251 47L281 101Q290 118 270 118H206Q186 118 195 101Z" fill="#ff9e84" stroke="#54352e" stroke-width="4"/>' +
        rect(233, 57, 10, 30, '#54352e', 5) +
        '<circle cx="238" cy="101" r="6" fill="#54352e"/></g></g>';
      fx = '.' + p + '-warn{transform-origin:238px 97px;animation:' + p + '-settle .48s ease-out both}' +
        '@keyframes ' + p + '-settle{0%{opacity:.55;transform:translateY(6px) scale(.9)}62%{transform:translateY(-3px)}100%{opacity:1;transform:none}}';
    } else if (scene === 'carrying') {                       // 搬运 = 走位 hero: 进场走入 + 边走边扛箱(身颠+箱摆+脚底waddle+影随)
      hop = false; brDur = '.5s'; eyeDir = [3, -1];           // 快呼吸=走路上下颠 + 看前方
      var bx = CX - 33, by = HANDMID_Y - 8;
      inBody = '<g class="' + p + '-box">' + rect(bx, by, 66, 32, WOOD_L, 3) + rect(bx, by, 66, 10, WOOD_D) + rect(CX - 4, by, 8, 32, WOOD_D) + '<rect x="' + bx + '" y="' + by + '" width="66" height="32" rx="3" fill="none" stroke="' + INK + '" stroke-width="3.5"/>' +
        '<g class="' + p + '-bin"><circle cx="' + CX + '" cy="' + (by - 3) + '" r="11" fill="' + YEL + '" opacity=".35"/>' + star(CX, by - 3, 8, YEL, '') + '</g>' +   // 内容物:发光星(开盖露出)
        '<g class="' + p + '-lid"><rect x="' + bx + '" y="' + (by - 6) + '" width="66" height="8" rx="2" fill="' + WOOD + '" stroke="' + INK + '" stroke-width="2"/></g></g>';   // 翻盖(铰在左侧)
      walkWrap = '.' + p + '-walk{animation:' + p + '-wk 3.4s ease-in-out infinite}@keyframes ' + p + '-wk{0%{transform:translateX(-16px)}46%,50%{transform:translateX(16px)}96%,100%{transform:translateX(-16px)}}';
      enterWrap = '.' + p + '-enter{animation:' + p + '-en 1s cubic-bezier(.22,1,.36,1) forwards}@keyframes ' + p + '-en{0%{transform:translateX(-9px)}100%{transform:translateX(0)}}';
      fx = '.' + p + '-pose{transform-origin:' + CX + 'px ' + FOOT + 'px;animation:' + p + '-wad .5s ease-in-out infinite}@keyframes ' + p + '-wad{0%,100%{transform:rotate(-2deg)}50%{transform:rotate(2deg)}}' +
        '.' + p + '-box{transform-box:fill-box;transform-origin:center;animation:' + p + '-bxs .68s ease-in-out infinite}@keyframes ' + p + '-bxs{0%,100%{transform:rotate(-2.5deg) translateY(0)}50%{transform:rotate(2.5deg) translateY(-1px)}}' +
        '.' + p + '-lid{transform-box:fill-box;transform-origin:left center;animation:' + p + '-lid 2.6s ease-in-out infinite}@keyframes ' + p + '-lid{0%,30%{transform:rotate(0deg)}46%,72%{transform:rotate(-22deg)}88%,100%{transform:rotate(0deg)}}' +
        '.' + p + '-bin{transform-box:fill-box;transform-origin:center bottom;opacity:0;animation:' + p + '-bin 2.6s ease-in-out infinite}@keyframes ' + p + '-bin{0%,34%{opacity:0;transform:translateY(4px) scale(.5)}48%,70%{opacity:1;transform:translateY(0) scale(1)}84%,100%{opacity:0;transform:translateY(4px) scale(.5)}}';
    } else if (scene === 'uploading') {                      // 上传: 云+上传箭头(头顶上方)
      brDur = '3.2s'; hop = false; eyeDir = [4,-4]; headTilt = -6;
      floatFx = `<g class="${p}-fx">
        <path d="M164 26a12 12 0 0 1-1-24a16 16 0 0 1 31 1a11 11 0 0 1 2 23Z"
          fill="#e1edff" stroke="${DEVICE_DK}" stroke-width="3.3"/>
        <path class="${p}-up" d="M179 22V1m-9 10 9-10 9 10" fill="none" stroke="${BLU}"
          stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
      </g>`;
      fx = `.${p}-up{animation:${p}-up 2.4s ease-in-out infinite}
        @keyframes ${p}-up{0%,100%{opacity:1;transform:none}36%{opacity:1;transform:translateY(-8px)}
          53%{opacity:0;transform:translateY(-20px)}54%{opacity:0;transform:translateY(4px)}
          76%{opacity:1;transform:none}}`;
    } else if (scene === 'cleanup' || scene === 'sweeping') {
      hop = false; brDur = '3.2s'; sceneW = 47; eyeDir = [5,4]; headTilt = 3;
      // The bristles slide across the ground. Their contact point moves with
      // the wrist. The handle sits outside the eyes for the entire sweep.
      floatFx = `<ellipse cx="198" cy="178" rx="39" ry="5" fill="#293449" opacity=".09"/>
        <g class="${p}-broom">
          <g stroke="#493627" stroke-linecap="round" stroke-linejoin="round" stroke-width="3">
            <path d="M165 117l34 45" stroke-width="11"/><path d="M165 117l34 45" stroke-width="6" stroke="#d0925b"/>
            <path d="M184 158l22-8 17 26h-42Z" fill="#f3c569"/>
            <path d="M187 160l19-7" stroke-width="7" stroke="#bc6946"/>
            <path d="M193 175l2-7m8 7-1-8m12 8-4-9" stroke="#80522f"/>
          </g>
          ${paw(handRg,HRp,179,137,-34)}
        </g>
        <g class="${p}-dust" fill="#cdad83">
          <circle cx="211" cy="173" r="3"/><circle cx="221" cy="168" r="4"/><circle cx="232" cy="173" r="2.6"/>
        </g>`;
      handRg = '';
      fx = `.${p}-broom{transform-origin:199px 176px;animation:${p}-sweep 1.65s ease-in-out infinite}
        @keyframes ${p}-sweep{0%,100%{transform:translate(-13px,-1px) rotate(5deg)}
          39%,49%{transform:translate(13px,-2px) rotate(-8deg)}
          71%{transform:translate(-2px,-6px) rotate(2deg)}}
        .${p}-dust{animation:${p}-dust 1.65s ease-out infinite}
        @keyframes ${p}-dust{0%,33%,80%,100%{opacity:0}33%{transform:none}
          46%{opacity:.8}79%,100%{transform:translate(17px,-13px)}}`;
    } else if (scene === 'sleeping' || scene === 'dozing') {
      var asleep = scene === 'sleeping';
      brDur = asleep ? '5.6s' : '4.4s'; hop = false; headTilt = asleep ? 5 : 2;
      if (asleep) expr = 'sleep';
      else {
        eyesClosed = true;
        inBody = rect(83,103,34,25,SKIN,4) + '<ellipse cx="100" cy="117" rx="5" ry="6" fill="#773033"/>';
      }
      // Keep the sleepy marks out of the eyes. Two soft strokes float away
      // from the ear while the face stays entirely inside the helmet.
      floatFx = `<g stroke-linecap="round" stroke-linejoin="round" stroke-width="3.3" fill="none">
        <path class="${p}-z" d="M177 17h10l-10 10h10" stroke="#71819c"/>
        ${asleep ? `<path class="${p}-z" style="animation-delay:-2.2s" d="M190 1h14l-14 14h14" stroke="#6279ac"/>` : ''}
        </g>`;
      fx = `.${p}-z{animation:${p}-drift ${brDur} ease-in-out infinite}
        @keyframes ${p}-drift{0%,86%,100%{opacity:0}9%{transform:none}
          39%{opacity:.94}84%,100%{transform:translate(6px,-16px)}}`;
      if (!asleep) fx += `.${p}-tl{animation:${p}-drowse 4.4s ease-in-out infinite}
        @keyframes ${p}-drowse{0%,88%,100%{transform:rotate(1deg)}
          57%{transform:rotate(6deg) scaleY(.96)}67%{transform:rotate(-2deg)}}`;
    } else if (scene === 'attention') {
      // The note is waiting for its reader. Amber pause, never a green tick.
      hop = false; brDur = '4.4s'; headTilt = 5; eyeDir = [4, 2]; sceneW = 160;
      var D = brDur;
      bgProp = '<ellipse cx="279" cy="178" rx="65" ry="6" fill="rgba(33,38,53,.13)"/>' +
        '<g stroke="#524335" stroke-width="4" stroke-linejoin="round">' +
        '<rect x="223" y="46" width="111" height="128" rx="13" fill="#d5aa80"/>' +
        '<rect x="231" y="55" width="95" height="109" rx="8" fill="#fff9ee" stroke="none"/>' +
        '<rect x="254" y="39" width="48" height="24" rx="8" fill="#f3c665"/></g>' +
        rect(243, 79, 70, 7, '#847569', 3) + rect(243, 94, 44, 7, '#b8a595', 3) +
        '<g class="' + p + '-pause"><circle cx="309" cy="139" r="32" fill="#ffcc72" stroke="#544437" stroke-width="4"/>' +
        rect(296, 125, 9, 28, '#544437', 3) + rect(313, 125, 9, 28, '#544437', 3) + '</g>';
      customHandCss = '.' + p + '-pr{transform-origin:' + HRp[0] + 'px ' + HRp[1] + 'px;animation:' + p + '-offer ' + D + ' ease-in-out infinite}' +
        '@keyframes ' + p + '-offer{0%,66%,100%{transform:translate(0,0)}19%,47%{transform:translate(11px,-10px) rotate(-12deg)}}';
      fx = '.' + p + '-track{animation:' + p + '-look ' + D + ' ease-in-out infinite}' +
        '@keyframes ' + p + '-look{0%,17%,89%,100%{transform:translate(5px,2px)}32%,76%{transform:translate(-1px,-1px)}}' +
        '.' + p + '-pause{transform-origin:309px 139px;animation:' + p + '-pause ' + D + ' ease-in-out infinite}' +
        '@keyframes ' + p + '-pause{0%,40%,100%{transform:translateY(0)}22%{transform:translateY(-7px)}}';
    } else if (scene === 'conducting') {                     // 编排多任务 = 任务流水线: 头顶节点用管道串联 + 光点沿管道流动逐个点亮节点(编排,区别于抛球) + 仰头指挥
      hop = false; brDur = '3.4s';
      var lane = [54,85,116,147];
      floatFx = `<g class="${p}-lane">
        <path d="M54-14h93" stroke="#92a2bb" stroke-width="4" stroke-linecap="round"/>
        ${lane.map(function (x, i) {
          return `<circle class="${p}-node" cx="${x}" cy="-14" r="7.5"
            fill="${[BLU,BLU2,YEL,BLU][i]}" stroke="${DEVICE_DK}" stroke-width="2.8" style="animation-delay:${i * .56}s"/>`;
        }).join('')}
        <circle class="${p}-pulse" cx="54" cy="-14" r="4" fill="#fff" stroke="${DEVICE}" stroke-width="1.8"/>
      </g>`;
      fx = `.${p}-node{transform-origin:center;transform-box:fill-box;animation:${p}-node 2.8s ease-out infinite}
        .${p}-pulse{animation:${p}-pulse 2.8s linear infinite}
        .${p}-track{animation:${p}-follow 2.8s ease-in-out infinite}
        @keyframes ${p}-node{0%,18%,100%{transform:none}7%{transform:scale(1.22)}}
        @keyframes ${p}-pulse{0%,8%{opacity:1;transform:none}68%{opacity:1;transform:translateX(93px)}
          81%,100%{opacity:0;transform:translateX(93px)}}
        @keyframes ${p}-follow{0%,8%,100%{transform:translate(-5px,-4px)}
          68%,75%{transform:translate(5px,-4px)}}`;
    } else if (scene === 'reading') {                        // 阅读分析 = 书桌: 桌从云宝身前向右铺开 + 摊开大书(逐行扫读) + 桌角台灯暖光 + 一摞小书+咖啡杯 + 云宝伏案低头读
      hop = false; sceneW = 165; headTilt = 11; var D = '4.2s';   // 伏案低头读: 桌为主体, 云宝是伏案的参与者
      var dskT = 150, dskL = 48, dskR = 200 + sceneW - 6, dskW = dskR - dskL;  // 桌面顶线/左右(从身前延展到扩展区末)
      var bkCx = 200 + Math.round(sceneW * 0.52), bkTop = dskT - 32, bkHW = 58, bkH = 28;  // 大书中心/顶/半宽/高
      var lampX = dskR - 28, lampBase = dskT - 1;                 // 台灯立柱 x / 灯座 y (靠桌右角)
      var cupX = bkCx - bkHW - 24;                                // 咖啡杯放书左侧桌面(避开脸)
      bgProp = '<g class="' + p + '-fx">' +                       // 背景层: 接地软阴影 + 桌面(向右铺满) + 桌角台灯 + 一摞小书
        '<ellipse cx="' + (CX + 4) + '" cy="' + (P.shadowCy + 2) + '" rx="96" ry="6" fill="rgba(30,30,55,.07)"/>' +
        '<ellipse cx="' + (dskL + dskW * 0.5) + '" cy="' + (dskT + 30) + '" rx="' + (dskW * 0.46) + '" ry="6" fill="rgba(30,30,55,.08)"/>' +
        rect(dskL, dskT, dskW, 9, WOOD, 2) + rect(dskL, dskT + 9, dskW, 6, WOOD_D, 1) +   // 桌面板 + 厚度
        rect(dskL + 10, dskT + 15, 7, 20, WOOD_D, 1) + rect(dskR - 17, dskT + 15, 7, 20, WOOD_D, 1) +   // 两条桌腿
        '<rect x="' + (lampX - 3) + '" y="' + (lampBase - 30) + '" width="6" height="30" rx="2" fill="' + GRY + '"/>' +   // 灯杆
        '<ellipse cx="' + lampX + '" cy="' + lampBase + '" rx="13" ry="3.5" fill="' + GRY2 + '"/>' +                       // 灯座
        '<path d="M' + (lampX + 3) + ' ' + (lampBase - 30) + ' l13 -11 -22 0 Z" fill="' + YEL + '" stroke="' + INK + '" stroke-width="2"/>' +   // 灯罩
        '<ellipse class="' + p + '-glow" cx="' + (lampX - 3) + '" cy="' + (lampBase - 12) + '" rx="34" ry="20" fill="' + BULB + '" opacity=".2"/>' +   // 暖光晕(脉动)
        rect(dskL + 16, dskT - 9, 30, 5, BLU, 1) + rect(dskL + 18, dskT - 13, 28, 5, RED, 1) + rect(dskL + 15, dskT - 17, 32, 5, GRN, 1) +   // 桌左一摞小书
        '</g>';
      floatFx = '<g class="' + p + '-fx">' +                    // 前景静态层(脱离 -tl 旋转组,与桌面共面): 摊开的大书(两页·逐行高亮) + 咖啡杯
        '<path d="M' + bkCx + ' ' + bkTop + ' L' + (bkCx - bkHW) + ' ' + (bkTop + 5) + ' L' + (bkCx - bkHW) + ' ' + (bkTop + bkH) + ' L' + bkCx + ' ' + (bkTop + bkH - 3) + ' Z" fill="' + PAPER + '" stroke="' + INK + '" stroke-width="3.5"/>' +   // 左页
        '<path d="M' + bkCx + ' ' + bkTop + ' L' + (bkCx + bkHW) + ' ' + (bkTop + 5) + ' L' + (bkCx + bkHW) + ' ' + (bkTop + bkH) + ' L' + bkCx + ' ' + (bkTop + bkH - 3) + ' Z" fill="' + PAPER + '" stroke="' + INK + '" stroke-width="3.5"/>' +   // 右页
        '<path d="M' + (bkCx - bkHW) + ' ' + (bkTop + bkH) + ' L' + bkCx + ' ' + (bkTop + bkH - 3) + ' L' + (bkCx + bkHW) + ' ' + (bkTop + bkH) + ' L' + (bkCx + bkHW) + ' ' + (bkTop + bkH + 4) + ' L' + bkCx + ' ' + (bkTop + bkH + 1) + ' L' + (bkCx - bkHW) + ' ' + (bkTop + bkH + 4) + ' Z" fill="' + WOOD_D + '" stroke="' + INK + '" stroke-width="2"/>' +   // 书脊厚度
        '<line x1="' + bkCx + '" y1="' + bkTop + '" x2="' + bkCx + '" y2="' + (bkTop + bkH - 1) + '" stroke="' + INK + '" stroke-width="2"/>' +   // 中缝
        [0, 1, 2, 3].map(function (i) { return '<rect class="' + p + '-ln' + i + '" x="' + (bkCx - bkHW + 8) + '" y="' + (bkTop + 8 + i * 4.5) + '" width="0" height="2.6" rx="1.3" fill="' + GREIGE + '"/>'; }).join('') +   // 左页逐行
        [0, 1, 2, 3].map(function (i) { return '<rect class="' + p + '-lr' + i + '" x="' + (bkCx + 7) + '" y="' + (bkTop + 8 + i * 4.5) + '" width="0" height="2.6" rx="1.3" fill="' + GREIGE + '"/>'; }).join('') +   // 右页逐行
        '<ellipse class="' + p + '-scan" cx="0" cy="0" rx="16" ry="3" fill="' + YEL + '" opacity=".0"/>' +   // 高亮光带(随扫读)
        '<rect x="' + cupX + '" y="' + (dskT - 16) + '" width="16" height="16" rx="2" fill="' + CREAM + '" stroke="' + INK + '" stroke-width="2.5"/>' +   // 咖啡杯身
        '<path d="M' + cupX + ' ' + (dskT - 12) + ' q-7 1 -7 5 q0 4 7 4" fill="none" stroke="' + INK + '" stroke-width="2.5"/>' +   // 杯把(朝左)
        '<ellipse cx="' + (cupX + 8) + '" cy="' + (dskT - 16) + '" rx="7" ry="2.5" fill="' + COFFEE + '"/>' +   // 咖啡面
        '<path class="' + p + '-stm" d="M' + (cupX + 8) + ' ' + (dskT - 19) + ' q-3 -4 0 -8 q3 -4 0 -8" fill="none" stroke="' + SMOKE + '" stroke-width="2" opacity=".55"/>' +   // 热气
        '</g>';
      fx = [0, 1, 2, 3].map(function (i) { return '.' + p + '-ln' + i + '{animation:' + p + '-rd ' + D + ' ease-in-out infinite;animation-delay:' + (i * 0.22).toFixed(2) + 's}.' + p + '-lr' + i + '{animation:' + p + '-rd ' + D + ' ease-in-out infinite;animation-delay:' + (2.1 + i * 0.22).toFixed(2) + 's}'; }).join('') +
        '@keyframes ' + p + '-rd{0%,4%{width:0}18%{width:42px}46%{width:42px}52%,100%{width:0}}' +
        '@keyframes ' + p + '-glow{0%,100%{opacity:.16}50%{opacity:.30}}' +
        '@keyframes ' + p + '-stm{0%{opacity:0}40%{opacity:.55}100%{opacity:0;transform:translateY(-7px)}}' +
        '.' + p + '-stm{animation:' + p + '-stm 2.4s ease-out infinite}' +
        '.' + p + '-scan{animation:' + p + '-scanmv ' + D + ' ease-in-out infinite}@keyframes ' + p + '-scanmv{' +
          '0%,6%{transform:translate(' + (bkCx - bkHW + 28) + 'px,' + (bkTop + 9) + 'px);opacity:0}10%{opacity:.5}24%{transform:translate(' + (bkCx - 12) + 'px,' + (bkTop + 18) + 'px);opacity:.5}30%{opacity:0}' +
          '56%{transform:translate(' + (bkCx + 28) + 'px,' + (bkTop + 9) + 'px);opacity:0}60%{opacity:.5}74%{transform:translate(' + (bkCx + bkHW - 12) + 'px,' + (bkTop + 18) + 'px);opacity:.5}80%,100%{opacity:0}}' +
        '.' + p + '-track{animation:' + p + '-reye ' + D + ' ease-in-out infinite}@keyframes ' + p + '-reye{0%,6%{transform:translate(-4px,6px)}24%{transform:translate(4px,6px)}30%,56%{transform:translate(-4px,6px)}74%{transform:translate(6px,6px)}80%,100%{transform:translate(-4px,6px)}}';
    } else if (scene === 'shield') {
      hop = false; brDur = '3s'; headTilt = -3; eyeDir = [1,3];
      grip('shield', `<path d="M100 128l24 7v14q0 15-24 23-24-8-24-23v-14Z"
          stroke="#233934" stroke-width="3.5" stroke-linejoin="round" fill="#63b97e"/>
        <path d="M82 139l18-6" fill="none" stroke="#afe8bc" stroke-width="3" stroke-linecap="round"/>
        <path class="${p}-check" d="M90 148l7 7 14-15" stroke="#fff" stroke-width="5"
          stroke-linejoin="round" stroke-linecap="round" fill="none"/>`, 37, 150, 21);
      fx = `.${p}-shield{animation:${p}-lift 3s ease-in-out infinite}
        @keyframes ${p}-lift{0%,12%,100%{transform:translateY(3px)}32%,79%{transform:translateY(-4px)}}
        .${p}-check{stroke-dasharray:34;animation:${p}-verify 3s ease-in-out infinite}
        @keyframes ${p}-verify{0%,22%,100%{stroke-dashoffset:34}48%,82%{stroke-dashoffset:0}}`;
    } else if (scene === 'deploying') {                      // 部署上云 = 场景互动: 大发射塔在右(场景主体, 桁架+导流槽+烟雾) + 火箭沿塔点火升空 + 星空在右上空 + 云宝偏左仰望(眼随火箭往上)
      hop = false; headTilt = -8; sceneW = 170;
      var tcx = 290, rw = 12, rn = 122, gy = 178;            // 发射台中心x / 火箭半宽 / 起飞鼻尖y / 共享地面线
      var tlx = tcx - 26, trx = tcx + 26, tth = gy - 136;     // 左塔架x / 右塔架x / 塔架顶y
      bgProp = '<g class="' + p + '-fx">' +                   // 背景(桌宠后): 接地软阴影 + 右上星空 + 发射台基座 + 双侧桁架塔 + 导流槽
        '<ellipse cx="' + tcx + '" cy="' + (gy + 2) + '" rx="86" ry="9" fill="rgba(30,30,55,.07)"/>' +
        [[238, -10], [266, -26], [300, -4], [322, -22], [348, -12], [284, -19], [336, 2]].map(function (s, i) { return '<g class="' + p + '-stw" style="--sd:' + (-i * 0.45) + 's">' + star(s[0], s[1], i % 2 ? 2.6 : 3.6, YEL, '') + '</g>'; }).join('') +
        rect(tcx - 60, gy - 5, 120, 9, DEVICE, 2) + rect(tcx - 52, gy - 1, 104, 7, DEVICE_DK, 2) +
        rect(tcx - 16, gy - 13, 32, 9, GRY, 1) + rect(tcx - 11, gy - 13, 22, 9, INK, 1) +
        [tlx, trx].map(function (lx) { return rect(lx - 3, tth, 6, gy - 5 - tth, GRY); }).join('') +
        [0, 1, 2, 3, 4].map(function (r) { var yy = tth + 8 + r * 22; return rect(tlx, yy, trx - tlx, 4, GRY2) + '<path d="M' + tlx + ' ' + yy + ' L' + trx + ' ' + (yy + 18) + ' M' + trx + ' ' + yy + ' L' + tlx + ' ' + (yy + 18) + '" stroke="' + GRY2 + '" stroke-width="3" fill="none"/>'; }).join('') +
        rect(tlx - 3, tth - 6, trx - tlx + 6, 6, GRY, 1) + rect(tcx - 4, gy - 11, 8, 8, GRN, 1) + '</g>';
      floatFx = '<g class="' + p + '-fx"><g class="' + p + '-rk">' +   // 前景: 火箭沿塔升空 + 摆动焰舌
        '<path d="M' + tcx + ' ' + rn + ' Q' + (tcx + rw) + ' ' + (rn + 14) + ' ' + (tcx + rw) + ' ' + (rn + 36) + ' L' + (tcx - rw) + ' ' + (rn + 36) + ' Q' + (tcx - rw) + ' ' + (rn + 14) + ' ' + tcx + ' ' + rn + ' Z" fill="#fff" stroke="' + INK + '" stroke-width="3.5"/>' +
        '<circle cx="' + tcx + '" cy="' + (rn + 18) + '" r="6" fill="' + BLU + '" stroke="' + INK + '" stroke-width="1.5"/>' +
        '<path d="M' + (tcx - rw) + ' ' + (rn + 27) + ' l-10 14 10 -3 Z" fill="' + RED + '" stroke="' + INK + '" stroke-width="1.5"/><path d="M' + (tcx + rw) + ' ' + (rn + 27) + ' l10 14 -10 -3 Z" fill="' + RED + '" stroke="' + INK + '" stroke-width="1.5"/>' +
        '<g class="' + p + '-fl"><path d="M' + (tcx - 7) + ' ' + (rn + 36) + ' Q' + tcx + ' ' + (rn + 64) + ' ' + (tcx + 7) + ' ' + (rn + 36) + ' Z" fill="' + YEL + '"/><path d="M' + (tcx - 4) + ' ' + (rn + 36) + ' Q' + tcx + ' ' + (rn + 53) + ' ' + (tcx + 4) + ' ' + (rn + 36) + ' Z" fill="' + RED + '"/></g></g>' +
        '<g>' + [-1, 1, -1, 1].map(function (d, i) { return '<circle class="' + p + '-smk" style="--sx:' + (d * (20 + i * 6)) + 'px;--sd:' + (-i * 0.5) + 's" cx="' + tcx + '" cy="' + (gy - 6) + '" r="' + (8 + i) + '" fill="' + SMOKE + '"/>'; }).join('') + '</g></g>';
      fx = '.' + p + '-rk{animation:' + p + '-rk 3s cubic-bezier(.45,0,.65,.45) infinite}@keyframes ' + p + '-rk{0%{transform:translateY(8px);opacity:0}10%{transform:translateY(4px);opacity:1}82%{transform:translateY(-131px);opacity:1}100%{transform:translateY(-149px);opacity:0}}' +
        '.' + p + '-fl{transform-box:fill-box;transform-origin:top;animation:' + p + '-flk .13s ease-in-out infinite}@keyframes ' + p + '-flk{0%,100%{transform:scaleY(.75) scaleX(1.1)}50%{transform:scaleY(1.4) scaleX(.82)}}' +
        '.' + p + '-smk{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-smk 3s var(--sd,0s) ease-out infinite}@keyframes ' + p + '-smk{0%,3%{opacity:0;transform:translate(0,0) scale(.4)}13%{opacity:.7}45%{opacity:0;transform:translate(var(--sx,12px),-6px) scale(1.9)}100%{opacity:0}}' +
        '.' + p + '-stw{transform-box:fill-box;transform-origin:center;animation:' + p + '-stw 1.8s var(--sd,0s) ease-in-out infinite}@keyframes ' + p + '-stw{0%,100%{opacity:.3;transform:scale(.7)}50%{opacity:1;transform:scale(1.1)}}' +
        '.' + p + '-track{animation:' + p + '-deye 3s ease-in-out infinite}@keyframes ' + p + '-deye{0%,12%{transform:translate(7px,5px)}40%{transform:translate(6px,-3px)}75%{transform:translate(5px,-7px)}100%{transform:translate(7px,5px)}}';
    } else if (scene === 'monitor') {                        // 监控 = 机房监控墙: 办公桌(右铺) + 大显示器+副屏(场景主体) + 云宝坐桌前盯屏 + 眼扫屏 + 脸映蓝光
      hop = false; sceneW = 165; headTilt = 4; var D = '2.8s';
      var dy = FOOT + 4;                                                       // 桌面线
      var mw = 104, mh = 62, mx = 232, mtop = dy - 7 - 12 - mh, mbot = dy - 7 - 12;  // 大显示器
      var sw = 42, sh = 30, sx = 180, sbot = dy - 7 - 7, stop = sbot - sh;     // 副屏(左)
      var deskL = CX - 56, deskR = mx + mw + 8;
      var inX = mx + 7, inY = mtop + 7, inW = mw - 14, inH = mh - 14;          // 大屏内显区
      var bn = 6;
      bgProp = '<g class="' + p + '-fx">' +                                    // 背景: 接地影 + 桌面 + 显示器机身 + 副屏机身
        '<ellipse cx="' + Math.round((deskL + deskR) / 2) + '" cy="' + (P.shadowCy + 2) + '" rx="' + Math.round((deskR - deskL) / 2 + 8) + '" ry="9" fill="rgba(30,30,55,.07)"/>' +
        '<ellipse cx="' + (mx + mw / 2) + '" cy="' + (dy + 6) + '" rx="64" ry="7" fill="rgba(30,30,55,.07)"/>' +
        rect(deskL, dy - 4, deskR - deskL, 8, WOOD, 1) + rect(deskL, dy + 4, deskR - deskL, 4, WOOD_D) +
        rect(mx + mw / 2 - 6, mbot, 12, dy - 7 - mbot, DEVICE_DK) + rect(mx + mw / 2 - 22, dy - 9, 44, 6, DEVICE_DK, 2) +
        rect(mx, mtop, mw, mh, DEVICE, 7) + rect(inX, inY, inW, inH, SCREEN_DK, 3) +
        rect(sx + sw / 2 - 4, sbot, 8, dy - 7 - sbot, DEVICE_DK) + rect(sx + sw / 2 - 13, dy - 9, 26, 5, DEVICE_DK, 2) +
        rect(sx, stop, sw, sh, DEVICE, 5) + rect(sx + 4, stop + 4, sw - 8, sh - 8, SCREEN_DK, 2) + '</g>';
      floatFx = '<g class="' + p + '-fx">' +                                   // 前景: 大屏折线+柱状图+扫描线 + 副屏小图 + 脸映蓝光
        '<polyline class="' + p + '-line" points="' + [0, 1, 2, 3, 4, 5, 6].map(function (i) { return (inX + 4 + i * ((inW - 8) / 6)).toFixed(0) + ',' + (inY + 18 + (i % 2 ? 0 : 9)).toFixed(0); }).join(' ') + '" fill="none" stroke="' + GRN + '" stroke-width="1.6" opacity=".9"/>' +
        [0, 1, 2, 3, 4, 5].map(function (i) { return '<rect class="' + p + '-bar' + i + '" x="' + (inX + 6 + i * ((inW - 12) / bn)) + '" y="' + (inY + inH - 16) + '" width="' + (((inW - 12) / bn) - 4).toFixed(1) + '" height="4" fill="' + [GRN, BLU2, YEL, GRN, BLU2, YEL][i] + '"/>'; }).join('') +
        '<rect class="' + p + '-scan" x="' + inX + '" y="' + inY + '" width="' + inW + '" height="2" fill="' + BLU2 + '" opacity=".5"/>' +
        '<rect class="' + p + '-sbar0" x="' + (sx + 8) + '" y="' + (stop + sh - 12) + '" width="4" height="4" fill="' + GRN + '"/>' +
        '<rect class="' + p + '-sbar1" x="' + (sx + 16) + '" y="' + (stop + sh - 12) + '" width="4" height="4" fill="' + YEL + '"/>' +
        '<rect class="' + p + '-sbar2" x="' + (sx + 24) + '" y="' + (stop + sh - 12) + '" width="4" height="4" fill="' + BLU2 + '"/>' +
        '</g>';
      // Reflected light belongs under the eyes. Diffuse the edge so a
      // moving patch cannot be mistaken for a visor.
      inBody = `<defs><radialGradient id="${p}-beam">
        <stop stop-color="#799ed8"/><stop offset="1" stop-color="#799ed8" stop-opacity="0"/>
        </radialGradient></defs>
        <ellipse class="${p}-gl" cx="139" cy="99" rx="33" ry="27" fill="url(#${p}-beam)"/>`;

      fx = [0, 1, 2, 3, 4, 5].map(function (i) { return '.' + p + '-bar' + i + '{transform-box:fill-box;transform-origin:bottom;animation:' + p + '-bar .9s ease-in-out infinite;animation-delay:' + (-i * 0.12).toFixed(2) + 's}'; }).join('') +
        '@keyframes ' + p + '-bar{0%,100%{transform:scaleY(1)}50%{transform:scaleY(4)}}' +
        [0, 1, 2].map(function (i) { return '.' + p + '-sbar' + i + '{transform-box:fill-box;transform-origin:bottom;animation:' + p + '-sbar 1.1s ease-in-out infinite;animation-delay:' + (-i * 0.2).toFixed(2) + 's}'; }).join('') +
        '@keyframes ' + p + '-sbar{0%,100%{transform:scaleY(1)}50%{transform:scaleY(2.4)}}' +
        '.' + p + '-line{stroke-dasharray:3 4;animation:' + p + '-line 1.4s linear infinite}@keyframes ' + p + '-line{to{stroke-dashoffset:-14}}' +
        '.' + p + '-scan{animation:' + p + '-scan 2.6s linear infinite}@keyframes ' + p + '-scan{0%{transform:translateY(0)}100%{transform:translateY(' + (inH - 2) + 'px)}}' +
        '.' + p + '-gl{animation:' + p + '-gl ' + D + ' ease-in-out infinite}@keyframes ' + p + '-gl{0%,100%{opacity:.04}50%{opacity:.16}}' +
        '.' + p + '-track{animation:' + p + '-meye ' + D + ' ease-in-out infinite}@keyframes ' + p + '-meye{0%,100%{transform:translate(9px,2px)}30%{transform:translate(12px,3px)}55%{transform:translate(10px,-1px)}80%{transform:translate(13px,2px)}}';
    } else if (scene === 'snapshot') {
      hop = false; brDur = '3.2s';
      grip('camera', `<rect x="74" y="124" width="18" height="9" rx="3" fill="${DEVICE_DK}"/>
        <rect x="67" y="129" width="66" height="36" rx="7" stroke="${INK}" stroke-width="3" fill="${DEVICE}"/>
        <path d="M70 136h60" stroke="${GRY2}" stroke-width="3"/>
        <circle cx="100" cy="147" r="13" fill="${SCREEN_DK}" stroke="${SMOKE}" stroke-width="3"/>
        <circle cx="100" cy="147" r="8" fill="${BLU}"/>
        <circle cx="97" cy="144" r="3" fill="#fff"/>
        <rect x="117" y="132" width="10" height="6" rx="2" fill="#ffe8ba"/>
        <g class="${p}-flash">${star(122,135,18,'#fff6d8','')}
        <path d="M126 120l3-6m7 13 6-4" stroke="#efb44b" stroke-width="3" stroke-linecap="round"/></g>`,
        42, 149, -31);
      fx = `.${p}-camera{transform-origin:100px 148px;animation:${p}-raise 3.2s ease-in-out infinite}
        @keyframes ${p}-raise{0%,10%,76%,100%{transform:none}34%,53%{transform:translateY(-47px)}
          46%{transform:translateY(-45px) rotate(-2deg)}}
        .${p}-flash{transform-origin:122px 135px;opacity:0;animation:${p}-flash 3.2s ease-out infinite}
        @keyframes ${p}-flash{0%,42%,51%,100%{opacity:0;transform:scale(.25)}
          44%{opacity:1;transform:scale(1.12)}}`;
    } else if (scene === 'coffee') {                         // 喝咖啡 = 场景互动: 云宝坐在大圆咖啡桌前(咖啡角·场景为主体·桌宠偏左) — 桌上取杯→送嘴→后仰啜→放回, 眼随杯+啜时眯眼; 桌上咖啡杯+碟·糖罐·小蛋糕·小绿植
      hop = false; sceneW = 128; headTilt = .01;
      // The saucer is fixed to the table. The handle follows the paw on
      // both the outbound and return arc. Keep the steam behind the face.
      bgProp = `<ellipse cx="261" cy="177" rx="66" ry="6" fill="#22253f" opacity=".09"/>
        <g stroke="#432f27" stroke-width="3">
          <path d="M225 143v30m81-30v30" stroke-width="8" stroke-linecap="round"/>
          <rect x="194" y="130" width="136" height="15" rx="7" fill="#daaa75"/>
          <path d="M286 110h28l-4 19h-20Z" fill="#be7858"/>
          <path d="M300 109q-17-1-18-22 17 4 18 22Zm1 0q1-19 18-21-1 18-18 21Z" fill="#86bf82"/>
          <path d="M207 126h52" stroke-width="5" stroke-linecap="round"/>
        </g>`;
      var cup = `<g class="${p}-mug">
        <path d="M216 100h-7a8 8 0 0 0 0 16h9" fill="none" stroke="#48342a" stroke-width="5"/>
        <path d="M214 98h38v14q0 12-14 12h-10q-14 0-14-12Z" fill="#fff5df" stroke="#48342a" stroke-width="3.5"/>
        <ellipse cx="233" cy="98" rx="19" ry="4.5" stroke="#48342a" stroke-width="3" fill="#85543b"/>
        <path d="M225 108h14" stroke="#dd9c65" stroke-width="3" stroke-linecap="round"/>
        <g class="${p}-steam" stroke="#948578" fill="none" stroke-width="3.4" stroke-linecap="round">
          <path d="M226 86q5-4 0-10t0-9m14 21q4-3 0-7t0-7"/>
        </g></g>`;
      floatFx = `<g class="${p}-lift">${cup}${paw(handRg,HRp,207,114,-24)}</g>`;
      handRg = '';
      fx = `.${p}-lift{transform-origin:207px 114px;animation:${p}-cupArc 5.2s ease-in-out infinite}
        .${p}-mug{transform-origin:232px 108px;animation:${p}-cupTip 5.2s ease-in-out infinite}
        @keyframes ${p}-cupArc{
          0%,12%,88%,100%{transform:none}
          28%,73%{transform:translate(-48px,8px)}
          44%,60%{transform:translate(-110px,20px)}}
        @keyframes ${p}-cupTip{0%,32%,70%,100%{transform:none}47%,60%{transform:rotate(11deg)}}
        .${p}-track{animation:${p}-cupGaze 5.2s ease-in-out infinite}
        @keyframes ${p}-cupGaze{0%,12%,88%,100%{transform:translate(6px,3px)}
          43%,61%{transform:translate(1px,4px)}}
        .${p}-bl{animation:${p}-cupBlink 5.2s ease-in-out infinite}
        @keyframes ${p}-cupBlink{0%,42%,69%,100%{transform:none}48%,60%{transform:scaleY(.13)}}
        .${p}-steam{animation:${p}-steam 5.2s ease-out infinite}
        @keyframes ${p}-steam{0%,13%,31%,72%,100%{opacity:0}
          8%,85%{opacity:.65}0%,72%{transform:none}
          15%,100%{transform:translateY(-13px)}}`;
    } else if (scene === 'watering') {                       // 养护 = 持壶浇花 hero: 大盆栽固定右侧(x≈285) + 桌宠偏左侧身持水壶 + 倾壶水流落花 + 花叶鼓动
      hop = false; sceneW = 133; headTilt = 3; brDur = '4.6s';
      // First raise the spout above the soil, then pour downwards. A common
      // pivot carries the handle, the spout and the wrist during the tilt.
      var fpx = 286, fcy = 87;
      bgProp = `<ellipse cx="286" cy="179" rx="43" ry="6" fill="#242333" opacity=".09"/>
        <path d="M259 146h54l-7 30h-40Z" stroke="#483228" stroke-width="3.5" fill="#e1a16d"/>
        <rect x="254" y="136" width="64" height="12" rx="4" fill="#f3c28e" stroke="#483228" stroke-width="3.5"/>
        <rect x="283" y="98" width="6" height="36" rx="3" fill="#618648"/>
        <g class="${p}-leaf" stroke="#32432a" stroke-width="2.7" fill="#8bc769">
          <path d="M286 130q-19-2-26-18 19 0 26 18Zm1-3q4-20 27-21-4 18-27 21Z"/>
        </g>
        <g class="${p}-fl">
          ${[0,1,2,3,4].map(function (i) {
            var a = (i * .4 - .5) * Math.PI;
            return `<circle cx="${fpx+15*Math.cos(a)}" cy="${fcy+15*Math.sin(a)}" r="11"
              fill="#ff99a7" stroke="#481f29" stroke-width="2.7"/>`;
          }).join('')}
          <circle cx="286" cy="87" r="10.5" fill="${YEL}" stroke="#481f29" stroke-width="3"/>
        </g>`;
      floatFx = `<g class="${p}-rh"><g stroke="${DEVICE_DK}" stroke-width="3.5" stroke-linejoin="round">
          <path d="M173 134a14 14 0 1 1 0-18" fill="none"/>
          <path d="M210 130l24-23 7 6-31 37h-37v-35h37Z" fill="#90bcff"/>
          <path d="M172 116h40m19-12 11 11" stroke-linecap="round"/>
          <path d="M181 123v16" stroke="#e1efff" stroke-linecap="round"/>
        </g>${paw(handRg,HRp,162,130,-20)}</g>
        ${[0,.21,.42,.63,.84,1.05].map(function (delay) {
          return `<path class="${p}-water" d="M257 114q-6 8 0 8t0-8" fill="${WATER}" style="animation-delay:${delay}s"/>`;
        }).join('')}
        <g class="${p}-bloomLight">${star(314,58,8,YEL,'')}${star(258,67,5,ORANGE,'')}</g>`;
      handRg = '';
      fx = `.${p}-rh{transform-origin:190px 132px;animation:${p}-pour 4.6s ease-in-out infinite}
        @keyframes ${p}-pour{0%,12%,91%,100%{transform:translate(-17px,12px) rotate(-6deg)}
          25%,76%{transform:translate(14px,-2px)}34%,66%{transform:translate(15px,-22px) rotate(30deg)}}
        .${p}-water{opacity:0;animation:${p}-drop 4.6s linear infinite}
        @keyframes ${p}-drop{0%,34%,45%,100%{opacity:0}34%{transform:none}
          36%{opacity:1}39%{transform:translate(8px,6px)}43%{opacity:1}45%{transform:translate(14px,17px)}}
        .${p}-fl{transform-origin:286px 87px;animation:${p}-bloom 4.6s ease-in-out infinite}
        @keyframes ${p}-bloom{0%,45%,100%{transform:scale(.72)}62%{transform:scale(1.09) rotate(-7deg)}
          71%,90%{transform:scale(1) rotate(4deg)}}
        .${p}-bloomLight{animation:${p}-shine 4.6s ease-out infinite}
        @keyframes ${p}-shine{0%,55%,84%,100%{opacity:0}66%{opacity:1}81%{transform:translateY(-7px)}}
        .${p}-track{animation:${p}-gaze 4.6s ease-in-out infinite}
        @keyframes ${p}-gaze{0%,100%{transform:translate(6px,4px)}38%,70%{transform:translate(6px,-2px)}}`;
    } else if (scene === 'saving') {                         // 降本省钱 = 抛金币进存钱猪: 猪在右(场景主体,做大) + 云宝抛币 + 弧线飞行 + 入罐弹一下 + ¥省冒出 + 眼追币飞行
      hop = false; sceneW = 165; var D = '3.0s';
      var jx = 285, gy = FOOT + 4, slotX = jx + 4, slotY = gy - 64;        // 猪心x/地面线/投币口x,y(猪背上)
      var chx = CX + 50, chy = HANDMID_Y - 2;                              // 金币起手x,y(贴右爪)
      var apexX = Math.round((chx + slotX) / 2), apexY = 58;              // 弧线顶点
      bgProp = '<g class="' + p + '-fx">' +
        '<ellipse cx="' + jx + '" cy="' + (P.shadowCy + 4) + '" rx="66" ry="11" fill="rgba(30,30,55,.08)"/>' +
        '<g class="' + p + '-jar">' +
        rect(jx - 32, gy - 14, 11, 14, CLAY_D, 3) + rect(jx - 10, gy - 14, 11, 14, CLAY_D, 3) +
        rect(jx + 14, gy - 14, 11, 14, CLAY_D, 3) + rect(jx + 36, gy - 14, 11, 14, CLAY_D, 3) +
        '<path d="M' + (jx + 40) + ' ' + (gy - 30) + ' q16 -3 9 11" fill="none" stroke="' + PINK_BODY + '" stroke-width="5" stroke-linecap="round"/>' +
        '<ellipse cx="' + jx + '" cy="' + (gy - 37) + '" rx="55" ry="42" fill="' + PINK + '" stroke="' + INK + '" stroke-width="4"/>' +
        '<path d="M' + (jx - 31) + ' ' + (gy - 67) + ' l-9 -23 24 13 Z" fill="' + PINK + '" stroke="' + INK + '" stroke-width="3"/>' +
        '<path d="M' + (jx + 31) + ' ' + (gy - 67) + ' l9 -23 -24 13 Z" fill="' + PINK + '" stroke="' + INK + '" stroke-width="3"/>' +
        '<ellipse cx="' + (jx - 48) + '" cy="' + (gy - 28) + '" rx="12" ry="15" fill="' + PINK_BODY + '" stroke="' + INK + '" stroke-width="3"/>' +
        '<circle cx="' + (jx - 52) + '" cy="' + (gy - 28) + '" r="2.4" fill="' + INK + '"/><circle cx="' + (jx - 45) + '" cy="' + (gy - 28) + '" r="2.4" fill="' + INK + '"/>' +
        '<circle cx="' + (jx - 18) + '" cy="' + (gy - 44) + '" r="4" fill="' + INK + '"/>' +
        '<circle cx="' + (jx + 14) + '" cy="' + (gy - 44) + '" r="4" fill="' + INK + '"/>' +
        '<path d="M' + (jx - 6) + ' ' + (gy - 32) + ' q6 6 12 0" fill="none" stroke="' + INK + '" stroke-width="2.5" stroke-linecap="round"/>' +
        '<g class="' + p + '-slot"><rect x="' + (slotX - 13) + '" y="' + slotY + '" width="26" height="6" rx="3" fill="' + INK + '"/></g></g></g>';
      floatFx = '<g class="' + p + '-fx">' +
        '<g class="' + p + '-coin"><circle cx="' + chx + '" cy="' + chy + '" r="10" fill="' + YEL + '" stroke="' + INK + '" stroke-width="2.5"/><text x="' + chx + '" y="' + (chy + 4) + '" font-size="13" font-family="system-ui" font-weight="800" fill="' + INK + '" text-anchor="middle">¥</text></g>' +
        '<text class="' + p + '-save" x="' + jx + '" y="' + (slotY - 16) + '" font-size="15" font-family="system-ui" font-weight="800" fill="' + GRN + '" text-anchor="middle">¥省</text>' +
        '<g class="' + p + '-spk"><path d="M' + (jx + 30) + ' ' + (slotY - 30) + ' l5 -5 m-5 5 l-5 -5 m5 5 l5 5 m-5 -5 l-5 5" stroke="' + YEL + '" stroke-width="2.5" stroke-linecap="round"/></g></g>';
      customHandCss = '.' + p + '-pr{transform-origin:' + HRp[0] + 'px ' + HRp[1] + 'px;animation:' + p + '-toss ' + D + ' cubic-bezier(.4,0,.5,1) infinite}@keyframes ' + p + '-toss{0%,12%{transform:translate(0,2px) rotate(-14deg)}20%{transform:translate(10px,-12px) rotate(26deg)}30%{transform:translate(4px,-4px) rotate(8deg)}44%,100%{transform:translate(0,0) rotate(0deg)}}';
      fx = '.' + p + '-coin{transform-box:fill-box;transform-origin:center;animation:' + p + '-fly ' + D + ' linear infinite}@keyframes ' + p + '-fly{0%,14%{transform:translate(0,0) rotate(0deg);opacity:1}20%{transform:translate(' + (apexX - chx) + 'px,' + (apexY - chy) + 'px) rotate(180deg)}34%{transform:translate(' + (slotX - chx) + 'px,' + (slotY - 4 - chy) + 'px) rotate(360deg);opacity:1}38%{transform:translate(' + (slotX - chx) + 'px,' + (slotY + 10 - chy) + 'px) rotate(400deg);opacity:0}60%{opacity:0;transform:translate(0,0) rotate(0deg)}82%,100%{opacity:1;transform:translate(0,0) rotate(0deg)}}' +
        '.' + p + '-jar{transform-box:fill-box;transform-origin:center bottom;animation:' + p + '-jarb ' + D + ' ease-in-out infinite}@keyframes ' + p + '-jarb{0%,34%{transform:scale(1)}40%{transform:scaleY(.86) scaleX(1.08) translateY(2px)}48%{transform:scaleY(1.05) scaleX(.97)}56%,100%{transform:scale(1)}}' +
        '.' + p + '-slot{transform-box:fill-box;transform-origin:center;animation:' + p + '-slotf ' + D + ' ease-out infinite}@keyframes ' + p + '-slotf{0%,34%{transform:scaleX(1)}40%{transform:scaleX(1.3)}50%,100%{transform:scaleX(1)}}' +
        '.' + p + '-save{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-savep ' + D + ' ease-out infinite}@keyframes ' + p + '-savep{0%,40%{opacity:0;transform:translateY(6px) scale(.5)}50%{opacity:1;transform:translateY(0) scale(1)}70%,100%{opacity:0;transform:translateY(-12px) scale(1)}}' +
        '.' + p + '-spk{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-spkp ' + D + ' ease-out infinite}@keyframes ' + p + '-spkp{0%,38%{opacity:0;transform:scale(.3)}44%{opacity:1;transform:scale(1.1)}54%,100%{opacity:0;transform:scale(.3)}}' +
        '.' + p + '-track{animation:' + p + '-seye ' + D + ' ease-in-out infinite}@keyframes ' + p + '-seye{0%,12%{transform:translate(4px,4px)}20%{transform:translate(7px,-3px)}34%{transform:translate(9px,2px)}44%{transform:translate(9px,3px)}60%,100%{transform:translate(4px,4px)}}';
      headTilt = 7;
    } else if (scene === 'scaling') {                        // 弹性伸缩 = 自动扩容: 右侧大机柜实例一格格自下而上叠加(逐格弹出点亮) + ↑冒出扩容 + 云宝偏左呈现手势(右爪指向机柜) + 眼看机柜长高·微抬头
      hop = false; sceneW = 165; var D = '3s';
      headTilt = -7;
      var sx = 285, gy = FOOT + 2, bw = 56, bh = 18, step = bh + 3;
      var srv = function (by, lit) {
        var led = lit ? GRN : GRY;
        return rect(sx - bw / 2, by, bw, bh, DEVICE, 3) + rect(sx - bw / 2, by, bw, 5, DEVICE_DK, 3) +
          '<circle cx="' + (sx - bw / 2 + 9) + '" cy="' + (by + bh - 6) + '" r="2.8" fill="' + led + '"/>' +
          '<circle cx="' + (sx - bw / 2 + 17) + '" cy="' + (by + bh - 6) + '" r="2.8" fill="' + (lit ? YEL : GRY) + '"/>' +
          rect(sx - bw / 2 + 26, by + bh - 8, 22, 3.5, BLU2) + rect(sx - bw / 2 + 26, by + 5, 22, 3, GRY2) +
          '<rect x="' + (sx - bw / 2) + '" y="' + by + '" width="' + bw + '" height="' + bh + '" rx="3" fill="none" stroke="' + INK + '" stroke-width="2.5"/>';
      };
      var rackTop = gy - bh - 4 * step;
      bgProp = '<g class="' + p + '-fx"><ellipse cx="' + sx + '" cy="' + (P.shadowCy + 3) + '" rx="50" ry="9" fill="rgba(30,30,55,.08)"/>' +
        '<ellipse cx="' + Math.round((CX + 150) / 2) + '" cy="' + (P.shadowCy + 4) + '" rx="78" ry="8" fill="rgba(30,30,55,.06)"/>' +
        '<g><rect x="' + (sx - bw / 2 - 5) + '" y="' + (rackTop - 7) + '" width="' + (bw + 10) + '" height="' + (gy - rackTop + 12) + '" rx="6" fill="none" stroke="' + GRY + '" stroke-width="2" stroke-dasharray="5 5"/>' + srv(gy - bh, true) + '</g></g>';
      floatFx = '<g class="' + p + '-fx">' +
        [1, 2, 3, 4].map(function (i) { return '<g class="' + p + '-es' + i + '">' + srv(gy - bh - i * step, true) + '</g>'; }).join('') +
        '<g class="' + p + '-up" stroke="' + GRN + '" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M' + sx + ' ' + (rackTop - 8) + ' v-20 M' + (sx - 8) + ' ' + (rackTop - 20) + ' l8 -9 8 9"/></g>' +
        '</g>';
      customHandCss = '.' + p + '-pr{transform-origin:' + HRp[0] + 'px ' + HRp[1] + 'px;transform:translate(22px,-26px) rotate(-30deg)}.' + p + '-pl{transform-origin:' + HL[0] + 'px ' + HL[1] + 'px;transform:translate(4px,-10px) rotate(-10deg)}';
      fx = [1, 2, 3, 4].map(function (i) { var a = [18, 33, 48, 63][i - 1]; return '.' + p + '-es' + i + '{transform-box:fill-box;transform-origin:center bottom;opacity:0;animation:' + p + '-es' + i + ' ' + D + ' ease-out infinite}@keyframes ' + p + '-es' + i + '{0%,' + (a - 9) + '%{opacity:0;transform:scaleY(0)}' + a + '%{opacity:1;transform:scaleY(1.18)}' + (a + 5) + '%,82%{transform:scaleY(1);opacity:1}90%,100%{opacity:0;transform:scaleY(0)}}'; }).join('') +
        '.' + p + '-up{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-supp ' + D + ' ease-out infinite}@keyframes ' + p + '-supp{0%,68%{opacity:0;transform:translateY(8px) scale(.6)}77%{opacity:1;transform:translateY(0) scale(1)}88%,100%{opacity:0;transform:translateY(-10px)}}' +
        '.' + p + '-track{animation:' + p + '-sceye ' + D + ' ease-in-out infinite}@keyframes ' + p + '-sceye{0%,18%{transform:translate(7px,2px)}42%{transform:translate(8px,-2px)}64%,82%{transform:translate(9px,-6px)}90%,100%{transform:translate(7px,2px)}}';
      } else if (scene === 'balancing') {                      // 负载均衡 = 踩球平衡: 大球(场景主体·脚下偏右) + 云宝左右轻摆保持平衡 + 顶部调度点把流量均匀分发到左右两小节点 + 眼随摆动微调
      hop = false; sceneW = 0; var D = '3.2s';
      var bx = CX, R = 29, by = FOOT - 23;
      var gy = FOOT + 4, lnx = bx - 64, rnx = bx + 64, ny = gy - 9;   // 地面线 / 左右小节点x / 节点中心y
      var dpx = bx, dpy = by;
      var node = function (nx, fill) {                      // 小节点(分发目标·机柜小盒)
        return rect(nx - 14, ny - 9, 28, 18, DEVICE, 3) + rect(nx - 14, ny - 9, 28, 4, DEVICE_DK, 3) +
          '<circle cx="' + (nx - 8) + '" cy="' + (ny + 4) + '" r="2.2" fill="' + fill + '"/>' + rect(nx - 2, ny + 1, 12, 2.5, BLU2) +
          '<rect x="' + (nx - 14) + '" y="' + (ny - 9) + '" width="28" height="18" rx="3" fill="none" stroke="' + INK + '" stroke-width="2.5"/>';
      };
      bgProp = '<g class="' + p + '-fx">' +
        '<ellipse cx="' + Math.round((CX + bx) / 2) + '" cy="' + (P.shadowCy - 1) + '" rx="95" ry="9" fill="rgba(30,30,55,.07)"/>' +
        node(lnx, GRN) + node(rnx, GRN) +                   // 两个小节点(固定在地面)
        '<g class="' + p + '-ball"><circle cx="' + bx + '" cy="' + by + '" r="' + R + '" fill="' + BLU + '" stroke="' + INK + '" stroke-width="3.5"/>' +   // 大球(场景主体,随平衡反相微摆)
        '<path d="M' + (bx - R + 4) + ' ' + (by - 9) + ' q' + R + ' 14 ' + (2 * R - 8) + ' 0" fill="none" stroke="' + BLU2 + '" stroke-width="3" stroke-linecap="round"/>' +
        '<path d="M' + (bx - R + 9) + ' ' + (by + 8) + ' q' + (R - 4) + ' 12 ' + (2 * R - 18) + ' 0" fill="none" stroke="' + BLU2 + '" stroke-width="3" stroke-linecap="round" opacity=".7"/>' +
        '<ellipse cx="' + (bx - 11) + '" cy="' + (by - 13) + '" rx="7" ry="5" fill="#fff" opacity=".55"/></g>' +

        '<g class="' + p + '-disp"><circle cx="' + dpx + '" cy="' + dpy + '" r="11" fill="' + ORANGE + '" stroke="' + INK + '" stroke-width="3"/><path d="M' + (dpx - 4) + ' ' + dpy + ' h8 M' + dpx + ' ' + (dpy - 4) + ' v8" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/></g></g>';   // 顶部调度点 LB
      floatFx = '<g class="' + p + '-fx" fill="' + YEL + '" stroke="' + INK + '" stroke-width="2">' +
        '<circle class="' + p + '-pL" cx="' + dpx + '" cy="' + dpy + '" r="5"/>' +     // 向左分发的流量点
        '<circle class="' + p + '-pR" cx="' + dpx + '" cy="' + dpy + '" r="5"/>' +     // 向右分发的流量点
        '<g class="' + p + '-okL" stroke="' + GRN + '" stroke-width="3" stroke-linecap="round" fill="none" opacity="0"><path d="M' + (lnx - 5) + ' ' + (ny - 18) + ' l4 5 7 -9"/></g>' +   // 左节点接收✓
        '<g class="' + p + '-okR" stroke="' + GRN + '" stroke-width="3" stroke-linecap="round" fill="none" opacity="0"><path d="M' + (rnx - 5) + ' ' + (ny - 18) + ' l4 5 7 -9"/></g></g>';   // 右节点接收✓
      customHandCss = '.' + p + '-pr{transform-origin:' + HRp[0] + 'px ' + HRp[1] + 'px;animation:' + p + '-barmR ' + D + ' ease-in-out infinite}@keyframes ' + p + '-barmR{0%,15%{transform:translate(6px,-2px) rotate(22deg)}38%{transform:translate(10px,-12px) rotate(-30deg)}62%{transform:translate(2px,6px) rotate(40deg)}85%,100%{transform:translate(6px,-2px) rotate(22deg)}}' +   // 右臂外展配平
        '.' + p + '-pl{transform-origin:' + HL[0] + 'px ' + HL[1] + 'px;animation:' + p + '-barmL ' + D + ' ease-in-out infinite}@keyframes ' + p + '-barmL{0%,15%{transform:translate(-2px,2px) rotate(-20deg)}38%{transform:translate(-6px,8px) rotate(34deg)}62%{transform:translate(-9px,-10px) rotate(-40deg)}85%,100%{transform:translate(-2px,2px) rotate(-20deg)}}';   // 左臂外展配平(反相)
      fx = '.' + p + '-pose{transform-origin:' + CX + 'px ' + FOOT + 'px;animation:' + p + '-bteeter ' + D + ' ease-in-out infinite}@keyframes ' + p + '-bteeter{0%,15%{transform:rotate(3deg)}38%{transform:rotate(-7deg)}62%{transform:rotate(8deg)}85%,100%{transform:rotate(3deg)}}' +   // 身体踩球摆动(绕脚底)
        '.' + p + '-ball{transform-box:fill-box;transform-origin:center;animation:' + p + '-broll ' + D + ' ease-in-out infinite}@keyframes ' + p + '-broll{0%,15%{transform:rotate(-5deg)}38%{transform:rotate(9deg)}62%{transform:rotate(-11deg)}85%,100%{transform:rotate(-5deg)}}' +   // 球反相滚动配合
        '.' + p + '-disp{transform-box:fill-box;transform-origin:center;animation:' + p + '-bdisp ' + D + ' ease-in-out infinite}@keyframes ' + p + '-bdisp{0%,18%{transform:scale(1)}30%{transform:scale(1.18)}50%{transform:scale(1)}58%{transform:scale(1.18)}78%,100%{transform:scale(1)}}' +   // 调度点每次分发脉冲
        '.' + p + '-pL{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-bpL ' + D + ' linear infinite}@keyframes ' + p + '-bpL{0%,20%{opacity:0;transform:translate(0,0)}24%{opacity:1;transform:translate(0,0)}42%{opacity:1;transform:translate(' + (lnx - dpx) + 'px,' + (ny - 18 - dpy) + 'px)}47%,100%{opacity:0;transform:translate(' + (lnx - dpx) + 'px,' + (ny - 18 - dpy) + 'px)}}' +   // 流量点飞向左节点
        '.' + p + '-pR{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-bpR ' + D + ' linear infinite}@keyframes ' + p + '-bpR{0%,48%{opacity:0;transform:translate(0,0)}52%{opacity:1;transform:translate(0,0)}70%{opacity:1;transform:translate(' + (rnx - dpx) + 'px,' + (ny - 18 - dpy) + 'px)}75%,100%{opacity:0;transform:translate(' + (rnx - dpx) + 'px,' + (ny - 18 - dpy) + 'px)}}' +   // 流量点飞向右节点(同量·均衡)
        '.' + p + '-okL{transform-box:fill-box;transform-origin:center;animation:' + p + '-bokL ' + D + ' ease-out infinite}@keyframes ' + p + '-bokL{0%,42%{opacity:0;transform:scale(.5)}47%{opacity:1;transform:scale(1)}60%,100%{opacity:0}}' +
        '.' + p + '-okR{transform-box:fill-box;transform-origin:center;animation:' + p + '-bokR ' + D + ' ease-out infinite}@keyframes ' + p + '-bokR{0%,70%{opacity:0;transform:scale(.5)}75%{opacity:1;transform:scale(1)}88%,100%{opacity:0}}' +
        '.' + p + '-track{animation:' + p + '-beye ' + D + ' ease-in-out infinite}@keyframes ' + p + '-beye{0%,15%{transform:translate(-2px,2px)}38%{transform:translate(-6px,1px)}62%{transform:translate(7px,2px)}85%,100%{transform:translate(-2px,2px)}}';   // 眼随摆动反向微调保持平衡感
      } else if (scene === "training") {                       // 训练加速=投喂数据卡,进度条逐格填充,机器发光冒火花
  hop = false; sceneW = 165; var D = '3.2s';
  // ---- 几何: 大训练机/GPU机箱做场景主体,移进右侧扩展区 ----
  var mx = 285, gy = FOOT + 6;                // 机箱中心x / 机箱底y(接地线≈178)
  var bw = 92, bh = 104;                       // 机箱宽高(主体,高≥100)
  var bx = mx - bw / 2, by = gy - bh;          // 机箱左上(by≈74)
  var slotX = bx - 13, slotY = by + 30, slotW = 17, slotH = 13; // 投喂口(机箱左侧,朝向桌宠)
  // 进度条(机箱正面下部)
  var pbX = bx + 12, pbW = bw - 24, pbY = by + bh - 22, pbH = 11;
  var STEPS = 4;                               // 进度分4格
  // 数据卡几何
  var cardW = 16, cardH = 21;
  // ---- helper: GPU 机箱 ----
  var box = function () {
    var s = '';
    // 机身
    s += rect(bx, by, bw, bh, DEVICE, 6);
    s += rect(bx, by, bw, 22, DEVICE_DK, 6);          // 顶盖深色
    // 散热格栅(顶部)
    for (var g = 0; g < 6; g++) s += rect(bx + 12 + g * 12, by + 7, 7, 8, GRY2, 1.5);
    // 屏幕窗(显示训练中)
    s += rect(bx + 14, by + 32, bw - 28, 34, SCREEN_DK, 4);
    s += rect(bx + 14, by + 32, bw - 28, 34, 'none', 4).replace('/>', ' stroke="' + INK + '" stroke-width="2"/>');
    // 屏内波形(四条柱,代表loss曲线/算力)
    s += '<g class="' + p + '-bars">' +
      rect(bx + 24, by + 52, 7, 10, GRN) + rect(bx + 36, by + 44, 7, 18, GRN) +
      rect(bx + 48, by + 48, 7, 14, GRN) + rect(bx + 60, by + 40, 7, 22, GRN) + '</g>';
    // 进度条底槽
    s += rect(pbX, pbY, pbW, pbH, SCREEN_DK, 4);
    s += rect(pbX, pbY, pbW, pbH, 'none', 4).replace('/>', ' stroke="' + INK + '" stroke-width="2"/>');
    // 投喂口
    s += rect(slotX, slotY, slotW, slotH, INK, 2.5);
    s += rect(slotX + 2, slotY + 3, slotW - 4, slotH - 6, COFFEE, 1.5);
    // 底座支脚
    s += rect(bx + 8, gy - 5, 11, 5, DEVICE_DK, 1.5) + rect(bx + bw - 19, gy - 5, 11, 5, DEVICE_DK, 1.5);
    // 描边
    s += '<rect x="' + bx + '" y="' + by + '" width="' + bw + '" height="' + bh + '" rx="6" fill="none" stroke="' + INK + '" stroke-width="3"/>';
    return s;
  };
  // ---- helper: 数据卡(一张投喂物) ----
  var dcard = function () {
    return rect(0, 0, cardW, cardH, BLU2, 2.5) + rect(0, 0, cardW, 6, BLU, 2.5) +
      rect(3, 10, cardW - 6, 2.2, '#fff') + rect(3, 14, cardW - 8, 2.2, '#fff') +
      '<rect x="0" y="0" width="' + cardW + '" height="' + cardH + '" rx="2.5" fill="none" stroke="' + INK + '" stroke-width="2"/>';
  };
  // ---- 背景层: 地面影 + 机箱接地软影 + 机箱主体 + 进度填充格(进度条在机身上,属背景层) ----
  bgProp = '<g class="' + p + '-fx">' +
    '<ellipse cx="' + CX + '" cy="' + (P.shadowCy + 2) + '" rx="70" ry="8" fill="rgba(30,30,55,.07)"/>' +
    '<ellipse cx="' + mx + '" cy="' + (gy + 2) + '" rx="58" ry="9" fill="rgba(30,30,55,.07)"/>' +
    box() +
    // 进度填充: 4 格,逐格点亮,卡 beat
    [1, 2, 3, 4].map(function (i) {
      var segW = (pbW - 3) / STEPS;
      return '<g class="' + p + '-pf' + i + '">' + rect(pbX + 1.5 + (i - 1) * segW, pbY + 1.5, segW - 1.5, pbH - 3, GRN, 2) + '</g>';
    }).join('') +
    '</g>';
  // ---- 前景层: 飞行的数据卡(投喂动作) + 投喂口火花 + 机箱顶火花 ----
  floatFx = '<g class="' + p + '-fx">' +
    // 投喂中的数据卡(从云宝右爪飞向投喂口)
    '<g class="' + p + '-fly"><g transform="translate(' + (slotX - cardW - 6) + ',' + (slotY - 4) + ')">' + dcard() + '</g></g>' +
    // 投喂口火花
    '<g class="' + p + '-spk" stroke="' + YEL + '" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M' + (slotX - 4) + ' ' + (slotY + slotH / 2) + ' l-10 -6 M' + (slotX - 4) + ' ' + (slotY + slotH / 2) + ' l-11 1 M' + (slotX - 4) + ' ' + (slotY + slotH / 2) + ' l-9 7"/></g>' +
    // 机箱顶冒出的算力火花(完成反应)
    '<g class="' + p + '-glow"><circle cx="' + (mx - 14) + '" cy="' + (by - 5) + '" r="3" fill="' + YEL + '"/>' +
    '<circle cx="' + (mx + 10) + '" cy="' + (by - 9) + '" r="2.4" fill="' + ORANGE + '"/>' +
    star(mx, by - 7, 5.5, YEL, p + '-st') +
    star(mx + 22, by - 2, 3.5, ORANGE, p + '-st') + '</g>' +
    '</g>';
  // ---- 动手: 右爪举数据卡做投喂动作(递向机器) ----
  customHandCss = '.' + p + '-pr{transform-origin:' + HRp[0] + 'px ' + HRp[1] + 'px;animation:' + p + '-feed ' + D + ' ease-in-out infinite}' +
    '.' + p + '-pl{transform-origin:' + HL[0] + 'px ' + HL[1] + 'px;transform:translate(4px,-6px) rotate(-8deg)}';
  // ---- fx: master 时钟 D, 卡 beat(进场举手→投喂→机器反应/填充→复位) ----
  fx =
    // 右爪投喂: 抬起→前推送卡→收回
    '@keyframes ' + p + '-feed{0%{transform:translate(0,0) rotate(0deg)}18%{transform:translate(12px,-16px) rotate(-24deg)}34%{transform:translate(26px,-10px) rotate(-16deg)}48%,72%{transform:translate(8px,-4px) rotate(-6deg)}88%,100%{transform:translate(0,0) rotate(0deg)}}' +
    // 数据卡飞行: 跟随手势送入投喂口后消失
    '.' + p + '-fly{transform-box:fill-box;transform-origin:center;animation:' + p + '-cardfly ' + D + ' ease-in infinite}' +
    '@keyframes ' + p + '-cardfly{0%,16%{opacity:0;transform:translate(-48px,36px) rotate(-18deg) scale(.9)}24%{opacity:1;transform:translate(-42px,34px) rotate(-18deg) scale(1)}40%{opacity:1;transform:translate(18px,3px) rotate(-4deg) scale(1)}46%{opacity:0;transform:translate(26px,5px) rotate(0deg) scale(.7)}100%{opacity:0;transform:translate(26px,5px) scale(.7)}}' +
    // 投喂口火花: 卡进入瞬间闪
    '.' + p + '-spk{transform-box:view-box;transform-origin:' + slotX + 'px ' + (slotY + slotH / 2) + 'px;opacity:0;animation:' + p + '-sparkin ' + D + ' ease-out infinite}' +
    '@keyframes ' + p + '-sparkin{0%,44%{opacity:0;transform:scale(.4)}48%{opacity:1;transform:scale(1.1)}56%{opacity:0;transform:scale(1.3)}100%{opacity:0}}' +
    // 进度条 4 格逐格点亮(投喂后填充), 每格在循环里依次亮起并保持到复位
    [1, 2, 3, 4].map(function (i) {
      var lit = 50 + (i - 1) * 7;   // 50,57,64,71% 依次点亮
      return '.' + p + '-pf' + i + '{transform-box:fill-box;transform-origin:left center;opacity:0;animation:' + p + '-fill' + i + ' ' + D + ' ease-out infinite}' +
        '@keyframes ' + p + '-fill' + i + '{0%,' + (lit - 4) + '%{opacity:0;transform:scaleX(0)}' + lit + '%{opacity:1;transform:scaleX(1.04)}' + (lit + 4) + '%,90%{opacity:1;transform:scaleX(1)}96%,100%{opacity:0;transform:scaleX(0)}}';
    }).join('') +
    // 进度满后机身发光脉冲
    '.' + p + '-fx{animation:' + p + '-pulse ' + D + ' ease-in-out infinite}' +
    '@keyframes ' + p + '-pulse{0%,68%{filter:none}76%{filter:drop-shadow(0 0 5px ' + YEL + ')}86%{filter:drop-shadow(0 0 8px ' + ORANGE + ')}94%,100%{filter:none}}' +
    // 屏内波形柱跳动(机器跑起来)
    '.' + p + '-bars{transform-box:fill-box;transform-origin:center bottom;animation:' + p + '-run ' + D + ' ease-in-out infinite}' +
    '@keyframes ' + p + '-run{0%,46%{transform:scaleY(.85)}55%{transform:scaleY(1.15)}65%{transform:scaleY(.95)}75%{transform:scaleY(1.1)}90%,100%{transform:scaleY(.85)}}' +
    // 机箱发光火花(完成反应)
    '.' + p + '-glow{transform-box:view-box;transform-origin:' + mx + 'px ' + by + 'px;opacity:0;animation:' + p + '-burst ' + D + ' ease-out infinite}' +
    '@keyframes ' + p + '-burst{0%,62%{opacity:0;transform:translateY(6px) scale(.4)}70%{opacity:1;transform:translateY(-3px) scale(1.1)}82%{opacity:1;transform:translateY(-8px) scale(1)}92%,100%{opacity:0;transform:translateY(-14px) scale(.6)}}' +
    // 眼随数据卡飞向机器(投喂→看进度条)
    '.' + p + '-track{animation:' + p + '-treye ' + D + ' ease-in-out infinite}' +
    '@keyframes ' + p + '-treye{0%,16%{transform:translate(6px,1px)}40%{transform:translate(9px,2px)}60%{transform:translate(9px,4px)}80%{transform:translate(8px,3px)}90%,100%{transform:translate(6px,1px)}}';
    } else if (scene === 'backup') {
      hop = false; sceneW = 164; brDur = '4.4s'; headTilt = -2; eyeDir = [5,-3];
      // The pole passes behind the storage and in front of the right wrist,
      // never across the face. The canopy covers both copies.
      var storage = function (x) {
        return `<g transform="translate(${x} 102)">
          <rect width="45" height="72" rx="8" fill="${DEVICE}" stroke="${SCREEN_DK}" stroke-width="3"/>
          ${[10,31,52].map(function (y) {
            return `<rect x="5" y="${y-3}" width="35" height="15" rx="4" fill="${SCREEN_DK}"/>
              <circle cx="12" cy="${y+4}" r="2.8" fill="#8addac"/>
              <path d="M20 ${y+4}h13" stroke="${BLU2}" stroke-width="3" stroke-linecap="round"/>`;
          }).join('')}
        </g>`;
      };
      var mist = [222,251,282,312,343].map(function (x, i) {
        var edge = Math.abs(i-2);
        return `<path class="${p}-rain" d="M${x} ${edge*8 - 19}l-3 9" stroke="#88b8eb" stroke-width="3.2" stroke-linecap="round"
          style="animation-delay:${-i * .53}s"/>`;
      }).join('');
      floatFx = `<ellipse cx="281" cy="178" rx="74" ry="6" fill="rgba(30,30,55,.09)"/>
        ${mist}<path d="M280 24v24L174 151q-10 10-17-1" fill="none" stroke="#614336" stroke-width="6" stroke-linecap="round"/>
        <g stroke="#58232b" stroke-linejoin="round" stroke-width="3.5">
          <path d="M200 71q16-49 80-49t80 49q-18-11-40 1-19-12-40 0-19-12-40 0-19-12-40-1Z" fill="#e84453"/>
          <path d="M240 71q8-42 40-49 29 8 40 49-20-10-40 1-20-11-40-1Z" fill="#ff7982" stroke-width="2.5"/>
          <path d="M280 21v-7" stroke-width="5" stroke-linecap="round"/>
        </g>
        <path d="M260 43q4-8 12-11" stroke="#ffd3cc" stroke-width="4" fill="none" stroke-linecap="round"/>
        ${storage(217)}${storage(300)}
        <path d="M265 137h32" stroke="#a3adbf" stroke-width="3"/>
        <rect class="${p}-copy" x="262" y="132" width="10" height="10" rx="3" fill="${YEL}" stroke="${DEVICE_DK}" stroke-width="2"/>
        <path class="${p}-done" d="M313 89l7 6 13-13" stroke="#59ae79" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
        ${paw(handRg,HRp,175,145,-31)}`;
      handRg = '';
      fx = `.${p}-rain{opacity:0;animation:${p}-rain 1.65s ease-in infinite}
        @keyframes ${p}-rain{0%,68%,100%{opacity:0}10%{opacity:.9}49%{opacity:.7}68%,100%{transform:translate(-9px,35px)}}
        .${p}-copy{animation:${p}-copy 2.8s ease-in-out infinite}
        @keyframes ${p}-copy{0%,49%,100%{opacity:0}12%,37%{opacity:1}46%,100%{transform:translateX(26px)}}
        .${p}-done{transform-origin:323px 89px;animation:${p}-done 2.8s ease-out infinite}
        @keyframes ${p}-done{0%,43%,96%,100%{opacity:0;transform:scale(.6)}54%{opacity:1;transform:scale(1.13)}
          64%,84%{opacity:1;transform:scale(1)}}`;
    } else if (scene === 'cdn') {
      hop = false; sceneW = 167; brDur = '4.2s';
      // Each beacon is fixed to a mast above the cabinet. Pulse only the
      // beacon. Scaling a second copy of the cabinet displaces it on WebKit.
      var receivers = [
        {x: 229, y: 108, height: 50},
        {x: 283, y: 57, height: 87, tower: true},
        {x: 338, y: 84, height: 68}
      ];
      var origin = {x:169, y:128};
      var drawReceiver = function (node) {
        var w = 36, h = node.height;
        var equipment = node.tower
          ? `<g stroke="${GRY2}" stroke-linejoin="round" stroke-width="3.5" fill="none">
              <path d="M-16 87-5 0H5L16 87ZM-13 65 9 44-6 21H6L-9 44 13 65Z"/>
              <rect x="-9" y="-2" width="18" height="12" rx="4" fill="#8298c2"/></g>`
          : `<rect x="${-w/2}" width="${w}" height="${h}" rx="6" fill="${DEVICE}" stroke="${SCREEN_DK}" stroke-width="3"/>
            ${[12,25,38].map(function (y) {
              return `<path d="M-10 ${y}h20" stroke="${BLU2}" stroke-width="3" stroke-linecap="round"/>`;
            }).join('')}`;
        return `<g transform="translate(${node.x} ${node.y})">
          <ellipse cy="${h + 18}" rx="23" ry="5" fill="#252743" opacity=".09"/>
          <path d="M0 5v12" stroke="${DEVICE}" stroke-width="3"/>
          <g transform="translate(0 16)">${equipment}</g>
          <circle r="6" fill="#b9c9de" stroke="${INK}" stroke-width="2.5"/>
        </g>`;
      };
      var plane = `<path d="M-17-8 15 0-17 8-11 0Z" fill="#fff5d4" stroke="${DEVICE_DK}" stroke-linejoin="round" stroke-width="2.4"/>
        <path d="M-11 0h19" stroke="#9e8d74" stroke-width="1.7"/>`;
      bgProp = receivers.map(drawReceiver).join('');
      floatFx = receivers.map(function (node, i) {
        return `<g style="animation-delay:${i*1.4}s" class="${p}-fly${i}">${plane}</g>
          <g transform="translate(${node.x} ${node.y})">
            <g class="${p}-lit" style="animation-delay:${i*1.4}s">
              <circle r="5" fill="#8ae3a7"/><circle r="11" fill="none" stroke="#7ab892" stroke-width="2.5"/>
            </g>
          </g>`;
      }).join('');
      customHandCss = `.${p}-pr{transform-origin:149px 155px;animation:${p}-toss 1.4s ease-in-out infinite}
        @keyframes ${p}-toss{0%,66%,100%{transform:none}
          19%{transform:translate(12px,-17px) rotate(-32deg)}
          30%{transform:translate(18px,-14px) rotate(-16deg)}}`;
      fx = receivers.map(function (node, i) {
        return `.${p}-fly${i}{opacity:0;animation:${p}-air${i} 4.2s linear infinite}
          @keyframes ${p}-air${i}{
            0%,3%{opacity:0;transform:translate(${origin.x}px,${origin.y}px) rotate(-28deg) scale(.5)}
            7%{opacity:1;transform:translate(${origin.x}px,${origin.y}px) rotate(-32deg)}
            14%{opacity:1;transform:translate(${(origin.x+node.x)*.5}px,${node.y-28}px) rotate(-11deg)}
            17%{transform:translate(${origin.x*.32+node.x*.68}px,${node.y-31}px) rotate(13deg)}
            23%{opacity:1;transform:translate(${node.x}px,${node.y}px) rotate(52deg) scale(.66)}
            25%,100%{opacity:0;transform:translate(${node.x}px,${node.y}px) scale(.3)}}`;
      }).join('') + `.${p}-lit{transform-origin:0 0;opacity:0;animation:${p}-ping 4.2s ease-out infinite}
        @keyframes ${p}-ping{0%,22%,42%,100%{opacity:0}25%,33%{opacity:1}}
        .${p}-track{animation:${p}-flight 1.4s ease-in-out infinite}
        @keyframes ${p}-flight{0%,100%{transform:translate(3px,4px)}50%{transform:translate(6px,-4px)}}`;
      } else if (scene === "migrating") {                       // 迁移上云=数据盒逐个送上云端机房平台
  hop = false; sceneW = 170; var D = '3.6s';
  var px = 285, baseY = FOOT - 70, bw = 96, bh = 60;             // 云端机房平台:做大居中右侧(px≈285),顶在 baseY
  var cloudTop = baseY - 8;                                       // 云朵底缘贴在机房顶
  var slot = function (sx, sy, cls) {                              // 接收槽:暗→点亮变绿
    return '<g class="' + cls + '">' + rect(sx, sy, 11, 11, GRN, 2) +
      '<rect x="' + sx + '" y="' + sy + '" width="11" height="11" rx="2" fill="none" stroke="' + INK + '" stroke-width="1.6"/></g>';
  };
  var dark = function (sx, sy) {                                   // 未点亮底槽(常驻暗灯)
    return rect(sx, sy, 11, 11, BULB, 2) + '<rect x="' + sx + '" y="' + sy + '" width="11" height="11" rx="2" fill="none" stroke="' + INK + '" stroke-width="1.6"/>';
  };
  var s1 = [px - 26, cloudTop - 30], s2 = [px - 4, cloudTop - 30], s3 = [px - 26, cloudTop - 12];  // 三接收槽贴在机房正面顶部
  var cloud =                                                      // 云朵主体(大,白底INK描边,罩在机房上方)
    '<path d="M' + (px - 40) + ' ' + cloudTop + ' q-16 0 -16 -17 q-22 -4 -17 -22 q4 -17 24 -14 q5 -20 29 -17 q12 -20 31 -3 q22 -7 24 16 q20 2 15 22 q-2 15 -20 15z" fill="#fff" stroke="' + INK + '" stroke-width="2.6"/>';
  var room =                                                       // 机房主体:设备色机柜+顶棱+底座+侧棱+两条灯带(服务器轮廓)
    rect(px - bw / 2, baseY, bw, bh, DEVICE, 5) + rect(px - bw / 2, baseY, bw, 11, DEVICE_DK, 5) +
    rect(px - bw / 2 + 8, baseY + 16, bw - 16, 4, BLU2) + rect(px - bw / 2 + 8, baseY + 28, bw - 16, 4, BLU2) +
    rect(px - bw / 2 + 8, baseY + 40, bw - 16, 4, GRY) +
    rect(px - bw / 2 + 6, baseY + bh - 9, bw - 12, 4, BLU2) +
    '<rect x="' + (px - bw / 2) + '" y="' + baseY + '" width="' + bw + '" height="' + bh + '" rx="5" fill="none" stroke="' + INK + '" stroke-width="2.6"/>' +
    '<line x1="' + px + '" y1="' + (baseY + 14) + '" x2="' + px + '" y2="' + (baseY + bh - 6) + '" stroke="' + INK + '" stroke-width="1.6"/>';  // 机柜分隔缝
  var box = function (fill) {                                      // 数据盒道具(盒身+PAPER盖+把手),原点居中(-9..9)
    return rect(-9, -8, 18, 16, fill, 2) + rect(-9, -8, 18, 5, PAPER, 2) +
      '<rect x="-3" y="-11" width="6" height="3" rx="1.5" fill="' + GREIGE + '"/>' +
      '<rect x="-9" y="-8" width="18" height="16" rx="2" fill="none" stroke="' + INK + '" stroke-width="2.2"/>';
  };
  bgProp = '<g class="' + p + '-fx">' +
    '<ellipse cx="' + CX + '" cy="' + (P.shadowCy + 2) + '" rx="92" ry="9" fill="rgba(30,30,55,.07)"/>' +
    '<ellipse cx="' + px + '" cy="' + (baseY + bh + 6) + '" rx="62" ry="10" fill="rgba(30,30,55,.07)"/>' +
    room + '<g class="' + p + '-mglow">' + cloud + '</g>' + dark(s1[0], s1[1]) + dark(s2[0], s2[1]) + dark(s3[0], s3[1]) + '</g>';
  // 弧线起点≈右爪举起处,终点=云端各接收槽;三盒错峰沿弧上飞,落定即点亮对应槽+云亮一下
  var arc = function (ex, ey) { return 'M' + (HRp[0] - 6) + ' ' + (HANDMID_Y - 4) + ' Q' + (CX + 110) + ' ' + (cloudTop - 58) + ' ' + ex + ' ' + ey; };
  var cols = [WOOD, BLU2, GRN];
  floatFx = '<g class="' + p + '-fx">' +
    [0, 1, 2].map(function (i) { return '<g class="' + p + '-mfly' + (i + 1) + '">' + box(cols[i]) + '</g>'; }).join('') +
    slot(s1[0], s1[1], p + '-mlit1') + slot(s2[0], s2[1], p + '-mlit2') + slot(s3[0], s3[1], p + '-mlit3') + '</g>';
  customHandCss = '.' + p + '-pr{transform-origin:' + HRp[0] + 'px ' + HRp[1] + 'px;animation:' + p + '-mhand ' + D + ' ease-in-out infinite}' +
    '@keyframes ' + p + '-mhand{0%{transform:translate(0,0) rotate(0deg)}6%{transform:translate(6px,-6px) rotate(-10deg)}10%,30%,56%,82%{transform:translate(20px,-26px) rotate(-34deg)}18%,44%,70%{transform:translate(10px,-14px) rotate(-18deg)}94%,100%{transform:translate(0,0) rotate(0deg)}}' +
    '.' + p + '-pl{transform-origin:' + HL[0] + 'px ' + HL[1] + 'px;transform:translate(8px,-10px) rotate(-14deg)}';
  // 三盒错峰:beat 8→30 / 34→56 / 60→82,落定后保持隐藏;盒沿各自 offset-path 上飞
  var flyPath = function (n, ex, ey, a, b) {
    return '.' + p + '-mfly' + n + '{offset-path:path("' + arc(ex, ey) + '");offset-rotate:0deg;transform-box:fill-box;animation:' + p + '-mf' + n + ' ' + D + ' ease-in-out infinite}' +
      '@keyframes ' + p + '-mf' + n + '{0%,' + a + '%{offset-distance:0%;opacity:0}' + (a + 3) + '%{opacity:1}' + (b - 4) + '%{offset-distance:100%;opacity:1}' + b + '%,100%{offset-distance:100%;opacity:0}}';
  };
  var lit = function (n, t) {
    return '.' + p + '-mlit' + n + '{transform-box:fill-box;animation:' + p + '-ml' + n + ' ' + D + ' ease-in-out infinite}' +
      '@keyframes ' + p + '-ml' + n + '{0%,' + t + '%{opacity:0;transform:scale(.4)}' + (t + 3) + '%{opacity:1;transform:scale(1.25)}' + (t + 8) + '%,100%{opacity:1;transform:scale(1)}}';
  };
  fx = flyPath(1, s1[0] + 5.5, s1[1] + 5.5, 8, 30) + flyPath(2, s2[0] + 5.5, s2[1] + 5.5, 34, 56) + flyPath(3, s3[0] + 5.5, s3[1] + 5.5, 60, 82) +
    lit(1, 28) + lit(2, 54) + lit(3, 80) +
    // 云朵在盒落定瞬间亮一下(三次落定卡 28/54/80)
    '.' + p + '-mglow{animation:' + p + '-mcloud ' + D + ' ease-in-out infinite}' +
    '@keyframes ' + p + '-mcloud{0%,26%{filter:none}29%{filter:drop-shadow(0 0 7px ' + BLU2 + ')}40%,52%{filter:none}55%{filter:drop-shadow(0 0 7px ' + BLU2 + ')}66%,78%{filter:none}81%{filter:drop-shadow(0 0 7px ' + BLU2 + ')}90%,100%{filter:none}}' +
    // 眼随上飞的盒子:抬头看弧线顶,落定回落,逐盒重复(卡 master beat)
    '.' + p + '-track{animation:' + p + '-meye ' + D + ' ease-in-out infinite}' +
    '@keyframes ' + p + '-meye{0%,7%{transform:translate(5px,4px)}16%{transform:translate(7px,-5px)}28%{transform:translate(9px,-7px)}33%{transform:translate(5px,4px)}42%{transform:translate(7px,-5px)}54%{transform:translate(9px,-7px)}59%{transform:translate(5px,4px)}68%{transform:translate(7px,-5px)}80%{transform:translate(9px,-7px)}88%,100%{transform:translate(5px,4px)}}';
      } else if (scene === "database") {                       // 数据库 = 大圆柱drum(右·场景主体) + 数据行读出飞向云宝/写回飞进库 + 读写发光脉冲 + 眼随数据行
      hop = false; sceneW = 165; var D = '3s';
      var dbx = 290, gy = FOOT + 4, rx = 44, ry = 12, layerH = 26;   // 库x(右扩展区) / 地面y / 鼓形半径 / 鼓沿厚 / 单层高
      var topRimY = gy - 8 - 3 * layerH;                    // 顶鼓沿圆心y(=90,顶边78>-32安全)
      var readY = topRimY - 8;                              // 读出口(顶盖上方)
      var hx = HRp[0] - 4, hy = HANDMID_Y - 4;              // 云宝右爪接收点
      var midx = Math.round((dbx + hx) / 2 + 10);           // 读写弧线中途锚x
      var midy = readY - 34;                                // 读写弧线中途锚y(高拱)
      var dbBody = function () {                            // 三层叠的大鼓形圆柱(设备色,INK描边)
        var s = '';
        for (var i = 2; i >= 0; i--) {                      // 自下而上画,上层盖住下层接缝
          var cy = gy - 8 - i * layerH;                     // 该层底鼓沿圆心
          s += rect(dbx - rx, cy - layerH, rx * 2, layerH, DEVICE) +   // 层身(柱面)
            '<ellipse cx="' + dbx + '" cy="' + cy + '" rx="' + rx + '" ry="' + ry + '" fill="' + DEVICE_DK + '" stroke="' + INK + '" stroke-width="2.6"/>' +   // 底鼓沿(深)
            '<line x1="' + (dbx - rx) + '" y1="' + (cy - layerH) + '" x2="' + (dbx - rx) + '" y2="' + cy + '" stroke="' + INK + '" stroke-width="2.6"/>' +
            '<line x1="' + (dbx + rx) + '" y1="' + (cy - layerH) + '" x2="' + (dbx + rx) + '" y2="' + cy + '" stroke="' + INK + '" stroke-width="2.6"/>' +
            rect(dbx - rx + 9, cy - layerH + 7, 20, 3.4, BLU2) +       // 层正面数据条纹1(蓝高光)
            rect(dbx - rx + 9, cy - layerH + 14, 12, 3, BLU2);        // 层正面数据条纹2
        }
        s += '<ellipse cx="' + dbx + '" cy="' + topRimY + '" rx="' + rx + '" ry="' + ry + '" fill="' + DEVICE + '" stroke="' + INK + '" stroke-width="2.6"/>' +   // 顶盖(亮面)
          '<ellipse cx="' + (dbx - 13) + '" cy="' + (topRimY - 2) + '" rx="13" ry="3.6" fill="#fff" opacity=".22"/>';   // 顶盖高光
        return s;
      };
      var row = function (cls, w) {                          // 数据行小亮条道具(原点居中)
        return '<g class="' + cls + '"><rect x="' + (-w / 2) + '" y="-3.5" width="' + w + '" height="7" rx="3" fill="' + GRN + '" stroke="' + INK + '" stroke-width="2"/>' +
          rect(-w / 2 + 3.5, -1.2, w - 10, 2.2, '#fff') + '</g>';
      };
      bgProp = '<g class="' + p + '-fx">' +
        '<ellipse cx="' + dbx + '" cy="' + (P.shadowCy + 3) + '" rx="58" ry="10" fill="rgba(30,30,55,.07)"/>' +   // 库专属接地软阴影(透明)
        '<ellipse cx="' + CX + '" cy="' + (P.shadowCy + 2) + '" rx="74" ry="9" fill="rgba(30,30,55,.06)"/>' +     // 桌宠接地软阴影
        '<g class="' + p + '-dbglow"><ellipse cx="' + dbx + '" cy="' + (gy - 40) + '" rx="' + (rx + 12) + '" ry="46" fill="' + BLU2 + '" opacity=".45"/></g>' +   // 读写发光脉冲(库后晕,底边184<186不裁)
        dbBody() + '</g>';
      floatFx = '<g class="' + p + '-fx">' +
        '<g class="' + p + '-rd1" style="transform:translate(' + dbx + 'px,' + readY + 'px)">' + row('', 26) + '</g>' +   // 读出行1(库→云宝)
        '<g class="' + p + '-rd2" style="transform:translate(' + dbx + 'px,' + readY + 'px)">' + row('', 21) + '</g>' +   // 读出行2
        '<g class="' + p + '-wr1" style="transform:translate(' + hx + 'px,' + hy + 'px)">' + row('', 23) + '</g>' +       // 写回行(云宝→库)
        '<g class="' + p + '-spk" stroke="' + YEL + '" stroke-width="2.8" stroke-linecap="round" fill="none" opacity="0"><path d="M' + dbx + ' ' + (readY - 13) + ' v-9 M' + (dbx - 10) + ' ' + (readY - 17) + ' l-6 -6 M' + (dbx + 10) + ' ' + (readY - 17) + ' l6 -6"/></g></g>';   // 写入命中火花
      customHandCss = '.' + p + '-pr{transform-origin:' + HRp[0] + 'px ' + HRp[1] + 'px;animation:' + p + '-dbhand ' + D + ' ease-in-out infinite}' +
        '@keyframes ' + p + '-dbhand{0%,6%{transform:translate(0,0) rotate(0deg)}22%{transform:translate(10px,-12px) rotate(-20deg)}40%{transform:translate(8px,-8px) rotate(-14deg)}' +
        '52%{transform:translate(14px,-16px) rotate(-26deg)}72%{transform:translate(6px,-6px) rotate(-12deg)}90%,100%{transform:translate(0,0) rotate(0deg)}}' +
        '.' + p + '-pl{transform-origin:' + HL[0] + 'px ' + HL[1] + 'px;transform:translate(2px,-2px) rotate(-8deg)}';
      headTilt = -7;
      fx = '.' + p + '-rd1{transform-box:fill-box;animation:' + p + '-dbrd1 ' + D + ' ease-in-out infinite}' +   // 行1沿弧从顶盖飞到右爪
        '@keyframes ' + p + '-dbrd1{0%,8%{transform:translate(' + dbx + 'px,' + readY + 'px) scale(.6);opacity:0}12%{opacity:1}17%{transform:translate(' + midx + 'px,' + midy + 'px) scale(1)}26%{transform:translate(' + hx + 'px,' + hy + 'px) scale(1);opacity:1}30%,100%{transform:translate(' + hx + 'px,' + hy + 'px) scale(.7);opacity:0}}' +
        '.' + p + '-rd2{transform-box:fill-box;animation:' + p + '-dbrd2 ' + D + ' ease-in-out infinite}' +
        '@keyframes ' + p + '-dbrd2{0%,28%{transform:translate(' + dbx + 'px,' + readY + 'px) scale(.6);opacity:0}32%{opacity:1}37%{transform:translate(' + midx + 'px,' + midy + 'px) scale(1)}46%{transform:translate(' + hx + 'px,' + hy + 'px) scale(1);opacity:1}50%,100%{transform:translate(' + hx + 'px,' + hy + 'px) scale(.7);opacity:0}}' +
        '.' + p + '-wr1{transform-box:fill-box;animation:' + p + '-dbwr1 ' + D + ' ease-in-out infinite}' +   // 写回行从右爪飞进库顶
        '@keyframes ' + p + '-dbwr1{0%,52%{transform:translate(' + hx + 'px,' + hy + 'px) scale(.7);opacity:0}56%{opacity:1;transform:translate(' + hx + 'px,' + hy + 'px) scale(1)}65%{transform:translate(' + midx + 'px,' + midy + 'px) scale(1)}74%{transform:translate(' + dbx + 'px,' + readY + 'px) scale(.8);opacity:1}78%,100%{transform:translate(' + dbx + 'px,' + readY + 'px) scale(.4);opacity:0}}' +
        '.' + p + '-spk{transform-box:fill-box;transform-origin:center;animation:' + p + '-dbspk ' + D + ' ease-out infinite}' +   // 写入命中火花(行落库时)
        '@keyframes ' + p + '-dbspk{0%,74%{opacity:0;transform:scale(.4)}78%{opacity:1;transform:scale(1.15)}86%,100%{opacity:0;transform:scale(1)}}' +
        '.' + p + '-dbglow{transform-box:view-box;transform-origin:' + dbx + 'px ' + (gy - 8 - layerH) + 'px;animation:' + p + '-dbglowp ' + D + ' ease-in-out infinite}' +   // 库随读写发光脉冲(读两拍+写一拍)
        '@keyframes ' + p + '-dbglowp{0%,8%{opacity:0;transform:scale(.92)}13%{opacity:.5;transform:scale(1.04)}22%{opacity:0;transform:scale(.96)}30%{opacity:.5;transform:scale(1.04)}44%{opacity:0;transform:scale(.96)}74%{opacity:0;transform:scale(.96)}79%{opacity:.6;transform:scale(1.06)}88%,100%{opacity:0;transform:scale(.92)}}' +
        '.' + p + '-track{animation:' + p + '-dbeye ' + D + ' ease-in-out infinite}' +   // 眼随数据行:读出时看库→随行回到手,写回时再看向库
        '@keyframes ' + p + '-dbeye{0%,8%{transform:translate(8px,2px)}17%{transform:translate(9px,-3px)}26%{transform:translate(6px,4px)}37%{transform:translate(9px,-3px)}46%{transform:translate(6px,4px)}56%{transform:translate(6px,4px)}65%{transform:translate(9px,-3px)}74%{transform:translate(8px,2px)}100%{transform:translate(8px,2px)}}';
      } else if (scene === "coldstart") {                      // 冷启动唤醒 = 场景互动: 右侧扩展区大休眠服务器塔(暗灯·闭眼Zzz·场景主体) + 云宝偏左伸右爪摇柄/按充能键 → 服务器抖醒(灯逐档转绿·屏点亮·活力星) + 眼盯它醒来
      hop = false; sceneW = 170; var D = '2.8s';
      var sx = 250, gy = 178, bw = 76, bh = 120;               // 服务器塔中心x(右扩展区,左移使手柄入爪可达范围) / 接地基线 / 机箱宽高(顶在 gy-bh=58, 底贴地, 不越 186)
      var bx = sx - bw / 2, byT = gy - bh;                     // 机箱左x / 顶y
      var scrX = bx + 12, scrY = byT + 14, scrW = bw - 24, scrH = 34;  // 屏幕区(放大)
      var lvX = bx - 8, lvY = byT + 114;                       // 启动手柄/充能键铰点(机箱左下角·与爪齐平,云宝伸右爪去摇)
      var leds = [byT + 60, byT + 76, byT + 92, byT + 108];    // 四档机柜指示灯 y(暗→逐档转绿)
      // ---- 休眠态服务器塔(bgProp,渲染在桌宠后):暗机箱 + 灰灯 + 暗屏显 Zzz ----
      var chassis =
        rect(bx, byT, bw, bh, DEVICE, 6) + rect(bx, byT, bw, 9, DEVICE_DK, 6) +
        rect(bx + 7, gy - 11, bw - 14, 5, DEVICE_DK, 2) +       // 底座通风格栅
        rect(bx, byT + 50, bw, 3, DEVICE_DK) +                  // 分隔棱
        rect(bx + bw - 16, byT + 58, 9, 56, DEVICE_DK, 2) +     // 右侧散热栅条
        '<rect x="' + bx + '" y="' + byT + '" width="' + bw + '" height="' + bh + '" rx="6" fill="none" stroke="' + INK + '" stroke-width="3.5"/>';
      var darkScreen =                                          // 暗屏 + Zzz(休眠)
        rect(scrX, scrY, scrW, scrH, SCREEN_DK, 4) +
        '<rect x="' + scrX + '" y="' + scrY + '" width="' + scrW + '" height="' + scrH + '" rx="4" fill="none" stroke="' + INK + '" stroke-width="2.5"/>' +
        '<text x="' + (scrX + scrW - 7) + '" y="' + (scrY + 20) + '" font-size="14" font-family="system-ui" font-weight="800" fill="' + GRY2 + '" text-anchor="end">z z</text>';
      var darkLeds = leds.map(function (ly, i) {                // 四灰灯(熄)
        return '<circle cx="' + (bx + 14) + '" cy="' + ly + '" r="3.6" fill="' + GRY2 + '"/>' + rect(bx + 23, ly - 2, bw - 50, 4, DEVICE_DK, 2);
      }).join('');
      bgProp = '<g class="' + p + '-fx">' +
        '<ellipse cx="' + CX + '" cy="' + (P.shadowCy + 1) + '" rx="92" ry="8" fill="rgba(30,30,55,.07)"/>' +
        '<ellipse cx="' + sx + '" cy="' + (gy + 2) + '" rx="50" ry="9" fill="rgba(30,30,55,.07)"/>' +
        '<g class="' + p + '-csjolt">' + chassis + darkScreen + darkLeds + '</g></g>';
      // ---- 唤醒覆盖层(floatFx,渲染在桌宠前):点亮屏 + 绿灯 + 充能波 + 活力星 + 摇柄 ----
      var litScreen =                                           // 点亮屏(蓝底 + ^_^ 醒来表情)
        '<g class="' + p + '-csscr">' + rect(scrX, scrY, scrW, scrH, SCREEN, 4) +
        '<path d="M' + (scrX + 11) + ' ' + (scrY + 14) + ' q4 -5 8 0 M' + (scrX + scrW - 19) + ' ' + (scrY + 14) + ' q4 -5 8 0" stroke="' + GRN + '" stroke-width="3" stroke-linecap="round" fill="none"/>' +
        '<path d="M' + (scrX + 11) + ' ' + (scrY + 23) + ' q' + (scrW / 2 - 11) + ' 9 ' + (scrW - 22) + ' 0" stroke="' + BLU2 + '" stroke-width="3" stroke-linecap="round" fill="none"/>' +
        '<rect x="' + scrX + '" y="' + scrY + '" width="' + scrW + '" height="' + scrH + '" rx="4" fill="none" stroke="' + INK + '" stroke-width="2.5"/></g>';
      var litLeds = leds.map(function (ly, i) {                 // 四绿灯逐档亮(转绿)
        return '<g class="' + p + '-csl' + (i + 1) + '"><circle cx="' + (bx + 14) + '" cy="' + ly + '" r="4" fill="' + GRN + '"/>' + rect(bx + 23, ly - 2, bw - 50, 4, BLU2, 2) + '</g>';
      }).join('');
      var lever =                                               // 启动手柄/充能键(云宝摇它充能,绕铰点摆)
        '<g class="' + p + '-cslv"><circle cx="' + lvX + '" cy="' + lvY + '" r="4.5" fill="' + DEVICE_DK + '" stroke="' + INK + '" stroke-width="2.5"/>' +
        '<rect x="' + (lvX - 3) + '" y="' + (lvY - 22) + '" width="6" height="20" rx="3" fill="' + GRY + '" stroke="' + INK + '" stroke-width="2.5"/>' +
        '<circle cx="' + lvX + '" cy="' + (lvY - 22) + '" r="5.5" fill="' + RED + '" stroke="' + INK + '" stroke-width="2.5"/></g>';
      var charge =                                              // 充能脉冲环(摇柄时从手柄扩出)
        '<g class="' + p + '-cscharge"><circle cx="' + lvX + '" cy="' + (lvY - 6) + '" r="11" fill="none" stroke="' + YEL + '" stroke-width="3.5"/></g>';
      var sparks = [[sx - 20, byT - 10, 7], [sx + 4, byT - 22, 9], [sx + 24, byT - 6, 6], [sx - 2, byT - 6, 5]].map(function (s, i) {  // 活力星(醒来后机箱顶冒出)
        return star(s[0], s[1], s[2], YEL, p + '-cssp' + (i + 1));
      }).join('');
      // Share the knob's pivot with the moving paw. Extend a short sleeve
      // from behind the helmet just while the hand reaches the lever.
      var pull = `<g class="${p}-cslv"><g class="${p}-reach">
        ${paw(handRg, HRp, lvX - 10, lvY - 21, -19)}
        </g></g>`;
      handRg = '';
      behindBody = `<g class="${p}-sleeve" stroke-linecap="round" fill="none">
        <path d="M139 145q20 13 55 6" stroke="#382622" stroke-width="21"/>
        <path d="M139 145q20 13 55 6" stroke="#fff" stroke-width="14"/>
      </g>`;
      floatFx = `<g class="${p}-fx">${pull}${lever}${charge}${litScreen}${litLeds}${sparks}</g>`;
      customHandCss = `.${p}-reach{animation:${p}-reach ${D} ease-in-out infinite}
        @keyframes ${p}-reach{0%,65%,100%{transform:translate(-46px,10px)}9%,50%{transform:none}}
        .${p}-sleeve{transform-origin:139px 145px;animation:${p}-extend ${D} ease-in-out infinite}
        @keyframes ${p}-extend{0%,65%,100%{transform:scaleX(.1)}
          9%,50%{transform:scaleX(.9)}14%,34%{transform:scaleX(.72)}
          24%,42%{transform:scaleX(1)}}
        .${p}-pl{transform:translate(2px,-3px)}`;
      fx =
        // 手柄随摇动来回摆(绕底铰点),0→42% 充能,50% 后回正
        '.' + p + '-cslv{transform-box:view-box;transform-origin:' + lvX + 'px ' + lvY + 'px;animation:' + p + '-cslvm ' + D + ' ease-in-out infinite}' +
        '@keyframes ' + p + '-cslvm{0%,4%{transform:rotate(0deg)}14%{transform:rotate(-28deg)}24%{transform:rotate(16deg)}34%{transform:rotate(-24deg)}42%{transform:rotate(8deg)}50%,100%{transform:rotate(0deg)}}' +
        // 充能脉冲环:摇柄期间扩散淡出,反复两拍
        '.' + p + '-cscharge{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-cschg ' + D + ' ease-out infinite}' +
        '@keyframes ' + p + '-cschg{0%,8%{opacity:0;transform:scale(.3)}16%{opacity:.9;transform:scale(.5)}28%{opacity:0;transform:scale(1.3)}30%{opacity:0;transform:scale(.3)}36%{opacity:.9;transform:scale(.5)}48%{opacity:0;transform:scale(1.4)}50%,100%{opacity:0;transform:scale(.3)}}' +
        // 服务器塔在 46% 充满瞬间抖一下醒来(squash + 横抖)
        '.' + p + '-csjolt{transform-box:fill-box;transform-origin:center bottom;animation:' + p + '-csjt ' + D + ' ease-in-out infinite}' +
        '@keyframes ' + p + '-csjt{0%,44%{transform:translate(0,0) scale(1)}47%{transform:translate(-3px,0) scaleY(1.035) scaleX(.975)}50%{transform:translate(3px,0) scaleY(.97) scaleX(1.025)}53%{transform:translate(-1px,0) scale(1)}56%,100%{transform:translate(0,0) scale(1)}}' +
        // 点亮屏:充满后(50%)亮起并保持,复位前熄
        '.' + p + '-csscr{opacity:0;animation:' + p + '-cssc ' + D + ' ease-out infinite}' +
        '@keyframes ' + p + '-cssc{0%,46%{opacity:0}50%{opacity:1}86%,100%{opacity:0}}' +
        // 四绿灯逐档点亮(50→62%,错峰),保持到复位
        [1, 2, 3, 4].map(function (i) { var t = 47 + i * 3; return '.' + p + '-csl' + i + '{transform-box:fill-box;transform-origin:left center;opacity:0;animation:' + p + '-csld' + i + ' ' + D + ' ease-out infinite}@keyframes ' + p + '-csld' + i + '{0%,' + t + '%{opacity:0;transform:scale(.4)}' + (t + 3) + '%{opacity:1;transform:scale(1.2)}' + (t + 7) + '%,86%{opacity:1;transform:scale(1)}90%,100%{opacity:0}}'; }).join('') +
        // 活力星:醒来后(58%起)从机箱顶错峰蹦出
        [1, 2, 3, 4].map(function (i) { var t = 56 + i * 3; return '.' + p + '-cssp' + i + '{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-cspk' + i + ' ' + D + ' ease-out infinite}@keyframes ' + p + '-cspk' + i + '{0%,' + t + '%{opacity:0;transform:translateY(6px) scale(.3)}' + (t + 6) + '%{opacity:1;transform:translateY(0) scale(1.1)}' + (t + 10) + '%{transform:scale(1)}82%,100%{opacity:0;transform:translateY(-8px) scale(.7)}}'; }).join('') +
        // 眼随:盯手柄充能(往右下)→ 抖醒时上抬看屏 → 看活力星(往右上)
        '.' + p + '-track{animation:' + p + '-cseye ' + D + ' ease-in-out infinite}' +
        '@keyframes ' + p + '-cseye{0%,8%{transform:translate(8px,4px)}30%{transform:translate(9px,5px)}47%{transform:translate(9px,-1px)}60%,80%{transform:translate(9px,-5px)}90%,100%{transform:translate(8px,4px)}}';
      } else if (scene === "packaging") {                              // 镜像打包/容器化=装箱+封箱: 打开的大包装木箱(主体)在右,云宝固定偏左逐个放资源方块进箱→放满盖盖+贴天翼云红封条→整箱弹一下盖印; 眼随放入的资源
  hop = false; sceneW = 170; var D = '3.6s'; headTilt = 7;
  // ---- 几何(箱做大,移进右侧扩展区) ----
  var bx = CX + 190, gy = FOOT + 6;                       // 箱中心x≈290 / 地面y(箱底坐地)
  var bw = 104, bh = 66;                                  // 箱体宽/高(大)
  var bL = bx - bw / 2, bR = bx + bw / 2, bT = gy - bh;   // 箱左/右/顶缘  (bT=112, 箱底=178<186 安全)
  var lipH = 11;                                          // 箱口加厚边
  var depth = 20;                                         // 等距视深(开口内壁)
  // ---- 资源方块道具(原点居中,立方·带高光) ----
  var cube = function (fill) {
    return rect(-11, -11, 22, 22, fill, 3.5) + rect(-11, -11, 22, 8, '#fff', 3.5) +
      '<rect x="-11" y="-11" width="22" height="22" rx="3.5" fill="none" stroke="' + INK + '" stroke-width="2.6"/>' +
      '<rect x="-11" y="-11" width="22" height="8" rx="3.5" fill="#fff" opacity=".5"/>';
  };
  var cols = [BLU2, GRN, ORANGE, YEL];                    // 四个资源块配色
  // 各资源块在箱内的落点(箱口内,错位码放)
  var d1 = [bx - 22, gy - 16], d2 = [bx + 22, gy - 16], d3 = [bx - 11, gy - 36], d4 = [bx + 13, gy - 38];
  // ---- 箱体(背壁 + 内底 + 前壁) 渲染在桌宠后(bgProp) ----
  var crate =
    // 内壁(开口·深色)
    '<path d="M' + bL + ' ' + bT + ' h' + bw + ' l' + (-depth) + ' ' + depth + ' h' + (-(bw - 2 * depth)) + ' Z" fill="' + WOOD_D + '"/>' +
    rect(bL + depth, bT + depth, bw - 2 * depth, bh - depth - 2, COFFEE, 1) +   // 箱内底(暗)
    // 前壁(木板·亮)
    rect(bL, bT + lipH, bw, bh - lipH, WOOD, 3) +
    rect(bL, bT + lipH, bw, 10, WOOD_L) +                 // 前壁顶高光板
    '<line x1="' + (bx - 18) + '" y1="' + (bT + lipH + 12) + '" x2="' + (bx - 18) + '" y2="' + (gy - 4) + '" stroke="' + WOOD_D + '" stroke-width="3"/>' +
    '<line x1="' + (bx + 18) + '" y1="' + (bT + lipH + 12) + '" x2="' + (bx + 18) + '" y2="' + (gy - 4) + '" stroke="' + WOOD_D + '" stroke-width="3"/>' +
    '<rect x="' + bL + '" y="' + (bT + lipH) + '" width="' + bw + '" height="' + (bh - lipH) + '" rx="3" fill="none" stroke="' + INK + '" stroke-width="3.4"/>' +
    // 前口沿厚边
    rect(bL, bT, bw, lipH + 3, WOOD_L, 3) +
    '<rect x="' + bL + '" y="' + bT + '" width="' + bw + '" height="' + (lipH + 3) + '" rx="3" fill="none" stroke="' + INK + '" stroke-width="3.4"/>';
  // 后翻的开盖(铰在后口沿,装箱时立起,封箱时合下) —— 单独分组便于动画
  var lid =
    '<g class="' + p + '-lid">' +
    rect(bL + 2, bT - 3, bw - 4, lipH + 2, WOOD_L, 3) +
    rect(bL + 2, bT - 3, bw - 4, 6, WOOD_D, 3) +          // 盖内侧暗纹
    '<rect x="' + (bL + 2) + '" y="' + (bT - 3) + '" width="' + (bw - 4) + '" height="' + (lipH + 2) + '" rx="3" fill="none" stroke="' + INK + '" stroke-width="2.8"/>' +
    '</g>';
  bgProp = '<g class="' + p + '-fx">' +
    '<ellipse cx="' + Math.round((CX + bx) / 2) + '" cy="' + (P.shadowCy + 3) + '" rx="150" ry="10" fill="rgba(30,30,55,.07)"/>' +
    '<ellipse cx="' + bx + '" cy="' + (gy + 2) + '" rx="' + (bw / 2 + 6) + '" ry="8" fill="rgba(30,30,55,.07)"/>' +
    '<g class="' + p + '-box">' + crate + lid + '</g></g>';
  // ---- 资源块飞行(从右爪 → 箱内落点),弧形 offset-path,四块错峰 ----
  var src = [HRp[0] - 2, HANDMID_Y - 6];                  // 起手点≈右爪
  var arc = function (ex, ey) { return 'M' + src[0] + ' ' + src[1] + ' Q' + (CX + 105) + ' ' + (bT - 44) + ' ' + ex + ' ' + ey; };
  var dests = [d1, d2, d3, d4];
  // ---- 封条(天翼云红条·封箱时贴上,横跨箱口)与盖印冲击星 ----
  var sealY = bT + 1;
  var seal = '<g class="' + p + '-seal" transform-box="fill-box">' +
    rect(bL - 5, sealY, bw + 10, 17, RED, 3) +
    '<rect x="' + (bL - 5) + '" y="' + sealY + '" width="' + (bw + 10) + '" height="17" rx="3" fill="none" stroke="' + INK + '" stroke-width="2.6"/>' +
    '<text x="' + bx + '" y="' + (sealY + 13) + '" font-size="12" font-family="system-ui" font-weight="800" fill="#fff" text-anchor="middle" letter-spacing="2">天翼云</text>' +
    '</g>';
  var stamp = '<g class="' + p + '-stamp" stroke="' + RED + '" stroke-width="3" stroke-linecap="round" fill="none">' +
    [0, 60, 120, 180, 240, 300].map(function (a) { var rad = a * Math.PI / 180; return '<line x1="' + (bx + Math.cos(rad) * 14).toFixed(1) + '" y1="' + (sealY + 8 + Math.sin(rad) * 14).toFixed(1) + '" x2="' + (bx + Math.cos(rad) * 24).toFixed(1) + '" y2="' + (sealY + 8 + Math.sin(rad) * 24).toFixed(1) + '"/>'; }).join('') +
    '</g>';
  floatFx = '<g class="' + p + '-fx">' +
    [0, 1, 2, 3].map(function (i) { return '<g class="' + p + '-pk' + (i + 1) + '">' + cube(cols[i]) + '</g>'; }).join('') +
    '<g class="' + p + '-set' + '">' +                    // 落定后码在箱内的四块(常驻,封箱后被盖住感)
    [0, 1, 2, 3].map(function (i) { return '<g transform="translate(' + dests[i][0] + ' ' + dests[i][1] + ')"><g class="' + p + '-rest' + (i + 1) + '">' + cube(cols[i]) + '</g></g>'; }).join('') +
    '</g>' + seal + stamp + '</g>';
  // ---- 动画手:右爪取块→送向箱口,逐块复位;72-80%=封箱按盖动作 ----
  customHandCss = '.' + p + '-pr{transform-origin:' + HRp[0] + 'px ' + HRp[1] + 'px;animation:' + p + '-pkhand ' + D + ' ease-in-out infinite}' +
    '@keyframes ' + p + '-pkhand{0%{transform:translate(0,0) rotate(0deg)}4%,21%,38%,55%{transform:translate(16px,-20px) rotate(-28deg)}13%,30%,47%,64%{transform:translate(7px,-7px) rotate(-10deg)}72%{transform:translate(3px,1px) rotate(9deg)}80%{transform:translate(0,-2px) rotate(-4deg)}90%,100%{transform:translate(0,0) rotate(0deg)}}' +
    '.' + p + '-pl{transform-origin:' + HL[0] + 'px ' + HL[1] + 'px;transform:translate(6px,-8px) rotate(-12deg)}';
  // ---- 单块飞行 keyframe 工厂(a=出发beat,b=落定beat) ----
  var pkfly = function (n, ex, ey, a, b) {
    return '.' + p + '-pk' + n + '{offset-path:path("' + arc(ex, ey) + '");offset-rotate:0deg;transform-box:fill-box;animation:' + p + '-pkf' + n + ' ' + D + ' ease-in-out infinite}' +
      '@keyframes ' + p + '-pkf' + n + '{0%,' + a + '%{offset-distance:0%;opacity:0}' + (a + 2) + '%{opacity:1}' + (b - 3) + '%{offset-distance:100%;opacity:1}' + b + '%,100%{offset-distance:100%;opacity:0}}';
  };
  // ---- 落定块出现(到 beat 才显形,封箱前一直在箱里) ----
  var pkrest = function (n, t) {
    return '.' + p + '-rest' + n + '{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-pkr' + n + ' ' + D + ' ease-out infinite}' +
      '@keyframes ' + p + '-pkr' + n + '{0%,' + t + '%{opacity:0;transform:scale(.5)}' + (t + 2) + '%{opacity:1;transform:scale(1.18)}' + (t + 6) + '%,88%{opacity:1;transform:scale(1)}92%,100%{opacity:0;transform:scale(.7)}}';
  };
  fx = pkfly(1, d1[0], d1[1], 5, 19) + pkfly(2, d2[0], d2[1], 22, 36) + pkfly(3, d3[0], d3[1], 39, 53) + pkfly(4, d4[0], d4[1], 56, 70) +
    pkrest(1, 18) + pkrest(2, 35) + pkrest(3, 52) + pkrest(4, 69) +
    // 盖子:装箱阶段立起(后翻),封箱(70-86%)合下盖住箱口
    '.' + p + '-lid{transform-box:fill-box;transform-origin:left center;animation:' + p + '-pklid ' + D + ' ease-in-out infinite}' +
    '@keyframes ' + p + '-pklid{0%,70%{transform:rotate(-79deg) translateY(-1px)}82%{transform:rotate(2deg)}86%,100%{transform:rotate(0deg)}}' +
    // 封条:盖好后(82%)从上拍下贴牢
    '.' + p + '-seal{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-pkseal ' + D + ' ease-out infinite}' +
    '@keyframes ' + p + '-pkseal{0%,82%{opacity:0;transform:translateY(-16px) scaleY(.4)}87%{opacity:1;transform:translateY(0) scaleY(1.15)}91%,100%{opacity:1;transform:translateY(0) scaleY(1)}}' +
    // 盖印冲击星(贴牢瞬间)
    '.' + p + '-stamp{transform-box:fill-box;transform-origin:center;opacity:0;animation:' + p + '-pkstamp ' + D + ' ease-out infinite}' +
    '@keyframes ' + p + '-pkstamp{0%,86%{opacity:0;transform:scale(.3)}90%{opacity:.9;transform:scale(1.1)}96%,100%{opacity:0;transform:scale(1.5)}}' +
    // 整箱打包好弹一下(封条贴牢后 squash-bounce)
    '.' + p + '-box{transform-box:fill-box;transform-origin:center bottom;animation:' + p + '-pkbounce ' + D + ' ease-in-out infinite}' +
    '@keyframes ' + p + '-pkbounce{0%,86%{transform:scale(1)}90%{transform:scaleY(.9) scaleX(1.07)}94%{transform:scaleY(1.04) scaleX(.98)}98%,100%{transform:scale(1)}}' +
    // 眼随放入的资源:抬头看弧顶→俯视箱内落点,逐块重复,封箱时低头看箱
    '.' + p + '-track{animation:' + p + '-pkeye ' + D + ' ease-in-out infinite}' +
    '@keyframes ' + p + '-pkeye{0%,5%{transform:translate(6px,4px)}11%{transform:translate(9px,-3px)}19%{transform:translate(10px,7px)}22%{transform:translate(6px,4px)}28%{transform:translate(9px,-3px)}36%{transform:translate(10px,7px)}39%{transform:translate(6px,4px)}45%{transform:translate(9px,-3px)}53%{transform:translate(10px,7px)}56%{transform:translate(6px,4px)}62%{transform:translate(9px,-3px)}70%{transform:translate(10px,7px)}80%,90%{transform:translate(9px,8px)}95%,100%{transform:translate(6px,4px)}}';
    } else if (scene === 'laugh') {
      brDur = '2.4s'; hopDur = '2.4s'; expr = 'laugh';
      inBody = `<path class="${p}-dimples" d="M55 108l-3 4m10-4-3 5m79-5 3 5m4-5 3 4"
        stroke="#e59993" stroke-width="3" stroke-linecap="round"/>`;
      fx = `.${p}-tl{animation:${p}-giggle 2.4s ease-in-out infinite}
        @keyframes ${p}-giggle{0%,38%,86%,100%{transform:none}13%,29%{transform:rotate(3deg) scaleY(.97)}
          21%{transform:rotate(-2deg)}60%{transform:rotate(-3deg)}}`;
    } else if (scene === 'angry') {
      hop = false; brDur = '2.4s'; expr = 'angry'; headTilt = -3;
      inBody = `<path class="${p}-fume" d="M154 4q6 0 6-7m7 0q0 7 6 7m0 7q-6 0-6 7m-7 0q0-7-6-7"
        fill="none" stroke="${RED}" stroke-width="4" stroke-linecap="round"/>`;
      fx = `.${p}-pose{transform-origin:100px 172px;animation:${p}-stomp 2.4s ease-in-out infinite}
        @keyframes ${p}-stomp{0%,47%,100%{transform:none}
          13%,31%{transform:translateY(-5px) rotate(2deg)}
          19%,37%{transform:scale(1.05,.94) rotate(-1deg)}}
        .${p}-fume{transform-origin:163px 7px;animation:${p}-fume 2.4s ease-out infinite}
        @keyframes ${p}-fume{0%,100%{opacity:.55;transform:scale(.78)}
          19%,37%{opacity:1;transform:scale(1.15)}28%{transform:none}}`;
    } else if (scene === 'cry') {
      hop = false; brDur = '3.2s'; expr = 'cry'; headTilt = -4;
      held = `<path class="${p}-tear" d="M131 101c-3 5-6 8-5 11 1 5 9 5 10 0 1-3-3-8-5-11Z"
        fill="#81b9fd" stroke="#4b75aa" stroke-width="1.5"/>`;
      fx = `.${p}-tear{transform-origin:131px 101px;animation:${p}-tear 3.2s ease-in infinite}
        @keyframes ${p}-tear{0%,12%{opacity:0;transform:scale(.3)}
          34%{opacity:1;transform:scale(.9)}55%{opacity:1}72%,100%{opacity:0;transform:translateY(25px)}}
        .${p}-pose{transform-origin:100px 170px;animation:${p}-sob 3.2s ease-in-out infinite}
        @keyframes ${p}-sob{0%,20%,37%,100%{transform:none}
          14%,30%{transform:scale(1.01,.966)}}`;
    } else if (scene === 'pout') {
      brDur = '3s'; hop = false; expr = 'pout';
      fx = `.${p}-tl{animation:${p}-turn 4s ease-in-out infinite}
        @keyframes ${p}-turn{0%,100%{transform:rotate(2deg)}25%,69%{transform:rotate(8deg)}}
        .${p}-face{animation:${p}-glance 4s ease-in-out infinite}
        @keyframes ${p}-glance{0%,88%,100%{transform:none}14%,64%{transform:translate(5px,-1px)}}`;
    } else if (scene === 'thanks') {
      brDur = '3.6s'; hop = false; expr = 'happy';
      fx = `.${p}-tl{transform-origin:100px 172px;animation:${p}-bow 3.6s ease-in-out infinite}
        @keyframes ${p}-bow{0%,16%,72%,100%{transform:none}
          38%,48%{transform:scale(1.025,.91) rotate(3deg)}}
        .${p}-face{animation:${p}-dip 3.6s ease-in-out infinite}
        @keyframes ${p}-dip{0%,16%,72%,100%{transform:none}38%,48%{transform:translateY(5px)}}`;
    } else if (scene === 'love') {
      hop = false; brDur = '3.2s'; expr = 'happy'; headTilt = -4;
      grip('embrace', `<path class="${p}-heart" d="M100 160C61 136 89 122 100 135C111 122 139 136 100 160Z"
        stroke="#9e293d" stroke-width="2.7" fill="#fa6077"/>`, 30, 153, 28);
      inBody = `<g class="${p}-shine">${star(167,20,11,'#fe98a6','')}${star(182,4,5,YEL,'')}</g>`;
      fx = `.${p}-heart{transform-origin:100px 147px;animation:${p}-heart 3.2s ease-in-out infinite}
        @keyframes ${p}-heart{0%,12%,35%,61%,100%{transform:none}
          26%,47%{transform:scale(1.18)}}
        .${p}-shine{animation:${p}-shine 3.2s ease-in-out infinite}
        @keyframes ${p}-shine{0%,18%,68%,100%{opacity:0}35%{opacity:1}64%{transform:translateY(-10px)}}`;
    } else if (scene === 'drink') {
      brDur = '3.6s'; hop = false; eyeDir = [0, 3];
      grip('drink', `<path d="M104 141v-17l-5-8" stroke="${INK}" stroke-width="6" fill="none" stroke-linecap="round"/>
        <path d="M104 141v-17l-5-8" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/>
        <path d="M80 134h40l-4 29H84Z" fill="#fa8490" stroke="#4c3032" stroke-width="3"/>
        <rect x="78" y="130" width="44" height="7" rx="3.5" fill="#fff2db" stroke="#4c3032" stroke-width="3"/>
        <path d="M95 151q5-6 10 0" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/>`, 32, 152, 20);
      fx = `.${p}-tl{animation:${p}-sip 3.6s ease-in-out infinite}
        @keyframes ${p}-sip{0%,23%,79%,100%{transform:none}42%,62%{transform:rotate(-7deg)}}
        .${p}-drink{animation:${p}-sipCup 3.6s ease-in-out infinite}
        @keyframes ${p}-sipCup{0%,10%,83%,100%{transform:translate(6px,9px)}
          32%,64%{transform:translateY(-2px)}}`;
    } else if (scene === 'question') {                       // 疑问: ?浮起 + 歪头
      brDur = '2.6s'; hop = false; headTilt = -7; eyeDir = [4, -3];
      floatFx = '<g class="' + p + '-fx"><text class="' + p + '-qm" x="' + (CX + 68) + '" y="' + (TOPY + 18) + '" font-size="30" font-family="system-ui" font-weight="800" fill="' + BLU + '">?</text></g>';
      fx = '.' + p + '-qm{transform-box:fill-box;transform-origin:center;animation:' + p + '-qm 1.6s ease-in-out infinite}@keyframes ' + p + '-qm{0%,100%{transform:translateY(0) rotate(-6deg);opacity:.6}50%{transform:translateY(-4px) rotate(6deg);opacity:1}}';
    } else if (scene === 'hello' || scene === 'cheer') {
      // Swing the sleeve and paw as one short lever behind the rim. Only the
      // mitten comes forward. Rest between greetings rather than windmilling.
      var greeting = scene === 'hello';
      sceneW = 40; hop = false; brDur = greeting ? '2.7s' : '2s';
      headTilt = greeting ? -4 : -2;
      if (greeting) expr = 'happy';
      else eyeDir = [3,-3];
      var sleeve = 'M153 141Q190 158 200 114';
      behindBody = `<g class="${p}-arm" stroke-linecap="round" fill="none">
        <path d="${sleeve}" stroke="#34241c" stroke-width="23"/>
        <path d="${sleeve}" stroke="#fff" stroke-width="16"/>
      </g>`;
      var gestureMark = greeting
        ? '<path d="M216 96q9 7 11 16m-6-25q12 8 15 22" fill="none" stroke="#7993c9" stroke-width="3.5" stroke-linecap="round"/>'
        : star(211,77,11,YEL,'') + star(226,92,5,ORANGE,'');
      handRg = `<g class="${p}-arm">${paw(handRg,HRp,201,112,-63)}</g>`;
      inBody = `<g class="${p}-gestureMark">${gestureMark}</g>`;
      var beat = greeting ? '2.8s' : '2.05s';
      fx = `.${p}-arm{transform-origin:163px 144px;animation:${p}-arm ${beat} ease-in-out infinite}
        .${p}-gestureMark{transform-origin:218px 100px;opacity:0;animation:${p}-accent ${beat} ease-out infinite}
        @keyframes ${p}-accent{0%,12%,37%,100%{opacity:0;transform:scale(.62)}
          21%{opacity:.94;transform:scale(1)}32%{opacity:.15;transform:scale(1.09)}}` +
        (greeting ? `@keyframes ${p}-arm{
          0%,62%,100%{transform:rotate(22deg)}13%,37%{transform:rotate(-15deg)}
          24%,48%{transform:rotate(12deg)}54%{transform:rotate(7deg)}}`
          : `@keyframes ${p}-arm{
            0%,9%,46%,100%{transform:rotate(28deg) scaleY(.85)}
            19%,27%{transform:rotate(-9deg) scaleY(1.17)}
            36%{transform:rotate(16deg)}}
          .${p}-pose{transform-origin:100px 172px;animation:${p}-pump ${beat} ease-in-out infinite}
          @keyframes ${p}-pump{0%,42%,100%{transform:none}9%{transform:scale(1.03,.94)}
            20%{transform:translateY(-5px) scale(.99,1.03)}32%{transform:scaleY(.97)}}`);
    }

    // Independent hand motion is reserved for poses with free hands.
    var handCss = '';
    var handMode = customHandCss ? 'custom' : living ? 'sway' : scene === 'happy' ? 'clap'
      : scene === 'thanks' ? 'spread' : 'rest';
    if (handMode === 'custom') { handCss = customHandCss; }   // hero: 动画手(reach-lift)覆盖默认静态手
    else if (handMode === 'sway') {   // 13s 序列(与 .life 同步): 轻摆→右爪招手(33%)→伸懒腰双爪举高(67%)
      handCss = '.' + p + '-pl{transform-origin:' + HL[0] + 'px ' + (HL[1] - 5) + 'px;animation:' + p + '-pawL 13s ease-in-out infinite}' +
        '.' + p + '-pr{transform-origin:' + HRp[0] + 'px ' + (HRp[1] - 5) + 'px;animation:' + p + '-pawR 13s ease-in-out infinite}' +
        '@keyframes ' + p + '-pawR{0%,12%{transform:rotate(0deg) translate(0,0)}18%,26%{transform:rotate(9deg) translateY(-2px)}30%{transform:rotate(-48deg) translate(3px,-26px)}33%{transform:rotate(-78deg) translate(5px,-31px)}36%{transform:rotate(-46deg) translate(3px,-26px)}39%{transform:rotate(-78deg) translate(5px,-31px)}43%{transform:rotate(0deg) translate(0,0)}52%{transform:rotate(9deg) translateY(-2px)}58%{transform:rotate(0deg)}65%{transform:rotate(-64deg) translate(4px,-27px)}69%{transform:rotate(-84deg) translate(5px,-31px)}75%{transform:rotate(12deg) translateY(2px)}82%,100%{transform:rotate(0deg) translate(0,0)}}' +
        '@keyframes ' + p + '-pawL{0%,12%{transform:rotate(0deg) translate(0,0)}18%,26%{transform:rotate(-9deg) translateY(-2px)}33%{transform:rotate(-13deg) translateY(-3px)}43%{transform:rotate(0deg)}52%{transform:rotate(-9deg) translateY(-2px)}58%{transform:rotate(0deg)}65%{transform:rotate(64deg) translate(-4px,-27px)}69%{transform:rotate(84deg) translate(-5px,-31px)}75%{transform:rotate(-12deg) translateY(2px)}82%,100%{transform:rotate(0deg) translate(0,0)}}';
    } else if (handMode === 'clap') {
      // Two beats, then a short rest. The two mittens meet at x=100.
      handCss = ['pl','pr'].map(function (side, i) {
        var sign = i ? -1 : 1;
        return `.${p}-${side}{transform-origin:${i ? 148 : 53}px 161px;animation:${p}-${side}Clap 1.65s ease-in-out infinite}
          @keyframes ${p}-${side}Clap{
            0%,66%,100%{transform:translate(${sign * 6}px,-3px)}
            13%,35%{transform:translate(${sign * 12}px,-12px) rotate(${sign * 12}deg)}
            23%,25%,45%,48%{transform:translate(${sign * 31}px,-16px) rotate(${sign * 27}deg)}}`;
      }).join('');
    } else if (handMode === 'spread') {
      handCss = ['pl','pr'].map(function (side, i) {
        var sign = i ? 1 : -1;
        return `.${p}-${side}{transform-origin:${i ? 148 : 53}px 161px;animation:${p}-${side}Bow 3.6s ease-in-out infinite}
          @keyframes ${p}-${side}Bow{
            0%,82%,100%{transform:translateY(-2px)}28%,52%{transform:translate(${sign * 16}px,-12px) rotate(${sign * -28}deg)}}`;
      }).join('');
    }
    if (expr) {   // 表情覆盖: 肉色补丁盖原嘴 + 矢量画眼/嘴(替换写实眼层)
      var EX = P.eyeL, EY = P.eyeR, mY = P.nose[1] + 8, ey = '', mo = '';
      var patch = rect(CX - 20, P.nose[1] - 11, 40, 25, SKIN, 2);
      if (expr === 'sleep') {
        ey = '<path d="M60 94q10 10 20 0m41 0q10 10 20 0" fill="none" stroke="#382824" stroke-width="3.8" stroke-linecap="round"/>';
        mo = '<path d="M95 117q5 3 10 0" fill="none" stroke="#54372f" stroke-width="3" stroke-linecap="round"/>';
      } else if (expr === 'laugh' || expr === 'happy') {
        ey = '<path d="M' + (EX[0] - 8) + ' ' + (EX[1] + 2) + ' q8 -10 16 0" fill="none" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/>' +
          '<path d="M' + (EY[0] - 8) + ' ' + (EY[1] + 2) + ' q8 -10 16 0" fill="none" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/>';
        mo = expr === 'laugh'
          ? '<path d="M' + (CX - 14) + ' ' + (mY - 4) + ' q14 19 28 0 Z" fill="' + RED + '" stroke="' + INK + '" stroke-width="3"/>'
          : '<path d="M' + (CX - 10) + ' ' + (mY - 2) + ' q10 11 20 0" fill="none" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/>';
      } else if (expr === 'angry') {
        ey = '<line x1="' + (EX[0] - 8) + '" y1="' + (EX[1] - 5) + '" x2="' + (EX[0] + 7) + '" y2="' + EX[1] + '" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/><circle cx="' + (EX[0] + 1) + '" cy="' + (EX[1] + 6) + '" r="3.2" fill="' + INK + '"/>' +
          '<line x1="' + (EY[0] + 8) + '" y1="' + (EY[1] - 5) + '" x2="' + (EY[0] - 7) + '" y2="' + EY[1] + '" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/><circle cx="' + (EY[0] - 1) + '" cy="' + (EY[1] + 6) + '" r="3.2" fill="' + INK + '"/>';
        mo = '<path d="M' + (CX - 9) + ' ' + (mY + 4) + ' q9 -8 18 0" fill="none" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/>';
      } else if (expr === 'cry') {
        ey = '<path d="M' + (EX[0] - 7) + ' ' + (EX[1] - 2) + ' q7 9 14 0" fill="none" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/>' +
          '<path d="M' + (EY[0] - 7) + ' ' + (EY[1] - 2) + ' q7 9 14 0" fill="none" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/>';
        mo = '<path d="M' + (CX - 9) + ' ' + (mY + 1) + ' q4.5 -6 9 0 q4.5 6 9 0" fill="none" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/>';
      } else if (expr === 'pout') {
        ey = '<circle cx="' + EX[0] + '" cy="' + EX[1] + '" r="4" fill="' + INK + '"/><circle cx="' + EY[0] + '" cy="' + EY[1] + '" r="4" fill="' + INK + '"/>' +
          '<path d="M' + (EX[0] - 6) + ' ' + (EX[1] - 6) + ' q6 -3 12 0" fill="none" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/><path d="M' + (EY[0] - 6) + ' ' + (EY[1] - 6) + ' q6 -3 12 0" fill="none" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/>';
        mo = '<ellipse cx="' + CX + '" cy="' + (mY + 1) + '" rx="5.5" ry="6.5" fill="' + RED + '" stroke="' + INK + '" stroke-width="3"/>';
      }
      eyesL = patch + '<g class="' + p + '-face">' + ey + mo + '</g>';
    }
    var bodyKf = p + '-br ' + brDur;
    var eo = ECX + 'px ' + ECY + 'px';
    var blinkCss = eyesClosed                                  // 半眯(打盹)
      ? '.' + p + '-bl{transform-box:fill-box;transform-origin:' + eo + ';animation:' + p + '-dz 4s ease-in-out infinite}@keyframes ' + p + '-dz{0%,100%{transform:scaleY(.5)}50%{transform:scaleY(.32)}}'
      : '.' + p + '-bl{transform-box:fill-box;transform-origin:' + eo + ';animation:' + p + '-bk 3.8s ease-in-out infinite}@keyframes ' + p + '-bk{0%,93%,100%{transform:scaleY(1)}96.5%{transform:scaleY(.08)}}';

    var css =
      '.' + p + '-tl{transform-origin:' + CX + 'px ' + CHIN + 'px' + (living ? '' : headTilt ? ';transform:rotate(' + headTilt + 'deg)' : ';animation:' + p + '-tl 6s ease-in-out infinite') + '}' +
      (eyeDir ? '.' + p + '-track{transform:translate(' + eyeDir[0] + 'px,' + eyeDir[1] + 'px)}' : '') +
      (pose ? '.' + p + '-pose{transform-origin:' + CX + 'px ' + FOOT + 'px;transform:' + pose + '}' : '') +
      (living ? '.' + p + '-life{transform-origin:' + CX + 'px ' + FOOT + 'px;animation:' + p + '-life 13s ease-in-out infinite}@keyframes ' + p + '-life{0%,9%{transform:translate(0,0) scale(1) rotate(0deg)}15%,24%{transform:translate(1.5px,0) rotate(2.5deg)}31%{transform:translate(0,0) rotate(0deg)}38%,47%{transform:translate(-1.5px,0) rotate(-2.5deg)}54%{transform:translate(0,0) rotate(0deg)}63%{transform:scale(.95,1.07) translate(0,-4px)}68%{transform:scale(.92,1.1) translate(0,-5px)}74%{transform:scale(1.05,.93) translate(0,2px)}79%{transform:scale(1) translate(0,0)}90%{transform:rotate(1.6deg)}100%{transform:rotate(0deg)}}' : '') +
      (hop ? '.' + p + '-hp{transform-origin:' + CX + 'px ' + FOOT + 'px;animation:' + p + '-hp ' + hopDur + ' ease-in-out infinite}' : '') +
      '.' + p + '-bd{transform-origin:' + CX + 'px ' + FOOT + 'px;animation:' + bodyKf + ' ease-in-out infinite}' +
      (hop || scene === 'celebrate' ? '.' + p + '-sh{transform-origin:' + CX + 'px ' + P.shadowCy + 'px;animation:' + p + '-sh ' + hopDur + ' ease-in-out infinite}' : '') +
      blinkCss + handCss +
      '.' + p + '-fx{transform-box:fill-box;transform-origin:center;animation:' + p + '-spawn .42s cubic-bezier(.34,1.3,.5,1) both}@keyframes ' + p + '-spawn{0%{opacity:0;transform:scale(.82) translateY(2px)}55%{opacity:.9;transform:scale(.96)}78%{opacity:1;transform:scale(1)}100%{transform:scale(1)}}' + fx +
      '@keyframes ' + p + '-br{0%,100%{transform:scale(1)}50%{transform:scale(1.03,.97) translateY(1.5px)}}' +
      '@keyframes ' + p + '-hp{0%,40%{transform:translateY(0) scaleY(1)}48%{transform:translateY(2px) scaleY(.9) scaleX(1.07)}60%{transform:translateY(-13px) scaleY(1.06) scaleX(.96)}72%{transform:translateY(-10px) scaleY(1.025)}83%{transform:translateY(0) scaleY(.86) scaleX(1.12)}90%{transform:translateY(-3px) scaleY(1.04)}96%{transform:translateY(0) scaleY(.98)}100%{transform:translateY(0) scaleY(1)}}' +
      '@keyframes ' + p + '-tl{0%,74%,100%{transform:rotate(0deg)}84%{transform:rotate(3deg)}92%{transform:rotate(-2deg)}}' +
      '@keyframes ' + p + '-sh{0%,40%{transform:scaleX(1);opacity:.7}60%,72%{transform:scaleX(.75);opacity:.28}83%{transform:scaleX(1.06);opacity:.8}100%{transform:scaleX(1);opacity:.7}}';

    var bd = '<g class="' + p + '-bd">' + behindBody + img + handLg + handRg + inBody + eyesL + held + '</g>';
    var hw = hop ? '<g class="' + p + '-hp">' + bd + '</g>' : bd;
    var core = living ? '<g class="' + p + '-life">' + hw + '</g>' : hw;   // idle 套连续微表演层
    var posed = '<g class="' + p + '-pose"><g class="' + p + '-tl">' + core + '</g></g>';
    var shadow = '<ellipse class="' + p + '-sh" cx="' + CX + '" cy="' + P.shadowCy + '" rx="' + Math.round(IW * 0.30) + '" ry="6" fill="rgba(30,30,55,.087)"/>';
    if (scene === 'balancing') {
      // The bottom rim balances on the ball. Both paws are free.
      posed = '<g transform="translate(24 -6) scale(.76)">' + posed + '</g>';
      shadow = '';
    }
    var petScene = shadow + posed;                                          // 会走位的部分=影子+身体
    if (walkWrap) petScene = '<g class="' + p + '-walk">' + petScene + '</g>';   // 走位层(影子随宠平移,floatFx 不进)
    if ({ monitor: 1, reading: 1, coffee: 1, training: 1, cdn: 1, watering: 1 }[scene]) flipX = true;   // 方向变化:这几个无文字场景翻到左侧(桌宠朝左),与右侧场景交替,破除"道具全在右"的单调
    // Pivots expressed in scene coordinates use view-box. Only fractional
    // and named local anchors use fill-box. Keep the outer SVG hit area
    // large enough for sway and landing, including mirrored scenes.
    var sideInset = scene === 'carrying' || (scene === 'juggling' && tier > 0) ? 32 : (scene === 'working' || scene === 'juggling') ? 19 : (scene === 'happy' || scene === 'dropIn' || hop) ? 22 : living ? 9 : 14;
    var scene = bgProp + petScene + floatFx;                                // bgProp=场景背景(地面/桌子,在宠后) + 宠 + floatFx(前景道具/环境)
    if (enterWrap) scene = '<g class="' + p + '-enter">' + scene + '</g>';  // hero 进场层(整场滑入)

    var VW = IW + sceneW;   // 画框总宽(场景互动右扩)
    if (flipX) scene = '<g transform="translate(' + VW + ' 0) scale(-1 1)">' + scene + '</g>';   // 水平镜像整场(道具翻到左侧,桌宠朝左)
    if (sideInset) {
      scene = '<g transform="translate(' + sideInset + ' 0)">' + scene + '</g>';
      VW += 2 * sideInset;
    }
    return '<svg class="' + (opts.cls ? opts.cls + ' ' : '') + 'pet-svg" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ' +
      'data-head-x="' + (sideInset + CX + (flipX ? sceneW : 0)) + '" ' +
      'viewBox="0 ' + (-HEAD) + ' ' + VW + ' ' + TH + '" width="' + (h * VW / IW).toFixed(1) + '" height="' + (h * TH / IW).toFixed(1) + '" role="img" aria-label="云宝">' +
      '<style>' + css + walkWrap + enterWrap + '</style>' + scene + '</svg>';
  }

  // Keep the screen separate from the right ear even at peak head tilt.
  function workDesk(p) {
    return `<g data-set="work">
      <ellipse cx="243" cy="176" rx="98" ry="7" fill="#62708f" opacity=".14"/>
      <path d="M265 137h17l4 29h-25Z" fill="#808b9d"/>
      ${rect(247,164,54,8,DEVICE,4)}
      <g data-prop="display">
        ${rect(226,66,103,79,DEVICE,10)}
        ${rect(231,71,93,64,SCREEN_DK,6)}
        ${rect(240,81,18,5,'#ffb092',2.5)}${rect(263,81,40,5,'#e1e8fa',2.5)}
        ${rect(240,94,8,5,'#94d4c6',2.5)}${rect(253,94,47,5,'#94d4c6',2.5)}
        <g class="${p}-type">
          ${rect(252,107,55,5,BLU2,2.5)}${rect(240,119,24,5,'#c7cfee',2.5)}
        </g>
        <path d="M270 118v7" stroke="#fff4d2" stroke-width="3" class="${p}-cursor"/>
        ${rect(273,138,9,3,'#acb8ca',1.5)}
      </g>
      <path d="M168 149h62l13 18h-96Z" fill="#e1e7f0" stroke="#52596b" stroke-width="3.5" stroke-linejoin="round"/>
      <path d="M174 155h55m-65 6h69" stroke="#8696af" stroke-width="3.5" stroke-dasharray="8 3"/>
      <rect data-prop="keycap" x="166" y="154" width="15" height="6" rx="2" class="${p}-litkey" opacity="0" fill="#8feada"/>
      <path data-effect="key-touch" d="M187 144l2-7m3 10 7-4" fill="none" stroke="#efa85b" stroke-width="3" stroke-linecap="round" opacity="0" class="${p}-keypress"/>
    </g>`;
  }

  function musicNotes(p) {
    return `<g data-effect="melody">` + [0,-1.2].map(function (delay, i) {
      return `<g transform="translate(${i ? 242 : 217} ${i ? 33 : 68})">
        <g class="${p}-sound" style="animation-delay:${delay}s" fill="${i ? '#d38b4c' : '#658bc6'}">
          <path d="M0 0v-22l13-3v7L4-16V0Z"/>
          <ellipse cx="-3" cy="0" rx="7.5" ry="5.6" transform="rotate(-20)"/>
        </g>
      </g>`;
    }).join('') + '</g>';
  }

  // The head is a 200 × 172 artboard. The ear shells in the original PNG
  // span y≈65…115, centred at x=9 and x=191. Move the entire rig with the
  // head. Animating this as a HUD made it drift while nodding and jumping.
  function headphones(p) {
    var arch = 'M9 73C9 29 46 -7 100 -7S191 29 191 73';
    function pad(cx, side) {
      return `<g transform="translate(${cx} 88)">
        <rect data-ear-pad="" x="-11" y="-19" width="22" height="38" rx="10" fill="${DEVICE}" stroke="${INK}" stroke-width="3.5"/>
        <rect x="-8" y="-16" width="16" height="32" rx="8" fill="${DEVICE_DK}"/>
        <rect class="${p}-${side}" x="-5" y="-9" width="10" height="18" rx="4" fill="${BLU}"/>
      </g>`;
    }
    return `<g data-prop="headphones">
      <g fill="none" stroke-linecap="round">
        <path data-head-band="" d="${arch}" stroke="${DEVICE}" stroke-width="10"/>
        <path d="${arch}" stroke="${GRY2}" stroke-width="3.5"/>
      </g>${pad(9,'hl')}${pad(191,'hr')}
    </g>`;
  }

  function grooveCss(p) {
    return `.${p}-hl,.${p}-hr{transform-box:fill-box;transform-origin:center bottom;animation:${p}-eq .6s ease-in-out infinite}
    .${p}-hr{animation-delay:-.3s}
    @keyframes ${p}-eq{0%,100%{transform:scaleY(.5)}40%{transform:scaleY(1)}70%{transform:scaleY(.76)}}`;
  }

  global.PixelBao = { build: build };
})(window);
