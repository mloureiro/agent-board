const lineOf = (name: string): RegExp => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);

export function setEnvValue(text: string, name: string, value: string | null): string {
  const matches = lineOf(name);
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const first = lines.findIndex((line) => matches.test(line));
  const kept = lines.filter((line) => !matches.test(line));
  if (value !== null) kept.splice(first === -1 ? kept.length : first, 0, `${name}=${value}`);
  return kept.length === 0 ? '' : `${kept.join('\n')}\n`;
}
