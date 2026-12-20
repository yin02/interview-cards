{
// ---------- 小工具 ----------
const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('aisd:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('aisd:' + k, JSON.stringify(v)); } catch (e) {} },
};
const STEP_NAMES = ['需求', '核心实体', 'API', '数据流', '高层设计', '深挖'];
const STEP_MIN = ['约 5 分钟', '约 2 分钟', '约 5 分钟', '约 5 分钟', '10–15 分钟', '约 10 分钟'];
const TABS = [['steps', '六步'], ['diagram', '架构图'], ['choices', '取舍卡'], ['fu', '追问自测'], ['skel', '背诵骨架'], ['cards', '数字 · 定义 · 反问']];
const LV = {bad: 'Bad', good: 'Good', great: 'Great'};

let INDEX = [];
const DATA = {};
const S = {lang: store.get('lang', 'zh'), step: 0, sub: 0, stage: null, sel: null, open: {}, fuOpen: {}, fuFilter: 'all', numHide: true, cz: {}, czAll: false};

// ---------- 迷你 markdown ----------
function inline(s, cloze) {
  let t = esc(s);
  t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  if (cloze) {
    let i = 0;
    t = t.replace(/\[\[([^\]]+)\]\]/g, (_, w) => {
      const k = i++;
      const open = S.czAll || S.cz[k];
      return `<span class="cz${open ? ' open' : ''}" data-act="cz" data-k="${k}" tabindex="0" role="button" aria-label="${open ? esc(w) : '挖空，点一下看'}">${w}</span>`;
    });
  }
  return t;
}
function md(src, cloze) {
  const L = String(src || '').split('\n');
  let out = '', para = [], i = 0;
  const flush = () => { if (para.length) { out += '<p>' + para.map(x => inline(x, cloze)).join('<br>') + '</p>'; para = []; } };
  while (i < L.length) {
    const l = L[i];
    if (/^```/.test(l)) {
      flush(); const buf = []; i++;
      while (i < L.length && !/^```/.test(L[i])) buf.push(L[i++]);
      i++; out += '<pre><code>' + esc(buf.join('\n')) + '</code></pre>'; continue;
    }
    if (/^###\s/.test(l)) { flush(); out += '<h3>' + inline(l.replace(/^###\s+/, ''), cloze) + '</h3>'; i++; continue; }
    if (/^\|/.test(l)) {
      flush(); const rows = [];
      while (i < L.length && /^\|/.test(L[i])) { if (!/^\|[\s:|-]+\|$/.test(L[i].trim())) rows.push(L[i].trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())); i++; }
      out += '<div class="scroll"><table class="stack"><thead><tr>' + rows[0].map(c => '<th>' + inline(c, cloze) + '</th>').join('') + '</tr></thead><tbody>' +
        rows.slice(1).map(r => '<tr>' + r.map(c => '<td>' + inline(c, cloze) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
      continue;
    }
    const li = l.match(/^\s*([-*]|\d+\.)\s+(.*)$/);
    if (li) {
      flush(); const ol = /\d/.test(li[1]); const items = [];
      while (i < L.length) {
        const m = L[i].match(/^\s*([-*]|\d+\.)\s+(.*)$/);
        if (!m || /\d/.test(m[1]) !== ol) break;
        items.push(m[2]); i++;
      }
      out += (ol ? '<ol>' : '<ul>') + items.map(x => '<li>' + inline(x, cloze) + '</li>').join('') + (ol ? '</ol>' : '</ul>');
      continue;
    }
    if (/^>\s?/.test(l)) { flush(); out += '<blockquote>' + inline(l.replace(/^>\s?/, ''), cloze) + '</blockquote>'; i++; continue; }
    if (!l.trim()) { flush(); i++; continue; }
    para.push(l); i++;
  }
  flush();
  return out;
}
const txt = (zh, en) => S.lang === 'en' ? md(en) : S.lang === 'both' ? md(zh) + '<div class="en-block">' + md(en) + '</div>' : md(zh);

// ---------- 架构图 ----------
function stages(q) {
  const st = [];
  q.hld.forEach((h, i) => st.push({label: '功能 ' + h.fr, short: h.fr.split(' ')[0] + ' ' + h.fr.replace(/^\S+\s*/, '').slice(0, 12), add: h.add || [], edges: h.edges || [], focus: []}));
  q.dives.forEach(d => st.push({label: '深挖 · ' + d.nfr, short: '深挖 · ' + d.nfr, add: d.add || [], edges: d.edges || [], focus: d.focus || []}));
  return st;
}
function diagram(q, stage, opts = {}) {
  const st = stages(q), bw = 156, bh = 60, pad = 14;
  const xs = q.diagram.nodes.map(n => n.x), ys = q.diagram.nodes.map(n => n.y);
  const X0 = Math.min(...xs) - bw / 2 - pad, Y0 = Math.min(...ys) - bh / 2 - pad - 10, W = Math.max(...xs) + bw / 2 + pad - X0, H = Math.max(...ys) + bh / 2 + pad - Y0;
  const vis = new Set(), evis = [], nw = new Set(), enw = new Set();
  st.slice(0, stage + 1).forEach((s, i) => {
    s.add.forEach(n => { vis.add(n); if (i === stage) nw.add(n); });
    s.edges.forEach(e => { evis.push(e); if (i === stage) enw.add(e); });
  });
  const focus = new Set(opts.plain || opts.mini ? [] : (st[stage]?.focus || []));
  const N = Object.fromEntries(q.diagram.nodes.map(n => [n.id, n]));
  const clip = (a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.min(dx ? (bw / 2 + 4) / Math.abs(dx) : 1e9, dy ? (bh / 2 + 4) / Math.abs(dy) : 1e9);
    return [a.x + dx * t, a.y + dy * t];
  };
  let s = `<svg viewBox="${X0} ${Y0} ${W} ${H}" role="img" aria-label="${esc(q.title)} 架构图"><defs>
    <marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" style="fill:var(--mute)"/></marker>
    <marker id="ahn" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" style="fill:#d9822b"/></marker></defs>`;
  // 连线标签：沿线挑一个不和框 / 别的标签打架的位置（和 labels.py 同一个算法，改一边要同步另一边）
  const tw = t => [...t].reduce((w, c) => w + (c.codePointAt(0) > 0x2e80 ? 12.5 : 7), 6);
  const ov = (r, o) => Math.max(0, Math.min(r[2], o[2]) - Math.max(r[0], o[0])) * Math.max(0, Math.min(r[3], o[3]) - Math.max(r[1], o[1]));
  const obst = [...vis].map(id => [N[id].x - bw / 2, N[id].y - bh / 2, N[id].x + bw / 2, N[id].y + bh / 2]);
  const LP = {};
  for (const e of evis) {
    const [ab, label] = e.split(':'); if (!label) continue;
    const [a, b] = ab.split('>'); const p = clip(N[a], N[b]), qq = clip(N[b], N[a]); const w = tw(label);
    const cs = [0.5, 0.38, 0.62, 0.28, 0.72, 0.2, 0.8].map(t => [p[0] + (qq[0] - p[0]) * t, p[1] + (qq[1] - p[1]) * t - 7]);
    const mx = (p[0] + qq[0]) / 2, my = (p[1] + qq[1]) / 2;
    if (Math.abs(qq[1] - p[1]) < 40) cs.push([mx, my - bh / 2 - 6], [mx, my + bh / 2 + 15]);
    if (Math.abs(qq[0] - p[0]) < 40) for (const t of [0.5, 0.35, 0.65]) { const y = p[1] + (qq[1] - p[1]) * t + 4; cs.push([mx + w / 2 + 6, y], [mx - w / 2 - 6, y]); }
    let best = null;
    for (const [x, y] of cs) {
      const box = [x - w / 2, y - 11, x + w / 2, y + 4], cost = obst.reduce((c, o) => c + ov(box, o), 0);
      if (!best || cost < best[3]) best = [x, y, box, cost];
      if (!cost) break;
    }
    obst.push(best[2]); LP[e] = best;
  }
  for (const e of evis) {
    const [ab, label] = e.split(':'); const [a, b] = ab.split('>');
    const A = N[a], B = N[b];
    const [x1, y1] = clip(A, B), [x2, y2] = clip(B, A);
    const isNew = enw.has(e) && !opts.mini && !opts.plain;
    const dim = focus.size && !(focus.has(a) && focus.has(b));
    s += `<g class="e${isNew ? ' new' : ''}${dim ? ' dim' : ''}"><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" marker-end="url(#${isNew ? 'ahn' : 'ah'})"/>`;
    if (label && !opts.mini) s += `<text x="${LP[e][0]}" y="${LP[e][1]}" text-anchor="middle">${esc(label)}</text>`;
    s += '</g>';
  }
  for (const n of q.diagram.nodes) {
    if (!vis.has(n.id)) continue;
    const cls = ['n', n.kind];
    if (nw.has(n.id) && !opts.mini && !opts.plain) cls.push('new');
    if (focus.size) cls.push(focus.has(n.id) ? 'focus' : 'dim');
    if (S.sel === n.id && !opts.mini) cls.push('sel');
    const x = n.x - bw / 2, y = n.y - bh / 2;
    s += `<g class="${cls.join(' ')}" data-act="node" data-id="${esc(n.id)}" tabindex="${opts.mini ? -1 : 0}" role="button" aria-label="${esc(n.label)}">
      <rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="${n.kind === 'actor' ? 28 : 9}"/>`;
    if (n.kind === 'db') s += `<path class="db-cap" d="M${x + 8} ${y + 9} Q${n.x} ${y + 17} ${x + bw - 8} ${y + 9}"/>`;
    s += `<text x="${n.x}" y="${n.y - 2}" text-anchor="middle">${esc(n.label)}</text>
      <text class="s" x="${n.x}" y="${n.y + 17}" text-anchor="middle">${esc(n.sub)}</text></g>`;
  }
  return s + '</svg>';
}
function nodeInfo(q) {
  const n = q.diagram.nodes.find(n => n.id === S.sel);
  if (!n) return '<p class="legend-line">点图上任意一个组件，看它做什么、库里存哪些字段。橙色框是这一步新加的，或者这个深挖主要动到的组件。</p>';
  return `<div class="info"><h3>${esc(n.label)} <small style="font-weight:400;color:var(--mute)">${esc(n.sub)}</small></h3><pre>${esc(n.info)}</pre></div>`;
}

// ---------- 取舍卡 ----------
function choiceCard(q, cid, quiz, where) {
  const c = q.choices[cid];
  const lv = k => {
    const key = cid + ':' + k;
    if (quiz && !S.open[key]) return `<div class="lvl hidden"><button data-act="open" data-k="${esc(key)}">想好了，翻开 ${LV[k]}</button></div>`;
    return `<div class="lvl ${k}"><div class="tag">${LV[k]}</div><div class="t">${inline(c[k].t)}</div><div class="why">${inline(c[k].why)}</div></div>`;
  };
  const showPick = !quiz || S.open[cid + ':great'];
  return `<div class="choice">${where ? `<div class="count">${esc(where)}</div>` : ''}<div class="q">${inline(c.q)}</div>
    <div class="lvls">${lv('bad')}${lv('good')}${lv('great')}</div>${showPick ? `<div class="pick"><b>取舍：</b>${inline(c.pick)}</div>` : ''}</div>`;
}

// ---------- 首页 ----------
function home() {
  const grades = id => Object.values(store.get('fu:' + id, {})).filter(g => g === 'ok').length;
  const row = t => t.ready
    ? `<a class="topic ready" href="#${esc(t.id)}"><span class="id">${esc(t.id.toUpperCase())}</span><span class="t">${esc(t.title)}</span><span class="st">${grades(t.id)}/${t.fu} 已掌握</span><span class="d">${esc(t.tradeoffs)}</span></a>`
    : `<div class="topic todo"><span class="id">${esc(t.id.toUpperCase())}</span><span class="t">${esc(t.title)}</span><span class="st">待做</span><span class="d">${esc(t.tradeoffs)}</span></div>`;
  const first = INDEX.find(t => t.ready);
  const q = first && DATA[first.id];
  app.innerHTML = `
  <section class="hero"><div class="wrap">
    <div>
      <h1>AI infra · Agent infra<br>系统设计</h1>
      <p class="lede">每题严格走六步：需求、实体、API、数据流、按功能逐条搭高层设计、对着非功能需求深挖。每个设计点都有 Bad / Good / Great 三档和取舍。</p>
      <p>先读六步，再看图长出来，然后用取舍卡和追问自测把自己考一遍。</p>
      ${first ? `<a class="cta" href="#${esc(first.id)}">从 ${esc(first.title)} 开始 →</a>` : ''}
    </div>
    <figure>${q ? `<div class="dia mini">${diagram(q, stages(q).length - 1, {mini: true})}</div><figcaption>${esc(q.title)} 的终版架构 · 进题目后图会随讲解一步步长出来</figcaption>` : ''}</figure>
  </div></section>
  <div class="wrap tracks">
    <section><h2>AI infra</h2>${INDEX.filter(t => t.track === 'ai').map(row).join('')}</section>
    <section><h2>Agent infra</h2>${INDEX.filter(t => t.track === 'agent').map(row).join('')}</section>
  </div>
  <div class="wrap foot">进度只存在这台设备的浏览器里。标「待做」的题还没写。</div>`;
  document.title = 'AI infra 系统设计';
}

// ---------- 题目页 ----------
function topic(q, tab) {
  const lang = `<div class="lang" role="group" aria-label="语言">${[['zh', '中'], ['en', 'EN'], ['both', '中+EN']].map(([k, l]) => `<button data-act="lang" data-k="${k}" aria-pressed="${S.lang === k}">${l}</button>`).join('')}</div>`;
  const tabs = TABS.map(([k, l]) => `<a href="#${q.id}${k === 'steps' ? '' : '-' + k}" ${tab === k ? 'aria-current="page"' : ''}>${l}</a>`).join('');
  app.innerHTML = `
  <header class="top"><div class="wrap"><a class="back" href="#">← 题单</a><span class="name">${esc(q.id.toUpperCase())} · ${esc(q.title)}</span>${lang}</div>
    <div class="wrap"><nav class="tabs" aria-label="分区">${tabs}</nav></div></header>
  <div class="wrap">
    <div class="head"><h1>${esc(q.title)}</h1><div class="sub">${esc(q.subtitle)}</div>
      <div class="prompt"><div>${esc(q.prompt_zh)}</div><div class="en">${esc(q.prompt_en)}</div></div></div>
    <main class="sec" id="sec">${({steps: stepsTab, diagram: diagramTab, choices: choicesTab, fu: fuTab, skel: skelTab, cards: cardsTab})[tab](q)}</main>
  </div>`;
  document.title = q.title + ' · AI infra 系统设计';
}

function stepsTab(q) {
  const bar = `<div class="steps" role="group" aria-label="六步">${STEP_NAMES.map((n, i) => `<button data-act="step" data-k="${i}" aria-pressed="${S.step === i}"><b>${i + 1} · ${STEP_MIN[i]}</b><span>${n}</span></button>`).join('')}</div>`;
  let body = '';
  if (S.step === 0) body = `<div class="hook">${md('**面试官想看什么**\n\n' + q.hook)}</div>`;
  if (S.step < 4) body += `<div class="md">${txt(q.steps[S.step].zh, q.steps[S.step].en)}</div>`;
  if (S.step === 4) {
    const h = q.hld[S.sub] || q.hld[0];
    body += subBar(q.hld.map(x => x.fr)) +
      `<div class="dia">${diagram(q, S.sub)}</div>${nodeInfo(q)}<div class="fr-title">${esc(h.fr)}</div><div class="md">${txt(h.zh, h.en)}</div>` +
      h.choices.map(c => choiceCard(q, c, false)).join('');
  }
  if (S.step === 5) {
    const items = q.dives.map(d => d.nfr).concat(['终版 + 级别期望']);
    body += subBar(items);
    if (S.sub < q.dives.length) {
      const d = q.dives[S.sub];
      body += `<div class="dia">${diagram(q, q.hld.length + S.sub)}</div>${nodeInfo(q)}<div class="count">对应非功能需求：${esc(d.nfr)}</div><div class="fr-title">${esc(d.q)}</div><div class="md">${txt(d.zh, d.en)}</div>` +
        d.choices.map(c => choiceCard(q, c, false)).join('');
    } else {
      const last = stages(q).length - 1;
      body += `<div class="dia">${diagram(q, last, {plain: true})}</div>${nodeInfo(q)}<div class="fr-title">Final design</div><div class="md">${txt(q.final.zh, q.final.en)}</div>
        <h3>各级别要讲到哪</h3><div class="levels">${q.final.levels.map(l => `<div><b>${esc(l.lvl)}</b>${esc(l.t)}</div>`).join('')}</div>`;
    }
  }
  const total = [1, 1, 1, 1, q.hld.length, q.dives.length + 1];
  const atStart = S.step === 0, atEnd = S.step === 5 && S.sub === total[5] - 1;
  return bar + body + `<div class="pager"><button data-act="prev" ${atStart ? 'disabled' : ''}>← 上一段</button><button data-act="next" ${atEnd ? 'disabled' : ''}>下一段 →</button></div>`;
}
const subBar = items => `<div class="substeps" role="group">${items.map((t, i) => `<button data-act="sub" data-k="${i}" aria-pressed="${S.sub === i}">${esc(t)}</button>`).join('')}</div>`;

function diagramTab(q) {
  const st = stages(q);
  if (S.stage == null) S.stage = st.length - 1;
  return `<div class="range"><label for="stage">长到第几步</label><input id="stage" type="range" min="0" max="${st.length - 1}" value="${S.stage}" data-act="stage"><output>${esc(st[S.stage].label)}</output></div>
    <div class="dia">${diagram(q, S.stage)}</div>${nodeInfo(q)}
    <p class="legend-line">前 ${q.hld.length} 步是按功能需求一条条搭；后面是深挖，橙色框是这个深挖主要动到的组件。手机上图可以左右拖。</p>`;
}

function choicesTab(q) {
  const where = {};
  q.hld.forEach(h => h.choices.forEach(c => where[c] = '高层设计 · ' + h.fr));
  q.dives.forEach(d => d.choices.forEach(c => where[c] = '深挖 · ' + d.nfr));
  const ids = Object.keys(q.choices);
  return `<div class="toolbar"><span class="count">${ids.length} 张。先看问题，自己说出三档再翻。</span><button class="chip" data-act="openall">全部翻开</button><button class="chip" data-act="closeall">全部盖住</button></div>` +
    ids.map(c => choiceCard(q, c, true, where[c])).join('');
}

function fuTab(q) {
  const G = store.get('fu:' + q.id, {});
  const tags = [...new Set(q.followups.map(f => f.tag))];
  const show = (f, i) => S.fuFilter === 'all' || (S.fuFilter === 'todo' ? G[i] !== 'ok' : f.tag === S.fuFilter);
  const gl = {ok: ['会了', 'g-ok'], meh: ['模糊', 'g-meh'], no: ['不会', 'g-no']};
  const ok = Object.values(G).filter(g => g === 'ok').length;
  const chips = [['all', '全部'], ['todo', '没掌握的']].concat(tags.map(t => [t, t]));
  return `<div class="toolbar">${chips.map(([k, l]) => `<button class="chip" data-act="fuf" data-k="${esc(k)}" aria-pressed="${S.fuFilter === k}">${esc(l)}</button>`).join('')}<span class="count">${ok}/${q.followups.length} 已掌握</span></div>
  <div id="fulist">${q.followups.map((f, i) => !show(f, i) ? '' : `<article class="fu">
    <div class="meta"><span class="k">${esc(f.tag)}</span><span>第 ${i + 1} 题</span>${G[i] ? `<span class="g ${gl[G[i]][1]}">${gl[G[i]][0]}</span>` : ''}</div>
    <div class="qz">${esc(f.q_zh)}</div><div class="qe">${esc(f.q_en)}</div>
    ${S.fuOpen[i] ? `<div class="ans md">${txt(f.zh, f.en)}</div>
      <div class="grade"><span>这题我：</span>${Object.entries(gl).map(([k, [l]]) => `<button data-act="grade" data-k="${i}" data-g="${k}" aria-pressed="${G[i] === k}">${l}</button>`).join('')}</div>`
      : `<button class="reveal" data-act="fuopen" data-k="${i}">先自己说一遍，再看答案</button>`}
  </article>`).join('')}</div>`;
}

function skelTab(q) {
  return `<div class="toolbar"><span class="count">黑块是挖掉的词，点一下看。先盖着从头背一遍。</span><button class="chip" data-act="czall">全部显示</button><button class="chip" data-act="czreset">重新盖住</button></div>
    <div class="skel md">${md(q.skeleton, true)}</div>`;
}

function cardsTab(q) {
  return `<h2>数字卡</h2><div class="toolbar"><button class="chip" data-act="numhide" aria-pressed="${S.numHide}">${S.numHide ? '自测中：数值盖住' : '数值全显示'}</button><span class="count">面试被问到数字要能秒答。</span></div>
  <div class="scroll"><table class="nums stack"><thead><tr><th>要记住的</th><th>数值</th><th>来源 / 怎么算</th></tr></thead><tbody>
  ${q.numbers.map((n, i) => `<tr><td>${esc(n.k)}</td><td><span class="nv${S.numHide && !S.open['n' + i] ? ' hide' : ''}" data-act="nv" data-k="n${i}" tabindex="0" role="button">${esc(n.v)}</span></td><td class="src">${esc(n.src)}</td></tr>`).join('')}
  </tbody></table></div>
  <h2 style="margin-top:36px">定义一句话</h2>
  <dl class="defs">${q.defs.map(d => `<dt>${esc(d.term)}</dt>${S.lang !== 'en' ? `<dd>${esc(d.zh)}</dd>` : ''}${S.lang !== 'zh' ? `<dd class="e">${esc(d.en)}</dd>` : ''}`).join('')}</dl>
  <h2 style="margin-top:36px">反问（和痛点挂钩）</h2>
  <ol class="asks">${q.asks.map(a => `<li>${esc(a.zh)}<div class="e">${esc(a.en)}</div></li>`).join('')}</ol>`;
}

// ---------- 路由 ----------
async function load(id) {
  if (!DATA[id]) DATA[id] = await (await fetch('data/' + id + '.json', {cache: 'no-cache'})).json();
  return DATA[id];
}
let cur = {id: null, tab: null};
async function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  const m = h.match(/^([a-z]\d+)(?:-([a-z]+))?$/);
  const t = m && INDEX.find(x => x.id === m[1] && x.ready);
  if (!t) { cur = {id: null, tab: null}; home(); return; }
  const tab = TABS.some(([k]) => k === m[2]) ? m[2] : 'steps';
  if (cur.id !== t.id) { S.step = 0; S.sub = 0; S.sel = null; S.stage = null; S.open = {}; S.fuOpen = {}; S.cz = {}; S.czAll = false; S.fuFilter = 'all'; }
  const q = await load(t.id);
  const changed = cur.id !== t.id || cur.tab !== tab;
  cur = {id: t.id, tab};
  topic(q, tab);
  if (changed) window.scrollTo(0, 0);
  centerDia();
}
function rerender(keepScroll = true) {
  const y = window.scrollY;
  if (cur.id) topic(DATA[cur.id], cur.tab); else home();
  if (keepScroll) window.scrollTo(0, y);
  centerDia();
}
// 手机上图比屏幕宽：把橙色（新加 / 深挖相关）的组件滚到视野中间
function centerDia() {
  for (const box of document.querySelectorAll('.dia:not(.mini)')) {
    if (box.scrollWidth <= box.clientWidth + 2) continue;
    const hot = [...box.querySelectorAll('.n.new rect, .n.focus rect')];
    if (!hot.length) continue;
    const b0 = box.getBoundingClientRect();
    const xs = hot.map(r => { const b = r.getBoundingClientRect(); return b.left + b.width / 2 - b0.left + box.scrollLeft; });
    box.scrollLeft = (Math.min(...xs) + Math.max(...xs)) / 2 - box.clientWidth / 2;
  }
}
function toSec() { const s = document.getElementById('sec'); if (s) window.scrollTo(0, Math.max(0, s.offsetTop - 110)); }

app.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const q = DATA[cur.id], k = el.dataset.k, act = el.dataset.act;
  if (act === 'lang') { S.lang = k; store.set('lang', k); rerender(); }
  else if (act === 'step') { S.step = +k; S.sub = 0; S.sel = null; rerender(false); toSec(); }
  else if (act === 'sub') { S.sub = +k; rerender(); }
  else if (act === 'prev' || act === 'next') {
    const total = [1, 1, 1, 1, q.hld.length, q.dives.length + 1];
    if (act === 'next') { if (S.sub < total[S.step] - 1) S.sub++; else if (S.step < 5) { S.step++; S.sub = 0; } }
    else { if (S.sub > 0) S.sub--; else if (S.step > 0) { S.step--; S.sub = total[S.step] - 1; } }
    rerender(false); toSec();
  }
  else if (act === 'node') { S.sel = S.sel === el.dataset.id ? null : el.dataset.id; rerender(); }
  else if (act === 'open') { S.open[k] = true; rerender(); }
  else if (act === 'openall') { Object.keys(q.choices).forEach(c => ['bad', 'good', 'great'].forEach(l => S.open[c + ':' + l] = true)); rerender(); }
  else if (act === 'closeall') { S.open = {}; rerender(); }
  else if (act === 'fuf') { S.fuFilter = k; rerender(); }
  else if (act === 'fuopen') { S.fuOpen[k] = true; rerender(); }
  else if (act === 'grade') { const G = store.get('fu:' + cur.id, {}); G[k] = el.dataset.g; store.set('fu:' + cur.id, G); rerender(); }
  else if (act === 'cz') { S.cz[k] = !S.cz[k]; el.classList.toggle('open', !!S.cz[k]); }
  else if (act === 'czall') { S.czAll = true; rerender(); }
  else if (act === 'czreset') { S.czAll = false; S.cz = {}; rerender(); }
  else if (act === 'numhide') { S.numHide = !S.numHide; S.open = {}; rerender(); }
  else if (act === 'nv') { S.open[k] = true; el.classList.remove('hide'); }
});
app.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role=button][data-act]')) { e.preventDefault(); e.target.click(); }
});
app.addEventListener('input', e => {
  if (e.target.dataset.act === 'stage') {
    S.stage = +e.target.value;
    const q = DATA[cur.id];
    e.target.nextElementSibling.textContent = stages(q)[S.stage].label;
    e.target.closest('.range').nextElementSibling.innerHTML = diagram(q, S.stage);
    centerDia();
  }
});
addEventListener('claude:export', e => {
  const q = DATA[cur.id];
  if (q && document.getElementById('fulist')) e.detail.setRows('#fulist', q.followups.map((f, i) => ({'#': i + 1, '类型': f.tag, '问题': f.q_zh, 'Question': f.q_en, '中文答案': f.zh, 'English answer': f.en})));
});
addEventListener('hashchange', route);

(async () => {
  try {
    INDEX = await (await fetch('data/index.json', {cache: 'no-cache'})).json();
    await Promise.all(INDEX.filter(t => t.ready).slice(0, 1).map(t => load(t.id)));
    route();
  } catch (err) {
    app.innerHTML = '<p class="loading">题目数据没加载出来：' + esc(err.message) + '</p>';
  }
})();
}
