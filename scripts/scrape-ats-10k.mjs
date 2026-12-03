import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dotenv = require(path.resolve(__dirname, '../backend/node_modules/dotenv'));
dotenv.config({ path: path.resolve(__dirname, '../backend/.env') });

const prisma = require(path.resolve(__dirname, '../backend/src/config/database.js'));
const { mapIncomingJob } = require(path.resolve(__dirname, '../backend/src/services/jobs.service.js'));
const { detectAtsProvider, cleanTrackingParams } = require(path.resolve(
  __dirname,
  '../backend/src/services/url-resolver.service.js'
));

const OUTPUT_FILE = path.resolve(__dirname, '../output/ats_jobs_extra.json');
const DB_CHUNK_SIZE = 5000;

const GREENHOUSE_BOARDS = [
  'stripe', 'airbnb', 'coinbase', 'databricks', 'figma', 'discord', 'notion', 'openai',
  'anthropic', 'scaleai', 'brex', 'chime', 'robinhood', 'instacart', 'doordash', 'lyft',
  'pinterest', 'reddit', 'dropbox', 'box', 'twilio', 'okta', 'datadog', 'cloudflare',
  'mongodb', 'elastic', 'hashicorp', 'gitlab', 'vercel', 'supabase', 'linear', 'loom',
  'airtable', 'asana', 'clickup', 'monday', 'miro', 'canva', 'grammarly', 'duolingo',
  'coursera', 'udemy', 'quizlet', 'chegg', 'affirm', 'klarna', 'plaid', 'marqeta',
  'ramp', 'mercury', 'carta', 'gusto', 'rippling', 'deel', 'remotecom', 'lattice',
  'cultureamp', 'gong', 'outreach', 'salesloft', 'hubspot', 'intercom', 'zendesk',
  'freshworks', 'segment', 'amplitude', 'mixpanel', 'posthog', 'sentry', 'launchdarkly',
  'planetscale', 'cockroachlabs', 'confluent', 'snowflake', 'fivetran', 'dbt', 'airbyte',
  'retool', 'webflow', 'framer', 'netlify', 'render', 'fly', 'railway', 'modal',
  'weightsandbiases', 'huggingface', 'cohere', 'mistral', 'perplexity', 'runwayml',
  'anduril', 'palantir', 'verkada', 'samsara', 'flexport', 'convoy', 'toast',
  'square', 'block', 'sofi', 'wealthfront', 'betterment', 'robinhood', 'opensea',
  'alchemy', 'chainalysis', 'fireblocks', 'consensys', 'uniswap', 'dydx',
  'epicgames', 'riotgames', 'roblox', 'unity', 'niantic', 'twitch', 'spotify',
  'soundcloud', 'netflix', 'roku', 'peloton', 'whoop', 'oura', 'strava',
];

const LEVER_BOARDS = [
  'netflix', 'spotify', 'palantir', 'plaid', 'figma', 'discord', 'twitch', 'benchling',
  'zoox', 'cruise', 'nuro', 'waymo', 'scale', 'verkada', 'brex', 'wealthfront',
  'robinhood', 'coinbase', 'kraken', 'ledger', 'anchorage', 'attentive', 'klaviyo',
  'highspot', 'gong', 'chorus', 'clari', 'outreach', 'drift', 'qualified',
  'netlify', 'vercel', 'sourcegraph', 'gitpod', 'replit', 'postman', 'insomnia',
  'sonarsource', 'snyk', 'lacework', 'wiz', 'orca', 'armis', 'axonius',
  'fivetran', 'hightouch', 'census', 'rudderstack', 'monte-carlo', 'hex',
  'coda', 'roam', 'superhuman', 'front', 'loom', 'descript', 'kapwing',
];

const ASHBY_BOARDS = [
  'openai', 'ramp', 'linear', 'vercel', 'replit', 'vanta', 'deel', 'mercury',
  'perplexity', 'cursor', 'anysphere', 'modal', 'posthog', 'supabase', 'resend',
  'clerk', 'convex', 'liveblocks', 'partykit', 'cal', 'dub', 'raycast', 'warp',
  'zed', 'browserbase', 'firecrawl', 'e2b', 'together', 'baseten', 'replicate',
];

function cleanHtml(html) {
  if (!html || typeof html !== 'string') return '';
  return html
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/gi, '\n\n## $1\n')
    .replace(/<li[^>]*>(.*?)<\/li>/gi, '• $1\n')
    .replace(/<\/p>|<\/div>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function fetchJson(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGreenhouseBoard(slug) {
  const data = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`);
  if (!data || !Array.isArray(data.jobs)) return [];
  const company = slug.charAt(0).toUpperCase() + slug.slice(1);
  return data.jobs.map((j) => {
    const url = cleanTrackingParams(j.absolute_url || '');
    return {
      source: 'Greenhouse',
      jobId: `gh-${slug}-${j.id}`,
      title: j.title,
      company,
      location: j.location?.name || 'Remote',
      jobType: 'Full-time',
      employmentType: 'Full-time',
      description: cleanHtml(j.content) || `${company} is hiring for ${j.title} (${j.location?.name || 'Remote'}).`,
      skills: (j.departments || []).map((d) => d.name).filter(Boolean),
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Greenhouse',
      postedAt: j.updated_at || new Date().toISOString(),
    };
  });
}

async function fetchLeverBoard(slug) {
  const data = await fetchJson(`https://api.lever.co/v0/postings/${slug}?mode=json`);
  if (!Array.isArray(data)) return [];
  const company = slug.charAt(0).toUpperCase() + slug.slice(1);
  return data.map((j) => {
    const url = cleanTrackingParams(j.hostedUrl || j.applyUrl || '');
    const desc = [
      cleanHtml(j.descriptionPlain || j.description || ''),
      ...(Array.isArray(j.lists) ? j.lists.map((l) => `## ${l.text}\n${cleanHtml(l.content)}`) : []),
      cleanHtml(j.additionalPlain || j.additional || ''),
    ]
      .filter(Boolean)
      .join('\n\n');
    return {
      source: 'Lever',
      jobId: `lv-${slug}-${j.id}`,
      title: j.text,
      company,
      location: j.categories?.location || j.workplaceType || 'Remote',
      jobType: j.categories?.commitment || 'Full-time',
      employmentType: j.categories?.commitment || 'Full-time',
      description: desc || `${company} is hiring for ${j.text}.`,
      skills: [j.categories?.team, j.categories?.department].filter(Boolean),
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Lever',
      postedAt: j.createdAt ? new Date(j.createdAt).toISOString() : new Date().toISOString(),
    };
  });
}

async function fetchAshbyBoard(slug) {
  const data = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
  if (!data || !Array.isArray(data.jobs)) return [];
  const company = slug.charAt(0).toUpperCase() + slug.slice(1);
  return data.jobs.map((j) => {
    const url = cleanTrackingParams(j.applyUrl || j.jobUrl || '');
    return {
      source: 'Ashby',
      jobId: `ash-${slug}-${j.id}`,
      title: j.title,
      company,
      location: j.location || (j.isRemote ? 'Remote' : 'Hybrid'),
      jobType: j.employmentType || 'Full-time',
      employmentType: j.employmentType || 'Full-time',
      description: cleanHtml(j.descriptionHtml || j.descriptionPlain || '') || `${company} is hiring for ${j.title}.`,
      skills: [j.department, j.team].filter(Boolean),
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Ashby',
      postedAt: j.publishedAt || new Date().toISOString(),
    };
  });
}

async function fetchRemoteOk() {
  const data = await fetchJson('https://remoteok.com/api');
  if (!Array.isArray(data)) return [];
  return data
    .filter((j) => j && j.position)
    .map((j) => {
      const url = cleanTrackingParams(j.apply_url || j.url || '');
      return {
        source: 'RemoteOK',
        jobId: `rok-${j.id}`,
        title: j.position,
        company: j.company,
        location: j.location || 'Remote',
        jobType: 'Full-time',
        employmentType: 'Full-time',
        salary: j.salary_min || j.salary_max ? `USD ${j.salary_min || ''} - ${j.salary_max || ''}` : null,
        description: cleanHtml(j.description) || `${j.company} is hiring ${j.position}.`,
        skills: Array.isArray(j.tags) ? j.tags : [],
        jobUrl: cleanTrackingParams(j.url || url),
        resolvedUrl: url,
        atsProvider: detectAtsProvider(url),
        postedAt: j.date || new Date().toISOString(),
      };
    });
}

async function runPool(items, concurrency, fn, onBatch) {
  for (let i = 0; i < items.length; i += concurrency) {
    const slice = items.slice(i, i + concurrency);
    const results = await Promise.all(slice.map(fn));
    for (const r of results) {
      if (Array.isArray(r) && r.length > 0) await onBatch(r);
    }
  }
}

async function main() {
  const startDb = await prisma.jobScrape.count();
  console.log(`🚀 Starting ATS + Direct-URL Scraper | Current DB Count: ${startDb}`);

  const allCollected = [];
  let buffer = [];
  let chunkNum = 0;

  async function flushBuffer(label) {
    if (!buffer.length) return;
    chunkNum += 1;
    const toInsert = buffer.splice(0, buffer.length);
    console.log(`\n📦 [ATS Chunk #${chunkNum}] Flushing ${toInsert.length} jobs (${label}) to PostgreSQL...`);
    let created = 0;
    let dupes = 0;
    for (let i = 0; i < toInsert.length; i += 500) {
      const sub = toInsert.slice(i, i + 500).map((j) => mapIncomingJob(j));
      const res = await prisma.jobScrape.createMany({ data: sub, skipDuplicates: true });
      created += res.count;
      dupes += sub.length - res.count;
    }
    const nowDb = await prisma.jobScrape.count();
    console.log(`✅ [ATS Chunk #${chunkNum}] Stored! New: ${created}, Duplicates: ${dupes} | Total in DB: ${nowDb}`);
  }

  async function ingestBatch(jobs) {
    for (const j of jobs) {
      if (!j.title) continue;
      allCollected.push(j);
      buffer.push(j);
      if (buffer.length >= DB_CHUNK_SIZE) {
        await flushBuffer('5k threshold');
      }
    }
  }

  console.log(`\n[1/4] Fetching RemoteOK...`);
  await ingestBatch(await fetchRemoteOk());

  console.log(`\n[2/4] Fetching ${GREENHOUSE_BOARDS.length} Greenhouse company boards...`);
  await runPool(GREENHOUSE_BOARDS, 10, fetchGreenhouseBoard, ingestBatch);

  console.log(`\n[3/4] Fetching ${LEVER_BOARDS.length} Lever company boards...`);
  await runPool(LEVER_BOARDS, 10, fetchLeverBoard, ingestBatch);

  console.log(`\n[4/4] Fetching ${ASHBY_BOARDS.length} Ashby company boards...`);
  await runPool(ASHBY_BOARDS, 10, fetchAshbyBoard, ingestBatch);

  await flushBuffer('final remainder');

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(allCollected, null, 2), 'utf8');
  const finalDb = await prisma.jobScrape.count();
  console.log(`\n🎉 ATS SCRAPE COMPLETE! Collected: ${allCollected.length} | Total Live Jobs in DB: ${finalDb}`);
}

main()
  .catch((err) => {
    console.error('Error:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
