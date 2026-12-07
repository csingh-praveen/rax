import { q, one } from '../db/index.js';

export interface MatchResult { score: number; reasons: string[]; mustMatched: string[]; mustMissing: string[] }

const STOP = new Set('the and for with you our are will have has this that from into your their able must should years year experience work working team role skills skill good strong knowledge using including such other within across based plus etc also who what when where which while job description responsibilities requirements required preferred nice'.split(' '));

function keywords(text: string): string[] {
  const words = (text.toLowerCase().match(/[a-z][a-z0-9+#.\-/]{2,}/g) ?? []).filter((w) => !STOP.has(w));
  const freq = new Map<string, number>();
  for (const w of words) freq.set(w, (freq.get(w) ?? 0) + 1);
  return [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([w]) => w);
}

const has = (skills: string[], resume: string, s: string) =>
  skills.some((x) => x.toLowerCase() === s.toLowerCase()) || resume.toLowerCase().includes(s.toLowerCase());

/** Explainable 0-100 match score between a requirement and a person. */
export function computeMatch(req: any, person: any, skills: string[]): MatchResult {
  const resume = String(person.resume_text ?? '');
  const reasons: string[] = [];
  const must: string[] = req.must_skills ?? [];
  const nice: string[] = req.nice_skills ?? [];

  const mustMatched = must.filter((s) => has(skills, resume, s));
  const mustMissing = must.filter((s) => !mustMatched.includes(s));
  const mustScore = must.length ? (mustMatched.length / must.length) * 50 : 35;
  if (must.length) reasons.push(`${mustMatched.length}/${must.length} must-have skills${mustMissing.length ? ` (missing ${mustMissing.join(', ')})` : ''}`);

  const niceMatched = nice.filter((s) => has(skills, resume, s));
  const niceScore = nice.length ? (niceMatched.length / nice.length) * 10 : 5;
  if (niceMatched.length) reasons.push(`nice-to-have: ${niceMatched.join(', ')}`);

  let expScore = 8;
  const y = person.total_exp_months != null ? person.total_exp_months / 12 : null;
  if (y != null) {
    const min = req.exp_min ?? 0, max = req.exp_max ?? 99;
    if (y >= min && y <= max) { expScore = 20; reasons.push(`${y.toFixed(1)} yrs fits ${min}-${req.exp_max ?? '+'}`); }
    else if (y < min) { expScore = Math.max(0, 20 - (min - y) * 5); reasons.push(`${y.toFixed(1)} yrs is below ${min}`); }
    else { expScore = Math.max(0, 20 - (y - max) * 3); reasons.push(`${y.toFixed(1)} yrs is above ${max}`); }
  }

  let modeScore = 5;
  if (req.work_mode && req.work_mode !== 'any') {
    if (!person.work_mode) modeScore = 2;
    else if (person.work_mode === req.work_mode) { modeScore = 5; reasons.push(`works ${person.work_mode}`); }
    else modeScore = 0;
  }
  let locScore = 5;
  const locs: any[] = req.locations ?? [];
  if (locs.length && req.work_mode !== 'remote') {
    const city = (person.city ?? '').toLowerCase();
    if (locs.some((l) => l.city && l.city.toLowerCase() === city)) { locScore = 5; reasons.push(`based in ${person.city}`); }
    else if (locs.some((l) => l.state && l.state === person.state)) locScore = 3;
    else if (locs.some((l) => l.country && l.country === person.country)) locScore = 2;
    else locScore = person.city ? 0 : 1;
  }

  const kw = keywords(`${req.title ?? ''} ${req.jd_text ?? ''}`);
  const lower = resume.toLowerCase();
  const semScore = kw.length ? (kw.filter((w) => lower.includes(w)).length / kw.length) * 10 : 5;

  const score = Math.round(Math.min(100, mustScore + niceScore + expScore + modeScore + locScore + semScore));
  return { score, reasons, mustMatched, mustMissing };
}

export async function scoreMatch(req: any, personId: number): Promise<MatchResult> {
  const person = await one('SELECT * FROM persons WHERE id = $1', [personId]);
  const skills = (await q<{ skill: string }>('SELECT skill FROM person_skills WHERE person_id = $1', [personId])).map((r) => r.skill);
  return computeMatch(req, person, skills);
}
