// Chrome Bridge Remote: the phone side. Talks to the remote service on the computer over one WebSocket.
// Two ways it is served, same files:
// - by the computer's tunnel itself: the link is https://<tunnel>/#k=<secret>;
// - as the installable phone app on a fixed address (GitHub Pages): the link is <app>/#h=<tunnel host>&k=<secret>.
//   Installed to the Home Screen, it gets notifications, and a new tunnel address reaches it inside one.
// The secret and the computer's address are kept on this site only. Neither is ever sent to the app's host: they
// travel in the #fragment.
(() => {
  const $ = (id) => document.getElementById(id);
  const KEYS = { enter: '\r', esc: '\x1b', up: '\x1b[A', down: '\x1b[B', tab: '\t', ctrlc: '\x03', 1: '1', 2: '2', 3: '3' };
  const STATUS = { working: 'Working', idle: 'Idle', waiting: 'Waiting for you', asking: 'Needs your OK', ended: 'Ended' };
  // The permission mode a chat runs in, as on the computer. '' asks about every step that needs permission.
  const MODES = { auto: 'Auto mode', acceptEdits: 'Accepts edits', plan: 'Plan mode', dontAsk: 'Never asks', '': 'Asks each step' };

  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('k')) {
    localStorage.setItem('cb-k', hash.get('k'));
    if (hash.get('h')) localStorage.setItem('cb-host', JSON.stringify({ host: hash.get('h'), at: Date.now() }));
    // In Safari, keep the link in the address bar: "Add to Home Screen" saves the address as it is, and the Home
    // Screen app (which has its own storage on iOS) reads the computer's address and secret from it on first start.
    if (standalone || !hash.get('h')) history.replaceState(null, '', location.pathname + location.search);
  }
  const k = localStorage.getItem('cb-k');
  // The computer's address: the newest of the one from the link and one a notification brought (see sw.js).
  let computer = null;
  try { computer = JSON.parse(localStorage.getItem('cb-host')); } catch {}
  let dev = null;
  try { dev = JSON.parse(localStorage.getItem('cb-device')); } catch {}
  // The Home Screen app starts with the identity of the Safari tab it was added from (carried in the saved address,
  // see keepLink), so one phone is one approved phone, not two. Only for a copy that isn't paired yet.
  const carried = /^([\w-]{1,40})\.([\w-]{16,128})$/.exec(hash.get('d') || '');
  if (carried && !dev?.token) dev = { id: carried[1], token: carried[2] };
  if (!dev?.id) dev = { id: crypto.randomUUID(), token: '' };
  const saveDev = () => localStorage.setItem('cb-device', JSON.stringify(dev));
  saveDev();

  const ua = navigator.userAgent;
  const devName = () => {
    const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Device';
    const br = /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    // On an iPhone the Home Screen app and a Safari tab keep separate storage, so they pair as two phones: say which.
    return standalone ? `${os} · Home Screen app` : `${os} · ${br}`;
  };

  let ws = null;
  let ready = false;
  let seen = false; // was connected: the lists stay usable while it reconnects
  let retry = 0;
  let sessions = [];
  let openId = null;
  let agentLabel = 'Agent'; // the open session's agent, e.g. Claude, shown on its bubbles
  let term = null;
  let version = ''; // of Chrome Bridge on the computer

  // ------------------------------------------------------------ views and address (?s=<id>&tab=chat|terminal)
  const show = (view) => {
    for (const v of ['v-msg', 'v-list', 'v-session', 'v-old', 'v-set']) $(v).hidden = v !== view;
    $('back').hidden = $('s-orb').hidden = view !== 'v-session';
    document.body.dataset.view = { 'v-msg': 'msg', 'v-list': 'home', 'v-old': 'old', 'v-set': 'set', 'v-session': 'session' }[view];
    const tab = { 'v-list': 'home', 'v-old': 'old', 'v-set': 'set' }[view];
    for (const b of document.querySelectorAll('[data-nav]')) { if (b.dataset.nav === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  };
  // The orb: its eyes show what a session is doing (style.css).
  const orb = (mood = 'idle') => {
    const o = document.createElement('span');
    o.className = 'orb';
    o.dataset.mood = mood;
    o.setAttribute('aria-hidden', 'true');
    o.append(document.createElement('i'), document.createElement('i'));
    return o;
  };
  const mood = (status) => ({ working: 'working', asking: 'asking', waiting: 'asking', ended: 'asleep' }[status] || 'idle');
  // Redrawing an orb restarts its eyes, so only when its mood changes.
  const setOrb = (into, m) => { if (into.firstChild?.dataset?.mood !== m) into.replaceChildren(orb(m)); };
  const message = (title, text, code = '', say = 'Hello!', m = 'idle') => {
    $('msg-say').textContent = say;
    setOrb($('msg-orb'), m);
    $('msg-title').textContent = title;
    $('msg-text').textContent = text;
    $('code').textContent = code;
    show('v-msg');
  };
  const route = () => {
    const p = new URLSearchParams(location.search);
    return { s: p.get('s'), tab: p.get('tab') === 'terminal' ? 'terminal' : 'chat', old: p.get('old') === '1', set: p.get('view') === 'settings' };
  };
  // In a browser tab of the phone app's site, the address keeps the link (computer, secret, and once approved this
  // phone's id and token): "Add to Home Screen" saves the address as it is, and the Home Screen app, which has its own
  // storage on iOS, starts from it as the same phone. It stays on the phone; Remove in the popup cancels the token.
  const keepLink = () => !standalone && !!k && !!computer?.host && computer.host !== location.host;
  const linkHash = () => (keepLink() ? '#' + new URLSearchParams({ h: computer.host, k, ...(dev.token ? { d: `${dev.id}.${dev.token}` } : {}) }) : '');
  const go = (s, tab = 'chat', push = true) => {
    history[push ? 'pushState' : 'replaceState'](null, '', (s ? `?s=${encodeURIComponent(s)}&tab=${tab}` : location.pathname) + linkHash());
    render();
  };
  const nav = (to) => {
    if (to === 'old') oldAsked = false; // the newest list each time it is opened
    history.pushState(null, '', `${{ old: '?old=1', set: '?view=settings' }[to] || location.pathname}${linkHash()}`);
    render();
  };
  for (const b of document.querySelectorAll('[data-nav]')) b.onclick = () => nav(b.dataset.nav);
  $('conn').onclick = () => nav('set');
  addEventListener('popstate', render);
  $('back').onclick = () => go(null);
  for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => go(route().s, b.dataset.tab, false);

  const send = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
  const logo = (s) => {
    if (!s.logo) { const m = document.createElement('span'); m.className = 'mark'; return m; }
    const img = document.createElement('img');
    img.src = `${computer ? `${location.protocol}//${computer.host}` : ''}/agents/${encodeURIComponent(s.agent)}.svg`;
    img.alt = '';
    img.onerror = () => { img.style.visibility = 'hidden'; };
    return img;
  };
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const pill = (status) => el('span', `pill ${status}`, STATUS[status] || status);
  const tile = (x) => { const t = el('span', 'tile'); t.append(logo(x)); return t; };
  const when = (at) => {
    const d = new Date(at);
    const min = Math.round((Date.now() - at) / 60000);
    return min < 1 ? 'now' : min < 60 ? `${min} min` : d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  };
  // One row of a list: agent logo, title and time, its last message, then whatever goes under it.
  const row = (x, { title, at, last, under = [], onclick }) => {
    const li = el('li');
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    li.append(tile(x), el('span', 't', title), el('span', 'when', at ? when(at) : ''), el('span', 'l', last));
    const u = under.filter(Boolean);
    if (u.length) { const m = el('span', 'm'); m.append(...u); li.append(m); }
    li.onclick = onclick;
    li.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); li.onclick(); } };
    return li;
  };
  // Filter chips: [key, label] pairs, the first being "all". Nothing to choose between shows no chips.
  const chips = (box, list, current, pick) => box.replaceChildren(...(list.length < 3 ? [] : list).map(([key, label]) => {
    const b = el('button', '', label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(key === current));
    b.onclick = () => pick(key);
    return b;
  }));

  function header(title, sub) {
    const b = el('b', '', title);
    $('who').replaceChildren(...(sub ? [b, el('small', '', sub)] : [b]));
  }

  // ------------------------------------------------------------ home
  let filter = '';
  const GROUP = { working: 'working', asking: 'you', waiting: 'you', idle: 'idle', ended: 'ended' };
  function drawHome() {
    const hour = new Date().getHours();
    const n = sessions.filter((x) => x.status !== 'ended').length;
    header(hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening',
      n ? `${n} Claude Code ${n === 1 ? 'session' : 'sessions'} on your computer` : 'What should Claude carry on with?');
    // The card on top: what needs you first, then what is running, then nothing to do.
    const you = sessions.find((x) => GROUP[x.status] === 'you');
    const busy = sessions.filter((x) => x.status === 'working');
    const top = you || busy[0];
    setOrb($('hero-orb'), mood(top?.status));
    $('hero-tag').textContent = you ? STATUS[you.status] : busy.length ? `${busy.length} working` : 'All caught up';
    $('hero-tag').className = you ? 'tag hot' : 'tag';
    $('hero-title').textContent = top ? top.title : 'Carry on any chat from your computer';
    $('hero-btn').textContent = you ? (you.status === 'asking' ? 'Answer' : 'Reply') : top ? 'Follow along' : 'Browse history';
    $('hero-btn').className = you ? 'line-btn full' : 'line-btn';
    $('hero-btn').onclick = () => (top ? go(top.id) : nav('old'));

    const count = (g) => sessions.filter((x) => GROUP[x.status] === g).length;
    const groups = [['you', 'Needs you'], ['working', 'Working'], ['idle', 'Idle'], ['ended', 'Ended']].filter(([g]) => count(g));
    if (!groups.some(([g]) => g === filter)) filter = '';
    chips($('s-chips'), [['', 'All'], ...groups.map(([g, label]) => [g, `${label} ${count(g)}`])], filter, (g) => { filter = g; drawHome(); });
    $('sessions').replaceChildren(...sessions.filter((x) => !filter || GROUP[x.status] === filter).map((x) => {
      const li = row(x, {
        title: x.title, at: x.active, last: plain(x.last) || (x.status === 'ended' ? 'Ended' : 'No replies yet'),
        // Its tab group in Chrome, when it has one, so it can be told apart there too.
        under: [pill(x.status), x.chrome ? el('span', 'c', `Chrome: ${x.chrome}`) : x.folder ? el('span', 'c', x.folder) : null],
        onclick: () => go(x.id),
      });
      if (x.status === 'ended') li.className = 'ended';
      return li;
    }));
    $('s-head').hidden = !sessions.length;
    $('empty').hidden = sessions.length > 0;
    const recent = (oldChats || []).slice(0, 4);
    $('r-head').hidden = !recent.length;
    $('recent').replaceChildren(...recent.map(oldRow));
  }

  function render() {
    if (!ready && !seen) return;
    const { s, tab, old, set } = route();
    const sess = s && sessions.find((x) => x.id === s);
    if (sess && !ready) return; // its chat comes from the computer: it opens once connected again
    if (!sess) {
      if (openId) { send({ type: 'close' }); openId = null; }
      if (!oldAsked) { oldAsked = true; send({ type: 'history' }); }
      if (old) { header('History', 'Chats on your computer that aren\'t open'); show('v-old'); return drawOld(); }
      if (set) { header('Settings'); show('v-set'); return drawSettings(); }
      show('v-list');
      return drawHome();
    }
    header(sess.title, sess.folder || sess.agentName || '');
    setOrb($('s-orb'), mood(sess.status));
    agentLabel = sess.agentName || 'Agent';
    show('v-session');
    const opened = openId !== sess.id;
    if (opened) {
      openId = sess.id;
      $('chat').replaceChildren();
      term?.dispose(); term = null;
      send({ type: 'open', id: sess.id });
    }
    // A live session (started the usual way) has no terminal here: chat only, and messages go in through its hook.
    const live = sess.kind === 'live';
    const view = live ? 'chat' : tab;
    $('tabs').hidden = live;
    $('keys').hidden = live || view !== 'terminal';
    for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === view));
    $('p-chat').hidden = view !== 'chat';
    $('p-terminal').hidden = view !== 'terminal';
    const ended = sess.status === 'ended';
    for (const x of document.querySelectorAll('#keys button, #send button, #text')) x.disabled = ended;
    $('text').placeholder = ended ? 'This session has ended' : `Message ${agentLabel}`;
    reach(live ? sess : null);
    typing(sess.status === 'working');
    if (view === 'terminal') requestAnimationFrame(scaleTerm);
    else scrollChat(opened);
  }

  function drawSettings() {
    $('set-conn').textContent = ready ? 'Connected' : 'Reconnecting…';
    $('set-ver').textContent = version ? `Chrome Bridge ${version}` : 'Older version: press Update in the popup there';
    $('set-dev').textContent = devName();
  }

  // ------------------------------------------------------------ older chats (on the computer, not open there)
  // Tap one and it joins the sessions, idle: your next message wakes it in its own folder on the computer.
  let oldChats = null;
  let oldAsked = false;
  let folder = '';
  const oldRow = (x) => row({ agent: 'claude', logo: true }, {
    title: x.title || x.folder || 'Claude Code chat', at: x.at, last: `${x.lastRole === 'you' ? 'You: ' : ''}${plain(x.last)}`,
    under: [x.folder ? el('span', 'c', x.folder) : null],
    onclick(e) { (e?.currentTarget || this).classList.add('busy'); send({ type: 'resume', sid: x.sid }); },
  });
  const day = (at) => {
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86400000);
    return days < 1 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'This week' : new Date(at).toLocaleDateString([], { month: 'long', year: 'numeric' });
  };
  function drawOld() {
    const note = $('old-note');
    if (!oldChats) { $('old-list').replaceChildren(); note.textContent = 'Loading your chats…'; return; }
    const n = new Map();
    for (const x of oldChats) if (x.folder) n.set(x.folder, (n.get(x.folder) || 0) + 1);
    const top = [...n].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([f]) => [f, f]);
    if (!n.has(folder)) folder = '';
    chips($('old-chips'), [['', 'All'], ...top], folder, (f) => { folder = f; drawOld(); });
    const q = $('old-q').value.trim().toLowerCase();
    const list = oldChats.filter((x) => (!folder || x.folder === folder) && (!q || `${x.title} ${x.folder} ${x.last}`.toLowerCase().includes(q)));
    note.textContent = list.length ? '' : q ? 'No older chat matches that.' : 'No older chats on this computer.';
    let last = '';
    $('old-list').replaceChildren(...list.flatMap((x) => {
      const d = day(x.at);
      const out = d === last ? [oldRow(x)] : [el('li', 'day', d), oldRow(x)];
      last = d;
      return out;
    }));
  }
  $('old-q').addEventListener('input', drawOld);
  $('older').onclick = () => nav('old');

  // Whether a message reaches a live session now, later, or not until it runs again on the computer.
  function reach(s) {
    $('reach').hidden = !s;
    if (!s) return;
    const btn = $('reach-btn');
    let text = '';
    let action = '';
    $('mode').hidden = typeof s.mode !== 'string';
    $('mode').textContent = MODES[s.mode] || s.mode;
    if (s.released) { text = 'Handed back to the computer. A message from here takes it back.'; action = 'Control from phone'; }
    else if (s.status === 'waiting') { text = 'Waiting for you: your message goes straight in.'; action = 'Hand back'; }
    else if (s.status === 'working') text = 'Working. Your message goes in after its next step.';
    else if (s.status === 'asking') text = s.woken || $('chat').querySelector('.askcard') ? 'Claude waits for your answer.' : 'Asking for permission on the computer. Answer it there; your message waits.';
    else if (s.reachable) text = 'Idle. Your message wakes it right away.';
    else text = 'Idle, and it can\'t be woken from here. Your message goes in the next time it runs.';
    if (s.queued) text += ` ${s.queued} queued.`;
    $('reach').className = `reach${s.status === 'waiting' && !s.released ? ' go' : ''}`;
    $('reach-text').textContent = text;
    btn.textContent = action;
    btn.onclick = () => send({ type: s.released ? 'control' : 'release', id: s.id });
  }

  // ------------------------------------------------------------ chat
  // ------------------------------------------------------------ markdown for Claude's replies
  // Built as DOM nodes, never as an HTML string, so nothing in a reply can add markup or script to the page.
  const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\s][^*\n]*\*|\b_[^_\n]+_\b)|(\[[^\]\n]+\]\((https?:\/\/[^\s)]+)\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
  function inline(text, into) {
    let last = 0;
    for (const m of text.matchAll(INLINE)) {
      if (m.index > last) into.append(text.slice(last, m.index));
      const t = m[0];
      if (m[1]) into.append(el('code', null, t.slice(1, -1)));
      else if (m[2]) inline(t.slice(2, -2), into.appendChild(el('strong')));
      else if (m[3]) inline(t.slice(1, -1), into.appendChild(el('em')));
      else {
        const a = el('a', null, m[4] ? t.slice(1, t.indexOf('](')) : t);
        a.href = m[5] || t;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        into.append(a);
      }
      last = m.index + t.length;
    }
    if (last < text.length) into.append(text.slice(last));
    return into;
  }
  // A reply's markdown as one plain line, for the session list's preview.
  const plain = (t) => String(t || '').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^\s*(#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|`|\*)/g, '').replace(/\s+/g, ' ').trim();
  const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  function markdown(text) {
    const out = document.createDocumentFragment();
    const lines = text.replace(/\r/g, '').split('\n');
    let para = [];
    const flush = () => {
      if (!para.length) return;
      const p = el('p');
      para.forEach((l, i) => { if (i) p.append(el('br')); inline(l, p); });
      out.append(p);
      para = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      let m;
      if ((m = line.match(/^\s*(```|~~~)/))) {
        flush();
        const fence = m[1];
        const code = [];
        while (++i < lines.length && !lines[i].trimStart().startsWith(fence)) code.push(lines[i]);
        out.appendChild(el('pre')).append(el('code', null, code.join('\n')));
      } else if ((m = line.match(/^(#{1,6})\s+(.*)/))) {
        flush();
        out.append(inline(m[2], el('h4', `h${Math.min(m[1].length, 3)}`)));
      } else if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
        flush();
        out.append(el('hr'));
      } else if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
        flush();
        const table = el('table');
        const head = table.appendChild(el('thead')).appendChild(el('tr'));
        for (const c of cells(line)) head.append(inline(c, el('th')));
        const body = table.appendChild(el('tbody'));
        i++;
        while (i + 1 < lines.length && /^\s*\|/.test(lines[i + 1])) {
          const tr = body.appendChild(el('tr'));
          for (const c of cells(lines[++i])) tr.append(inline(c, el('td')));
        }
        out.appendChild(el('div', 'tablewrap')).append(table);
      } else if ((m = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)/))) {
        flush();
        const ordered = /\d/.test(m[1]);
        const list = el(ordered ? 'ol' : 'ul');
        if (ordered && parseInt(m[1], 10) > 1) list.start = parseInt(m[1], 10);
        let item = inline(m[2], list.appendChild(el('li')));
        while (i + 1 < lines.length) {
          const next = lines[i + 1];
          const n = next.match(/^\s*([-*+]|\d+[.)])\s+(.*)/);
          if (n && /\d/.test(n[1]) === ordered && !/^\s{2,}/.test(next)) { item = inline(n[2], list.appendChild(el('li'))); i++; }
          else if (n || /^\s{2,}\S/.test(next)) { item.append(el('br')); inline(next.trim(), item); i++; } // nested or wrapped
          else break;
        }
        out.append(list);
      } else if ((m = line.match(/^\s*>\s?(.*)/))) {
        flush();
        const q = el('blockquote');
        inline(m[1], q);
        while (i + 1 < lines.length && (m = lines[i + 1].match(/^\s*>\s?(.*)/))) { q.append(el('br')); inline(m[1], q); i++; }
        out.append(q);
      } else if (!line.trim()) flush();
      else para.push(line);
    }
    flush();
    return out;
  }

  // `before`: the role of the item above. Claude's name and the time show once per run of replies, not on every one.
  function chatItem(item, before) {
    const li = el('li', item.role);
    const time = item.at ? new Date(item.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    if (item.role === 'agent') {
      if (before !== 'agent') {
        const from = el('span', 'from');
        from.append(orb(), el('time', '', time), el('b', '', agentLabel));
        li.append(from);
      }
      const body = li.appendChild(el('div', 'body md'));
      body.append(markdown(item.text));
    } else if (item.role === 'you') {
      li.append(el('div', 'body', item.text), el('span', 'note', item.note === 'queued' ? 'Queued' : time));
    } else if (item.role === 'ask' && item.ask) {
      const m = /^Allow ([^:?]+)(?::\s*([\s\S]*))?/.exec(item.text) || [];
      const card = li.appendChild(el('div', 'askcard'));
      card.append(el('h3', '', m[1] ? `${agentLabel} wants to use ${m[1].replace(/^mcp__/, '').replace(/_+/g, ' ')}` : item.text));
      if (m[2]) card.append(el('pre', '', m[2]));
      const buttons = card.appendChild(el('div', 'askrow'));
      for (const [label, allow] of [['Deny', false], ['Allow', true]]) {
        const b = el('button', allow ? 'allow' : 'deny', label);
        b.onclick = () => { buttons.querySelectorAll('button').forEach((x) => { x.disabled = true; }); send({ type: 'permission', id: openId, ask: item.ask, allow }); };
        buttons.append(b);
      }
    } else {
      if (item.role === 'ask') li.className = 'system';
      li.textContent = item.text;
    }
    return li;
  }
  // Three dots at the end of the chat while Claude works.
  function typing(on) {
    const ol = $('chat');
    const now = ol.querySelector('.typing');
    if (!on) return now?.remove();
    if (now) return now === ol.lastChild ? undefined : ol.append(now);
    const li = el('li', 'typing');
    const d = li.appendChild(el('span', 'dots'));
    d.append(el('i'), el('i'), el('i'));
    d.setAttribute('aria-label', `${agentLabel} is working`);
    ol.append(li);
  }
  const isWorking = () => sessions.find((x) => x.id === openId)?.status === 'working';
  function scrollChat(force) {
    const p = $('p-chat');
    if (force || p.scrollHeight - p.scrollTop - p.clientHeight < 120) p.scrollTop = p.scrollHeight;
  }
  function setChat(items) {
    const ol = $('chat');
    const p = $('p-chat');
    // Someone reading further up stays there; a chat just opened, or one at its end, follows.
    const follow = !ol.children.length || p.scrollHeight - p.scrollTop - p.clientHeight < 120;
    lastRole = items.at(-1)?.role;
    if (!items.length) ol.replaceChildren(el('li', 'none', 'Your prompts and the agent\'s replies show here once its hooks are installed (npm run hooks -- install).'));
    else ol.replaceChildren(...items.map((x, i) => chatItem(x, items[i - 1]?.role)));
    typing(isWorking());
    const now = sessions.find((x) => x.id === openId);
    if (now?.kind === 'live') reach(now);
    if (follow) scrollChat(true);
  }
  let lastRole = '';

  // ------------------------------------------------------------ terminal (the computer's size; the font scales to fit)
  function ensureTerm(cols, rows) {
    if (!term) {
      term = new Terminal({ cols, rows, fontSize: 12, scrollback: 4000, cursorBlink: false, fontFamily: 'ui-monospace, Menlo, monospace', theme: { background: '#0e1014' } });
      term.open($('term'));
      term.onData((d) => send({ type: 'input', id: openId, data: d }));
    } else if (term.cols !== cols || term.rows !== rows) {
      term.resize(cols, rows);
    }
    scaleTerm();
  }
  function scaleTerm() {
    if (!term || $('p-terminal').hidden) return;
    const width = $('term-wrap').clientWidth - 16;
    term.options.fontSize = Math.max(8, Math.min(14, Math.floor(width / (term.cols * 0.6))));
  }
  addEventListener('resize', scaleTerm);

  // ------------------------------------------------------------ composer
  const text = $('text');
  const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(140, text.scrollHeight)}px`; };
  text.addEventListener('input', grow);
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('send').requestSubmit(); }
  });
  $('send').onsubmit = (e) => {
    e.preventDefault();
    if (!openId) return;
    send({ type: 'send', id: openId, text: text.value });
    text.value = '';
    grow();
  };
  for (const b of document.querySelectorAll('[data-key]')) b.onclick = () => openId && send({ type: 'input', id: openId, data: KEYS[b.dataset.key] });

  // ------------------------------------------------------------ connection
  const CLOSED = {
    4401: ['This link no longer works', 'Get the current link from the Chrome Bridge popup on your computer (Copy link or QR).'],
    4403: ['Remote access is off', 'Switch on Remote access in the Chrome Bridge popup on your computer.'],
    4408: ['Not approved in time', 'Reload this page to try again.'],
    4429: ['Too many attempts', 'Wait a few minutes, then reload.'],
  };
  const wsHost = () => computer?.host || location.host;
  async function pushedAddress() {
    try {
      // Where sw.js keeps it: next to itself (one folder up on the phone app's site).
      const at = new URL('computer-address', new URL(document.documentElement.dataset.sw || 'sw.js', location.href)).href;
      const r = await (await caches.open('chrome-bridge')).match(at);
      const a = r && (await r.json());
      if (a?.host && (!computer || a.at > computer.at)) { computer = a; localStorage.setItem('cb-host', JSON.stringify(a)); }
    } catch {}
  }
  navigator.serviceWorker?.addEventListener('message', (e) => {
    if (e.data?.type === 'address' && e.data.host && e.data.host !== computer?.host) {
      computer = { host: e.data.host, at: Date.now() };
      localStorage.setItem('cb-host', JSON.stringify(computer));
      ws?.close(); // reconnects to the new address
    } else if (e.data?.type === 'open' && e.data.url) {
      const u = new URL(e.data.url);
      history.pushState(null, '', location.pathname + u.search); // the session (?s=) in this app, wherever it lives
      render();
    }
  });
  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${wsHost()}/ws`);
    ws.onopen = () => {
      send({ type: 'hello', k, device: { id: dev.id, token: dev.token, name: devName() } });
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'pairing') message('Approve this phone', 'On your computer, open the Chrome Bridge popup. If it shows the same code, press Allow.', m.code);
      else if (m.type === 'paired') { dev.token = m.token; saveDev(); }
      else if (m.type === 'ready') {
        if (keepLink()) history.replaceState(null, '', location.pathname + location.search + linkHash());
        ready = seen = true; retry = 0; openId = null; oldAsked = false; version = m.version || ''; $('net').classList.add('on'); document.body.classList.remove('off');
        vapidKey = m.vapidKey; pushOn = !!m.push; allTurns = !!m.allTurns;
        send({ type: 'visible', on: document.visibilityState === 'visible' });
        render(); notifUI(); resubscribe();
      }
      else if (m.type === 'push-state') { pushOn = m.on; allTurns = m.allTurns; notifUI(); }
      else if (m.type === 'sessions') { sessions = m.list; if (!route().old) render(); }
      else if (m.type === 'history') { oldChats = m.list; if (!openId) render(); }
      else if (m.type === 'resumed') {
        if (m.error) { oldChats = (oldChats || []).filter((x) => x.sid !== m.sid); drawOld(); $('old-note').textContent = m.error; return; }
        oldAsked = false;
        history.replaceState(null, '', `?s=${encodeURIComponent(m.id)}&tab=chat${linkHash()}`);
        render();
      }
      else if (m.type === 'screen' && m.id === openId) { ensureTerm(m.cols, m.rows); term.reset(); term.write(m.data); }
      else if (m.type === 'out' && m.id === openId && term) term.write(m.data);
      else if (m.type === 'resize' && m.id === openId) ensureTerm(m.cols, m.rows);
      else if (m.type === 'chat' && m.id === openId) setChat(m.items);
      else if (m.type === 'chat-add' && m.id === openId) {
        $('chat').querySelector('.none')?.remove();
        $('chat').append(chatItem(m.item, lastRole));
        lastRole = m.item.role;
        typing(isWorking());
        scrollChat(false);
      }
    };
    ws.onclose = (e) => {
      $('net').classList.remove('on');
      document.body.classList.add('off');
      setOrb($('s-orb'), 'asleep');
      ready = false;
      oldAsked = false; // ask for the older chats again once connected
      openId = null;
      const why = CLOSED[e.code];
      if (why) seen = false;
      else render();
      if (why) return message(e.reason === 'denied on the computer' ? 'This phone was denied' : why[0], why[1], '', 'Hmm…', 'asleep');
      // The computer may have a new address that a notification brought meanwhile.
      setTimeout(() => pushedAddress().then(connect), Math.min(10000, 500 * 2 ** retry++));
    };
  }

  // ------------------------------------------------------------ notifications (Web Push)
  // From the computer straight to this phone's push service. On an iPhone, only the Home Screen app can get them.
  let vapidKey = '';
  let pushOn = false;
  let allTurns = false;
  const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && isSecureContext;
  // On the phone app's site the service worker sits one folder up (the site's root, see build-app.mjs), so the Home
  // Screen app keeps the registration and notification subscription it had before the app moved to app/.
  const swUrl = document.documentElement.dataset.sw || 'sw.js';
  const reg = canPush ? navigator.serviceWorker.register(swUrl, { scope: swUrl.replace(/sw\.js$/, '') || './' }).catch(() => null) : Promise.resolve(null);
  const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
  function notifUI() {
    let text = '';
    let action = '';
    const on = canPush && pushOn && Notification.permission === 'granted';
    if (canPush && Notification.permission === 'denied') text = 'Notifications are blocked for this app in your phone\'s settings.';
    else if (on) { text = 'On: you hear about replies, and when a session needs your OK.'; action = 'Turn off'; }
    else if (canPush) { text = 'Get a notification when Claude replies or needs your OK.'; action = 'Turn on'; }
    else if (iOS && !standalone) text = 'For notifications, add this to your Home Screen (Share → Add to Home Screen), then open it from there.';
    // Home only asks until they are on; Settings always has the switch.
    $('notif').hidden = !text || !ready || on;
    $('notif-text').textContent = text;
    $('notif-btn').textContent = action;
    $('set-notif-text').textContent = text || 'This browser can\'t show notifications.';
    $('set-notif-btn').textContent = action;
    $('set-notif-btn').className = on ? 'line-btn' : 'line-btn full';
    $('notif-all').hidden = !on;
    $('notif-all-box').checked = allTurns;
  }
  async function subscribe() {
    const r = await reg;
    if (!r || !vapidKey) return null;
    const existing = await r.pushManager.getSubscription();
    return existing || r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(vapidKey) });
  }
  // The browser may renew its subscription: send the current one each time this phone connects.
  async function resubscribe() {
    if (!canPush || !pushOn || Notification.permission !== 'granted') return;
    try { const sub = await subscribe(); if (sub) send({ type: 'push', sub: sub.toJSON() }); } catch {}
  }
  $('notif-btn').onclick = $('set-notif-btn').onclick = async () => {
    if (pushOn) {
      send({ type: 'push', sub: null });
      try { await (await (await reg)?.pushManager.getSubscription())?.unsubscribe(); } catch {}
      return;
    }
    try {
      if ((await Notification.requestPermission()) !== 'granted') return notifUI();
      const sub = await subscribe();
      if (sub) send({ type: 'push', sub: sub.toJSON() });
    } catch (e) {
      $('notif-text').textContent = $('set-notif-text').textContent = `Couldn't turn on notifications: ${e.message}`;
    }
  };
  $('notif-all-box').onchange = (e) => send({ type: 'push', allTurns: e.target.checked });
  document.addEventListener('visibilitychange', () => send({ type: 'visible', on: document.visibilityState === 'visible' }));

  if (!k) message('Open the full link', 'Scan the QR in the Chrome Bridge popup on your computer, or open the link it copies (it ends with #h=…&k=…).', '', 'Hello!');
  else { message('Connecting to your computer', '', '', 'One moment', 'working'); pushedAddress().then(connect); }
})();
