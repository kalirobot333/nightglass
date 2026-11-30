const { app, BrowserWindow, ipcMain, shell, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const pty = require('@lydell/node-pty');

// Windows looks for a program in the current folder before PATH. The app inherits the folder 'herdr' was typed in,
// which may be a downloaded project, so step out of it and call the programs we run by full path.
process.chdir(__dirname);
// Dev/test runs (GLASS_SHOT and friends) get a throwaway profile. Sharing the real one with a second running copy
// is how sign-ins get lost: two processes fighting over the same cookie file.
if (Object.keys(process.env).some(k => /^GLASS_(SHOT|.*TEST)$/.test(k))) app.setPath('userData', path.join(app.getPath('temp'), 'nightglass-test-profile'));
// After its graphics process dies three times (a driver reset or a crashing game is enough), Chromium stops using
// the graphics card and draws everything - blur, video, every frame - on one CPU core until the app is restarted.
// That is the "it got laggy" state. Keep restarting the graphics process on the card instead.
app.commandLine.appendSwitch('disable-gpu-process-crash-limit');
// Each time it does die, note when and why (gpu-crashes.log beside the profile), so a pattern can be traced to its cause.
app.on('child-process-gone', (_e, d) => {
  if (d.type === 'GPU') fs.appendFile(path.join(app.getPath('userData'), 'gpu-crashes.log'), `${new Date().toISOString()} ${d.reason} exit=${d.exitCode}\n`, () => {});
});
const firstFile = list => list.filter(Boolean).find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
const POWERSHELL = firstFile([path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')]);
const GIT = firstFile([process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]
  .map(base => base && path.join(base, 'Git', 'cmd', 'git.exe')));

let win, term, hinting = false;

// Windows 10 can't blur what's behind a window, so we fake frosted glass:
// paint the (blurred) wallpaper inside the window, offset by the window's position.
// TranscodedWallpaper is Windows' own copy of whatever is on the desktop, Spotlight pictures included.
const WALL = process.env.GLASS_WALL || path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper');
function wallpaperDataUrl() {
  try { return 'data:image/jpeg;base64,' + fs.readFileSync(WALL).toString('base64'); } catch { return null; }
}
// Windows Spotlight swaps the desktop picture on its own schedule; follow it so the glass never goes stale.
function followWallpaper() {
  let seen = 0, timer;
  const check = () => {
    let m; try { m = fs.statSync(WALL).mtimeMs; } catch { return; }
    if (m === seen) return;
    const first = !seen; seen = m;
    const url = first ? null : wallpaperDataUrl();
    if (url && win && !win.isDestroyed()) win.webContents.send('wall:set', url);
  };
  const soon = () => { clearTimeout(timer); timer = setTimeout(check, 1500); };   // let Windows finish writing
  check();
  try { fs.watch(path.dirname(WALL), soon); } catch {}
  setInterval(check, 60000);   // safety net if a change notification is missed
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 900, minWidth: 900, minHeight: 560,
    frame: false, backgroundColor: '#0b0d12', show: false,
    title: 'Nightglass',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), webviewTag: true, contextIsolation: true }
  });
  win.loadFile('index.html');
  // The shell page never navigates or opens windows; links go to the real browser.
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => { openSafe(url); return { action: 'deny' }; });
  win.once('ready-to-show', () => win.show());
  if (process.env.GLASS_SHOT) setTimeout(async () => {   // dev: screenshot then quit
    if (process.env.GLASS_W) { win.unmaximize(); win.setContentSize(+process.env.GLASS_W, +process.env.GLASS_H); }
    await new Promise(r => setTimeout(r, 1500));
    fs.writeFileSync(process.env.GLASS_SHOT, (await win.webContents.capturePage()).toPNG()); app.quit();
  }, 9000);
  const sendPos = () => { if (!win.isDestroyed()) win.webContents.send('win:pos', win.getBounds()); };
  win.on('move', sendPos); win.on('resize', sendPos);
  win.on('blur', () => { if (hinting) { hinting = false; win.webContents.send('key', { a: 'hint', on: false }); } });
  win.on('closed', () => { try { term && term.kill(); } catch {} });
}

const SHELL_URL = require('url').pathToFileURL(path.join(__dirname, 'index.html')).href;
// Only our own index.html (never page content from the web panes) may drive the terminal.
const trusted = e => e.senderFrame && e.senderFrame.url === SHELL_URL && e.sender === win.webContents;
// Personal settings stay out of the code: config.json in the profile folder (README has the shape). All optional.
//   { "local": { "name": "notes", "url": "http://my-pc.my-tailnet.ts.net:8080/" }, "root": "C:\\projects" }
const CONFIG = (() => {
  try { const c = JSON.parse(fs.readFileSync(process.env.NIGHTGLASS_CONFIG || path.join(app.getPath('userData'), 'config.json'), 'utf8')); return c && typeof c === 'object' ? c : {}; }
  catch { return {}; }
})();
// The "local" panel: a server of your own. Only a plain web address counts; anything else and the panel is left out.
const LOCAL = (() => {
  try {
    const u = new URL(CONFIG.local.url);
    if (!/^https?:$/.test(u.protocol)) return null;
    return { url: u.href, host: u.hostname.toLowerCase(), http: u.protocol === 'http:', name: String(CONFIG.local.name || 'local').slice(0, 16) };
  } catch { return null; }
})();
// "Own" servers: this machine, and the local panel's host if it speaks plain http (fine on a private network such as
// Tailscale, which encrypts the link). Pages from these may load over http, are allowed to scroll, sit on the glass,
// and keep their sign-in.
const OWN_HOSTS = new Set(['localhost', '127.0.0.1', ...(LOCAL && LOCAL.http ? [LOCAL.host] : [])]);
const isOwn = url => { try { const u = new URL(url); return u.protocol === 'http:' && OWN_HOSTS.has(u.hostname.toLowerCase()); } catch { return false; } };
const openSafe = url => { if (/^https:\/\//.test(url)) shell.openExternal(url); };

// Zoom one web pane: a step in or out (25%-500%), or 0 to reset. Chromium remembers it per site.
// YouTube lays itself out for a big window, so in its small pane everything is oversized. It starts
// zoomed out (about 70%) to fit more of the page; Ctrl+0 comes back to this rather than to 100%.
const baseZoom = wc => /^https:\/\/([^/]+\.)?youtube\.com\//.test(wc.getURL()) ? -2 : 0;
const zoom = (wc, step) => wc.setZoomLevel(step ? Math.max(-7.6, Math.min(8.8, wc.getZoomLevel() + step * 0.5)) : baseZoom(wc));

app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev, prefs, params) => {
    delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, contextIsolation: true, sandbox: true });
    // Panes may start on https, or on a server running on this machine.
    const src = params.src || 'https://';
    if (!/^https:\/\//.test(src) && !isOwn(src)) ev.preventDefault();
  });
  if (process.env.GLASS_SHOT && wc.getType() === 'webview') {   // dev: surface guest page trouble
    wc.on('console-message', (_e, lvl, msg) => lvl >= 2 && console.log('[webview]', wc.getURL().slice(0, 40), msg.slice(0, 300)));
    wc.on('did-fail-load', (_e, code, desc, url) => console.log('[webview fail]', code, desc, url));
  }
  // Shortcuts. Ctrl+Alt+0..9(split, terminal, panels) jumps between panes from anywhere; the browser-style keys only fire
  // inside a web pane, so the terminal keeps every key of its own (Ctrl+L, Ctrl+R, ...).
  wc.on('before-input-event', (ev, k) => {
    if (!win || win.isDestroyed()) return;
    const held = !!(k.control && k.alt);   // while Ctrl+Alt is down the shell shows each pane's number
    if (held !== hinting) { hinting = held; win.webContents.send('key', { a: 'hint', on: held }); }
    if (k.type !== 'keyDown') return;
    const tell = msg => { ev.preventDefault(); win.webContents.send('key', msg); };
    if (k.control && k.alt && !k.shift && /^Digit[0-9]$/.test(k.code)) return tell({ a: 'pane', n: +k.code.slice(-1) });
    if (k.control && k.alt && !k.shift && k.code === 'KeyR') return tell({ a: 'redraw' });
    if (wc.getType() !== 'webview') return;
    const ctrl = k.control && !k.alt && !k.shift, alt = k.alt && !k.control && !k.shift;
    if (ctrl && k.code === 'KeyL') tell({ a: 'addr', id: wc.id });
    else if (alt && k.code === 'ArrowLeft') { ev.preventDefault(); if (wc.canGoBack()) wc.goBack(); }
    else if (alt && k.code === 'ArrowRight') { ev.preventDefault(); if (wc.canGoForward()) wc.goForward(); }
    else if ((ctrl && k.code === 'KeyR') || (k.code === 'F5' && !k.alt)) { ev.preventDefault(); wc.reload(); }
    else if (k.control && !k.alt && /^(Equal|NumpadAdd)$/.test(k.code)) { ev.preventDefault(); zoom(wc, 1); }      // Ctrl +
    else if (k.control && !k.alt && /^(Minus|NumpadSubtract)$/.test(k.code)) { ev.preventDefault(); zoom(wc, -1); } // Ctrl -
    else if (ctrl && /^(Digit0|Numpad0)$/.test(k.code)) { ev.preventDefault(); zoom(wc, 0); }                       // Ctrl 0
  });
  // Chromium remembers zoom per site, so only step in when the site is still at plain 100%.
  if (wc.getType() === 'webview') wc.once('dom-ready', () => { if (wc.getZoomLevel() === 0 && baseZoom(wc)) wc.setZoomLevel(baseZoom(wc)); });
  if (wc.getType() === 'webview') wc.on('zoom-changed', (_e, dir) => zoom(wc, dir === 'in' ? 0.5 : -0.5));   // Ctrl + mouse wheel (fires twice per notch)
  // A web panel's own canvas is opaque by default; clear it so pages that allow it sit on the glass.
  if (wc.getType() === 'webview') { const clear = () => { try { wc.setBackgroundColor('#00000000'); } catch {} }; clear(); wc.on('dom-ready', clear); }
  // App-style pages lock page scrolling because they expect a full-size window.
  // In a small pane that strands whatever doesn't fit, so let pages from our own servers scroll.
  if (wc.getType() === 'webview') wc.on('dom-ready', () => {
    if (!isOwn(wc.getURL())) return;
    wc.insertCSS('html,body{overflow:auto!important}', { cssOrigin: 'user' }).catch(() => {});
    wc.insertCSS('html,body,#root,.bg-app{background:transparent!important}', { cssOrigin: 'user' }).catch(() => {});   // let the glass show through
  });
  // With no handler Electron hands a page the first Bluetooth device it finds, without asking. Hand it none.
  // A page dropped or redirected onto a panel must still be a web page: no file:, no custom schemes.
  if (wc.getType() === 'webview') wc.on('will-navigate', (ev, url) => { if (!/^https?:\/\//i.test(url)) ev.preventDefault(); });
  wc.on('select-bluetooth-device', (ev, _devices, pick) => { ev.preventDefault(); pick(''); });
  if (wc.getType() === 'webview') wc.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) wc.loadURL(url);   // links that want a new window stay in their pane
    return { action: 'deny' };
  });
});

ipcMain.on('config:get', e => { e.returnValue = trusted(e) ? { local: LOCAL && { name: LOCAL.name, url: LOCAL.url } } : null; });
ipcMain.handle('wall:get', e => !trusted(e) ? null : ({ url: wallpaperDataUrl(), bounds: win.getBounds() }));

ipcMain.on('pty:start', (e, { cols, rows }) => {
  if (!trusted(e) || term) return;
  const herdr = process.env.HERDR_BIN || 'herdr';
  // HERDR_GLASS=1 tells the profile's `herdr` wrapper to run the real TUI here, not open another window.
  term = pty.spawn(POWERSHELL || 'powershell.exe', ['-NoLogo', '-NoExit', '-Command', herdr], {
    name: 'xterm-256color', cols, rows, useConptyDll: true, cwd: process.env.USERPROFILE, env: { ...process.env, HERDR_GLASS: '1' }
  });
  term.onData(d => win && !win.isDestroyed() && win.webContents.send('pty:data', d));
  term.onExit(() => { term = null; });
});
ipcMain.on('pty:write', (e, d) => trusted(e) && term && term.write(d));
ipcMain.on('pty:resize', (e, { cols, rows }) => trusted(e) && term && term.resize(cols, rows));

// --- Files and Changes panels. Read-only, and only our own shell page may ask.
const str = v => typeof v === 'string' && v.length > 0 && v.length < 2000;
const PREVIEW_MAX = 400 * 1024;
// A path on a network share makes Windows sign in to that server with your account, which hands it your login hash.
// So the panels only touch local disks: no \\server\share paths, and no links (which can point at one).
const isNet = p => /^(\\\\|\/\/)/.test(p);
const local = p => { const full = path.resolve(p); if (isNet(full)) throw Object.assign(new Error('network paths are not opened here'), { code: 'network path' }); return full; };
async function readText(file) {
  const st = await fs.promises.lstat(file);
  if (st.isSymbolicLink()) return { note: 'This is a link; links are not followed here.' };
  if (!st.isFile()) return { error: 'not a file' };
  if (st.size > PREVIEW_MAX) return { note: `Too big to preview (${(st.size / 1048576).toFixed(1)} MB).` };
  const buf = await fs.promises.readFile(file);
  return buf.subarray(0, 8000).includes(0) ? { note: 'Not a text file.' } : { text: buf.toString('utf8') };
}
ipcMain.handle('fs:home', e => !trusted(e) ? null : (process.env.NIGHTGLASS_ROOT || (str(CONFIG.root) && fs.existsSync(CONFIG.root) ? CONFIG.root : app.getPath('home'))));
ipcMain.handle('fs:list', async (e, dir) => {
  if (!trusted(e) || !str(dir)) return { error: 'denied' };
  try {
    const full = local(dir), parent = path.dirname(full);
    const all = await fs.promises.readdir(full, { withFileTypes: true });
    const entries = all.slice(0, 3000).map(d => ({ name: d.name, dir: d.isDirectory() }))
      .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    return { dir: full, parent: parent === full ? null : parent, entries, more: all.length > 3000 };
  } catch (err) { return { error: String(err.code || err.message) }; }
});
ipcMain.handle('fs:read', async (e, file) => {
  if (!trusted(e) || !str(file)) return { error: 'denied' };
  try { return await readText(local(file)); } catch (err) { return { error: String(err.code || err.message) }; }
});
ipcMain.on('fs:reveal', (e, p) => { if (trusted(e) && str(p) && !isNet(path.resolve(p))) shell.showItemInFolder(path.resolve(p)); });

// A git repository can tell git to launch programs: hooks, fsmonitor, external diff and textconv tools, clean/smudge
// filters (including ones your own global config defines, like git-lfs), ssh/proxy commands, and fetch helpers for partial clones. Browsing a folder must never do that. So every
// call runs with an argument list (no shell), never touches the index or the network, and never enters submodules.
const GIT_SAFE = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
  '-c', 'core.hooksPath=NUL', '-c', 'diff.external=', '-c', 'core.sshCommand=', '-c', 'protocol.allow=never',
  '-c', 'submodule.recurse=false', '-c', 'diff.ignoreSubmodules=all', '-c', 'safe.bareRepository=explicit',
  // git-lfs is set up in the global config; a repo's .gitattributes could otherwise make status and diff start it
  '-c', 'filter.lfs.process=', '-c', 'filter.lfs.clean=', '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.required=false'];
const GIT_ENV = (() => {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' };
  delete env.GIT_EXTERNAL_DIFF; return env;
})();
// git is never left to find or interpret the repository on its own. We locate it and read its settings ourselves
// (below), and only then run git, naming the exact folders so it does no searching.
const gitRaw = (repo, args) => new Promise(res => !GIT ? res({ err: new Error('git not found'), out: '' })
  : execFile(GIT, ['-C', repo.root, '--git-dir=' + repo.gitdir, '--work-tree=' + repo.root, ...GIT_SAFE, ...args],
    { timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...GIT_ENV, GIT_COMMON_DIR: repo.common }, cwd: __dirname }, (err, out) => res({ err, out })));
const git = async (repo, args) => { const r = await gitRaw(repo, args); return r.err ? null : r.out; };

// The repository's own settings must all be on a short list of harmless ones (your global and system settings are
// trusted). A regex literal on purpose: built from a string, the escaped dots silently became "any character".
const SAFE_KEY = /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|autocrlf|eol|safecrlf|longpaths|precomposeunicode|quotepath)|branch\..*|remote\.[^.]+\.(url|fetch|pushurl|push|tagopt|prune)|user\.(name|email|signingkey)|pull\..*|push\..*|commit\.gpgsign|tag\.gpgsign|init\.defaultbranch|gui\..*|submodule\.[^.]+\.(url|active)|lfs\.repositoryformatversion|extensions\.worktreeconfig|merge\.(ff|conflictstyle)|rebase\..*|color\..*|advice\..*)$/i;

// Reading a repository's own bookkeeping files. Missing is fine (''); anything else we can't read whole - a link,
// a folder, something oversized, an error - throws, and the caller treats the repository as off limits.
const MAX_META = 256 * 1024;
function readMeta(file) {
  let st;
  try { st = fs.lstatSync(file); } catch (err) { if (err.code === 'ENOENT') return ''; throw err; }
  if (!st.isFile() || st.size > MAX_META) throw new Error('unreadable: ' + file);
  return fs.readFileSync(file, 'utf8');
}
// Deliberately blunt: any doubled backslash, any // that isn't part of a web address, or any file: address.
const namesNet = text => /\\\\|(^|[^:\/])\/\/|file:/im.test(text);
// A strict reader for git's config format. It accepts only the plain shapes ([section], [section "name"], key = value)
// and throws on anything cleverer (continuation lines, a key on the header line, odd quoting), so there is no gap
// between what we think a file says and what git would make of it.
function configKeys(text) {
  const keys = []; let section = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#' || line[0] === ';') continue;
    if (/\\\s*$/.test(raw)) throw new Error('continuation line');
    let m = /^\[([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)(?:\s+"([^"\\]*)")?\]$/.exec(line);
    if (m) { section = m[1].toLowerCase() + (m[2] !== undefined ? '.' + m[2] : ''); continue; }
    m = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=.*)?$/.exec(line);
    if (!m || section === null) throw new Error('unrecognised config line');
    keys.push(section + '.' + m[1].toLowerCase());
  }
  return keys;
}
function vetConfig(text) {
  if (namesNet(text)) throw new Error('network path in config');
  const bad = configKeys(text).find(k => !SAFE_KEY.test(k));
  if (bad) throw new Error('config key not on the safe list: ' + bad);
}
// Find the repository that contains dir, the way git would (walk up to the first .git), and vet it. Returns null
// when there is none; throws when there is one but it isn't plain enough to let git near it.
function findRepo(dir) {
  // Order matters: a network path must be refused before anything touches it, and a link is refused unfollowed.
  const real = p => {
    if (isNet(p)) throw new Error('network path');
    if (fs.lstatSync(p).isSymbolicLink()) throw new Error('link');
    const r = fs.realpathSync(p);
    if (isNet(r)) throw new Error('network path');
    return r;
  };
  let d = path.resolve(dir);
  if (isNet(d)) throw new Error('network path');
  for (;;) {
    const dotgit = path.join(d, '.git');
    let st = null;
    try { st = fs.lstatSync(dotgit); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    if (st) {
      let gitdir = dotgit;
      if (st.isFile()) {   // a linked worktree: a one-line file naming the real folder
        const m = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(readMeta(dotgit));
        if (!m) throw new Error('unrecognised .git file');
        gitdir = path.resolve(d, m[1].trim());
      } else if (!st.isDirectory()) throw new Error('.git is a link');
      gitdir = real(gitdir);
      // git strips only the trailing newline from commondir, so anything else odd (spaces, control or non-ASCII
      // characters, an empty file) could mean one folder to us and another to git: refuse it.
      const cdFile = path.join(gitdir, 'commondir'); let hasCd = true;
      try { fs.lstatSync(cdFile); } catch (err) { if (err.code !== 'ENOENT') throw err; hasCd = false; }   // lstat: never follows a link
      const cd = hasCd ? readMeta(cdFile).replace(/[\r\n]+$/, '') : '';
      if (hasCd && !/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(cd)) throw new Error('unrecognised commondir');
      const common = cd ? real(path.resolve(gitdir, cd)) : gitdir;
      const plain = (p, dir) => { const t = fs.lstatSync(p); if (t.isSymbolicLink() || (dir ? !t.isDirectory() : !t.isFile())) throw new Error('not a complete repository'); };
      plain(path.join(gitdir, 'HEAD'), false); plain(path.join(common, 'objects'), true); plain(path.join(common, 'refs'), true);
      for (const [base, name] of [[gitdir, 'index'], [common, 'packed-refs'], [common, path.join('objects', 'info')], [common, path.join('objects', 'pack')]]) {
        let t = null; try { t = fs.lstatSync(path.join(base, name)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
        if (t && t.isSymbolicLink()) throw new Error('link inside the repository');
      }
      if (readMeta(path.join(common, 'objects', 'info', 'alternates')).trim()) throw new Error('borrows another object store');
      vetConfig(readMeta(path.join(common, 'config')));
      vetConfig(readMeta(path.join(gitdir, 'config.worktree')));
      return { root: real(d), gitdir, common };
    }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}
// Second opinion from git itself, now that it is safe to ask: every setting it would apply that comes from the
// repository must be on the same list. Any error counts as a no.
async function runsPrograms(repo) {
  const { err, out } = await gitRaw(repo, ['config', '--show-scope', '--list']);
  if (err) return true;
  return out.split('\n').some(line => {
    const m = /^(local|worktree)\t([^=\n]+)/.exec(line);
    return m && !SAFE_KEY.test(m[2]);
  });
}
// Listing new (untracked) files makes git look inside any folder that has its own .git, and those were not vetted.
// So look first, without following links; if there is one, or a link, or the tree is too big to check, git is not run.
const nestedSeen = new Map();
// The one nested .git that is fine: a worktree of this same repository (agents create those under .claude/worktrees).
// It is a one-line file pointing back into this repository's own, already vetted, worktrees folder.
function ownWorktree(dotgit, repo) {
  try {
    // read the pointer as git does: no leading space, printable ASCII only
    const m = /^gitdir: ([\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?)\r?\n?$/.exec(readMeta(dotgit));
    if (!m || /^[A-Za-z]:(?![\\/])/.test(m[1])) return false;   // "C:folder" (no slash) resolves differently in git
    const target = path.resolve(path.dirname(dotgit), m[1]);
    if (isNet(target)) return false;
    const rel = path.relative(path.join(repo.common, 'worktrees').toLowerCase(), target.toLowerCase());
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || /[\\/]/.test(rel)) return false;
    const wts = fs.lstatSync(path.join(repo.common, 'worktrees'));   // the folder in between must be a real folder too
    if (wts.isSymbolicLink() || !wts.isDirectory()) return false;
    // everything git will open in that worktree's folder must be a real file, and say what a real worktree says
    const kind = name => { try { const t = fs.lstatSync(name ? path.join(target, name) : target); return t.isSymbolicLink() ? 'link' : t.isDirectory() ? 'dir' : t.isFile() ? 'file' : 'other'; } catch (err) { if (err.code === 'ENOENT') return 'none'; throw err; } };
    if (kind('') !== 'dir' || kind('commondir') !== 'file' || kind('gitdir') !== 'file' || kind('HEAD') !== 'file') return false;
    if (!['file', 'none'].includes(kind('config.worktree')) || !['file', 'none'].includes(kind('index'))) return false;
    if (readMeta(path.join(target, 'commondir')).replace(/[\r\n]+$/, '') !== '../..') return false;
    if (namesNet(readMeta(path.join(target, 'HEAD')))) return false;
    vetConfig(readMeta(path.join(target, 'config.worktree')));
    // and it must point back at this very .git file
    const back = readMeta(path.join(target, 'gitdir')).replace(/[\r\n]+$/, '');
    if (!/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(back) || isNet(back)) return false;
    return path.resolve(back).toLowerCase() === path.resolve(dotgit).toLowerCase();
  } catch { return false; }
}
async function hasNestedRepo(repo) {
  const root = repo.root;
  const hit = nestedSeen.get(root);
  if (hit && Date.now() - hit.at < 60000) return true;   // only a yes is remembered; a no is re-checked every time
  // bounded in entries and in time: a huge or slow tree is refused rather than scanned for minutes every refresh
  let budget = 40000, found = false; const todo = [root], deadline = Date.now() + 2500;
  while (todo.length && !found && budget > 0 && Date.now() < deadline) {
    const dir = todo.pop(); let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { found = true; break; }
    for (const ent of entries) {
      budget--;
      if (ent.name.toLowerCase() === '.git') {
        if (dir !== root && !(ent.isFile() && ownWorktree(path.join(dir, ent.name), repo))) { found = true; break; }
        continue;
      }
      if (ent.isSymbolicLink()) { found = true; break; }   // links and junctions: git may follow what we did not
      if (ent.isDirectory()) todo.push(path.join(dir, ent.name));
    }
  }
  const ranOutOfTime = !found && budget > 0 && todo.length > 0;   // slow disk: say no for now, but look again next refresh
  found = found || budget <= 0 || ranOutOfTime;
  if (found && !ranOutOfTime) nestedSeen.set(root, { at: Date.now() }); else nestedSeen.delete(root);
  return found;
}
// git looks up every path recorded in the repository's index file. One that leaves the project (a .. step, an
// absolute path, a drive, a share) would be followed, so list them first (this reads the index only) and refuse.
const badIndexPath = p => !!p && (/^[\\/]/.test(p) || /[\\:]/.test(p) || p.split('/').includes('..'));
async function unsafeIndex(repo) {
  const out = await git(repo, ['ls-files', '-z']);
  return out === null || out.split('\0').some(badIndexPath);
}
ipcMain.handle('git:status', async (e, dir) => {
  if (!trusted(e) || !str(dir)) return { error: 'denied' };
  let repo;
  try { repo = findRepo(dir); } catch { return { blocked: true, root: path.resolve(dir) }; }
  if (!repo) return { none: true };
  if (await runsPrograms(repo)) return { blocked: true, root: repo.root };
  if (await hasNestedRepo(repo) || await unsafeIndex(repo)) return { blocked: true, root: repo.root };
  const parts = ((await git(repo, ['status', '--porcelain=v1', '-b', '-z', '-uall', '--ignore-submodules=all'])) || '').split('\0').filter(Boolean);
  const branch = parts[0] && parts[0].startsWith('## ') ? parts.shift().slice(3) : '';
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    files.push({ code: parts[i].slice(0, 2), path: parts[i].slice(3) });
    if (/[RC]/.test(parts[i].slice(0, 2))) i++;   // renames and copies carry the old name as an extra field
  }
  return { root: repo.root, branch, files: files.slice(0, 500), more: files.length > 500 };
});
ipcMain.handle('git:diff', async (e, root, file, code) => {
  if (!trusted(e) || !str(root) || !str(file)) return { error: 'denied' };
  try {
    const repo = findRepo(root);
    if (!repo || repo.root.toLowerCase() !== fs.realpathSync(path.resolve(root)).toLowerCase()) return { error: 'not a repository' };
    if (await runsPrograms(repo) || await hasNestedRepo(repo) || await unsafeIndex(repo)) return { error: 'this repository is not read here' };
    if (code === '??') {   // brand-new file: git has no diff for it, so show it as all-added
      const full = path.resolve(repo.root, file), rel = path.relative(repo.root, full);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { error: 'outside the repository' };
      const r = await readText(full);
      return r.text != null ? { text: r.text.split('\n').map(l => '+' + l).join('\n') } : r;
    }
    let out = await git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--no-color', 'HEAD', '--', file]);
    if (out === null) out = await git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--no-color', '--cached', '--', file]);   // repo with no commits yet
    return { text: (out || '').slice(0, 400000) || 'No text changes to show (binary file, or a mode change only).' };
  } catch (err) { return { error: 'this repository is not read here' }; }
});

// --- Phone panel. Windows Phone Link is a desktop app, so it can't be loaded into a panel; phone.ps1 moves its real
// window to sit over the panel instead. The page says where the panel's body is (or null when it is put away); this
// turns that into screen pixels and keeps the two together as the Nightglass window moves, hides and comes back.
let phoneRect = null, phoneProc = null;
function phoneSay(line) {
  if (!POWERSHELL) return;
  if (!phoneProc) {
    if (line === 'hide') return;   // never started, so there is nothing to put away
    phoneProc = require('child_process').spawn(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'phone.ps1')],
      { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], cwd: __dirname });
    const mine = phoneProc;
    const gone = () => { if (phoneProc === mine) phoneProc = null; };
    mine.on('exit', gone); mine.on('error', gone); mine.stdin.on('error', gone);
  }
  try { phoneProc.stdin.write(line + '\n'); } catch {}
}
function placePhone() {
  if (!phoneRect || !win || win.isDestroyed() || win.isMinimized()) return;
  const { screen } = require('electron'), b = win.getContentBounds();
  const r = screen.dipToScreenRect(win, { x: Math.round(b.x + phoneRect.x), y: Math.round(b.y + phoneRect.y), width: Math.round(phoneRect.w), height: Math.round(phoneRect.h) });
  phoneSay(`place ${r.x} ${r.y} ${r.width} ${r.height}`);
}
ipcMain.on('phone:place', (e, r) => {
  if (!trusted(e)) return;
  const ok = r && [r.x, r.y, r.w, r.h].every(n => Number.isFinite(n) && Math.abs(n) < 20000) && r.w >= 120 && r.h >= 120;
  phoneRect = ok ? { x: r.x, y: r.y, w: r.w, h: r.h } : null;
  if (phoneRect) placePhone(); else phoneSay('hide');
});
function followPhone() {
  win.on('move', placePhone); win.on('resize', placePhone); win.on('restore', placePhone);
  win.on('focus', placePhone);   // clicking Nightglass raises it over Phone Link; lift Phone Link back on top
  win.on('minimize', () => phoneSay('hide'));
  win.on('closed', () => { phoneRect = null; phoneSay('hide'); try { phoneProc && phoneProc.stdin.end(); } catch {} });
}

ipcMain.on('win:ctl', (e, a) => {
  if (!trusted(e)) return;
  if (a === 'min') win.minimize();
  else if (a === 'max') win.isMaximized() ? win.unmaximize() : win.maximize();
  else if (a === 'close') win.close();
});
ipcMain.on('open:external', (e, url) => trusted(e) && openSafe(url));

// Electron says yes to every permission prompt by default. The web panes browse arbitrary sites,
// so they get no camera, mic, location, notifications etc. - only what video and copy buttons need.
// Fullscreen is for YouTube only: Electron shows no "press Esc" notice, so any other page could go fullscreen and
// draw a fake copy of this window to type into.
const isYouTube = url => /^https:\/\/([^/]+\.)?youtube\.com(\/|$)/.test(url || '');
// Both the page asking and the page the panel is on must be YouTube, so an embedded frame can't borrow the right.
const allowed = (perm, url, top) => perm === 'fullscreen' ? isYouTube(url) && isYouTube(top) : perm === 'clipboard-sanitized-write';
function lockDownWebPanes() {
  const s = session.fromPartition('persist:yt');
  s.setPermissionRequestHandler((wc, perm, cb, details) => cb(!!wc && allowed(perm, details && details.requestingUrl, wc.getURL())));
  s.setPermissionCheckHandler((wc, perm, origin) => !!wc && allowed(perm, origin, wc.getURL()));
}

// Sign-ins (your own server, Google, TikTok) live in this session's cookie file. Chromium writes it lazily, so a crash or
// a forced close shortly after signing in loses the sign-in. Write it out as soon as it changes, and again on quit.
function keepSignIns() {
  const s = session.fromPartition('persist:yt');
  let timer;
  const flush = () => { clearTimeout(timer); timer = setTimeout(() => s.cookies.flushStore().catch(() => {}), 400); };
  s.cookies.on('changed', (_e, c, _cause, removed) => {
    // One of our own servers' sign-in cookie with no expiry would vanish when the app closes; keep it for 30 days instead.
    if (!removed && c.session && OWN_HOSTS.has((c.domain || '').toLowerCase())) {
      s.cookies.set({ url: (c.secure ? 'https://' : 'http://') + c.domain + (c.path || '/'), name: c.name, value: c.value, path: c.path, httpOnly: c.httpOnly, secure: c.secure,
        sameSite: c.sameSite, expirationDate: Date.now() / 1000 + 30 * 86400 }).catch(() => {});
    }
    flush();
  });
  let flushed = false;
  app.on('before-quit', e => {
    if (flushed) return;
    e.preventDefault();
    Promise.race([s.cookies.flushStore(), new Promise(r => setTimeout(r, 1500))]).catch(() => {}).finally(() => { flushed = true; app.quit(); });
  });
}

// One Nightglass per profile: a second copy would fight the first over the sign-in file. Starting it again (the herdr
// plugin's "Open Nightglass", the `herdr` wrapper) brings the window that is already open to the front instead.
const FIRST = app.requestSingleInstanceLock();
if (!FIRST) app.quit();
app.on('second-instance', () => { if (!win || win.isDestroyed()) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); });

app.whenReady().then(() => { if (!FIRST) return; lockDownWebPanes(); keepSignIns(); createWindow(); followPhone(); followWallpaper(); });
app.on('window-all-closed', () => app.quit());
