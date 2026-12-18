// The report page of the popup's "Check this page". The check runs in background.js; this page only shows
// storage.session.qa: { state: running | done | error, step, url, tabId, report, error }.
import { SIZES, onSizes, reportText } from './qa-report.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
let qa = null;

function row(p, sizes) {
  const i = p.text.indexOf(': '); // "Request failed: GET 404 …" reads better with its start in bold
  const body = i > 0 && i < 60 ? [el('b', { textContent: p.text.slice(0, i) }), p.text.slice(i)] : [p.text];
  return el('li', {}, el('p', {}, ...body), el('span', { textContent: onSizes(p.on, sizes).replace(/^./, (c) => c.toUpperCase()) }));
}

function render() {
  const running = qa?.state === 'running';
  const r = qa?.state === 'done' ? qa.report : null;
  const head = $('head');
  head.className = r ? (r.problems.length ? 'bad' : 'ok') : qa?.state === 'error' ? 'bad' : '';
  head.textContent = !qa ? 'No check yet' : running ? `Checking ${SIZES[qa.step]?.label.toLowerCase() || 'the page'}…`
    : !r ? 'The check did not finish' : r.problems.length ? `${r.problems.length} problem${r.problems.length === 1 ? '' : 's'} found` : 'No problems found';
  $('url').textContent = qa?.url || '';
  if (/^https?:/i.test(qa?.url || '')) $('url').href = qa.url;
  $('again').disabled = running || !qa;
  $('copy').hidden = !r;

  const keys = r ? r.sizes.map((x) => x.key) : Object.keys(SIZES);
  $('shots').hidden = !qa || qa.state === 'error';
  $('shots').replaceChildren(...keys.map((key) => {
    const z = SIZES[key];
    const got = r?.sizes.find((x) => x.key === key);
    const scr = el('span', { className: 'scr' });
    scr.style.aspectRatio = `${z.width} / ${z.height}`;
    if (got?.image) scr.append(el('img', { src: `data:${got.image.mime};base64,${got.image.data}`, alt: `The page at ${z.label.toLowerCase()} size` }));
    const n = r ? r.problems.filter((p) => p.on.includes(key)).length : null;
    const cap = el('figcaption', {}, el('span', {}, el('b', { textContent: z.label }), ` ${z.width}`));
    if (n != null) cap.append(el('span', { className: `n${n ? '' : ' zero'}`, textContent: n ? `${n} problem${n === 1 ? '' : 's'}` : 'Clean' }));
    return el('figure', { className: `${key}${running && qa.step === key ? ' wait' : ''}` }, scr, cap);
  }));

  $('problems').hidden = !r?.problems.length;
  $('problems').replaceChildren(...(r?.problems || []).map((p) => row(p, keys)));
  $('notes').hidden = !r?.notes.length;
  if (r?.notes.length) {
    $('notes').querySelector('summary').textContent = `${r.notes.length} smaller note${r.notes.length === 1 ? '' : 's'}`;
    $('notes').querySelector('ul').replaceChildren(...r.notes.map((p) => row(p, keys)));
  }
  $('foot').textContent = qa?.state === 'error' ? qa.error
    : !qa ? 'Open a page, then press Check in the Chrome Bridge popup.'
    : r ? 'The check opens the page and scrolls it. It does not click, type or sign in, so test forms and buttons separately.' : '';
}

$('again').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: 'qa-run', tabId: qa.tabId, url: qa.url });
  if (!r?.ok) $('foot').textContent = r?.error || 'Could not start the check.';
};
$('copy').onclick = async () => {
  await navigator.clipboard.writeText(reportText(qa.report));
  $('copy').textContent = 'Copied';
  setTimeout(() => { $('copy').textContent = 'Copy for your agent'; }, 1500);
};
chrome.storage.session.onChanged.addListener((c) => { if (c.qa) { qa = c.qa.newValue; render(); } });
qa = (await chrome.storage.session.get('qa')).qa || null;
render();
