export const types = ['feat', 'fix', 'docs', 'test', 'refactor', 'perf', 'style', 'build', 'ci', 'chore', 'revert'];
export const maxLength = 72;

const conventional = new RegExp(`^(${types.join('|')})(\\([a-z0-9-]+\\))?!?: \\S`);
// GitHub writes these itself when a pull request is merged or reverted from its page.
const generated = /^(Merge (pull request|branch) |Revert ")/;

export function subjectProblem(subject: string): string | undefined {
  if (generated.test(subject)) return undefined;
  if (!conventional.test(subject)) return `not type(scope): summary, with type one of ${types.join(', ')}`;
  if (subject.length > maxLength) return `${subject.length} characters, over ${maxLength}`;
  return undefined;
}
