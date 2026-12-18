// One QA report as plain text: what the agent gets from qa_check, and what "Copy report" copies.
export const SIZES = {
  desktop: { label: 'Desktop', width: 1440, height: 900, scale: 0.5 },
  tablet: { label: 'Tablet', width: 820, height: 1180, scale: 0.5 },
  phone: { label: 'Phone', width: 390, height: 844, scale: 1 },
};
export const onSizes = (on, sizes) => (on.length === sizes.length && sizes.length > 1 ? 'every size' : on.map((k) => SIZES[k].label.toLowerCase()).join(' and '));

export function reportText(r) {
  const sizes = r.sizes.map((x) => x.key);
  const line = (p, i) => `${i + 1}. [${onSizes(p.on, sizes)}] ${p.text}`;
  const count = (n, w) => `${n || 'no'} ${w}${n === 1 ? '' : 's'}`;
  return [
    `QA check of ${r.url}`,
    `${count(r.problems.length, 'problem')}, ${count(r.notes.length, 'smaller note')}. Checked at ${r.sizes.map((x) => `${SIZES[x.key].label.toLowerCase()} ${x.width} px`).join(', ')}.`,
    ...(r.problems.length ? ['', 'PROBLEMS', ...r.problems.map(line)] : []),
    ...(r.notes.length ? ['', 'SMALLER NOTES', ...r.notes.map(line)] : []),
    '', 'This opens the page and scrolls it. It does not click, type or sign in, so flows behind a button still need a test.',
  ].join('\n');
}
