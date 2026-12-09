/**
 * Resume wording, tidied by rules (what the AI polish did, without new facts): weak openings become action verbs
 * ("Responsible for developing" → "Developed", "I have worked on" → "Worked on"), first person goes, punctuation and
 * capitals are fixed, and near-duplicate lines are dropped.
 */
const PAST: Record<string, string> = {
  developing: 'Developed', designing: 'Designed', building: 'Built', leading: 'Led', managing: 'Managed', writing: 'Wrote', creating: 'Created',
  maintaining: 'Maintained', handling: 'Handled', working: 'Worked', implementing: 'Implemented', testing: 'Tested', coordinating: 'Coordinated',
  supporting: 'Supported', preparing: 'Prepared', providing: 'Provided', analysing: 'Analysed', analyzing: 'Analysed', configuring: 'Configured',
  monitoring: 'Monitored', deploying: 'Deployed', migrating: 'Migrated', troubleshooting: 'Troubleshot', automating: 'Automated', delivering: 'Delivered',
  reviewing: 'Reviewed', defining: 'Defined', driving: 'Drove', owning: 'Owned', gathering: 'Gathered', documenting: 'Documented', integrating: 'Integrated',
  optimising: 'Optimised', optimizing: 'Optimised', mentoring: 'Mentored', training: 'Trained', resolving: 'Resolved', setting: 'Set', running: 'Ran',
  executing: 'Executed', performing: 'Performed', understanding: 'Understood', interacting: 'Worked', communicating: 'Communicated', planning: 'Planned',
  estimating: 'Estimated', modelling: 'Modelled', modeling: 'Modelled', ensuring: 'Ensured', identifying: 'Identified', fixing: 'Fixed', enhancing: 'Enhanced',
  conducting: 'Conducted', facilitating: 'Facilitated', establishing: 'Established', architecting: 'Architected', translating: 'Translated', guiding: 'Guided',
  participating: 'Participated', contributing: 'Contributed', tracking: 'Tracked', scheduling: 'Scheduled', upgrading: 'Upgraded', administering: 'Administered',
  validating: 'Validated', extracting: 'Extracted', transforming: 'Transformed', loading: 'Loaded',
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function polishLine(raw: string): string {
  let s = String(raw ?? '').replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1').replace(/([,;:])(?=\S)/g, '$1 ').trim();
  s = s.replace(/^[•\-*–·▪➢✓►❖○●◦■\s]+/, '').replace(/[;,]+$/, '');
  // first person and weak openings
  s = s.replace(/^(i|we)\s+(have\s+|had\s+|am\s+|was\s+|were\s+)?/i, '').replace(/^(have|has|had)\s+(been\s+)?(?=[a-z]+ed\b)/i, '');
  const weak = s.match(/^(?:was\s+|am\s+|is\s+)?(?:responsible\s+for|involved\s+in|tasked\s+with|in\s+charge\s+of|actively\s+involved\s+in|part\s+of\s+a\s+team\s+(?:responsible\s+for|involved\s+in))\s+(\w+ing)\b\s*(.*)$/i);
  if (weak && PAST[weak[1].toLowerCase()]) s = `${PAST[weak[1].toLowerCase()]} ${weak[2].replace(/^(of|the)\s+(?=\w)/i, (m) => (/^the/i.test(m) ? m : ''))}`.trim();
  else {
    const ger = s.match(/^(\w+ing)\b\s+(.*)$/);  // "Developing REST APIs" → "Developed REST APIs"
    if (ger && PAST[ger[1].toLowerCase()]) s = `${PAST[ger[1].toLowerCase()]} ${ger[2].replace(/^of\s+/i, '')}`;
  }
  s = s.replace(/\bi\b/g, 'I').replace(/\s{2,}/g, ' ');
  if (!s) return s;
  s = cap(s);
  if (!/[.!?:)]$/.test(s)) s += '.';
  return s.replace(/\.{2,}$/, '.');
}

/** Polish every line and drop lines that say the same thing twice. */
export function polishLines(lines: string[]): string[] {
  const out: string[] = [];
  const key = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const l of lines) {
    const p = polishLine(l);
    if (p.length < 4) continue;
    const k = key(p);
    if (out.some((o) => { const ok = key(o); return ok === k || (k.length > 30 && (ok.includes(k) || k.includes(ok))); })) continue;
    out.push(p);
  }
  return out;
}
