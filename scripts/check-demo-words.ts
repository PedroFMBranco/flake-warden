import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The eval only means something if nothing in demo/ names its planted causes.
const banned = /flak|race|random|missing.?await|order.?depend|shared.?state|unmocked/i;

const hits = readdirSync('demo', { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .flatMap((entry) => {
    const path = join(entry.parentPath, entry.name);
    const lines = `${path}\n${readFileSync(path, 'utf8')}`.split('\n');
    return lines.flatMap((line, i) => (banned.test(line) ? [`${path}:${i}: ${line.trim()}`] : []));
  });

if (hits.length > 0) {
  console.error(`demo/ names a planted cause:\n${hits.join('\n')}`);
  process.exit(1);
}
console.log('demo/ is clean');
