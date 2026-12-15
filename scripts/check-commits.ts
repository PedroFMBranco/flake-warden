import { execFileSync } from 'node:child_process';
import { subjectProblem } from './commit-subject.ts';

const range = process.argv[2] ?? 'origin/main..HEAD';
const log = execFileSync('git', ['log', '--format=%h %s', range], { encoding: 'utf8' });

const problems = log
  .split('\n')
  .filter(Boolean)
  .flatMap((line) => {
    const [sha, ...rest] = line.split(' ');
    const subject = rest.join(' ');
    const problem = subjectProblem(subject);
    return problem ? [`${sha} ${subject}\n  ${problem}`] : [];
  });

if (problems.length > 0) {
  console.error(`Commit subjects in ${range} that break the format (see CONTRIBUTING.md):\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`Commit subjects in ${range} follow the format`);
