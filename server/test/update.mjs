// The popup's Update button: server/src/update.js against throwaway git repos (a bare "GitHub" and a user's clone).
// No network. Run: node test/update.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkUpdate, runUpdate } from '../src/update.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n        ${e.message}`); }
};
const assert = (c, m) => { if (!c) throw new Error(m); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-update-'));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();
const write = (root, f, v) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), v); };
const manifest = (v) => JSON.stringify({ name: 'Chrome Bridge', version: v }, null, 2);

// "GitHub": a bare repo with main, filled from an author's working copy.
const origin = path.join(tmp, 'origin.git'), author = path.join(tmp, 'author'), user = path.join(tmp, 'user');
git(tmp, 'init', '--bare', '-b', 'main', origin);
git(tmp, 'clone', '-q', origin, author);
for (const r of [author]) { git(r, 'config', 'user.email', 't@t'); git(r, 'config', 'user.name', 't'); }
write(author, 'extension/manifest.json', manifest('0.15.0'));
write(author, 'server/package.json', '{"name":"x"}');
git(author, 'add', '.'); git(author, 'commit', '-qm', 'one'); git(author, 'push', '-q', 'origin', 'main');
git(tmp, 'clone', '-q', origin, user);

await check('up to date: nothing behind, same version', async () => {
  const u = await checkUpdate(user);
  assert(u.supported && u.behind === 0 && u.current === '0.15.0' && u.latest === '0.15.0' && !u.reason, JSON.stringify(u));
});

write(author, 'extension/manifest.json', manifest('0.16.0'));
write(author, 'README.md', 'new');
git(author, 'commit', '-qam', 'two'); git(author, 'add', '.'); git(author, 'commit', '-qm', 'three'); git(author, 'push', '-q', 'origin', 'main');

await check('a newer version on GitHub is found without changing any file', async () => {
  const u = await checkUpdate(user);
  assert(u.behind === 2 && u.latest === '0.16.0' && u.current === '0.15.0' && !u.reason, JSON.stringify(u));
  assert(JSON.parse(fs.readFileSync(path.join(user, 'extension/manifest.json'), 'utf8')).version === '0.15.0', 'the check changed a file');
});

await check('local changes block the update, with a reason', async () => {
  write(user, 'extension/manifest.json', manifest('0.15.0-mine'));
  const u = await checkUpdate(user);
  assert(u.dirty && /local changes/.test(u.reason), JSON.stringify(u));
  let err = '';
  try { await runUpdate(user); } catch (e) { err = e.message; }
  assert(/local changes/.test(err), `runUpdate went ahead: ${err}`);
  git(user, 'checkout', '--', '.');
});

await check('another branch blocks the update', async () => {
  git(user, 'checkout', '-qb', 'mine');
  const u = await checkUpdate(user);
  assert(/branch "mine"/.test(u.reason), JSON.stringify(u));
  git(user, 'checkout', '-q', 'main');
});

await check('update fast-forwards to the new version; packages unchanged, so no npm install', async () => {
  const r = await runUpdate(user);
  assert(r.updated && r.version === '0.16.0' && r.reinstalled === false, JSON.stringify(r));
  assert(fs.readFileSync(path.join(user, 'README.md'), 'utf8') === 'new', 'files not updated');
  const again = await checkUpdate(user);
  assert(again.behind === 0, JSON.stringify(again));
});

await check('a folder that is not a git clone says so', async () => {
  const plain = path.join(tmp, 'plain');
  write(plain, 'extension/manifest.json', manifest('0.15.0'));
  const u = await checkUpdate(plain);
  assert(!u.supported && /not a git clone/.test(u.reason), JSON.stringify(u));
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
