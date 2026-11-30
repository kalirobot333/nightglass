// Files and Changes panels: a read-only look at the disk and at git, pulled up from the title bar.
// Changes follows Files: it shows the git repository that contains the folder Files is looking at.
(() => {
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
  const trim = p => p.replace(/[\\/]+$/, '');
  const base = p => trim(p).split(/[\\/]/).pop() || p;
  const join = (dir, name) => trim(dir) + '\\' + name;
  const select = (list, li) => { list.querySelectorAll('.sel').forEach(n => n.classList.remove('sel')); if (li) li.classList.add('sel'); };

  // ---- files
  const fPane = $('#files-pane'), fList = $('#files-list'), fPath = $('#files-path');
  const fView = $('#files-view'), fName = $('#files-name'), fText = $('#files-text');
  let cwd = null, picked = null;

  function crumbs(dir) {
    const parts = trim(dir).split(/[\\/]/);
    const nodes = [];
    parts.forEach((part, i) => {
      if (i) nodes.push(el('i', null, '\u203A'));
      const b = el('button', null, part);
      const target = parts.slice(0, i + 1).join('\\') + (i ? '' : '\\');   // "C:" alone means "C:\"
      b.onclick = () => openDir(target);
      nodes.push(b);
    });
    fPath.replaceChildren(...nodes);
    fPath.scrollLeft = fPath.scrollWidth;   // keep the folder you're in visible
  }
  function row(name, isDir, full) {
    const li = el('li', isDir ? 'dir' : 'file');
    li.append(el('span', 'ic', isDir ? '\u25B8' : '\u00B7'), el('span', 'nm', name));
    li.title = full;
    li.onclick = () => isDir ? openDir(full) : preview(full, li);
    return li;
  }
  async function openDir(dir) {
    const r = await glass.fsList(dir);
    if (r.error) {
      if (!cwd) { const home = await glass.fsHome(); if (home && home !== dir) return openDir(home); }
      fList.replaceChildren(el('li', 'empty', `Can't open ${dir} (${r.error}).`));
      return;
    }
    cwd = r.dir; picked = null; set('filesDir', cwd);
    crumbs(cwd); fView.hidden = true;
    const rows = [];
    if (r.parent) rows.push(row('..', true, r.parent));
    r.entries.forEach(e => rows.push(row(e.name, e.dir, join(r.dir, e.name))));
    if (!r.entries.length) rows.push(el('li', 'empty', 'Empty folder.'));
    if (r.more) rows.push(el('li', 'empty', 'Showing the first 3000 items.'));
    fList.replaceChildren(...rows); fList.scrollTop = 0;
  }
  async function preview(full, li) {
    picked = full; select(fList, li);
    fName.textContent = base(full); fText.textContent = 'Loading\u2026'; fView.hidden = false;
    const r = await glass.fsRead(full);
    if (picked !== full) return;   // clicked something else meanwhile
    fText.textContent = r.text != null ? (r.text || '(empty file)') : (r.note || `Can't read it (${r.error}).`);
    fText.scrollTop = 0;
  }
  $('#files-reveal').onclick = () => glass.fsReveal(picked || cwd);
  $('#files-view-close').onclick = () => { fView.hidden = true; picked = null; select(fList, null); };
  fPane.addEventListener('pop:show', async () => openDir(cwd || get('filesDir') || await glass.fsHome()));

  // ---- changes
  const cPane = $('#changes-pane'), cList = $('#changes-list'), cInfo = $('#changes-info');
  const cView = $('#changes-view'), cName = $('#changes-name'), cDiff = $('#changes-diff');
  let repo = null, chosen = null, shown = '', timer = null;

  const lineClass = l => l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') || l.startsWith('index ') ? 'meta'
    : l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : l.startsWith('@@') ? 'hunk' : '';
  async function showDiff(f, li) {
    chosen = f.path; select(cList, li);
    cName.textContent = f.path; cDiff.replaceChildren(el('span', 'meta', 'Loading\u2026')); cView.hidden = false;
    const r = await glass.gitDiff(repo, f.path, f.code);
    if (chosen !== f.path) return;
    const lines = (r.text || r.note || `Can't show it (${r.error}).`).split('\n');
    const nodes = lines.slice(0, 4000).map(l => el('span', lineClass(l), l || ' '));
    if (lines.length > 4000) nodes.push(el('span', 'meta', `\u2026 ${lines.length - 4000} more lines`));
    cDiff.replaceChildren(...nodes); cDiff.scrollTop = 0;
  }
  async function refreshChanges(force) {
    const dir = cwd || get('filesDir') || await glass.fsHome();
    let r = await glass.gitStatus(dir);
    if (r.none && get('lastRepo')) r = await glass.gitStatus(get('lastRepo'));   // not in a repo: stay on the last one
    const sig = JSON.stringify(r);
    if (!force && sig === shown) return;   // nothing new: leave the list (and your scroll) alone
    shown = sig;
    if (r.none || r.error || r.blocked) {
      repo = null; chosen = null; cInfo.textContent = r.blocked ? base(r.root) : 'no repository'; cView.hidden = true;
      cList.replaceChildren(el('li', 'empty', r.blocked
        ? `${r.root} isn't a plain enough project to read safely here (unusual git settings, another repository or links inside it, or too many files to check), so its changes aren't shown. Use git in the terminal for this one.`
        : `${dir} isn't inside a git repository. Open FILES and step into a project folder.`));
      return;
    }
    repo = r.root; set('lastRepo', repo);
    cInfo.textContent = `${base(r.root)}  \u00B7  ${r.branch}`; cInfo.title = r.root;
    const rows = r.files.map(f => {
      const li = el('li', 'file' + (f.path === chosen ? ' sel' : ''));
      li.append(el('span', 'code', f.code.trim() || '?'), el('span', 'nm', f.path));
      li.title = f.path; li.onclick = () => showDiff(f, li);
      return li;
    });
    if (!rows.length) rows.push(el('li', 'empty', 'Nothing changed. Suspiciously tidy.'));
    if (r.more) rows.push(el('li', 'empty', 'Showing the first 500 changes.'));
    cList.replaceChildren(...rows);
    if (chosen && !r.files.some(f => f.path === chosen)) { chosen = null; cView.hidden = true; }
  }
  $('#changes-refresh').onclick = () => refreshChanges(true);
  $('#changes-view-close').onclick = () => { cView.hidden = true; chosen = null; select(cList, null); };
  cPane.addEventListener('pop:show', () => {
    refreshChanges(true);
    clearInterval(timer);
    timer = setInterval(() => cPane.hidden ? clearInterval(timer) : refreshChanges(false), 5000);   // live while open
  });
})();
