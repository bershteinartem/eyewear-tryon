// Builds dist/eyewear-tryon-wp.zip: the WordPress plugin with the widget bundled inside.
import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
if (!existsSync('dist/widget/eyewear-tryon.js')) {
  console.error('Run `npm run build` first');
  process.exit(1);
}
const stage = 'dist/wp/eyewear-tryon';
rmSync('dist/wp', { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync('wp-plugin/eyewear-tryon', stage, { recursive: true });
cpSync('dist/widget', `${stage}/widget`, { recursive: true });
rmSync('dist/eyewear-tryon-wp.zip', { force: true });
execFileSync('zip', ['-qr', '../eyewear-tryon-wp.zip', 'eyewear-tryon'], { cwd: 'dist/wp' });
console.log('dist/eyewear-tryon-wp.zip');
