/* Preview the very same renderer as the desktop. Cards are frozen at a
 * readable pose. Only the chosen scene plays, even in a long collection. */
(function () {
  'use strict';
  const byId = id => document.getElementById(id);
  const el = (kind, cls, label) => {
    const node = document.createElement(kind);
    if (cls) node.className = cls;
    if (label) node.textContent = label;
    return node;
  };
  const groups = window.YunbaoGallery;
  const items = groups.flatMap((group, i) => group[2].map(entry => ({ entry, group: i })));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const stage = byId('showcase');
  const film = byId('tour');
  const buttons = new Map();
  const island = window.YunbaoIslandPreview;
  let dark = matchMedia('(prefers-color-scheme: dark)').matches;
  let en = location.hash === '#en';
  let paused = reduced.matches, touring = false, lifeSize = false;
  let filter = -1, current = items[0], timer;
  const L = (cn, us) => en ? us : cn;
  function text(id, cn, us) { byId(id).textContent = L(cn, us); }
  const visible = () => items.filter(item => filter === -1 || filter === item.group);
  function sizeArt(svg, scene, fixed) {
    const small = ['idle','suckUp','dropIn','teleport'].includes(scene);
    const width = fixed ? 71 : lifeSize ? (small ? 64 : 92) : 179;
    const available = fixed ? '88%' : lifeSize ? '100%' : '84%';
    svg.style.width = 'min(' + available + ',' + width * svg.viewBox.baseVal.width / 200 + 'px)';
    svg.style.height = 'auto';
  }
  function paint(node, id, fixed) {
    const [scene, tier] = id.split(':');
    node.innerHTML = window.PixelBao.build({ scene, tier: Number(tier || 0) });
    const svg = node.querySelector('svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.dataset.scene = scene;
    if (!fixed && !paused) svg.classList.add('arrival');
    sizeArt(svg, scene, fixed);
    if (fixed || paused) {
      // A paused opening frame can be transparent or offstage.
      const keyFrame = {suckUp:180, teleport:420, dropIn:320, happy:398, hello:586, celebrate:840,
        training:768, snapshot:1410, uploading:560, watering:2120, cdn:590, coldstart:740, saving:610};
      for (const a of svg.getAnimations({ subtree: true })) {
        a.pause();
        a.currentTime = keyFrame[scene] ?? 1460;
      }
    }
  }
  function show(repaint = true) {
    const { entry, group } = current;
    const [id, cn, us, cnNote, usNote] = entry;
    const sequence = visible();
    buttons.forEach((value, item) => value.setAttribute('aria-pressed', String(current === item)));
    text('name', cn, us);
    const counter = i => String(i).padStart(2, '0');
    byId('position').textContent = counter(sequence.indexOf(current) + 1) + ' / ' + counter(sequence.length);
    const passive = group === 1 && id !== 'sleeping';
    byId('tag').classList.toggle('live', group === 0);
    if (group === 0) text('tag', '随任务变化', 'Follows work');
    else if (passive) text('tag', '空闲互动', 'Idle');
    else text('tag', '动作欣赏', 'Showcase');
    text('description', cnNote, usNote);
    stage.dataset.selected = id;
    stage.classList.toggle('still', paused);
    if (!repaint) return;
    paint(stage, id, false);
    // The original portal entry finishes by disappearing. Complete the
    // pair in the preview without re-triggering it on the user's desktop.
    if (id === 'suckUp') {
      stage.querySelector('svg').addEventListener('animationend', e => {
        if (e.animationName.endsWith('-su') && stage.contains(e.target)) paint(stage, 'dropIn', false);
      });
    }
  }
  function schedule() {
    clearTimeout(timer);
    film.setAttribute('aria-pressed', String(touring));
    if (touring) text('tour', '结束连播', 'End tour');
    else text('tour', filter < 0 ? '全部连播' : '分组连播', filter < 0 ? 'Play all' : 'Play group');
    if (touring && !paused && !document.hidden) {
      timer = setTimeout(() => {
        const sequence = visible();
        if (current === sequence.at(-1)) {
          touring = false;
          schedule();
        } else step(1);
      }, current.group === 4 ? 6400 : 4700);
    }
  }
  function select(item) {
    current = item;
    show();
    schedule();
  }
  function step(delta) {
    const sequence = visible();
    select(sequence[(sequence.indexOf(current) + delta + sequence.length) % sequence.length]);
  }
  function setFilter(i) {
    filter = i;
    touring = false;
    [...byId('filters').children].forEach((item, index) => item.setAttribute('aria-pressed', String(index === i + 1)));
    [...byId('wall').children].forEach((item, index) => { item.hidden = i !== -1 && index !== i; });
    select(visible()[0]);
  }
  function drawCards() {
    byId('filters').replaceChildren();
    byId('wall').replaceChildren();
    buttons.clear();
    [[L('全部', 'All'), L('全部', 'All')], ...groups].forEach((group, i) => {
      const button = el('button', '', L(group[0], group[1]));
      button.setAttribute('aria-pressed', String(filter === i - 1));
      button.onclick = () => setFilter(i - 1);
      byId('filters').append(button);
    });
    groups.forEach(([cn, us, entries], n) => {
      const block = el('section');
      block.hidden = filter >= 0 && filter !== n;
      const title = el('h3', '', L(cn, us));
      title.append(el('span', '', String(entries.length)));
      const grid = el('div', 'grid');
      block.append(title, grid);
      byId('wall').append(block);
      for (const item of items.filter(item => item.group === n)) {
        const [id, zhName, enName] = item.entry;
        const card = el('button', 'card');
        const art = el('span', 'art');
        card.dataset.entry = id;
        card.append(art, el('span', '', L(zhName, enName)));
        card.onclick = () => {
          touring = false;
          select(item);
          if (getComputedStyle(byId('hero')).position !== 'sticky') byId('hero').scrollIntoView();
        };
        grid.append(card);
        buttons.set(item, card);
        paint(art, id, true);
      }
    });
  }
  function styleControls() {
    document.documentElement.classList.toggle('dark', dark);
    if (dark) text('theme', '浅色背景', 'Light');
    else text('theme', '深色背景', 'Dark');
    if (lifeSize) text('size', '放大查看', 'Enlarge');
    else text('size', '桌面尺寸', 'Actual size');
    byId('size').setAttribute('aria-pressed', String(lifeSize));
    if (paused) text('motion', '播放动效', 'Play');
    else text('motion', '暂停动效', 'Pause');
  }
  function localize() {
    document.documentElement.lang = L('zh-CN', 'en');
    text('title', '云宝动作图鉴', 'Yunbao in motion');
    document.title = byId('title').textContent;
    text('count', items.length + ' 个动作', items.length + ' actions');
    byId('filters').setAttribute('aria-label', L('动作分类', 'Categories'));
    byId('prev').setAttribute('aria-label', L('上一个动作', 'Previous action'));
    byId('next').setAttribute('aria-label', L('下一个动作', 'Next action'));
    text('lang', 'English', '中文');
    byId('lang').lang = L('en', 'zh-CN');
    text('restart', '重播', 'Replay');
    text('help', '这里只播放动作。不会发送消息、执行任务或改变桌面上的工作状态。', 'These are previews. Playing an action never sends a message or changes a task.');
    if (island) {
      byId('island').hidden = byId('notchLink').hidden = false;
      text('notchLink', '看灵动岛', 'Status cards');
      text('islandTitle', '灵动岛', 'Status cards');
      text('islandNote', '原生组件示例。当前这轮更新过清单后才显示计数。没有清单时，只显示实际阶段。', 'Native examples. Counts appear only after this turn has updated the plan.');
      byId('islandImage').src = L(island.zh, island.en);
      byId('islandImage').alt = L('思考、阅读、执行命令、等待回应、本轮结束、出错、停止、未完成', 'Thinking, reading, command, waiting, complete, error, stopped, incomplete');
    }
    styleControls();
    drawCards();
    show(!stage.firstElementChild);
    schedule();
  }
  byId('lang').onclick = () => { en = !en; localize(); };
  byId('size').onclick = () => {
    lifeSize = !lifeSize;
    styleControls();
    const svg = stage.querySelector('svg');
    sizeArt(svg, svg.dataset.scene, false);
  };
  byId('theme').onclick = () => { dark = !dark; styleControls(); };
  byId('prev').onclick = () => step(-1);
  byId('next').onclick = () => step(1);
  byId('motion').onclick = () => {
    paused = !paused;
    stage.classList.toggle('still', paused);
    for (const a of stage.getAnimations({subtree:true})) {
      if (paused) a.pause();
      else if (a.playState === 'paused' && a.currentTime < a.effect.getComputedTiming().endTime) a.play();
    }
    styleControls();
    schedule();
  };
  byId('restart').onclick = () => { paused = false; styleControls(); show(); schedule(); };
  film.onclick = () => {
    touring = !touring;
    if (touring) { paused = false; styleControls(); select(visible()[0]); }
    else schedule();
  };
  document.addEventListener('visibilitychange', schedule);
  reduced.addEventListener('change', () => {
    if (reduced.matches && !paused) byId('motion').click();
  });
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      step(e.key === 'ArrowLeft' ? -1 : 1);
      if (e.target.closest('[data-entry]')) buttons.get(current).focus();
    }
  });
  const canvas = byId('canvas');
  canvas.onpointermove = event => {
    if (paused || current.entry[0] !== 'idle') return;
    const box = stage.getBoundingClientRect();
    const x = (event.clientX - box.left - box.width / 2) / box.width;
    const y = (event.clientY - box.top - box.height / 2) / box.height;
    stage.querySelectorAll('.yb-track').forEach(node => {
      node.style.transform = 'translate(' + 12 * x + 'px,' + 6 * y + 'px)';
    });
  };
  canvas.onpointerleave = () => stage.querySelectorAll('.yb-track').forEach(n => n.style.removeProperty('transform'));
  paint(byId('portrait'), 'idle', true);
  localize();
})();
