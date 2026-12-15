/* VI 浏览器：读取 snapshots/ 下由 tools/ci/vi_gallery.py 生成的数据，纯静态运行。
 * URL 参数：sha=<提交>  vi=<VI 相对路径>  pane=fp|bd|cp|sub|hier  changed=1  cmp=1 */
(() => {
  'use strict';

  const DATA = 'snapshots/';
  const PANES = ['fp', 'bd', 'cp', 'sub', 'hier'];
  const IMAGE_PANES = { fp: 'fp', bd: 'bd', cp: 'cp', hier: 'hier' };
  const STATUS_TEXT = { added: '新增', modified: '修改', removed: '删除', unchanged: '' };
  const STATUS_LETTER = { added: 'A', modified: 'M', removed: 'D' };

  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));

  function h(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return node;
  }
  function svg(paths, cls) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.setAttribute('aria-hidden', 'true');
    if (cls) s.setAttribute('class', cls);
    s.innerHTML = paths;
    return s;
  }

  const state = {
    site: null,
    commits: [],
    head: null,
    commit: null,
    manifest: [],
    byRel: new Map(),
    entry: null,
    data: null,
    prevData: null,
    pane: 'fp',
    changedOnly: false,
    cmp: false,
    query: '',
    collapsed: new Set(),
    token: 0,
  };

  const jsonCache = new Map();
  function getJSON(url) {
    if (!jsonCache.has(url)) {
      const p = fetch(url, { cache: 'no-cache' }).then((r) => {
        if (!r.ok) throw new Error(`${r.status} ${url}`);
        return r.json();
      });
      p.catch(() => jsonCache.delete(url));
      jsonCache.set(url, p);
    }
    return jsonCache.get(url);
  }
  const dirOf = (p) => p.slice(0, p.lastIndexOf('/') + 1);
  const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

  function fmtDate(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function relDate(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const sec = (d - Date.now()) / 1000;
    const rtf = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' });
    const steps = [[60, 'second'], [3600, 'minute'], [86400, 'hour'], [604800, 'day'], [2629800, 'week'], [31557600, 'month'], [Infinity, 'year']];
    const div = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2629800, year: 31557600 };
    for (const [lim, unit] of steps) {
      if (Math.abs(sec) < lim) return rtf.format(Math.round(sec / div[unit]), unit);
    }
    return '';
  }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
  }

  // ------------------------------------------------------------ URL
  function readUrl() {
    const q = new URLSearchParams(location.search);
    return {
      sha: q.get('sha') || '',
      vi: q.get('vi') || '',
      pane: PANES.includes(q.get('pane')) ? q.get('pane') : 'fp',
      changed: q.get('changed') === '1',
      cmp: q.get('cmp') === '1',
    };
  }
  function buildUrl(full) {
    const q = new URLSearchParams();
    if (state.commit && (full || state.entry || state.commit.sha !== state.head)) q.set('sha', state.commit.sha);
    if (state.entry) {
      q.set('vi', state.entry.vi_rel);
      if (state.pane !== 'fp' || full) q.set('pane', state.pane);
      if (state.cmp && canCompare()) q.set('cmp', '1');
    }
    if (state.changedOnly) q.set('changed', '1');
    const s = q.toString();
    const path = location.pathname;
    return (full ? location.origin : '') + path + (s ? '?' + s : '');
  }
  function syncUrl(push) {
    const url = buildUrl(false);
    if (url === location.pathname + location.search) return;
    history[push ? 'pushState' : 'replaceState'](null, '', url);
  }

  // ------------------------------------------------------------ 主题、侧栏
  const THEMES = ['auto', 'light', 'dark'];
  const THEME_ICON = {
    auto: '<circle cx="8" cy="8" r="5.5"/><path d="M8 2.5v11" /><path d="M8 2.5a5.5 5.5 0 010 11z" fill="currentColor" stroke="none"/>',
    light: '<circle cx="8" cy="8" r="3"/><path d="M8 1v1.6M8 13.4V15M1 8h1.6M13.4 8H15M3 3l1.1 1.1M11.9 11.9L13 13M3 13l1.1-1.1M11.9 4.1L13 3"/>',
    dark: '<path d="M13.5 9.6A5.8 5.8 0 016.4 2.5a5.8 5.8 0 107.1 7.1z"/>',
  };
  const THEME_NAME = { auto: '跟随系统', light: '浅色', dark: '深色' };
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    const pref = localStorage.getItem('vib-theme') || 'auto';
    const dark = pref === 'dark' || (pref === 'auto' && media.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const btn = $('#themeBtn');
    btn.replaceChildren(svg(THEME_ICON[pref]));
    btn.title = `主题：${THEME_NAME[pref]}（点击切换）`;
  }
  function setupChrome() {
    applyTheme();
    media.addEventListener('change', applyTheme);
    $('#themeBtn').addEventListener('click', () => {
      const pref = localStorage.getItem('vib-theme') || 'auto';
      const next = THEMES[(THEMES.indexOf(pref) + 1) % THEMES.length];
      localStorage.setItem('vib-theme', next);
      applyTheme();
      toast(`主题：${THEME_NAME[next]}`);
    });

    const resizer = $('#resizer');
    const setW = (w) => {
      w = Math.max(200, Math.min(620, Math.round(w)));
      document.documentElement.style.setProperty('--side-w', w + 'px');
      return w;
    };
    resizer.addEventListener('pointerdown', (e) => {
      resizer.setPointerCapture(e.pointerId);
      resizer.classList.add('drag');
      document.body.classList.add('resizing');
    });
    resizer.addEventListener('pointermove', (e) => {
      if (resizer.hasPointerCapture(e.pointerId)) setW(e.clientX);
    });
    const end = () => {
      resizer.classList.remove('drag');
      document.body.classList.remove('resizing');
      localStorage.setItem('vib-side-w', parseInt(getComputedStyle(document.documentElement).getPropertyValue('--side-w'), 10));
      zoomer && zoomer.refit();
    };
    resizer.addEventListener('pointerup', end);
    resizer.addEventListener('pointercancel', end);
    resizer.addEventListener('dblclick', () => { setW(300); end(); });
    resizer.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--side-w'), 10);
      setW(cur + (e.key === 'ArrowRight' ? 24 : -24));
      end();
      e.preventDefault();
    });

    $('#menuBtn').addEventListener('click', () => toggleDrawer());
    $('#scrim').addEventListener('click', () => toggleDrawer(false));
    $('#homeLink').addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      closeVI(true);
    });
  }
  function toggleDrawer(open) {
    const sb = $('#sidebar');
    open = open ?? !sb.classList.contains('open');
    sb.classList.toggle('open', open);
    $('#scrim').hidden = !open;
    $('#menuBtn').setAttribute('aria-expanded', String(open));
  }
  const isNarrow = () => window.matchMedia('(max-width: 860px)').matches;

  // ------------------------------------------------------------ 提交选择
  function renderCommitButton() {
    const c = state.commit;
    const ref = $('#commitRef');
    ref.textContent = c.pr ? `PR #${c.pr.number}` : c.ref === 'main' && c.sha === state.head ? 'main 最新' : 'main';
    ref.classList.toggle('pr', !!c.pr);
    $('#commitShort').textContent = c.short;
    $('#commitMsg').textContent = c.message;
    $('#commitBtn').title = `${c.short} · ${c.message}\n${c.author} · ${fmtDate(c.date)}`;
  }
  function renderCommitMenu() {
    const menu = $('#commitMenu');
    menu.replaceChildren();
    const groups = [
      ['main 分支', state.commits.filter((c) => !c.pr)],
      ['打开的 Pull Request', state.commits.filter((c) => c.pr)],
    ];
    for (const [title, list] of groups) {
      if (!list.length) continue;
      menu.append(h('div', { class: 'menu-title', text: title }));
      for (const c of list) {
        const sel = state.commit && c.sha === state.commit.sha;
        menu.append(h('button', {
          class: 'menu-item', role: 'option', type: 'button', 'aria-selected': String(!!sel), dataset: { sha: c.sha },
          onclick: () => { closeCommitMenu(); selectCommit(c.sha, { push: true }); },
        },
        h('code', { text: c.short }),
        h('span', { class: 'm', text: c.pr ? `#${c.pr.number} ${c.pr.title}` : c.message }),
        h('span', { class: 'chg' + (c.changed_count ? '' : ' none'), text: c.changed_count ? `${c.changed_count} 个 VI 改动` : '无 VI 改动' }),
        h('span', { class: 'sub', text: `${c.pr ? c.pr.branch + ' · ' : ''}${c.author} · ${relDate(c.date)} · ${c.vi_count} 个 VI` })));
      }
    }
  }
  function openCommitMenu() {
    renderCommitMenu();
    const menu = $('#commitMenu');
    menu.hidden = false;
    $('#commitBtn').setAttribute('aria-expanded', 'true');
    ($('.menu-item[aria-selected="true"]', menu) || $('.menu-item', menu))?.focus();
  }
  function closeCommitMenu() {
    $('#commitMenu').hidden = true;
    $('#commitBtn').setAttribute('aria-expanded', 'false');
  }
  function setupCommitMenu() {
    const btn = $('#commitBtn');
    const menu = $('#commitMenu');
    btn.addEventListener('click', () => (menu.hidden ? openCommitMenu() : closeCommitMenu()));
    document.addEventListener('pointerdown', (e) => {
      if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) closeCommitMenu();
    });
    menu.addEventListener('keydown', (e) => {
      const items = $$('.menu-item', menu);
      const i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') items[Math.min(items.length - 1, i + 1)]?.focus();
      else if (e.key === 'ArrowUp') items[Math.max(0, i - 1)]?.focus();
      else if (e.key === 'Escape') { closeCommitMenu(); btn.focus(); }
      else return;
      e.preventDefault();
    });
  }

  async function selectCommit(sha, opts = {}) {
    const commit = state.commits.find((c) => c.sha === sha) || state.commits.find((c) => c.sha.startsWith(sha));
    if (!commit) {
      toast('找不到该提交的快照，已显示最新提交');
      return selectCommit(state.head, opts);
    }
    const token = ++state.token;
    state.commit = commit;
    renderCommitButton();
    $('#tree').replaceChildren(...Array.from({ length: 6 }, () => h('div', { class: 'tree-row skeleton', style: 'margin:4px 0;height:24px' })));
    let manifest;
    try {
      manifest = await getJSON(`${DATA}${commit.sha}/manifest.json`);
    } catch (err) {
      $('#tree').replaceChildren(h('div', { class: 'tree-empty', text: '无法加载该提交的 VI 列表' }));
      return;
    }
    if (token !== state.token) return;
    state.manifest = manifest;
    state.byRel = new Map(manifest.map((e) => [e.vi_rel, e]));
    const changed = manifest.filter((e) => e.status !== 'unchanged').length;
    $('#changedCount').textContent = changed;
    if (state.changedOnly && !changed) state.changedOnly = false;
    $('#changedBtn').setAttribute('aria-pressed', String(state.changedOnly));
    renderTree();

    const rel = opts.vi !== undefined ? opts.vi : state.entry && state.entry.vi_rel;
    if (rel && state.byRel.has(rel)) {
      await openVI(rel, { pane: opts.pane || state.pane, push: opts.push, keepCmp: true });
    } else {
      if (rel && opts.vi) toast(`该提交中没有 ${rel}`);
      closeVI(false);
      syncUrl(!!opts.push);
    }
  }

  // ------------------------------------------------------------ VI 树
  function visibleEntries() {
    const q = state.query.trim().toLowerCase();
    return state.manifest.filter((e) =>
      (!state.changedOnly || e.status !== 'unchanged') && (!q || e.vi_rel.toLowerCase().includes(q)));
  }
  function highlight(name) {
    const q = state.query.trim().toLowerCase();
    const i = q ? name.toLowerCase().indexOf(q) : -1;
    if (i < 0) return [name];
    return [name.slice(0, i), h('mark', { text: name.slice(i, i + q.length) }), name.slice(i + q.length)];
  }
  function renderTree() {
    const list = visibleEntries();
    const tree = $('#tree');
    const root = { dirs: new Map(), vis: [] };
    for (const e of list) {
      const parts = e.vi_rel.split('/');
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const key = parts.slice(0, i + 1).join('/');
        if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { key, dirs: new Map(), vis: [], count: 0 });
        node = node.dirs.get(parts[i]);
        node.count++;
      }
      node.vis.push(e);
    }
    const searching = !!state.query.trim();
    const build = (node) => {
      const out = [];
      for (const [name, d] of [...node.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        const open = searching || !state.collapsed.has(d.key);
        const row = h('button', {
          class: 'tree-row folder', type: 'button', 'aria-expanded': String(open), title: d.key,
          onclick: () => {
            state.collapsed.has(d.key) ? state.collapsed.delete(d.key) : state.collapsed.add(d.key);
            renderTree();
          },
        }, svg('<path d="M4 6l4 4 4-4"/>', 'caret'),
        svg('<path d="M1.5 4.5V12a1 1 0 001 1h11a1 1 0 001-1V6a1 1 0 00-1-1H8L6.5 3.5h-4a1 1 0 00-1 1z"/>'),
        h('span', { class: 'name', text: name }), h('span', { class: 'n', text: d.count }));
        out.push(row);
        if (open) out.push(h('div', { class: 'tree-group', role: 'group' }, build(d)));
      }
      for (const e of node.vis.sort((a, b) => a.vi_name.localeCompare(b.vi_name))) {
        const cur = state.entry && state.entry.vi_rel === e.vi_rel;
        out.push(h('button', {
          class: `tree-row vi ${e.status}`, type: 'button', title: e.vi_rel, 'aria-current': cur ? 'true' : null,
          dataset: { rel: e.vi_rel },
          onclick: () => openVI(e.vi_rel, { push: true }),
        }, h('span', { class: 'vi-ico' }),
        h('span', { class: 'name' }, highlight(e.vi_name + '.vi')),
        STATUS_LETTER[e.status] ? h('i', { class: `st st-${e.status}`, title: STATUS_TEXT[e.status], text: STATUS_LETTER[e.status] }) : null));
      }
      return out;
    };
    const rows = build(root);
    tree.replaceChildren(...(rows.length ? rows : [h('div', { class: 'tree-empty', text: state.changedOnly ? '本提交没有改动的 VI' : '没有匹配的 VI' })]));
    const live = state.manifest.filter((e) => e.status !== 'removed').length;
    $('#viCount').textContent = list.length === state.manifest.length ? `${live} 个 VI` : `${list.length} / ${state.manifest.length}`;
  }
  function markCurrentInTree() {
    for (const b of $$('.tree-row.vi')) {
      const cur = state.entry && b.dataset.rel === state.entry.vi_rel;
      if (cur) { b.setAttribute('aria-current', 'true'); b.scrollIntoView({ block: 'nearest' }); }
      else b.removeAttribute('aria-current');
    }
  }
  function setupSidebar() {
    const input = $('#search');
    input.addEventListener('input', () => { state.query = input.value; renderTree(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const first = visibleEntries()[0];
        if (first) openVI(first.vi_rel, { push: true });
      } else if (e.key === 'Escape') {
        input.value = ''; state.query = ''; renderTree(); input.blur();
      }
    });
    $('#changedBtn').addEventListener('click', () => {
      state.changedOnly = !state.changedOnly;
      $('#changedBtn').setAttribute('aria-pressed', String(state.changedOnly));
      renderTree();
      if (!state.entry) renderOverview();
      syncUrl(false);
    });
  }

  // ------------------------------------------------------------ 总览
  function thumbFor(e) {
    const p = e.data || e.prev_data;
    return p ? `${DATA}${dirOf(p)}fp.png` : null;
  }
  function card(e) {
    const src = thumbFor(e);
    return h('button', { class: `card ${e.status}`, type: 'button', onclick: () => openVI(e.vi_rel, { push: true }), title: e.vi_rel },
      h('div', { class: 'thumb' }, src ? h('img', { src, alt: `${e.vi_name} 前面板`, loading: 'lazy', onerror: (ev) => ev.target.remove() }) : null),
      h('div', { class: 'meta' },
        h('div', { class: 't' }, h('span', { text: e.vi_name + '.vi' }), STATUS_TEXT[e.status] ? h('em', { class: `badge ${e.status}`, text: STATUS_TEXT[e.status] }) : null),
        h('small', { text: e.group })));
  }
  function renderOverview() {
    const c = state.commit;
    const ov = $('#overview');
    const entries = state.manifest.filter((e) => !state.changedOnly || e.status !== 'unchanged');
    const changed = state.manifest.filter((e) => e.status !== 'unchanged');
    const repo = state.site.repo;
    const projectName = (state.manifest[0] && state.manifest[0].vi_rel.split('/')[0]) || '项目';
    ov.replaceChildren(...[
      h('div', { class: 'hero' },
        h('div', {},
          h('h2', { text: projectName }),
          h('p', { text: '在线浏览每个 VI 的前面板、程序框图、连接器和子 VI。快照由 GitHub Actions 在 NI LabVIEW 容器中生成，按提交保存，可分享任意视图的链接。' })),
        h('div', { class: 'stats' },
          h('div', { class: 'stat' }, h('b', { text: c.vi_count }), h('span', { text: '个 VI' })),
          h('div', { class: 'stat' }, h('b', { text: changed.length }), h('span', { text: c.pr ? '个 VI 相对 main 改动' : '个 VI 本提交改动' })),
          h('div', { class: 'stat' }, h('b', { text: state.commits.length }), h('span', { text: '个可浏览的提交' })))),
      h('div', { class: 'commit-card' },
        h('span', { class: 'ref' + (c.pr ? ' pr' : ''), text: c.pr ? `PR #${c.pr.number}` : 'main' }),
        h('span', { class: 'm', text: c.pr ? c.pr.title : c.message }),
        repo ? h('a', { href: `${repo}/commit/${c.sha}`, target: '_blank', rel: 'noopener' }, h('code', { text: c.short })) : h('code', { text: c.short }),
        h('span', { text: `${c.author} · ${fmtDate(c.date)}` }),
        c.pr ? h('a', { href: c.pr.url, target: '_blank', rel: 'noopener', text: '查看 Pull Request →' }) : null),
      changed.length && !state.changedOnly ? [h('div', { class: 'section-title', text: c.pr ? '相对 main 改动的 VI' : '本提交改动的 VI' }), h('div', { class: 'grid' }, changed.map(card))] : null,
      h('div', { class: 'section-title', text: state.changedOnly ? '改动的 VI' : '全部 VI' }),
      h('div', { class: 'grid' }, entries.map(card)),
    ].flat().filter(Boolean));
  }

  // ------------------------------------------------------------ VI 视图
  const canCompare = () => !!(state.entry && state.entry.status === 'modified' && state.entry.prev_data);

  function closeVI(push) {
    state.entry = null;
    state.data = null;
    zoomer = null;
    $('#viewer').hidden = true;
    $('#overview').hidden = false;
    document.title = 'VI 浏览器 · ' + ($('#repoName').textContent || '');
    renderOverview();
    markCurrentInTree();
    $('#main').scrollTop = 0;
    if (push !== undefined) syncUrl(push);
  }

  async function openVI(rel, opts = {}) {
    const entry = state.byRel.get(rel);
    if (!entry) return;
    const token = ++state.token;
    state.entry = entry;
    state.data = null;
    state.prevData = null;
    if (!opts.keepCmp) state.cmp = false;
    if (opts.pane) state.pane = opts.pane;
    if (isNarrow()) toggleDrawer(false);
    $('#overview').hidden = true;
    $('#viewer').hidden = false;
    markCurrentInTree();
    renderHeader();
    const stage = $('#stage');
    stage.replaceChildren(h('div', { class: 'loader' }, h('div', { class: 'spinner', role: 'progressbar', 'aria-label': '加载中' })));

    const own = entry.data || (entry.status === 'removed' ? entry.prev_data : null);
    try {
      const [data, prev] = await Promise.all([
        own ? getJSON(DATA + own) : Promise.resolve(null),
        canCompare() ? getJSON(DATA + entry.prev_data).catch(() => null) : Promise.resolve(null),
      ]);
      if (token !== state.token) return;
      state.data = data;
      state.prevData = prev;
    } catch (err) {
      if (token !== state.token) return;
      state.data = null;
    }
    renderHeader();
    renderPane();
    syncUrl(!!opts.push);
  }

  function renderHeader() {
    const e = state.entry;
    const c = state.commit;
    const repo = state.site.repo;
    const parts = e.vi_rel.split('/');
    $('#crumbs').replaceChildren(
      h('button', { type: 'button', text: '总览', onclick: () => closeVI(true) }),
      ...parts.slice(0, -1).flatMap((p, i) => [h('span', { class: 'sep', text: '/' }), h('button', {
        type: 'button', text: p, title: '在树中筛选此目录',
        onclick: () => { const v = parts.slice(0, i + 1).join('/') + '/'; $('#search').value = v; state.query = v; renderTree(); if (isNarrow()) toggleDrawer(true); },
      })]),
    );
    $('#viName').textContent = e.vi_name + '.vi';
    document.title = `${e.vi_name}.vi · VI 浏览器`;
    const st = $('#viStatus');
    st.className = `badge ${e.status}`;
    st.textContent = STATUS_TEXT[e.status] || '';
    $('#viDesc').textContent = state.data ? state.data.description : '';

    const banner = $('#viBanner');
    banner.hidden = true;
    banner.className = 'banner';
    if (e.status === 'removed') {
      banner.hidden = false;
      banner.classList.add('removed');
      banner.textContent = `该 VI 在提交 ${c.short} 中已删除，下面显示删除前的版本。`;
    } else if (e.blob && !e.ok) {
      banner.hidden = false;
      banner.textContent = 'CI 未能为该版本生成快照（详见 Actions 日志）。';
    } else if (e.status === 'modified') {
      banner.hidden = false;
      banner.textContent = c.pr ? `该 VI 在 PR #${c.pr.number} 中相对 main 有改动，可打开“对比改动前”并排查看。` : '该 VI 在此提交中有改动，可打开“对比改动前”并排查看。';
    }

    const raw = e.html || (e.prev_data && dirOf(e.prev_data) + 'snapshot.html');
    const rawLink = $('#rawLink');
    rawLink.hidden = !raw;
    if (raw) rawLink.href = DATA + raw;
    const srcLink = $('#srcLink');
    srcLink.hidden = !repo || e.status === 'removed';
    if (repo) srcLink.href = `${repo}/blob/${c.sha}/${encPath(e.vi_rel)}`;

    const d = state.data;
    const has = {
      fp: !!(d && d.images.fp), bd: !!(d && d.images.bd), cp: !!(d && d.images.cp),
      sub: !!(d && d.subvis.length), hier: !!(d && d.images.hier),
    };
    if (d && !has[state.pane]) state.pane = PANES.find((p) => has[p]) || 'fp';
    for (const b of $$('#tabs button')) {
      const p = b.dataset.pane;
      b.disabled = !!d && !has[p];
      b.setAttribute('aria-selected', String(p === state.pane));
      b.tabIndex = p === state.pane ? 0 : -1;
    }
    const cmpBtn = $('#cmpBtn');
    cmpBtn.hidden = !canCompare();
    cmpBtn.setAttribute('aria-pressed', String(state.cmp && canCompare()));
    $('#zoomCtl').hidden = !(state.pane in IMAGE_PANES);
  }

  function setPane(p, push) {
    if (!state.entry || p === state.pane) return;
    const btn = $(`#tabs button[data-pane="${p}"]`);
    if (btn && btn.disabled) return;
    state.pane = p;
    renderHeader();
    renderPane();
    syncUrl(!!push);
  }

  function renderPane() {
    const stage = $('#stage');
    const d = state.data;
    zoomer = null;
    if (!d) {
      stage.replaceChildren(h('div', { class: 'empty' },
        svg('<circle cx="8" cy="8" r="6.5"/><path d="M8 4.5v4M8 11h.01"/>'),
        h('div', { text: '没有可显示的快照' })));
      return;
    }
    const key = IMAGE_PANES[state.pane];
    if (key) {
      const cmp = state.cmp && canCompare() && state.prevData;
      const panes = h('div', { class: 'panes' + (cmp ? ' split' : '') });
      const canvases = [];
      if (cmp) canvases.push(makeCanvas(state.prevData, dirOf(state.entry.prev_data), key, `改动前 · ${state.commit.base ? state.commit.base.slice(0, 7) : ''}`, 'before'));
      canvases.push(makeCanvas(d, dirOf(state.entry.data || state.entry.prev_data), key, cmp ? `改动后 · ${state.commit.short}` : null, 'after'));
      panes.append(...canvases.map((c) => c.el));
      const side = (state.pane === 'fp' || state.pane === 'cp') && d.terminals.length ? terminalPanel(d) : null;
      stage.replaceChildren(panes, side || '');
      const items = canvases.filter((c) => c.paper);
      zoomer = items.length ? new Zoomer(items, state.pane === 'cp' ? 6 : 1) : null;
      return;
    }
    stage.replaceChildren(subPanel(d));
  }

  function makeCanvas(data, dir, key, label, kind) {
    const el = h('div', { class: 'canvas' });
    if (label) el.append(h('span', { class: `label ${kind}`, text: label }));
    const imgs = data.images[key];
    if (!imgs || !imgs.length) {
      el.append(h('div', { class: 'empty', text: '此版本没有该视图' }));
      el.style.display = 'grid';
      return { el, paper: null };
    }
    const img0 = imgs[0];
    const img = h('img', { src: DATA + dir + img0.src, width: img0.w || null, height: img0.h || null, alt: `${data.name} ${key}`, draggable: 'false' });
    const paper = h('div', { class: 'paper' }, img);
    el.append(paper);
    const item = { el, paper, img, w: img0.w, h: img0.h };
    if (imgs.length > 1) {
      let i = 0;
      const nav = h('div', { class: 'frame-nav' });
      const show = () => {
        img.src = DATA + dir + imgs[i].src;
        img.width = imgs[i].w; img.height = imgs[i].h;
        item.w = imgs[i].w; item.h = imgs[i].h;
        nav.replaceChildren(...imgs.map((_, j) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(j === i), text: `${j + 1}`, onclick: () => { i = j; show(); zoomer && zoomer.fit(); } })));
      };
      show();
      el.append(nav);
    }
    if (!img0.w) img.addEventListener('load', () => { item.w = img.naturalWidth; item.h = img.naturalHeight; zoomer && zoomer.fit(); }, { once: true });
    return item;
  }

  function terminalPanel(d) {
    const count = (list) => list.reduce((n, t) => n + 1 + count(t.children), 0);
    const build = (list) => list.map((t) => [
      h('div', { class: 'term', title: t.type },
        t.icon ? h('img', { src: t.icon, alt: '' }) : null,
        h('span', { class: t.name ? '' : 'term-name-empty', text: t.name || '（元素）' }),
        h('span', { class: `k ${t.kind}`, text: t.kind === 'indicator' ? '显示' : '输入' })),
      t.children.length ? h('div', { class: 'term-children' }, build(t.children)) : null,
    ]);
    return h('aside', { class: 'side-panel', 'aria-label': '控件与显示件' },
      h('h3', {}, h('span', { text: '控件与显示件' }), h('span', { class: 'muted', text: count(d.terminals) })),
      build(d.terminals));
  }

  function subPanel(d) {
    const doc = h('div', { class: 'doc' });
    doc.append(h('h3', { text: `调用的子 VI（${d.subvis.length}）` }));
    const list = h('div', { class: 'sub-list' });
    for (const s of d.subvis) {
      const target = state.byRel.get(s.path);
      const body = [
        s.icon ? h('img', { src: s.icon, alt: '' }) : null,
        h('div', {}, h('b', { text: s.name }), h('small', { text: s.path })),
        target ? null : h('span', { class: 'ext', text: '仓库外' }),
      ];
      list.append(target
        ? h('button', { class: 'sub-item', type: 'button', title: '打开该 VI 的程序框图', onclick: () => openVI(target.vi_rel, { push: true, pane: 'bd' }) }, body)
        : h('div', { class: 'sub-item' }, body));
    }
    doc.append(list);
    if (d.revision && d.revision.length) doc.append(h('div', { class: 'rev' }, h('h3', { text: 'VI 修订历史' }), d.revision.map((r) => h('div', { text: r }))));
    return doc;
  }

  // ------------------------------------------------------------ 缩放与平移
  let zoomer = null;
  class Zoomer {
    constructor(items, maxFit) {
      this.items = items;
      this.maxFit = maxFit;
      this.s = 1; this.x = 0; this.y = 0;
      this.fitted = true;
      this.pointers = new Map();
      for (const it of items) this.bind(it.el);
      requestAnimationFrame(() => this.fit());
    }
    size() {
      const w = Math.max(...this.items.map((i) => i.w || 1));
      const hh = Math.max(...this.items.map((i) => i.h || 1));
      const r = this.items[0].el.getBoundingClientRect();
      return { w, h: hh, cw: r.width, ch: r.height };
    }
    fit() {
      if (!this.items.length) return;
      const { w, h: hh, cw, ch } = this.size();
      const pad = cw < 500 ? 16 : 40;
      this.s = Math.max(0.05, Math.min(this.maxFit, (cw - pad * 2) / w, (ch - pad * 2) / hh));
      this.x = (cw - w * this.s) / 2;
      this.y = Math.max(pad, (ch - hh * this.s) / 2);
      this.fitted = true;
      this.apply();
    }
    refit() { if (this.fitted) this.fit(); }
    zoomAt(factor, cx, cy) {
      const ns = Math.max(0.05, Math.min(8, this.s * factor));
      this.x = cx - (cx - this.x) * (ns / this.s);
      this.y = cy - (cy - this.y) * (ns / this.s);
      this.s = ns;
      this.fitted = false;
      this.apply();
    }
    zoomCenter(factor) {
      const { cw, ch } = this.size();
      this.zoomAt(factor, cw / 2, ch / 2);
    }
    actual() { this.zoomCenter(1 / this.s); }
    apply() {
      const dpr = window.devicePixelRatio || 1;
      const snap = (value) => Math.round(value * dpr) / dpr;
      const origins = this.items.map(({ el }) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.left + el.clientLeft, y: rect.top + el.clientTop };
      });
      for (const [i, it] of this.items.entries()) {
        const origin = origins[i];
        const x = snap(origin.x + this.x) - origin.x;
        const y = snap(origin.y + this.y) - origin.y;
        it.paper.style.transform = `translate(${x}px, ${y}px) scale(${this.s})`;
        it.el.classList.toggle('pixel', this.s >= 1);
      }
      $('#zoomPct').textContent = Math.round(this.s * 100) + '%';
    }
    bind(el) {
      el.addEventListener('wheel', (e) => {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
          this.zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), e.clientX - r.left, e.clientY - r.top);
        } else {
          this.x -= e.deltaX; this.fitted = false; this.apply();
        }
      }, { passive: false });
      el.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        el.setPointerCapture(e.pointerId);
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        el.classList.add('dragging');
      });
      el.addEventListener('pointermove', (e) => {
        const p = this.pointers.get(e.pointerId);
        if (!p) return;
        const r = el.getBoundingClientRect();
        if (this.pointers.size === 2) {
          const [a, b] = [...this.pointers.values()];
          const before = Math.hypot(a.x - b.x, a.y - b.y);
          p.x = e.clientX; p.y = e.clientY;
          const after = Math.hypot(a.x - b.x, a.y - b.y);
          if (before > 0) this.zoomAt(after / before, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
          return;
        }
        this.x += e.clientX - p.x;
        this.y += e.clientY - p.y;
        p.x = e.clientX; p.y = e.clientY;
        this.fitted = false;
        this.apply();
      });
      const up = (e) => {
        this.pointers.delete(e.pointerId);
        if (!this.pointers.size) el.classList.remove('dragging');
      };
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('dblclick', (e) => {
        if (e.target.closest('button')) return;
        const r = el.getBoundingClientRect();
        if (this.fitted && Math.abs(this.s - 1) > 0.01) this.zoomAt(1 / this.s, e.clientX - r.left, e.clientY - r.top);
        else this.fit();
      });
    }
  }

  function setupViewer() {
    $('#tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-pane]');
      if (b) setPane(b.dataset.pane, false);
    });
    $('#tabs').addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const tabs = $$('#tabs button:not(:disabled)');
      const i = tabs.findIndex((t) => t.dataset.pane === state.pane);
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      setPane(next.dataset.pane, false);
      next.focus();
    });
    $('#zoomCtl').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !zoomer) return;
      ({ in: () => zoomer.zoomCenter(1.25), out: () => zoomer.zoomCenter(0.8), reset: () => zoomer.actual(), fit: () => zoomer.fit() })[b.dataset.zoom]();
    });
    $('#cmpBtn').addEventListener('click', () => {
      state.cmp = !state.cmp;
      renderHeader();
      renderPane();
      syncUrl(false);
    });
    $('#copyBtn').addEventListener('click', async () => {
      const url = buildUrl(true);
      try {
        await navigator.clipboard.writeText(url);
        toast('链接已复制');
      } catch {
        window.prompt('复制此链接', url);
      }
    });
    let t;
    window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => zoomer && zoomer.refit(), 80); });

    document.addEventListener('keydown', (e) => {
      if (e.target.closest('input, textarea, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') { e.preventDefault(); if (isNarrow()) toggleDrawer(true); $('#search').focus(); return; }
      if (e.key === 'Escape') { closeCommitMenu(); toggleDrawer(false); return; }
      if (!state.entry) return;
      const k = e.key.toLowerCase();
      if (k === 'f') setPane('fp');
      else if (k === 'b') setPane('bd');
      else if (k === '[' || k === ']') {
        const list = visibleEntries();
        const i = list.findIndex((x) => x.vi_rel === state.entry.vi_rel);
        const next = list[(i + (k === ']' ? 1 : list.length - 1)) % list.length];
        if (next) openVI(next.vi_rel, { push: true, pane: state.pane });
      } else if (zoomer && (k === '+' || k === '=')) zoomer.zoomCenter(1.25);
      else if (zoomer && k === '-') zoomer.zoomCenter(0.8);
      else if (zoomer && k === '0') zoomer.fit();
    });

    window.addEventListener('popstate', () => applyUrl(false));
  }

  async function applyUrl(first) {
    const u = readUrl();
    state.changedOnly = u.changed;
    state.cmp = u.cmp;
    $('#changedBtn').setAttribute('aria-pressed', String(state.changedOnly));
    const sha = u.sha || state.head;
    if (!first && state.commit && state.commit.sha.startsWith(sha) && u.sha) {
      if (u.vi && state.byRel.has(u.vi)) return openVI(u.vi, { pane: u.pane, keepCmp: true });
      return closeVI();
    }
    await selectCommit(sha, { vi: u.vi || null, pane: u.pane });
    if (first && u.sha && state.commit && !state.commit.sha.startsWith(u.sha)) syncUrl(false);
  }

  // ------------------------------------------------------------ 启动
  async function main() {
    setupChrome();
    setupCommitMenu();
    setupSidebar();
    setupViewer();
    try {
      state.site = await getJSON(DATA + 'site.json');
    } catch {
      try {
        const commits = await getJSON(DATA + 'commits.json');
        state.site = { repo: '', head: commits[0] && commits[0].sha, commits };
      } catch (err) {
        $('#overview').replaceChildren(h('div', { class: 'empty' }, h('div', { text: '还没有可用的 VI 快照。推送到 main 后，CI 会生成并发布。' })));
        $('#tree').replaceChildren();
        return;
      }
    }
    state.commits = state.site.commits;
    state.head = state.site.head || state.commits[0].sha;
    if (state.site.repo) {
      $('#repoLink').href = state.site.repo;
      $('#repoName').textContent = state.site.repo.replace(/^https?:\/\/github\.com\//, '');
    } else {
      $('#repoLink').hidden = true;
    }
    await applyUrl(true);
  }

  main();
})();
