// npm test: Dice Workstation's tests (test_dice.py), with this computer's Python.
const { spawnSync } = require('child_process');
const path = require('path');
const tries = process.platform === 'win32' ? [['py', ['-3']], ['python', []]] : [['python3', []], ['python', []]];
for (const [cmd, pre] of tries) {
  const r = spawnSync(cmd, [...pre, path.join(__dirname, 'test_dice.py')], { stdio: 'inherit' });
  if (r.error && r.error.code === 'ENOENT') continue;
  process.exit(r.status === null ? 1 : r.status);
}
console.error('  No Python here to run the tests with.');
process.exit(1);
