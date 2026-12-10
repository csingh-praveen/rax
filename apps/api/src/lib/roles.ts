/**
 * Technical role navigator: places every profile under the roles recruiters search by
 * (Java Developer, Azure Data Engineer, AWS DevOps Engineer, AI Architect, SAP FICO Technical Consultant ...).
 *
 * Rules score each role from three signals: a specific job title, the broader title family and the
 * person's skills (every skill group of a role must be present). AI classification is optional and
 * picks from the same role list for profiles the rules can't place.
 */
import { q, one } from '../db/index.js';
import { llmEnabled, llmJson } from './llm.js';
import { learnedRoles, refreshLearned } from './learned.js';

export interface RoleDef {
  name: string;
  category: string;
  /** a title that names the role outright, e.g. "Azure Data Engineer" */
  title?: RegExp;
  /** the kind of job title the role sits under, e.g. data/ETL engineer */
  family?: RegExp;
  /** all groups must be satisfied; a group is satisfied by any one of its skills */
  skills: string[][];
  /** profile must not have any of these (keeps e.g. functional vs technical apart) */
  without?: string[];
  /** title-led roles (BA, PM, Scrum Master): skills alone never place someone here */
  needTitle?: boolean;
  custom?: boolean;
}

const DEV = /\b(developer|engineer|programmer|sde|swe|software|technical lead|tech lead|member of technical staff|mts|consultant)\b/i;
const DATA = /\b(data|etl|big ?data|analytics|bi|warehouse|lakehouse|pipeline)\b/i;
const DEVOPS = /\b(devops|sre|site reliability|cloud|platform|infrastructure|build|release|automation)\b/i;
const ARCH = /\barchitect\b/i;
const SAPC = /\b(sap|consultant|abap|fico|analyst|lead|architect)\b/i;
const ORA = /\b(oracle|fusion|ebs|consultant|analyst|lead|developer)\b/i;
const QA = /\b(qa|quality|test|tester|testing|sdet|automation)\b/i;
const SEC = /\b(security|soc|cyber|iam|identity|penetration|threat|vulnerability)\b/i;

export const ROLES: RoleDef[] = [
  // Software development
  { name: 'Java Developer', category: 'Software Development', title: /\bjava\b.{0,25}\b(developer|engineer|programmer|lead)\b|\bj2ee\b/i, family: DEV, skills: [['Java'], ['Spring Boot', 'Spring', 'Hibernate', 'Microservices', 'REST APIs']] },
  { name: 'Java Full Stack Developer', category: 'Software Development', title: /java.{0,20}full ?stack|full ?stack.{0,20}java/i, family: DEV, skills: [['Java'], ['Spring Boot', 'Spring'], ['React', 'Angular', 'Vue.js']] },
  { name: '.NET Developer', category: 'Software Development', title: /(\.net|dot ?net|c#).{0,20}(developer|engineer|lead)/i, family: DEV, skills: [['.NET', 'ASP.NET', 'C#']] },
  { name: 'Python Developer', category: 'Software Development', title: /python.{0,20}(developer|engineer|programmer)/i, family: DEV, skills: [['Python'], ['Django', 'FastAPI', 'REST APIs', 'Microservices']] },
  { name: 'Node.js Developer', category: 'Software Development', title: /node(\.?js)?.{0,20}(developer|engineer)|backend.{0,10}node/i, family: DEV, skills: [['Node.js'], ['JavaScript', 'TypeScript']] },
  { name: 'React / Front-end Developer', category: 'Software Development', title: /(react|front ?end|ui).{0,20}(developer|engineer)/i, family: DEV, skills: [['React', 'Next.js', 'Vue.js'], ['JavaScript', 'TypeScript', 'HTML/CSS']] },
  { name: 'Angular Developer', category: 'Software Development', title: /angular.{0,20}(developer|engineer)/i, family: DEV, skills: [['Angular'], ['TypeScript', 'JavaScript']] },
  { name: 'MERN / MEAN Full Stack Developer', category: 'Software Development', title: /\b(mern|mean)\b|full ?stack.{0,20}(node|javascript|react)/i, family: DEV, skills: [['Node.js'], ['React', 'Angular', 'Next.js'], ['MongoDB', 'PostgreSQL', 'MySQL']] },
  { name: 'Go Developer', category: 'Software Development', title: /\b(golang|go)\b.{0,15}(developer|engineer)/i, family: DEV, skills: [['Go'], ['Microservices', 'REST APIs', 'Kubernetes', 'Docker']] },
  { name: 'Android Developer', category: 'Mobile', title: /android.{0,20}(developer|engineer)/i, family: DEV, skills: [['Android'], ['Kotlin', 'Java']] },
  { name: 'iOS Developer', category: 'Mobile', title: /\bios\b.{0,20}(developer|engineer)/i, family: DEV, skills: [['iOS', 'Swift']] },
  { name: 'Flutter Developer', category: 'Mobile', title: /flutter.{0,20}(developer|engineer)/i, family: DEV, skills: [['Flutter']] },
  // Data engineering & analytics
  { name: 'Azure Data Engineer', category: 'Data Engineering', title: /azure.{0,25}data engineer|data engineer.{0,25}azure/i, family: DATA, skills: [['Azure Data Factory', 'Azure Synapse', 'Azure Data Lake', 'Microsoft Fabric'], ['Databricks', 'Apache Spark', 'PySpark', 'SQL', 'Python']] },
  { name: 'AWS Data Engineer', category: 'Data Engineering', title: /aws.{0,25}data engineer|data engineer.{0,25}aws/i, family: DATA, skills: [['AWS Glue', 'Redshift', 'AWS EMR', 'AWS Kinesis', 'AWS Athena'], ['Apache Spark', 'PySpark', 'Python', 'SQL']] },
  { name: 'GCP Data Engineer', category: 'Data Engineering', title: /(gcp|google cloud).{0,25}data engineer|data engineer.{0,25}(gcp|google)/i, family: DATA, skills: [['BigQuery'], ['GCP', 'Apache Airflow', 'Python', 'SQL', 'Apache Spark']] },
  { name: 'Databricks Engineer', category: 'Data Engineering', title: /databricks/i, family: DATA, skills: [['Databricks'], ['Apache Spark', 'PySpark', 'Delta Lake']] },
  { name: 'Snowflake Data Engineer', category: 'Data Engineering', title: /snowflake/i, family: DATA, skills: [['Snowflake'], ['SQL', 'dbt', 'ETL', 'Python']] },
  { name: 'Big Data Engineer', category: 'Data Engineering', title: /big ?data|hadoop|spark developer/i, family: DATA, skills: [['Hadoop', 'Apache Spark', 'PySpark', 'Apache Kafka'], ['Scala', 'Python', 'Java']] },
  { name: 'ETL / Informatica Developer', category: 'Data Engineering', title: /\betl\b.{0,20}(developer|engineer)|informatica/i, family: DATA, skills: [['Informatica', 'ETL'], ['SQL', 'Oracle Database', 'PL/SQL']] },
  { name: 'Data Architect', category: 'Data Engineering', title: /data.{0,15}architect/i, family: ARCH, skills: [['Snowflake', 'Databricks', 'Azure Synapse', 'Redshift', 'BigQuery', 'Data Modeling'], ['SQL', 'ETL', 'Apache Spark']] },
  { name: 'Power BI / BI Developer', category: 'Data & Analytics', title: /(power ?bi|tableau|\bbi\b).{0,20}(developer|engineer|consultant|analyst)/i, family: DATA, skills: [['Power BI', 'Tableau'], ['SQL']] },
  { name: 'Data Analyst', category: 'Data & Analytics', title: /data analyst|business intelligence analyst/i, family: /\banalyst\b/i, skills: [['SQL'], ['Power BI', 'Tableau', 'Python', 'Pandas']] },
  // AI & ML
  { name: 'AI Architect', category: 'AI & Machine Learning', title: /(\bai\b|\bml\b|gen ?ai|artificial intelligence|machine learning|llm).{0,25}architect|architect.{0,25}(\bai\b|\bml\b|gen ?ai|machine learning)/i, family: ARCH, skills: [['Generative AI', 'Large Language Models', 'Machine Learning', 'Deep Learning', 'RAG', 'AI Agents']] },
  { name: 'GenAI / LLM Engineer', category: 'AI & Machine Learning', title: /(gen ?ai|llm|generative ai|ai engineer|prompt engineer)/i, family: DEV, skills: [['Generative AI', 'Large Language Models', 'RAG', 'LangChain', 'AI Agents', 'Prompt Engineering'], ['Python']] },
  { name: 'Machine Learning Engineer', category: 'AI & Machine Learning', title: /(machine learning|\bml\b).{0,15}engineer/i, family: DEV, skills: [['Machine Learning', 'Deep Learning'], ['PyTorch', 'TensorFlow', 'scikit-learn', 'MLOps']] },
  { name: 'Data Scientist', category: 'AI & Machine Learning', title: /data scien/i, family: /\b(scientist|analyst|ml|machine learning|ai)\b/i, skills: [['Machine Learning', 'Deep Learning', 'NLP'], ['Python'], ['Pandas', 'scikit-learn', 'PyTorch', 'TensorFlow', 'SQL']] },
  { name: 'MLOps Engineer', category: 'AI & Machine Learning', title: /mlops/i, family: DEVOPS, skills: [['MLOps', 'AWS SageMaker', 'Azure Machine Learning', 'Vertex AI'], ['Docker', 'Kubernetes', 'CI/CD']] },
  { name: 'NLP / Computer Vision Engineer', category: 'AI & Machine Learning', title: /\bnlp\b|computer vision|\bcv engineer/i, family: DEV, skills: [['NLP', 'Computer Vision'], ['PyTorch', 'TensorFlow', 'Hugging Face', 'Deep Learning']] },
  // Cloud & DevOps
  { name: 'AWS DevOps Engineer', category: 'Cloud & DevOps', title: /aws.{0,25}devops|devops.{0,25}aws/i, family: DEVOPS, skills: [['AWS', 'EKS', 'AWS Lambda', 'CloudFormation'], ['Terraform', 'CloudFormation', 'Jenkins', 'CI/CD', 'Kubernetes', 'Docker', 'Ansible', 'GitHub Actions']] },
  { name: 'Azure DevOps Engineer', category: 'Cloud & DevOps', title: /azure.{0,25}devops|devops.{0,25}azure/i, family: DEVOPS, skills: [['Azure', 'AKS', 'Azure DevOps'], ['Terraform', 'Azure DevOps', 'CI/CD', 'Kubernetes', 'Docker', 'Ansible', 'GitHub Actions']] },
  { name: 'GCP DevOps Engineer', category: 'Cloud & DevOps', title: /(gcp|google cloud).{0,25}devops|devops.{0,25}(gcp|google)/i, family: DEVOPS, skills: [['GCP'], ['Terraform', 'CI/CD', 'Kubernetes', 'Docker', 'Ansible']] },
  { name: 'AWS Cloud Architect', category: 'Cloud & DevOps', title: /aws.{0,25}(solution|cloud)?\s*architect|(solution|cloud)s? architect.{0,25}aws/i, family: ARCH, skills: [['AWS', 'EKS', 'AWS Lambda', 'CloudFormation']] },
  { name: 'Azure Cloud Architect', category: 'Cloud & DevOps', title: /azure.{0,25}(solution|cloud)?\s*architect|(solution|cloud)s? architect.{0,25}azure/i, family: ARCH, skills: [['Azure', 'AKS']] },
  { name: 'Kubernetes / Platform Engineer', category: 'Cloud & DevOps', title: /(kubernetes|platform engineer|k8s)/i, family: DEVOPS, skills: [['Kubernetes', 'EKS', 'AKS'], ['Helm', 'Terraform', 'Docker', 'Prometheus']] },
  { name: 'Site Reliability Engineer', category: 'Cloud & DevOps', title: /\bsre\b|site reliability/i, family: DEVOPS, skills: [['Kubernetes', 'Linux', 'Prometheus'], ['AWS', 'Azure', 'GCP', 'Terraform']] },
  // Security
  { name: 'Cloud Security Engineer', category: 'Cyber Security', title: /cloud security/i, family: SEC, skills: [['Cloud Security', 'Zero Trust', 'Palo Alto', 'Zscaler'], ['AWS', 'Azure', 'GCP', 'IAM']] },
  { name: 'SOC Analyst', category: 'Cyber Security', title: /\bsoc\b|security operations|security analyst/i, family: SEC, skills: [['SIEM', 'Splunk', 'Microsoft Sentinel', 'SOC', 'CrowdStrike']] },
  { name: 'IAM Engineer', category: 'Cyber Security', title: /\biam\b|identity (and|&) access|okta|cyberark|sailpoint/i, family: SEC, skills: [['IAM', 'Okta', 'CyberArk']] },
  { name: 'Penetration Tester', category: 'Cyber Security', title: /penetration|pen ?test|ethical hack|vapt/i, family: SEC, skills: [['Penetration Testing', 'Vulnerability Management']] },
  // SAP
  { name: 'SAP FICO Technical Consultant', category: 'SAP', title: /fico.{0,30}(technical|abap)|(technical|abap).{0,30}fico/i, family: SAPC, skills: [['SAP FICO'], ['SAP ABAP']] },
  { name: 'SAP FICO Functional Consultant', category: 'SAP', title: /fico|\bsap (fi|co)\b|sap finance/i, family: SAPC, skills: [['SAP FICO']], without: ['SAP ABAP'] },
  { name: 'SAP ABAP Developer', category: 'SAP', title: /abap/i, family: SAPC, skills: [['SAP ABAP']] },
  { name: 'SAP MM Consultant', category: 'SAP', title: /\bsap mm\b|\bmm consultant/i, family: SAPC, skills: [['SAP MM']] },
  { name: 'SAP SD Consultant', category: 'SAP', title: /\bsap sd\b|\bsd consultant/i, family: SAPC, skills: [['SAP SD']] },
  { name: 'SAP S/4HANA Consultant', category: 'SAP', title: /s\/?4 ?hana/i, family: SAPC, skills: [['SAP S/4HANA']] },
  { name: 'SAP Basis Consultant', category: 'SAP', title: /\bbasis\b/i, family: SAPC, skills: [['SAP Basis']] },
  { name: 'SAP SuccessFactors Consultant', category: 'SAP', title: /successfactors/i, family: SAPC, skills: [['SAP SuccessFactors']] },
  { name: 'SAP BW / HANA Consultant', category: 'SAP', title: /\bsap (bw|bi|hana)\b|bw\/4hana/i, family: SAPC, skills: [['SAP BW', 'SAP HANA']] },
  { name: 'SAP Fiori / UI5 Developer', category: 'SAP', title: /fiori|ui5/i, family: SAPC, skills: [['SAP Fiori']] },
  { name: 'SAP Integration (CPI / PI-PO) Consultant', category: 'SAP', title: /\bcpi\b|\bpi\/?po\b|sap integration/i, family: SAPC, skills: [['SAP CPI']] },
  // Oracle
  { name: 'Oracle Fusion Financials Consultant', category: 'Oracle', title: /fusion.{0,25}financ|oracle (cloud )?financ/i, family: ORA, skills: [['Oracle Fusion Financials']] },
  { name: 'Oracle Fusion HCM Consultant', category: 'Oracle', title: /\bhcm\b/i, family: ORA, skills: [['Oracle Fusion HCM']] },
  { name: 'Oracle Fusion SCM Consultant', category: 'Oracle', title: /\bscm\b|supply chain/i, family: ORA, skills: [['Oracle Fusion SCM']] },
  { name: 'Oracle Fusion Technical Consultant', category: 'Oracle', title: /(fusion|oracle cloud).{0,25}technical|oic|integration cloud/i, family: ORA, skills: [['Oracle Integration Cloud', 'BI Publisher', 'OTBI', 'Oracle VBCS', 'FBDI', 'HDL'], ['Oracle Fusion', 'Oracle Fusion Financials', 'Oracle Fusion HCM', 'Oracle Fusion SCM']] },
  { name: 'Oracle EBS Consultant', category: 'Oracle', title: /\bebs\b|e-business|oracle apps/i, family: ORA, skills: [['Oracle EBS']] },
  { name: 'Oracle PL/SQL Developer', category: 'Oracle', title: /pl\/?sql|oracle developer/i, family: DEV, skills: [['PL/SQL'], ['Oracle Database', 'SQL']] },
  // Adobe
  { name: 'Adobe Experience Platform / AJO Developer', category: 'Adobe', title: /(aep|ajo|experience platform|journey optimizer|rt-?cdp)/i, family: DEV, skills: [['Adobe Experience Platform', 'Adobe Journey Optimizer', 'Adobe Real-Time CDP']] },
  { name: 'AEM Developer', category: 'Adobe', title: /\baem\b|experience manager/i, family: DEV, skills: [['Adobe Experience Manager']] },
  { name: 'Adobe Analytics Consultant', category: 'Adobe', title: /adobe analytics/i, family: /\b(analyst|consultant|developer|engineer)\b/i, skills: [['Adobe Analytics']] },
  // CRM & enterprise apps
  { name: 'Salesforce Developer', category: 'CRM & Enterprise Apps', title: /salesforce.{0,20}(developer|engineer)|sfdc developer/i, family: DEV, skills: [['Salesforce'], ['Apex']] },
  { name: 'Salesforce Consultant / Admin', category: 'CRM & Enterprise Apps', title: /salesforce.{0,20}(admin|consultant|analyst|functional)/i, family: /\b(admin|administrator|consultant|analyst)\b/i, skills: [['Salesforce']], without: ['Apex'] },
  { name: 'ServiceNow Developer', category: 'CRM & Enterprise Apps', title: /servicenow/i, family: DEV, skills: [['ServiceNow']] },
  { name: 'Workday Consultant', category: 'CRM & Enterprise Apps', title: /workday/i, family: /\b(consultant|analyst|lead|developer)\b/i, skills: [['Workday']] },
  { name: 'Dynamics 365 Consultant', category: 'CRM & Enterprise Apps', title: /dynamics|d365/i, family: /\b(consultant|developer|analyst)\b/i, skills: [['Dynamics 365']] },
  { name: 'MuleSoft Developer', category: 'CRM & Enterprise Apps', title: /mule ?soft/i, family: DEV, skills: [['MuleSoft']] },
  { name: 'Power Platform Developer', category: 'CRM & Enterprise Apps', title: /power (apps|platform|automate)/i, family: DEV, skills: [['Power Apps']] },
  // Quality engineering
  { name: 'Automation Test Engineer', category: 'Quality Engineering', title: /automation.{0,20}(test|qa)|sdet|test automation/i, family: QA, skills: [['Selenium', 'Playwright', 'Cypress', 'Test Automation', 'Tosca', 'Appium']] },
  { name: 'Performance Test Engineer', category: 'Quality Engineering', title: /performance (test|engineer)|load test/i, family: QA, skills: [['JMeter']] },
  { name: 'Manual QA Engineer', category: 'Quality Engineering', title: /manual (test|qa)|qa (analyst|engineer)|software tester/i, family: QA, skills: [['Manual Testing']] },
  // Delivery
  { name: 'Project / Program Manager', category: 'Delivery & Business', title: /(project|program|delivery) manager/i, family: /\bmanager\b/i, skills: [['Project Management', 'Agile', 'Jira']], needTitle: true },
  { name: 'Scrum Master', category: 'Delivery & Business', title: /scrum master|agile coach/i, family: /\b(scrum|agile)\b/i, skills: [['Agile']], needTitle: true },
  { name: 'Business Analyst', category: 'Delivery & Business', title: /business analyst|\bba\b|product owner/i, family: /\banalyst\b|product owner/i, skills: [['Agile', 'Jira', 'SQL', 'Power BI']], needTitle: true },
];

/** Custom roles added by users (Settings key 'tech_roles'). */
let cache: { at: number; roles: RoleDef[] } | null = null;
export function clearRoleCache() { cache = null; }
export async function customRoles(): Promise<RoleDef[]> {
  if (cache && Date.now() - cache.at < 30_000) return cache.roles;
  const row = await one(`SELECT value FROM settings WHERE key = 'tech_roles'`);
  const roles = ((row?.value ?? []) as any[]).map((r) => ({
    name: r.name, category: r.category || 'Custom', custom: true,
    title: r.title_keywords?.length ? new RegExp(r.title_keywords.map((k: string) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i') : undefined,
    family: DEV, skills: (r.skills ?? []).filter((g: string[]) => g.length),
  }));
  cache = { at: Date.now(), roles };
  return roles;
}
export async function rawCustomRoles(): Promise<any[]> {
  return ((await one(`SELECT value FROM settings WHERE key = 'tech_roles'`))?.value ?? []) as any[];
}
export async function saveCustomRoles(list: any[]) {
  const clean = list.filter((r) => r?.name?.trim()).map((r) => ({
    name: String(r.name).trim().slice(0, 80), category: String(r.category ?? 'Custom').trim().slice(0, 60) || 'Custom',
    title_keywords: (r.title_keywords ?? []).map((k: string) => String(k).trim()).filter(Boolean).slice(0, 10),
    skills: (r.skills ?? []).map((g: string[]) => g.map((x) => String(x).trim()).filter(Boolean)).filter((g: string[]) => g.length).slice(0, 4),
  }));
  if (clean.some((r) => ROLES.some((b) => b.name.toLowerCase() === r.name.toLowerCase()))) throw new Error('A built-in role already has that name');
  await q(`INSERT INTO settings (key, value) VALUES ('tech_roles', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(clean)]);
  clearRoleCache();
  return clean;
}
export async function allRoles() { return [...ROLES, ...(await customRoles())]; }

export interface RoleInput { titles: string[]; skills: { skill: string; months: number }[] }

/** Score 0-100 per role; roles at 60 or more are assigned (best three kept). */
export function scoreRoles(input: RoleInput, roles: RoleDef[] = ROLES, min = 60) {
  const skillMonths = new Map(input.skills.map((s) => [s.skill.toLowerCase(), s.months]));
  const has = (s: string) => skillMonths.has(s.toLowerCase());
  const months = (s: string) => skillMonths.get(s.toLowerCase()) ?? 0;
  const noMonths = input.skills.every((s) => !s.months); // resumes with only a skills list
  const current = input.titles.slice(0, 2).join(' | ');
  const all = input.titles.join(' | ');
  const out: { role: string; category: string; score: number; why: string[] }[] = [];
  for (const r of roles) {
    if (r.without?.some(has)) continue;
    const why: string[] = [];
    let score = 0;
    if (r.title && r.title.test(current)) { score += 70; why.push('current title'); }
    else if (r.title && r.title.test(all)) { score += 50; why.push('earlier title'); }
    else if (r.needTitle) continue;
    else if (r.family && r.family.test(current)) { score += 20; }
    const met = r.skills.filter((g) => g.some(has));
    if (r.skills.length) {
      if (met.length === r.skills.length) { score += 35; why.push(r.skills.map((g) => g.find(has)).join(' + ')); }
      else score += Math.round((met.length / r.skills.length) * 15);
      // hands-on time with the role's core skill (months come from the jobs where it was used)
      const core = Math.max(0, ...r.skills[0].map(months));
      score += core >= 36 ? 15 : core >= 12 ? 10 : core > 0 ? 5 : noMonths ? 5 : 0;
    }
    if (!r.skills.length && score) score += 20;
    score = Math.min(100, score);
    if (score >= min) out.push({ role: r.name, category: r.category, score, why });
  }
  out.sort((a, b) => b.score - a.score);
  // keep the main role and close runners-up only
  return out.filter((o) => o.score >= out[0].score - 20).slice(0, 3);
}

async function roleInput(personId: number): Promise<RoleInput | null> {
  const p = await one('SELECT current_designation, headline FROM persons WHERE id = $1', [personId]);
  if (!p) return null;
  const emp = await q('SELECT title FROM employment_entries WHERE person_id = $1 ORDER BY end_date DESC NULLS FIRST, start_date DESC NULLS LAST LIMIT 4', [personId]);
  const skills = await q('SELECT skill, months FROM person_skills WHERE person_id = $1', [personId]);
  // the role folders the person was selected for are as telling as a past job title
  const folders = (await q(`SELECT DISTINCT role_name FROM documents WHERE person_id = $1 AND role_name IS NOT NULL`, [personId])).map((r) => r.role_name);
  return { titles: [p.current_designation, p.headline, ...emp.map((e) => e.title), ...folders].filter(Boolean), skills: skills.map((s) => ({ skill: s.skill, months: Number(s.months) })) };
}

/** Rule-based classification; leaves AI- and manually-set roles alone unless forced. */
export async function classifyPerson(personId: number, roles?: RoleDef[], force = false) {
  await refreshLearned();
  const p = await one('SELECT roles_source FROM persons WHERE id = $1', [personId]);
  if (!p || (!force && (p.roles_source === 'manual' || p.roles_source === 'ai'))) return null;
  const input = await roleInput(personId);
  if (!input) return null;
  const list = roles ?? (await allRoles());
  let scored = scoreRoles(input, list);
  // nobody fits the strict bar: the second pass places them on title family or core skills alone
  if (!scored.length) scored = scoreRoles(input, list, 40).slice(0, 2).map((x) => ({ ...x, why: [...x.why, 'second pass'] }));
  // still nothing: what people placed under each role by AI or by hand have in common
  if (!scored.length) scored = learnedRoles(input).filter((x) => list.some((r) => r.name === x.role))
    .map((x) => ({ role: x.role, category: list.find((r) => r.name === x.role)!.category, score: Math.min(70, Math.round(35 + x.score * 4)), why: x.why }));
  await q(`UPDATE persons SET tech_roles = $2, role_scores = $3, roles_source = 'rules' WHERE id = $1`,
    [personId, scored.map((s) => s.role), JSON.stringify(Object.fromEntries(scored.map((s) => [s.role, { score: s.score, why: s.why }])))]);
  return scored;
}

export async function reclassifyAllLearned() { await refreshLearned(true); return reclassifyAll(false); }
export async function reclassifyAll(force = false) {
  const roles = await allRoles();
  const ids = await q(`SELECT id FROM persons ${force ? '' : "WHERE coalesce(roles_source, 'rules') = 'rules'"} ORDER BY id`);
  for (const { id } of ids) await classifyPerson(id, roles, force);
  const second = await placeUnplaced();
  return { classified: ids.length, second_pass: second };
}

/**
 * Second pass for people the strict rules could not place (what the AI placement did): the same role list, a lower
 * bar (all of a role's core skills with hands-on time, or the title family plus some skills), current role first.
 */
export async function placeUnplaced(limit = 100000) {
  await refreshLearned();
  const roles = await allRoles();
  const ids = (await q(`SELECT id FROM persons WHERE tech_roles = '{}' AND status <> 'do_not_engage' AND archived_at IS NULL AND coalesce(roles_source, 'rules') = 'rules' ORDER BY id LIMIT $1`, [limit])).map((r) => r.id);
  let placed = 0;
  for (const id of ids) {
    const input = await roleInput(id);
    if (!input) continue;
    let scored: { role: string; category?: string; score: number; why: string[] }[] = scoreRoles(input, roles, 40).slice(0, 2);
    if (!scored.length) scored = learnedRoles(input).filter((x) => roles.some((r) => r.name === x.role)).map((x) => ({ role: x.role, score: Math.min(70, Math.round(35 + x.score * 4)), why: x.why }));
    if (!scored.length) continue;
    await q(`UPDATE persons SET tech_roles = $2, role_scores = $3, roles_source = 'rules' WHERE id = $1`,
      [id, scored.map((x) => x.role), JSON.stringify(Object.fromEntries(scored.map((x) => [x.role, { score: x.score, why: [...x.why, 'second pass'] }])))]);
    placed++;
  }
  return { checked: ids.length, placed, still_unplaced: ids.length - placed };
}

/** AI picks from the same role list for profiles the rules could not place (or all, when asked). */
export async function aiClassify(personIds: number[]) {
  if (!llmEnabled()) throw new Error('AI is not configured (ANTHROPIC_API_KEY)');
  const roles = await allRoles();
  const names = roles.map((r) => r.name);
  let done = 0;
  for (let i = 0; i < personIds.length; i += 8) {
    const batch = personIds.slice(i, i + 8);
    const people = await q(`SELECT p.id, p.current_designation, p.headline, p.total_exp_months,
        (SELECT string_agg(skill, ', ' ORDER BY months DESC) FROM person_skills s WHERE s.person_id = p.id) AS skills,
        (SELECT string_agg(coalesce(title,'') || ' @ ' || coalesce(employer,''), '; ' ORDER BY start_date DESC NULLS LAST) FROM employment_entries e WHERE e.person_id = p.id) AS jobs,
        left(p.resume_text, 1500) AS resume
      FROM persons p WHERE p.id = ANY($1)`, [batch]);
    const prompt = `Assign each candidate to at most 3 technical roles from this exact list (use the names verbatim; empty list if none fit):
${JSON.stringify(names)}

Base it only on the job titles, skills and resume text given. Prefer the role the person is doing now.
Return {"results":[{"id":number,"roles":[string],"confidence":number between 0 and 1}]}

Candidates:
${JSON.stringify(people.map((p) => ({ id: p.id, title: p.current_designation, headline: p.headline, years: p.total_exp_months ? Math.round(p.total_exp_months / 12) : null, skills: p.skills, jobs: p.jobs, resume_start: p.resume })))}`;
    const res: any = await llmJson(prompt, 2000, { feature: 'roles_placement' });
    for (const r of res.results ?? []) {
      if (!batch.includes(r.id)) continue;
      const picked = (r.roles ?? []).filter((x: string) => names.includes(x)).slice(0, 3);
      if (!picked.length) continue;
      await q(`UPDATE persons SET tech_roles = $2, role_scores = $3, roles_source = 'ai' WHERE id = $1`,
        [r.id, picked, JSON.stringify(Object.fromEntries(picked.map((x: string) => [x, { score: Math.round(Number(r.confidence ?? 0.8) * 100), why: ['AI'] }])))]);
      done++;
    }
  }
  return { classified: done };
}

export async function roleTree() {
  const roles = await allRoles();
  const counts = new Map((await q(`SELECT r AS role, count(*)::int AS n FROM persons, unnest(tech_roles) r WHERE status <> 'do_not_engage' AND archived_at IS NULL GROUP BY r`)).map((x) => [x.role, x.n]));
  const unplaced = (await one(`SELECT count(*)::int AS n FROM persons WHERE tech_roles = '{}' AND status <> 'do_not_engage' AND archived_at IS NULL`))!.n;
  const cats = new Map<string, { category: string; total: number; roles: { name: string; count: number; custom?: boolean }[] }>();
  for (const r of roles) {
    const c = cats.get(r.category) ?? { category: r.category, total: 0, roles: [] };
    const n = counts.get(r.name) ?? 0;
    c.roles.push({ name: r.name, count: n, custom: r.custom });
    c.total += n;
    cats.set(r.category, c);
  }
  return { categories: [...cats.values()], unplaced };
}
