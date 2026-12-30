import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT_DIR } from '../../scripts/lib/common.mjs';

const KNOWLEDGE_DIRS = ['data/cards', 'data/lexicon', 'data/ai-prompts', 'data/methods/v1'];
const KNOWLEDGE_SPEC = 'docs/spec/00-overview.md';

export function createCommittedCopy(t = null, {
  sourceRoot = ROOT_DIR,
  tmpDir = resolve(ROOT_DIR, '_tmp'),
  prefix = 'committed-copy-',
  includeScripts = false,
} = {}) {
  mkdirSync(tmpDir, { recursive: true });
  const base = mkdtempSync(join(tmpDir, prefix));
  const cleanup = () => rmSync(base, { recursive: true, force: true });
  if (t && typeof t.after === 'function') {
    t.after(cleanup);
  }

  try {
    const root = join(base, 'repo');
    const cache = join(base, 'cache');
    const home = join(base, 'home');
    mkdirSync(root, { recursive: true });
    mkdirSync(home, { recursive: true });

    for (const dir of KNOWLEDGE_DIRS) {
      cpSync(join(sourceRoot, dir), join(root, dir), { recursive: true });
    }
    cpSync(join(sourceRoot, KNOWLEDGE_SPEC), join(root, KNOWLEDGE_SPEC));

    if (includeScripts) {
      cpSync(join(sourceRoot, 'package.json'), join(root, 'package.json'));
      cpSync(join(sourceRoot, 'scripts'), join(root, 'scripts'), { recursive: true });
    }

    const git = (...args) => execFileSync('git', [
      '-c', 'core.autocrlf=false',
      '-c', 'core.compression=0',
      '-c', 'core.looseCompression=0',
      '-c', 'core.fsync=none',
      ...args,
    ], { cwd: root, encoding: 'utf8' });
    git('init', '-q');
    git('add', 'data', 'docs');
    git(
      '-c', 'user.name=Fixture',
      '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgsign=false',
      'commit', '-qm', 'committed workspace copy',
    );

    return { base, root, cache, home, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}
