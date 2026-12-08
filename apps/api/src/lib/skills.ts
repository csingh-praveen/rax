/**
 * Canonical skills taxonomy. Each entry: canonical name, aliases, practice.
 * Extend freely; aliases are matched case-insensitively on word boundaries.
 */
type Entry = [canonical: string, aliases: string[], practice: string];

const T: Entry[] = [
  // Oracle Fusion
  ['Oracle Fusion', ['oracle cloud erp', 'oracle fusion cloud', 'fusion applications', 'oracle saas'], 'Oracle Fusion'],
  ['Oracle Fusion Financials', ['fusion financials', 'oracle financials cloud', 'oracle erp financials'], 'Oracle Fusion'],
  ['Oracle Fusion SCM', ['fusion scm', 'oracle scm cloud', 'oracle supply chain'], 'Oracle Fusion'],
  ['Oracle Fusion HCM', ['fusion hcm', 'oracle hcm cloud', 'oracle hcm'], 'Oracle Fusion'],
  ['Oracle Integration Cloud', ['oic', 'oracle integration', 'ics'], 'Oracle Fusion'],
  ['BI Publisher', ['bip', 'oracle bi publisher'], 'Oracle Fusion'],
  ['OTBI', ['oracle transactional business intelligence'], 'Oracle Fusion'],
  ['Oracle EBS', ['e-business suite', 'oracle e-business suite', 'oracle apps r12', 'ebs r12'], 'Oracle Fusion'],
  ['PL/SQL', ['plsql', 'pl sql'], 'Oracle Fusion'],
  ['Oracle VBCS', ['vbcs', 'visual builder'], 'Oracle Fusion'],
  ['HDL', ['hcm data loader'], 'Oracle Fusion'],
  ['FBDI', ['file based data import'], 'Oracle Fusion'],
  // Adobe
  ['Adobe Experience Platform', ['aep', 'adobe aep', 'adobe experience platform'], 'Adobe Experience Platform'],
  ['Adobe Journey Optimizer', ['ajo', 'adobe ajo', 'journey optimizer'], 'Adobe Experience Platform'],
  ['Adobe Real-Time CDP', ['rtcdp', 'rt-cdp', 'real-time cdp', 'real time cdp'], 'Adobe Experience Platform'],
  ['Adobe Experience Manager', ['aem', 'adobe aem'], 'Adobe Experience Platform'],
  ['Adobe Analytics', ['omniture', 'customer journey analytics', 'cja'], 'Adobe Experience Platform'],
  ['Adobe Campaign', ['adobe campaign classic', 'adobe campaign standard'], 'Adobe Experience Platform'],
  ['Adobe Target', [], 'Adobe Experience Platform'],
  ['XDM', ['experience data model'], 'Adobe Experience Platform'],
  // Cloud security
  ['Cloud Security', ['cloud security posture', 'cspm', 'cnapp'], 'Cloud Security'],
  ['IAM', ['identity and access management', 'identity & access management'], 'Cloud Security'],
  ['SIEM', ['security information and event management'], 'Cloud Security'],
  ['Splunk', [], 'Cloud Security'],
  ['Microsoft Sentinel', ['azure sentinel', 'sentinel'], 'Cloud Security'],
  ['CrowdStrike', ['falcon'], 'Cloud Security'],
  ['Palo Alto', ['prisma cloud', 'palo alto networks'], 'Cloud Security'],
  ['Zscaler', [], 'Cloud Security'],
  ['Okta', [], 'Cloud Security'],
  ['CyberArk', [], 'Cloud Security'],
  ['Vulnerability Management', ['vapt', 'vulnerability assessment', 'penetration testing', 'pen testing'], 'Cloud Security'],
  ['ISO 27001', ['iso27001'], 'Cloud Security'],
  ['SOC', ['security operations center', 'soc analyst'], 'Cloud Security'],
  ['Zero Trust', [], 'Cloud Security'],
  // Data engineering
  ['Python', ['python3'], 'Data Engineering'],
  ['SQL', ['t-sql', 'tsql', 'ansi sql'], 'Data Engineering'],
  ['Apache Spark', ['spark', 'pyspark', 'spark sql'], 'Data Engineering'],
  ['Databricks', ['azure databricks', 'delta lake'], 'Data Engineering'],
  ['Snowflake', [], 'Data Engineering'],
  ['Apache Kafka', ['kafka', 'confluent'], 'Data Engineering'],
  ['Apache Airflow', ['airflow', 'mwaa', 'cloud composer'], 'Data Engineering'],
  ['dbt', ['data build tool'], 'Data Engineering'],
  ['Hadoop', ['hdfs', 'hive', 'mapreduce'], 'Data Engineering'],
  ['ETL', ['elt', 'data pipelines', 'data pipeline'], 'Data Engineering'],
  ['Informatica', ['informatica powercenter', 'iics'], 'Data Engineering'],
  ['Azure Data Factory', ['adf'], 'Data Engineering'],
  ['AWS Glue', ['aws glue'], 'Data Engineering'],
  ['BigQuery', ['google bigquery'], 'Data Engineering'],
  ['Redshift', ['amazon redshift'], 'Data Engineering'],
  ['Power BI', ['powerbi'], 'Data Engineering'],
  ['Tableau', [], 'Data Engineering'],
  ['PostgreSQL', ['postgres'], 'Data Engineering'],
  ['MySQL', [], 'Data Engineering'],
  ['MongoDB', ['mongo'], 'Data Engineering'],
  ['Oracle Database', ['oracle db', 'oracle 19c', 'oracle 12c'], 'Data Engineering'],
  ['Scala', [], 'Data Engineering'],
  // AI / ML
  ['Machine Learning', ['ml', 'machine-learning'], 'AI/ML'],
  ['Deep Learning', ['neural networks'], 'AI/ML'],
  ['Generative AI', ['genai', 'gen ai', 'llm', 'llms', 'large language models'], 'AI/ML'],
  ['RAG', ['retrieval augmented generation', 'retrieval-augmented generation'], 'AI/ML'],
  ['LangChain', ['langgraph'], 'AI/ML'],
  ['PyTorch', [], 'AI/ML'],
  ['TensorFlow', ['keras'], 'AI/ML'],
  ['scikit-learn', ['sklearn'], 'AI/ML'],
  ['NLP', ['natural language processing'], 'AI/ML'],
  ['Computer Vision', ['opencv'], 'AI/ML'],
  ['MLOps', ['mlflow', 'kubeflow'], 'AI/ML'],
  ['Pandas', [], 'AI/ML'],
  ['Vector Databases', ['pinecone', 'weaviate', 'pgvector', 'faiss', 'chromadb'], 'AI/ML'],
  // Cloud & DevOps
  ['AWS', ['amazon web services', 'ec2', 's3', 'lambda'], 'Cloud & DevOps'],
  ['Azure', ['microsoft azure'], 'Cloud & DevOps'],
  ['GCP', ['google cloud', 'google cloud platform'], 'Cloud & DevOps'],
  ['OCI', ['oracle cloud infrastructure'], 'Cloud & DevOps'],
  ['Kubernetes', ['k8s', 'eks', 'aks', 'gke', 'openshift'], 'Cloud & DevOps'],
  ['Docker', ['containers', 'containerization'], 'Cloud & DevOps'],
  ['Terraform', ['iac', 'infrastructure as code'], 'Cloud & DevOps'],
  ['Ansible', [], 'Cloud & DevOps'],
  ['Jenkins', [], 'Cloud & DevOps'],
  ['CI/CD', ['cicd', 'ci cd', 'github actions', 'gitlab ci', 'azure devops'], 'Cloud & DevOps'],
  ['Linux', ['unix', 'rhel', 'ubuntu'], 'Cloud & DevOps'],
  ['Git', ['github', 'gitlab', 'bitbucket'], 'Cloud & DevOps'],
  // Software engineering
  ['Java', ['core java', 'j2ee', 'java 8', 'java 11', 'java 17'], 'Software Engineering'],
  ['Spring Boot', ['spring', 'spring framework', 'spring mvc'], 'Software Engineering'],
  ['Microservices', ['micro services', 'micro-services'], 'Software Engineering'],
  ['JavaScript', ['js', 'es6', 'ecmascript'], 'Software Engineering'],
  ['TypeScript', ['ts'], 'Software Engineering'],
  ['React', ['reactjs', 'react.js', 'react js'], 'Software Engineering'],
  ['Angular', ['angularjs', 'angular js'], 'Software Engineering'],
  ['Vue.js', ['vue', 'vuejs'], 'Software Engineering'],
  ['Node.js', ['nodejs', 'node js', 'express.js', 'expressjs', 'nestjs'], 'Software Engineering'],
  ['Next.js', ['nextjs'], 'Software Engineering'],
  ['.NET', ['dotnet', 'asp.net', '.net core', 'c#', 'csharp'], 'Software Engineering'],
  ['Go', ['golang'], 'Software Engineering'],
  ['REST APIs', ['restful', 'rest api', 'rest apis', 'restful apis'], 'Software Engineering'],
  ['GraphQL', [], 'Software Engineering'],
  ['HTML/CSS', ['html', 'css', 'html5', 'css3'], 'Software Engineering'],
  ['Django', [], 'Software Engineering'],
  ['FastAPI', [], 'Software Engineering'],
  ['Flutter', ['dart'], 'Software Engineering'],
  ['Android', ['kotlin'], 'Software Engineering'],
  ['iOS', ['swift'], 'Software Engineering'],
  // Enterprise apps
  ['SAP', ['sap erp'], 'SAP'],
  ['SAP S/4HANA', ['s/4hana', 's4hana', 's4 hana'], 'SAP'],
  ['SAP ABAP', ['abap'], 'SAP'],
  ['SAP FICO', ['fico', 'sap fi', 'sap co'], 'SAP'],
  ['Salesforce', ['sfdc', 'salesforce crm', 'sales cloud', 'service cloud'], 'Salesforce'],
  ['Apex', ['salesforce apex'], 'Salesforce'],
  ['ServiceNow', ['itsm'], 'ServiceNow'],
  ['Workday', [], 'Workday'],
  // QA
  ['Selenium', ['selenium webdriver'], 'QA'],
  ['Test Automation', ['automation testing', 'test automation'], 'QA'],
  ['Playwright', [], 'QA'],
  ['Cypress', [], 'QA'],
  ['Manual Testing', ['functional testing', 'manual qa'], 'QA'],
  ['JMeter', ['performance testing', 'load testing'], 'QA'],
  // Extended coverage (roles navigator)
  ['Hibernate', ['jpa', 'spring data jpa'], 'Software Engineering'],
  ['Spring', ['spring mvc', 'spring framework', 'spring cloud'], 'Software Engineering'],
  ['Kotlin', [], 'Software Engineering'],
  ['Swift', ['swiftui'], 'Software Engineering'],
  ['C#', ['c sharp', 'csharp'], 'Software Engineering'],
  ['C++', ['cpp'], 'Software Engineering'],
  ['PHP', ['laravel'], 'Software Engineering'],
  ['Ruby on Rails', ['ror'], 'Software Engineering'],
  ['Rust', [], 'Software Engineering'],
  ['ASP.NET', ['asp.net core', 'asp.net mvc', '.net core', 'dotnet core'], 'Software Engineering'],
  ['Azure Synapse', ['synapse analytics', 'azure synapse analytics'], 'Data Engineering'],
  ['Azure Data Lake', ['adls', 'adls gen2', 'azure data lake storage'], 'Data Engineering'],
  ['Microsoft Fabric', ['ms fabric', 'fabric lakehouse'], 'Data Engineering'],
  ['AWS EMR', ['amazon emr', 'elastic mapreduce'], 'Data Engineering'],
  ['AWS Kinesis', ['kinesis', 'amazon kinesis'], 'Data Engineering'],
  ['AWS Athena', ['amazon athena'], 'Data Engineering'],
  ['PySpark', ['spark sql', 'spark streaming'], 'Data Engineering'],
  ['Delta Lake', ['lakehouse'], 'Data Engineering'],
  ['AWS Lambda', ['serverless'], 'Cloud & DevOps'],
  ['CloudFormation', ['aws cloudformation', 'cdk', 'aws cdk'], 'Cloud & DevOps'],
  ['Azure DevOps', ['vsts', 'azure pipelines'], 'Cloud & DevOps'],
  ['GitHub Actions', [], 'Cloud & DevOps'],
  ['Helm', [], 'Cloud & DevOps'],
  ['Prometheus', [], 'Cloud & DevOps'],
  ['AKS', ['azure kubernetes service'], 'Cloud & DevOps'],
  ['EKS', ['elastic kubernetes service', 'amazon eks'], 'Cloud & DevOps'],
  ['Large Language Models', ['llm', 'llms', 'gpt-4', 'gpt-4o', 'openai', 'azure openai'], 'AI/ML'],
  ['Prompt Engineering', ['prompt design'], 'AI/ML'],
  ['Hugging Face', ['huggingface'], 'AI/ML'],
  ['AWS SageMaker', ['sagemaker', 'amazon bedrock', 'bedrock'], 'AI/ML'],
  ['Azure Machine Learning', ['azure ml', 'azure ai', 'azure cognitive services', 'azure ai foundry'], 'AI/ML'],
  ['Vertex AI', ['google vertex ai'], 'AI/ML'],
  ['AI Agents', ['agentic ai', 'multi-agent', 'langgraph', 'crewai', 'autogen'], 'AI/ML'],
  ['SAP MM', [], 'SAP'],
  ['SAP SD', [], 'SAP'],
  ['SAP HANA', ['hana'], 'SAP'],
  ['SAP BW', ['bw/4hana', 'sap bi', 'sap bw/4hana'], 'SAP'],
  ['SAP Basis', ['basis administration'], 'SAP'],
  ['SAP SuccessFactors', ['successfactors'], 'SAP'],
  ['SAP PP', [], 'SAP'],
  ['SAP Fiori', ['fiori', 'sapui5', 'ui5'], 'SAP'],
  ['SAP CPI', ['sap pi/po', 'sap pi', 'sap po', 'cloud platform integration', 'integration suite'], 'SAP'],
  ['Oracle APEX', ['apex oracle', 'oracle application express'], 'Oracle Fusion'],
  ['Dynamics 365', ['ms dynamics', 'dynamics crm', 'd365'], 'Enterprise Apps'],
  ['Power Apps', ['power platform', 'power automate'], 'Enterprise Apps'],
  ['MuleSoft', ['mule esb', 'anypoint'], 'Enterprise Apps'],
  ['Tosca', ['tricentis'], 'QA'],
  ['Appium', [], 'QA'],
  ['Penetration Testing', ['ethical hacking', 'pentest', 'burp suite'], 'Cloud Security'],
  // PM / Agile
  ['Agile', ['scrum', 'kanban', 'scaled agile'], 'Delivery'],
  ['Jira', ['confluence'], 'Delivery'],
  ['Project Management', ['pmp', 'prince2'], 'Delivery'],
];

export interface SkillInfo { name: string; practice: string; patterns: RegExp[] }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const pat = (term: string) => new RegExp(`(?<![\\w+#./])${esc(term)}(?![\\w+#])`, 'i');
const exact = (term: string) => new RegExp(`(?<![\\w+#./])${esc(term)}(?![\\w+#])`);

export const SKILLS: SkillInfo[] = T.map(([name, aliases, practice]) => ({
  name,
  practice,
  // short aliases (<=3 chars) only match in upper case ("ML", "TS") to avoid false hits in prose
  patterns: [
    name.length <= 3 ? exact(name) : pat(name),
    ...aliases.map((a) => (a.length <= 3 ? exact(a.toUpperCase()) : pat(a))),
  ],
}));

const byLower = new Map<string, SkillInfo>();
for (const s of SKILLS) {
  byLower.set(s.name.toLowerCase(), s);
}
for (const [name, aliases] of T) for (const a of aliases) if (!byLower.has(a.toLowerCase())) byLower.set(a.toLowerCase(), byLower.get(name.toLowerCase())!);

/** Map a free-text skill to its canonical name (or return the trimmed input). */
export function canonicalSkill(input: string): string {
  const k = input.trim().toLowerCase();
  return byLower.get(k)?.name ?? input.trim();
}

export function practiceOf(skill: string): string | undefined {
  return byLower.get(skill.toLowerCase())?.practice;
}

/** Find canonical skills mentioned in text. Ambiguous short aliases need upper-case in source text. */
export function findSkills(text: string): string[] {
  const found: string[] = [];
  for (const s of SKILLS) if (s.patterns.some((p) => p.test(text))) found.push(s.name);
  // drop umbrella duplicates: if a specific Oracle Fusion module is present keep the umbrella too (fine), nothing to prune
  return found;
}

/** Return the location of the first mention of a skill (or any raw term) in text. */
export function findMention(text: string, term: string): { index: number; length: number } | null {
  const info = byLower.get(term.toLowerCase());
  const patterns = info ? info.patterns : [pat(term)];
  let best: { index: number; length: number } | null = null;
  for (const p of patterns) {
    const m = p.exec(text);
    if (m && (best === null || m.index < best.index)) best = { index: m.index, length: m[0].length };
  }
  return best;
}

export function practiceFromSkills(skills: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const s of skills) {
    const p = practiceOf(s);
    if (p && !['Cloud & DevOps', 'Delivery'].includes(p)) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export function seniorityFromMonths(m?: number | null): string | undefined {
  if (m == null) return undefined;
  const y = m / 12;
  if (y < 3) return 'Junior';
  if (y < 7) return 'Mid';
  if (y < 12) return 'Senior';
  return 'Principal';
}

/** Role family from a title/headline (first match wins, most specific first). */
const ROLE_FAMILIES: [string, RegExp][] = [
  ['Architect', /\barchitect\b/i],
  ['Engineering Manager', /\b(engineering|delivery|program|project|technical|it) manager\b|\bhead of\b|\bdirector\b|\bvp\b/i],
  ['Lead', /\b(lead|principal|staff)\b/i],
  ['Security', /\b(security|soc|cyber|iam|penetration|vapt)\b/i],
  ['Data & AI', /\b(data|ml|machine learning|ai|analytics|bi|etl|scientist)\b/i],
  ['DevOps & Cloud', /\b(devops|sre|site reliability|cloud|platform|infrastructure|kubernetes)\b/i],
  ['QA & Testing', /\b(qa|quality|test|tester|testing|automation engineer|sdet)\b/i],
  ['Functional Consultant', /\bfunctional\b|\b(oracle|sap|fusion|ebs|hcm|scm|financials|salesforce|workday|servicenow)\b.*\bconsultant\b|\bconsultant\b.*\b(oracle|sap|fusion|hcm|scm)\b/i],
  ['Business Analyst', /\bbusiness analyst\b|\bba\b|\bproduct owner\b/i],
  ['Consultant', /\bconsultant\b/i],
  ['Developer', /\b(developer|engineer|programmer|sde|swe|member of technical staff|mts)\b/i],
  ['Support & Admin', /\b(support|administrator|admin|operations)\b/i],
  ['Designer', /\b(designer|ux|ui)\b/i],
];
export function roleFamilyOf(...titles: (string | null | undefined)[]): string | undefined {
  const t = titles.filter(Boolean).join(' | ');
  if (!t) return undefined;
  return ROLE_FAMILIES.find(([, re]) => re.test(t))?.[0];
}

/** Aliases per canonical skill (for building search strings). */
export const SKILL_ALIASES: Record<string, string[]> = Object.fromEntries(T.map(([n, a]) => [n, a]));
