// Updating Chrome Bridge from the popup. The hub runs from the git checkout the user cloned, so an update is a fast-forward
// `git pull` of that checkout, plus `npm install` in server/ when the server's dependencies changed. The extension then
// reloads itself from the same folder; the server's new code runs when the agent sessions restart.
//
// It refuses rather than guess: no git checkout, a branch other than the one being followed, or local changes to tracked
// files (a pull could overwrite or conflict with them) all come back as a reason the popup shows.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
const BRANCH = 'main';

function run(cmd, args, cwd, timeout = 60000) {
  return new Promise((resolve, reject) => {
    // npm is a .cmd script on Windows, which needs a shell to start.
    const shell = process.platform === 'win32' && cmd === 'npm';
    execFile(cmd, args, { cwd, timeout, shell, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().split('\n').slice(-3).join(' ')));
      else resolve(stdout.trim());
    });
  });
}
const git = (args, root, timeout) => run('git', args, root, timeout);
const versionIn = (json) => { try { return JSON.parse(json).version || null; } catch { return null; } };

/** What is installed and what is on GitHub. Never changes any file. */
export async function checkUpdate(root = ROOT) {
  const current = versionIn(fs.readFileSync(path.join(root, 'extension', 'manifest.json'), 'utf8'));
  if (!fs.existsSync(path.join(root, '.git'))) return { supported: false, current, reason: 'This copy of Chrome Bridge is not a git clone, so it can\'t update itself. Download the new version by hand.' };
  const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'], root);
  await git(['fetch', '--quiet', 'origin', BRANCH], root, 30000);
  const behind = Number(await git(['rev-list', '--count', `HEAD..origin/${BRANCH}`], root)) || 0;
  const latest = versionIn(await git(['show', `origin/${BRANCH}:extension/manifest.json`], root).catch(() => '')) || current;
  const dirty = (await git(['status', '--porcelain', '--untracked-files=no'], root)) !== '';
  let reason = '';
  if (branch !== BRANCH) reason = `This copy is on the branch "${branch}", not ${BRANCH}. Update it by hand.`;
  else if (dirty) reason = 'This copy has local changes to its files. Update it by hand with git pull.';
  return { supported: true, current, latest, behind, branch, dirty, reason, checkedAt: Date.now() };
}

/** Fast-forwards the checkout to GitHub's main and reinstalls the server's packages if they changed. */
export async function runUpdate(root = ROOT) {
  const info = await checkUpdate(root);
  if (!info.supported || info.reason) throw new Error(info.reason);
  if (!info.behind) return { ...info, updated: false };
  const from = await git(['rev-parse', 'HEAD'], root);
  await git(['merge', '--ff-only', '--quiet', `origin/${BRANCH}`], root);
  const to = await git(['rev-parse', 'HEAD'], root);
  const changed = await git(['diff', '--name-only', from, to, '--', 'server/package.json', 'server/package-lock.json'], root);
  let reinstalled = false;
  if (changed) { await run('npm', ['install', '--no-audit', '--no-fund'], path.join(root, 'server'), 300000); reinstalled = true; }
  const version = versionIn(fs.readFileSync(path.join(root, 'extension', 'manifest.json'), 'utf8'));
  return { ...info, updated: true, from, to, version, reinstalled };
}
