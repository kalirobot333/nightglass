const $ = s => document.querySelector(s);

// --- frosted wallpaper, pinned to the desktop as the window moves
const wall = $('#wall');
function placeWall(b) {
  wall.style.left = -b.x + 'px'; wall.style.top = -b.y + 'px';
  wall.style.width = screen.width + 'px'; wall.style.height = screen.height + 'px';
}
glass.wall().then(r => { if (!r) return; const { url, bounds } = r; if (url) { wall.style.backgroundImage = `url(${url})`; placeWall(bounds); } });
glass.onPos(placeWall);
glass.onWall(url => { wall.style.backgroundImage = `url(${url})`; });   // desktop picture changed (e.g. Spotlight)

// --- the local panel: a server of your own, named in config.json (see README). With none set, the panel is left out
// and the ones after it move up a key.
{
  const own = glass.config && glass.config.local, pane = $('#own-pane'), btn = document.querySelector('.pop-toggle[data-pop="own-pane"]');
  if (!own) { pane.remove(); btn.remove(); }
  else { $('#own').dataset.home = own.url; btn.textContent = own.name; pane.querySelector('.ph > span').textContent = own.name; }
}

// --- window controls + clock
document.querySelectorAll('.ctl button[data-a]').forEach(b => b.onclick = () => glass.ctl(b.dataset.a));
const tick = () => $('#clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
tick(); setInterval(tick, 10000);

// --- glass sliders: opacity is how dark the tint over the frosted wallpaper is (0 = clear, 100 = solid);
// blur is how frosted the wallpaper is (0 = the desktop picture, sharp; 100 = full frost). Both are remembered.
for (const [id, prop, key, DEFAULT] of [['#glass-dim', '--dim', 'glassDim', 42], ['#glass-blur', '--blur', 'glassBlur', 100]]) {
  const el = $(id);
  const set = (v, keep) => {
    v = Math.max(0, Math.min(100, Number.isFinite(+v) ? +v : DEFAULT));
    el.value = v; document.documentElement.style.setProperty(prop, v / 100);
    if (keep) try { localStorage.setItem(key, v); } catch {}
  };
  const kept = (() => { try { return localStorage.getItem(key); } catch { return null; } })();
  set(kept === null ? DEFAULT : kept);
  el.oninput = () => set(el.value, true);
  el.ondblclick = () => set(DEFAULT, true);
  el.onchange = () => term.focus();   // let go of the slider: the keyboard goes back to the terminal
}

// --- herdr terminal
// Your own messages in Claude Code arrive as rows with a solid near-black background (15,18,23) and a grey arrow.
// The terminal can't draw a see-through colour sent that way, so those rows are re-pointed at palette slot 17,
// which the theme below defines as a faint glass tint, and the arrow on them is drawn black.
const MSG_GLASS = '#ffffff14';
// herdr's own dark surfaces (the session tab bar, the selected rows under spaces and agents) get a slightly
// heavier frosted tint, in slot 18.
const TAB_FROST = '#ffffff24';
const GLASS_SLOTS = { '15;18;23': 17, '24;24;37': 18, '30;30;46': 18 };
// Every pattern here is length-bounded, and at most a short tail is ever held back, so no terminal output (a huge
// file, a hostile remote host) can make this slow or make it buffer without limit.
let ptyCarry = '';
function glassMessages(data) {
  data = ptyCarry + data; ptyCarry = '';
  const tail = data.slice(-96), cut = tail.search(/\x1b(\[[0-9;]{0,90})?$/);   // a colour code split across two chunks
  if (cut >= 0) { const at = data.length - tail.length + cut; ptyCarry = data.slice(at); data = data.slice(0, at); }
  return data.replace(/\x1b\[([0-9;]{0,90})m(❯)?/g, (_all, params, arrow) => {
    const p = params.replace(/(^|;)48;2;(15;18;23|24;24;37|30;30;46)(?=;|$)/, (_m, lead, rgb) => lead + '48;5;' + GLASS_SLOTS[rgb]);
    const code = '\x1b[' + p + 'm';
    if (!arrow) return code;
    const fg = /(?:^|;)38;2;(\d{1,3};\d{1,3};\d{1,3})(?:;|$)/.exec(p);
    return /(^|;)48;5;17(;|$)/.test(p) && fg ? code + '\x1b[38;2;0;0;0m❯\x1b[38;2;' + fg[1] + 'm' : code + '❯';
  });
}
const term = new Terminal({
  allowTransparency: true, cursorBlink: true, fontSize: 13.67,   // 13px + half a point
  fontFamily: '"Cascadia Code","Cascadia Mono",Consolas,monospace',
  theme: { background: 'rgba(0,0,0,0)', extendedAnsi: ['#000000', MSG_GLASS, TAB_FROST], foreground: '#e6e9ef', cursor: '#5eead4', selectionBackground: 'rgba(94,234,212,.25)' }
});
const fit = new FitAddon.FitAddon();
term.loadAddon(fit); term.open($('#term')); fit.fit();
glass.ptyStart({ cols: term.cols, rows: term.rows });
glass.onPty(d => term.write(glassMessages(d)));
term.onData(d => glass.ptyWrite(d));
// Re-fitting the terminal is the expensive part of any resize, so do it once things settle, not on every frame.
const fitNow = () => { fit.fit(); glass.ptyResize({ cols: term.cols, rows: term.rows }); };
let fitTimer;
new ResizeObserver(() => { clearTimeout(fitTimer); fitTimer = setTimeout(fitNow, 60); }).observe($('#term'));
term.focus();

// --- youtube
$('#yt-form').onsubmit = e => {
  e.preventDefault();
  const v = $('#yt-url').value.trim(); if (!v) return;
  $('#yt').src = /^https?:\/\//.test(v) ? v : 'https://www.youtube.com/results?search_query=' + encodeURIComponent(v);
};

// --- youtube, decluttered: more picture, fewer menus. YouTube's top bar, side menu, category chips,
// avatars and (on a video page) everything around the player are hidden so the video fills the pane.
// Search still lives in this pane's own header; the header button brings YouTube's menus back.
const YT_CLEAN = `
#masthead-container, ytd-mini-guide-renderer, tp-yt-app-drawer, #frosted-glass,
ytd-feed-filter-chip-bar-renderer, ytd-rich-grid-renderer > #header { display: none !important; }
ytd-app { --ytd-masthead-height: 0px !important; --ytd-mini-guide-width: 0px !important; }
ytd-page-manager { margin-top: 0 !important; margin-left: 0 !important; }
ytd-rich-grid-renderer { --ytd-rich-grid-gutter-margin: 6px !important; }
ytd-rich-grid-renderer #contents { padding-top: 8px !important; }
#avatar-container, .yt-lockup-metadata-view-model__avatar, .yt-lockup-metadata-view-model__menu-button,
ytd-rich-grid-media #menu, ytd-video-renderer #menu { display: none !important; }
ytd-watch-flexy #secondary, ytd-watch-flexy #below, ytd-watch-flexy #chat-container { display: none !important; }
ytd-watch-flexy #columns, ytd-watch-flexy #primary, ytd-watch-flexy #primary-inner {
  max-width: none !important; min-width: 0 !important; margin: 0 !important; padding: 0 !important; }
ytd-watch-flexy #player, ytd-watch-flexy #player-container-outer { max-width: none !important; min-width: 0 !important; }
ytd-watch-flexy:not([fullscreen]) #player-container-inner { padding-top: 0 !important; height: 100vh !important; }
ytd-watch-flexy:not([fullscreen]) #full-bleed-container { height: 100vh !important; max-height: none !important; min-height: 0 !important; }
html:has(ytd-watch-flexy:not([hidden])) { overflow: hidden !important; }
/* glass instead of YouTube's black: page, grid and the bars around a video all let the backdrop through */
html, [dark], ytd-app { --yt-spec-base-background: transparent !important; --yt-spec-general-background-a: transparent !important; --yt-spec-static-overlay-background-solid: transparent !important; }
html, body, ytd-app, #content.ytd-app, #page-manager, ytd-browse, ytd-search, ytd-watch-flexy, #columns,
ytd-two-column-browse-results-renderer, ytd-rich-grid-renderer, #player, #player-container-outer, #player-container-inner,
#full-bleed-container, #player-full-bleed-container, #movie_player, .html5-video-player, .html5-video-container { background: transparent !important; }
`;
const ytView = $('#yt'), ytMenus = $('#yt-clean');
const saved = k => { try { return localStorage.getItem(k); } catch { return null; } };
let cleanOn = saved('ytClean') !== '0', cleanKey = null;
async function applyClean() {
  ytMenus.classList.toggle('on', !cleanOn);   // lit = YouTube's menus are showing
  try {
    if (cleanKey) { const k = cleanKey; cleanKey = null; await ytView.removeInsertedCSS(k); }
    if (cleanOn) cleanKey = await ytView.insertCSS(YT_CLEAN);
    await ytView.executeJavaScript('window.dispatchEvent(new Event("resize"))');   // let the player re-measure
  } catch {}
}
ytView.addEventListener('dom-ready', () => { cleanKey = null; applyClean(); });   // each new page starts bare
$('#yt-back').onclick = () => { try { if (ytView.canGoBack()) ytView.goBack(); } catch {} ytView.focus(); };   // always visible, unlike the fading bar
$('#yt-fwd').onclick = () => { try { if (ytView.canGoForward()) ytView.goForward(); } catch {} ytView.focus(); };
ytMenus.onclick = () => { cleanOn = !cleanOn; try { localStorage.setItem('ytClean', cleanOn ? '1' : '0'); } catch {} applyClean(); };

// --- browser panels (your local server, the browser, Gmail, TikTok): each has its own bar
// A bar is an address bar only: whatever is typed is opened as an address, never searched.
// No scheme means https, except for this machine and private networks, where dev servers speak http.
const LOCAL = /^(localhost|127(\.\d+){3}|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|\[::1\]|[^.\s\/:]+\.local)(:\d+)?([\/?#]|$)/i;
function toUrl(v) {
  v = v.trim().replace(/^(https?):\/*/i, (_m, s) => s.toLowerCase() + '://');   // also mends http:/host
  if (!v || /\s/.test(v)) return null;
  if (!/^https?:\/\//.test(v)) v = (LOCAL.test(v) ? 'http://' : 'https://') + v;
  try { return new URL(v).href; } catch { return null; }
}
const browsers = [...document.querySelectorAll('.web-pane')].map(el => {
  const view = el.querySelector('webview'), bar = el.querySelector('.web-url');
  el.querySelector('.web-form').onsubmit = e => {
    e.preventDefault();
    const url = toUrl(bar.value);
    bar.classList.toggle('bad', !url);
    if (!url) return;
    view.src = url; view.focus();
  };
  bar.addEventListener('input', () => bar.classList.remove('bad'));
  bar.addEventListener('blur', () => { try { bar.value = view.getURL(); } catch {} });   // throws before first load
  const showUrl = e => { if (document.activeElement !== bar) bar.value = e.url; };
  view.addEventListener('did-navigate', showUrl);
  view.addEventListener('did-navigate-in-page', e => e.isMainFrame && showUrl(e));
  // Nothing answering (e.g. the local server isn't up): show the address in red rather than a blank pane.
  view.addEventListener('did-fail-load', e => { if (!e.isMainFrame || e.errorCode === -3) return; bar.value = e.validatedURL; bar.classList.add('bad'); });
  view.addEventListener('did-start-navigation', e => { if (e.isMainFrame) bar.classList.remove('bad'); });
  const nav = { back: () => view.goBack(), fwd: () => view.goForward(), reload: () => view.reload() };
  el.querySelectorAll('.web-nav button').forEach(b => b.onclick = () => nav[b.dataset.a]());
  return [view, bar];
});

// --- pull-up panels (YouTube, local, browser, Gmail, files, changes, TikTok, phone). The window is just the terminal until one is
// called; it then takes the right-hand side and the terminal narrows to make room. They share that spot, so they
// behave like tabs: calling one puts the others away. A hidden panel keeps running (YouTube keeps playing).
const pops = [...document.querySelectorAll('.pop-toggle')].map(btn => {
  const pane = document.getElementById(btn.dataset.pop);
  return { btn, pane, view: pane.querySelector('webview') };
});
// Smoothness rule: the only thing that moves is the panel, by transform, which the GPU animates at the display's
// refresh rate. The terminal is resized once, where it can't be seen: after the panel has slid in over it, or
// before the panel slides away. Switching between panels is a straight cut.
const SLIDE = 220;   // ms; keep in step with .pop-pane's transition in style.css
// Split (title-bar button or Ctrl+Alt+0) lets the right side hold two panels, stacked: the two you called most recently.
let popTimer, open = [], split = saved('split') === '1';
const focusPop = pop => pop.view ? pop.view.focus() : pop.pane.focus();
function placePops(wasOpen, replaced) {
  const body = document.body, any = open.length > 0;
  clearTimeout(popTimer);
  body.classList.toggle('pop-swap', replaced);   // one panel taking another's place is a straight cut
  if (replaced) setTimeout(() => body.classList.remove('pop-swap'), 60);
  if (!any) { body.classList.remove('pop-open'); fitNow(); }                    // widen the terminal behind the panel first
  else if (!body.classList.contains('pop-open')) popTimer = setTimeout(() => body.classList.add('pop-open'), wasOpen ? 0 : SLIDE);
  pops.forEach(p => {
    const i = open.indexOf(p), show = i >= 0, two = open.length === 2;
    p.pane.hidden = !show; p.pane.inert = !show; p.btn.classList.toggle('on', show);
    p.pane.classList.toggle('slot-a', two && i === 0); p.pane.classList.toggle('slot-b', two && i === 1);
    if (!show) p.pane.classList.remove('max');
  });
  syncPhone(wasOpen ? 40 : SLIDE + 40);   // after the slide, so the panel is measured where it comes to rest
}
// --- phone panel: Phone Link is a desktop app, so its own window is laid over this panel's body. Tell the main
// process where that body is whenever it moves or changes size, and that it is gone when the panel is put away.
const phonePane = $('#phone-pane'), phoneBody = $('#phone-body');
let phoneTimer;
function syncPhone(wait) {
  clearTimeout(phoneTimer);
  if (phonePane.hidden) return glass.phone(null);
  phoneTimer = setTimeout(() => {
    if (phonePane.hidden) return;
    const r = phoneBody.getBoundingClientRect();
    glass.phone({ x: r.left, y: r.top, w: r.width, h: r.height });
  }, wait);
}
new ResizeObserver(() => { if (!phonePane.hidden) syncPhone(40); }).observe(phoneBody);   // maximize, split, window resize
function showPop(pop, on) {
  const wasOpen = open.length > 0, before = open.length;
  open = open.filter(p => p !== pop);
  if (on) { open.push(pop); while (open.length > (split ? 2 : 1)) open.shift(); }
  placePops(wasOpen, on && wasOpen && open.length <= before);
  if (!on) return open.length ? focusPop(open[open.length - 1]) : term.focus();
  if (!pop.view) { pop.pane.focus(); return pop.pane.dispatchEvent(new Event('pop:show')); }   // tool panel (tools.js)
  if (!pop.view.getAttribute('src')) setTimeout(() => { pop.view.src = pop.view.dataset.home; }, wasOpen ? 0 : SLIDE);   // first use: load once the slide is done, so loading can't stutter it
  pop.view.focus();
}
const splitBtn = $('#split-toggle');
function setSplit(on) {
  split = on; splitBtn.classList.toggle('on', on);
  try { localStorage.setItem('split', on ? '1' : '0'); } catch {}
  if (!on && open.length > 1) { open = open.slice(-1); placePops(true, true); focusPop(open[0]); }   // back to one: keep the newest
}
splitBtn.classList.toggle('on', split);
// Ctrl+Alt+2..8: open that panel, or put it away if you are already in it.
const togglePop = pop => showPop(pop, pop.pane.hidden || !pop.pane.contains(document.activeElement));

// --- tips: a quiet line in the terminal header that teaches the keys. It rotates on its own, and when you use
// the mouse for something that has a key, it tells you the key. Holding Ctrl+Alt shows every pane's number.
const TIPS = [
  'Hold `Ctrl`+`Alt` to see every pane\'s number',
  '`Ctrl`+`Alt`+`1` jumps back to the terminal',
  '`Ctrl`+`Alt`+`2`…`' + (pops.length + 1) + '` pull up the panels, left to right',
  'Press a panel\'s key again to put it away',
  '`Ctrl`+`Alt`+`0` turns split on: two panels at once, stacked',
  'Something look glitched? `Ctrl`+`Alt`+`R` redraws everything',
  '`Ctrl`+`L` jumps to the address bar · `Esc` goes back to the page',
  '`Alt`+`←` and `Alt`+`→` go back and forward',
  '`Ctrl`+`+` / `−` / `0` zoom the panel you are in',
];
const tipEl = $('#tip');
let tipAt = 0, tipTimer, tipSwap;
function setTip(text, hot) {
  clearTimeout(tipSwap); tipEl.style.opacity = 0;
  tipSwap = setTimeout(() => {   // keys are written between backticks and drawn as keycaps
    tipEl.replaceChildren(...text.split('`').map((part, i) => i % 2 ? Object.assign(document.createElement('kbd'), { textContent: part }) : part));
    tipEl.classList.toggle('hot', !!hot); tipEl.style.opacity = 1;
  }, 180);
}
const nextTip = () => setTip(TIPS[tipAt++ % TIPS.length]);
const rotateTips = wait => { clearInterval(tipTimer); clearTimeout(tipTimer); tipTimer = setTimeout(() => { nextTip(); tipTimer = setInterval(nextTip, 30000); }, wait); };
const coach = text => { setTip(text, true); rotateTips(9000); };   // shown when the mouse did a key's job
nextTip(); rotateTips(30000);
tipEl.onclick = () => { nextTip(); rotateTips(30000); };

splitBtn.onclick = () => { setSplit(!split); coach(`Next time: \`Ctrl\`+\`Alt\`+\`0\` turns split ${split ? 'on' : 'off'}` + (split ? ' · now open a second panel' : '')); };
pops.forEach((pop, i) => {
  const key = i + 2, name = pop.btn.textContent;
  pop.btn.title = `${name} (Ctrl+Alt+${key})`; pop.pane.querySelector('.close-btn').title = `Hide ${name} (Ctrl+Alt+${key})`;
  pop.btn.append(Object.assign(document.createElement('i'), { className: 'kb', textContent: key }));
  pop.btn.onclick = () => { const open = pop.pane.hidden; showPop(pop, open); coach(`Next time: \`Ctrl\`+\`Alt\`+\`${key}\` ${open ? 'pulls up' : 'puts away'} ${name}`); };
  pop.pane.querySelector('.close-btn').onclick = () => { showPop(pop, false); coach(`Next time: \`Ctrl\`+\`Alt\`+\`${key}\` puts ${name} away`); };
});

// --- shortcuts (main process spots the keys, even inside a web pane, and tells us)
const bars = [[$('#yt'), $('#yt-url')], ...browsers];
const idOf = view => { try { return view.getWebContentsId(); } catch { return -1; } };   // not loaded yet
const panes = [() => setSplit(!split), () => term.focus(), ...pops.map(p => () => togglePop(p))];   // Ctrl+Alt+0 split, 1 terminal, 2 and up panels
document.querySelectorAll('.max-btn').forEach(b => b.onclick = () => b.closest('.pane').classList.toggle('max'));
// --- redraw everything (Ctrl+Alt+R): for when something on screen has gone wrong. Nothing is reloaded, so videos
// keep playing and pages keep their place; every surface is just measured and painted again.
function redrawAll() {
  const body = document.body;
  body.classList.remove('keys', 'pop-swap');
  // backdrop: fetch the wallpaper again and line it up with the window
  glass.wall().then(r => { if (r && r.url) { wall.style.backgroundImage = `url(${r.url})`; placeWall(r.bounds); } });
  // panels: back to where the open list says they belong, then make each web view lay itself out afresh
  body.classList.add('pop-swap');
  placePops(open.length > 0, false);
  if (open.length) body.classList.add('pop-open');
  open.forEach(p => { if (!p.view) return; p.view.style.display = 'none'; void p.view.offsetHeight; p.view.style.display = ''; });
  setTimeout(() => body.classList.remove('pop-swap'), 80);
  if (!$('#yt-pane').hidden || $('#yt').getAttribute('src')) applyClean();
  // terminal: re-measure, repaint every row, and nudge its size so herdr redraws its whole screen too
  fitNow(); term.clearTextureAtlas && term.clearTextureAtlas(); term.refresh(0, term.rows - 1);
  if (term.cols > 2) { glass.ptyResize({ cols: term.cols - 1, rows: term.rows }); setTimeout(() => glass.ptyResize({ cols: term.cols, rows: term.rows }), 120); }
  coach('Redrawn. `Ctrl`+`Alt`+`R` does this any time something looks off');
}
$('#redraw-btn').onclick = redrawAll;
glass.onKey(m => {
  if (m.a === 'redraw') return redrawAll();
  if (m.a === 'hint') return document.body.classList.toggle('keys', m.on);   // Ctrl+Alt held: show the numbers
  if (m.a === 'pane') return panes[m.n] && panes[m.n]();
  const hit = bars.find(([view]) => idOf(view) === m.id);
  if (hit) { hit[1].focus(); hit[1].select(); }
});
// Esc in an address bar hands the keyboard back to its page.
bars.forEach(([view, bar]) => bar.addEventListener('keydown', e => { if (e.key === 'Escape') view.focus(); }));
