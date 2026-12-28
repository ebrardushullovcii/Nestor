/** Speech hints, never text replacements. Biasing every call toward words
 * like "deadlock" also changed everyday speech ("a deadline") in replay. */
export const core = [
  "Kubernetes",
  "PostgreSQL",
  "TypeScript",
  "OAuth",
  "Redis",
  "Kafka",
  "GraphQL",
  "mutex",
  "semaphore",
  "write throughput",
  "read throughput",
  "latency",
];
const catalog = [
  // As an unconditional hint this turned ATM into API in compressed speech.
  "API",
  "Elasticsearch",
  "Terraform",
  "Docker",
  "NGINX",
  "TLS",
  "Python",
  "React",
  "gRPC",
  "Rust",
  "Linux",
  "Graphite",
  "JavaScript",
  "Java",
  "Kotlin",
  "Swift",
  "Golang",
  "Ruby",
  "Rails",
  "PHP",
  "Scala",
  "Bash",
  "SQL",
  "MySQL",
  "SQLite",
  "MongoDB",
  "DynamoDB",
  "Cassandra",
  "MariaDB",
  "RabbitMQ",
  "OpenSearch",
  "Snowflake",
  "Redshift",
  "BigQuery",
  "Databricks",
  "Spark",
  "Hadoop",
  "ClickHouse",
  "AWS",
  "Azure",
  "GCP",
  "Lambda",
  "EC2",
  "S3",
  "IAM",
  "VPC",
  "CloudFront",
  "Cloudflare",
  "Route 53",
  "Ansible",
  "Jenkins",
  "GitHub",
  "GitLab",
  "DevOps",
  "Helm",
  "Prometheus",
  "Grafana",
  "Datadog",
  "OpenTelemetry",
  "CI/CD",
  "Vue",
  "Angular",
  "Node.js",
  "Next.js",
  "Express",
  "NestJS",
  "Django",
  "FastAPI",
  "Spring Boot",
  "Flask",
  "Electron",
  "Vite",
  "React Native",
  "Android",
  "iOS",
  "macOS",
  "HTML",
  "CSS",
  "DOM",
  "JSX",
  "JSON",
  "YAML",
  "XML",
  "REST",
  "WebSocket",
  "HTTP",
  "HTTPS",
  "TCP",
  "UDP",
  "IP",
  "DNS",
  "CDN",
  "CORS",
  "CSRF",
  "XSS",
  "JWT",
  "SSO",
  "SAML",
  "OIDC",
  "OAuth2",
  "Git",
  "npm",
  "pnpm",
  "yarn",
  "pip",
  "pytest",
  "Jest",
  "Playwright",
  "Selenium",
  "Cypress",
  "JUnit",
  "Maven",
  "Gradle",
  "JVM",
  "WebAssembly",
  "C++",
  "C#",
  ".NET",
  "LLM",
  "RAG",
  "GPU",
  "CPU",
  "CUDA",
  "PyTorch",
  "TensorFlow",
  "NumPy",
  "pandas",
  "scikit-learn",
  "OpenAI",
  "ChatGPT",
  "Whisper",
  "Parakeet",
  "embeddings",
  "tokenizer",
  "neural network",
  "vector database",
  "microservices",
  "concurrency",
  "deadlock",
  "multithreading",
  "thread",
  "idempotency",
  "sharding",
  "replication",
  "partitioning",
  "indexing",
  "backpressure",
  "round robin",
  "load balancer",
  "rate limiting",
  "cache miss",
  "cache hit",
  "eventual consistency",
  "binary tree",
  "binary search",
  "hash map",
  "linked list",
  "dynamic programming",
  "Big O",
];
const names = new Map(
  [...core, ...catalog].map((term) => [term.toLowerCase(), term]),
);
const alternatives = [...core, ...catalog]
  .sort((a, b) => b.length - a.length)
  .map((term) => term.replace(/[.+]/g, "\\$&"))
  .join("|");
const terms = new RegExp(
  "(?<![\\p{L}\\p{N}_])(?:" + alternatives + ")(?![\\p{L}\\p{N}_])",
  "giu",
);

/** Only names in the built-in catalog can cross into the local decoder.
 * Neither source documents nor the person's custom replacements go there. */
export function technicalTerms(...texts: string[]) {
  const found = new Set<string>();
  for (const text of texts) {
    for (const [match] of text.matchAll(terms)) {
      const name = names.get(match.toLowerCase());
      if (name) found.add(name);
    }
  }
  return [...found];
}

const words = (text: string) =>
  text
    .toLowerCase()
    .trim()
    .split(/\s+/u)
    .map((word) => word.replace(/[.,?!:;]+$/u, ""));

/** Both readings must cover the same phrase. Only a single changed term
 * qualifies, never an appended instruction, a number or a whole sentence. */
export function correctedTerm(heard: string, corrected: string) {
  if (!heard || !corrected || heard === corrected) return;
  const from = words(heard);
  const to = words(corrected);
  let start = 0;
  while (start < from.length && from[start] === to[start]) start++;
  let end = from.length;
  let stop = to.length;
  while (end > start && stop > start && from[end - 1] === to[stop - 1]) {
    end--;
    stop--;
  }
  if (!shortChange(end - start) || !shortChange(stop - start)) return;
  const changed = from.slice(start, end).join(" ");
  if (/\b(?:no|not|never|without|\d+)\b/u.test(changed)) return;
  return coveringTerm(corrected, to, { start, stop });
}

const shortChange = (length: number) => length > 0 && length <= 3;

function coveringTerm(
  corrected: string,
  to: string[],
  { start, stop }: { start: number; stop: number },
) {
  // A shared suffix can be part of the term, as in "ride throughput".
  for (const term of technicalTerms(corrected)) {
    const tokens = words(term);
    for (let at = Math.max(0, stop - tokens.length); at <= start; at++) {
      if (tokens.every((word, i) => to[at + i] === word)) return term;
    }
  }
}
