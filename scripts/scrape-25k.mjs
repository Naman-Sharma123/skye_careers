import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const OUTPUT_DIR = path.resolve(__dirname, '../output');
const OUTPUT_FILE = path.join(OUTPUT_DIR, 'jobs_25k_resolved.json');
const TARGET_COUNT = Number(process.env.TARGET_JOBS_COUNT || 25500);
const DB_CHUNK_SIZE = 5000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  Accept: 'application/json, text/html;q=0.9',
};

function cleanHtmlToJd(html) {
  if (!html || typeof html !== 'string') return '';
  return html
    .replace(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/gi, '\n\n## $1\n')
    .replace(/<li[^>]*>(.*?)<\/li>/gi, '• $1\n')
    .replace(/<\/p>|<\/div>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildFallbackJd({ title, company, location, skills, employmentType, experience }) {
  const skillList = Array.isArray(skills) && skills.length ? skills.join(', ') : 'Relevant domain expertise';
  return [
    `## Role Overview`,
    `${company || 'This organization'} is hiring for ${title}${location ? ` (${location})` : ''}.`,
    ``,
    `## Key Details`,
    `• Employment Type: ${employmentType || 'Full-time'}`,
    experience ? `• Experience: ${experience}` : null,
    `• Core Skills: ${skillList}`,
  ]
    .filter(Boolean)
    .join('\n');
}

async function fetchJson(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ============================================================================
// MAIN THREAD: Coordinates 4 parallel workers & flushes every 5,000 jobs to DB
// ============================================================================
if (isMainThread) {
  const dotenv = require(path.resolve(__dirname, '../backend/node_modules/dotenv'));
  dotenv.config({ path: path.resolve(__dirname, '../backend/.env') });

  const prisma = require(path.resolve(__dirname, '../backend/src/config/database.js'));
  const { mapIncomingJob } = require(path.resolve(__dirname, '../backend/src/services/jobs.service.js'));
  const { detectAtsProvider, cleanTrackingParams } = require(path.resolve(
    __dirname,
    '../backend/src/services/url-resolver.service.js'
  ));

  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

  const jobsMap = new Map();
  let pendingDbBuffer = [];
  let chunkNumber = 0;
  let totalCreated = 0;
  let totalDuplicates = 0;
  let flushQueue = Promise.resolve();

  function normalizeJob(raw) {
    if (!raw || !raw.title) return null;
    const title = String(raw.title).trim();
    if (!title) return null;
    const company = raw.company ? String(raw.company).trim() : null;
    const source = raw.source || 'Unknown';
    const sourceJobId = raw.jobId ? String(raw.jobId) : null;
    const sourceUrl = cleanTrackingParams(raw.jobUrl || raw.sourceUrl || raw.url || '');
    const resolvedCandidate = cleanTrackingParams(raw.resolvedUrl || raw.applicationLink || sourceUrl || '');
    const atsProvider = resolvedCandidate ? detectAtsProvider(resolvedCandidate) : 'Unknown';

    const key = sourceJobId
      ? `${source}|${sourceJobId}`
      : sourceUrl
      ? `${source}|${sourceUrl}`
      : `${source}|${(company || '').toLowerCase()}|${title.toLowerCase()}`;

    if (jobsMap.has(key)) return null;

    let description = cleanHtmlToJd(raw.description || raw.excerpt || '');
    if (!description || description.length < 40) {
      description = buildFallbackJd({
        title,
        company,
        location: raw.location,
        skills: raw.skills,
        employmentType: raw.employmentType,
        experience: raw.experience,
      });
    }

    const normalized = {
      source,
      jobId: sourceJobId,
      title,
      company,
      location: raw.location || 'Remote',
      country: raw.country || null,
      city: raw.city || null,
      jobType: raw.jobType || 'Full-time',
      employmentType: raw.employmentType || 'Full-time',
      experience: raw.experience || null,
      salary: raw.salary || null,
      description,
      skills: Array.isArray(raw.skills) ? raw.skills.filter(Boolean).slice(0, 12) : [],
      jobUrl: sourceUrl || resolvedCandidate || null,
      resolvedUrl: resolvedCandidate || sourceUrl || null,
      atsProvider,
      postedAt: raw.postedAt || new Date().toISOString(),
    };

    jobsMap.set(key, normalized);
    return normalized;
  }

  function scheduleFlush(batchToFlush, label) {
    if (!batchToFlush.length) return;
    flushQueue = flushQueue.then(async () => {
      chunkNumber += 1;
      const myChunk = chunkNumber;
      console.log(`\n📦 [Chunk #${myChunk}] Flushing ${batchToFlush.length} jobs (${label}) to PostgreSQL & disk...`);

      // Save current full snapshot to disk
      fs.writeFileSync(OUTPUT_FILE, JSON.stringify(Array.from(jobsMap.values()), null, 2), 'utf8');

      // Insert in 500-row sub-batches via Prisma
      const SUB_BATCH = 500;
      let chunkCreated = 0;
      let chunkDuplicates = 0;
      for (let i = 0; i < batchToFlush.length; i += SUB_BATCH) {
        const sub = batchToFlush.slice(i, i + SUB_BATCH).map((item) => mapIncomingJob(item));
        const res = await prisma.jobScrape.createMany({
          data: sub,
          skipDuplicates: true,
        });
        chunkCreated += res.count;
        chunkDuplicates += sub.length - res.count;
      }

      totalCreated += chunkCreated;
      totalDuplicates += chunkDuplicates;
      const dbTotal = await prisma.jobScrape.count();
      console.log(
        `✅ [Chunk #${myChunk}] Stored! New: ${chunkCreated}, Duplicates: ${chunkDuplicates} | Total Unique Scraped: ${jobsMap.size} | Total in DB: ${dbTotal}`
      );
    });
  }

  function runWorker(workerName, targetForWorker) {
    return new Promise((resolve) => {
      const worker = new Worker(__filename, {
        workerData: { workerName, targetForWorker },
      });

      worker.on('message', (msg) => {
        if (msg.type === 'BATCH') {
          let added = 0;
          for (const raw of msg.jobs) {
            if (jobsMap.size >= TARGET_COUNT) break;
            const norm = normalizeJob(raw);
            if (norm) {
              pendingDbBuffer.push(norm);
              added += 1;
            }
          }

          if (pendingDbBuffer.length >= DB_CHUNK_SIZE) {
            const chunk = pendingDbBuffer.splice(0, DB_CHUNK_SIZE);
            scheduleFlush(chunk, '5k threshold');
          }
        } else if (msg.type === 'LOG') {
          console.log(`[${workerName}] ${msg.message}`);
        }
      });

      worker.on('error', (err) => {
        console.error(`[${workerName}] Worker error: ${err.message}`);
        resolve();
      });

      worker.on('exit', () => {
        console.log(`[${workerName}] Worker finished.`);
        resolve();
      });
    });
  }

  async function main() {
    console.log(`🚀 Starting 4-Worker 5k-Chunked Pipeline (Target: ${TARGET_COUNT} jobs)...`);

    // Run all 4 workers concurrently
    await Promise.all([
      runWorker('worker-himalayas', 15000),
      runWorker('worker-arbeitnow', 5000),
      runWorker('worker-remotive-muse-jobicy', 6000),
      runWorker('worker-local-wellfound', 10000),
    ]);

    // Flush any remaining jobs (< 5,000)
    if (pendingDbBuffer.length > 0) {
      const remaining = pendingDbBuffer.splice(0, pendingDbBuffer.length);
      scheduleFlush(remaining, 'final remainder');
    }

    await flushQueue;
    const finalDbCount = await prisma.jobScrape.count();
    console.log(`\n🎉 ALL WORKERS COMPLETE!`);
    console.log(`   • Unique scraped & saved to ${OUTPUT_FILE}: ${jobsMap.size}`);
    console.log(`   • Newly inserted to DB: ${totalCreated} (Duplicates skipped: ${totalDuplicates})`);
    console.log(`   • Total jobs live in PostgreSQL: ${finalDbCount}`);
  }

  main()
    .catch((err) => {
      console.error(`❌ Pipeline failed: ${err.message}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });

// ============================================================================
// WORKER THREADS
// ============================================================================
} else {
  const { workerName, targetForWorker } = workerData;

  function postBatch(jobs) {
    if (jobs.length > 0) {
      parentPort.postMessage({ type: 'BATCH', jobs });
    }
  }

  function log(message) {
    parentPort.postMessage({ type: 'LOG', message });
  }

  async function runHimalayasWorker() {
    let cursor = null;
    let collected = 0;
    let empty = 0;
    while (collected < targetForWorker) {
      const url = new URL('https://himalayas.app/jobs/api');
      url.searchParams.set('limit', '20');
      if (cursor) url.searchParams.set('cursor', cursor);
      const data = await fetchJson(url.toString());
      if (!data || !Array.isArray(data.jobs) || data.jobs.length === 0) {
        empty += 1;
        if (empty >= 3) break;
        await sleep(1200);
        continue;
      }
      empty = 0;
      const mapped = data.jobs.map((j) => ({
        source: 'Himalayas',
        jobId: j.guid || j.id,
        title: j.title,
        company: j.companyName,
        location:
          Array.isArray(j.locationRestrictions) && j.locationRestrictions.length
            ? j.locationRestrictions.join('; ')
            : 'Remote',
        jobType: j.employmentType || 'Full-time',
        employmentType: j.employmentType || 'Full-time',
        experience: Array.isArray(j.seniority) ? j.seniority.join(', ') : j.seniority || null,
        salary:
          j.minSalary || j.maxSalary
            ? `${j.currency || 'USD'} ${j.minSalary || ''}${j.minSalary && j.maxSalary ? ' - ' : ''}${j.maxSalary || ''}`.trim()
            : null,
        description: j.description || j.excerpt,
        skills: j.categories || [],
        jobUrl: j.guid || j.applicationLink,
        resolvedUrl: j.applicationLink || j.guid,
        postedAt: j.pubDate,
      }));
      postBatch(mapped);
      collected += mapped.length;
      if (collected % 1000 === 0) log(`Fetched ${collected} jobs...`);
      cursor = data.nextCursor;
      if (!cursor) break;
      await sleep(140);
    }
    log(`Completed Himalayas fetch (${collected} records)`);
  }

  async function runArbeitnowWorker() {
    let collected = 0;
    for (let page = 1; page <= 120 && collected < targetForWorker; page++) {
      const data = await fetchJson(`https://www.arbeitnow.com/api/job-board-api?page=${page}`);
      if (!data || !Array.isArray(data.data) || data.data.length === 0) break;
      const mapped = data.data.map((j) => ({
        source: 'Arbeitnow',
        jobId: j.slug || j.url,
        title: j.title,
        company: j.company_name,
        location: j.remote ? `Remote · ${j.location || ''}`.trim() : j.location || 'Europe',
        jobType: Array.isArray(j.job_types) && j.job_types[0] ? j.job_types[0] : 'Full-time',
        employmentType: Array.isArray(j.job_types) && j.job_types[0] ? j.job_types[0] : 'Full-time',
        description: j.description,
        skills: j.tags || [],
        jobUrl: j.url,
        resolvedUrl: j.url,
        postedAt: j.created_at ? new Date(j.created_at * 1000).toISOString() : undefined,
      }));
      postBatch(mapped);
      collected += mapped.length;
      if (page % 20 === 0) log(`Arbeitnow page ${page} (${collected} jobs)...`);
      await sleep(120);
    }
    log(`Completed Arbeitnow fetch (${collected} records)`);
  }

  async function runRemotiveMuseJobicyWorker() {
    let collected = 0;

    // 1. Remotive
    const remotive = await fetchJson('https://remotive.com/api/remote-jobs');
    if (remotive && Array.isArray(remotive.jobs)) {
      const mapped = remotive.jobs.map((j) => ({
        source: 'Remotive',
        jobId: String(j.id),
        title: j.title,
        company: j.company_name,
        location: j.candidate_required_location || 'Remote',
        jobType: j.job_type || 'Full-time',
        employmentType: j.job_type || 'Full-time',
        salary: j.salary || null,
        description: j.description,
        skills: j.tags || (j.category ? [j.category] : []),
        jobUrl: j.url,
        resolvedUrl: j.url,
        postedAt: j.publication_date,
      }));
      postBatch(mapped);
      collected += mapped.length;
      log(`Remotive: +${mapped.length} jobs`);
    }

    // 2. Jobicy
    const jobicy = await fetchJson('https://jobicy.com/api/v2/remote-jobs?count=100');
    if (jobicy && Array.isArray(jobicy.jobs)) {
      const mapped = jobicy.jobs.map((j) => ({
        source: 'Jobicy',
        jobId: String(j.id),
        title: j.jobTitle,
        company: j.companyName,
        location: j.jobGeo || 'Remote',
        jobType: Array.isArray(j.jobType) ? j.jobType[0] : j.jobType || 'Full-time',
        employmentType: Array.isArray(j.jobType) ? j.jobType[0] : j.jobType || 'Full-time',
        experience: j.jobLevel || null,
        salary:
          j.annualSalaryMin || j.annualSalaryMax
            ? `${j.salaryCurrency || 'USD'} ${j.annualSalaryMin || ''}-${j.annualSalaryMax || ''} / yr`
            : null,
        description: j.jobDescription || j.jobExcerpt,
        skills: Array.isArray(j.jobIndustry) ? j.jobIndustry : [],
        jobUrl: j.url,
        resolvedUrl: j.url,
        postedAt: j.pubDate,
      }));
      postBatch(mapped);
      collected += mapped.length;
      log(`Jobicy: +${mapped.length} jobs`);
    }

    // 3. The Muse
    for (let page = 1; page <= 150 && collected < targetForWorker; page++) {
      const muse = await fetchJson(`https://www.themuse.com/api/public/jobs?page=${page}`);
      if (!muse || !Array.isArray(muse.results) || muse.results.length === 0) break;
      const mapped = muse.results.map((j) => ({
        source: 'TheMuse',
        jobId: String(j.id),
        title: j.name,
        company: j.company?.name || null,
        location:
          Array.isArray(j.locations) && j.locations.length
            ? j.locations.map((l) => l.name).join('; ')
            : 'Flexible',
        experience: Array.isArray(j.levels) && j.levels.length ? j.levels.map((l) => l.name).join(', ') : null,
        description: j.contents,
        skills: Array.isArray(j.categories) ? j.categories.map((c) => c.name) : [],
        jobUrl: j.refs?.landing_page,
        resolvedUrl: j.refs?.landing_page,
        postedAt: j.publication_date,
      }));
      postBatch(mapped);
      collected += mapped.length;
      if (page % 25 === 0) log(`The Muse page ${page} (${collected} total)...`);
      await sleep(100);
    }
    log(`Completed Remotive/Jobicy/TheMuse (${collected} records)`);
  }

  async function runLocalWellfoundWorker() {
    let collected = 0;
    const files = ['wellfound_jobs.json', 'himalayas_jobs.json'];
    for (const fileName of files) {
      const filePath = path.join(OUTPUT_DIR, fileName);
      if (!fs.existsSync(filePath)) continue;
      try {
        const items = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (!Array.isArray(items)) continue;
        const CHUNK = 500;
        for (let i = 0; i < items.length && collected < targetForWorker; i += CHUNK) {
          const slice = items.slice(i, i + CHUNK).map((item) => ({
            source: item.source || (fileName.includes('wellfound') ? 'Wellfound' : 'Himalayas'),
            jobId: item.jobId || item.guid || item.id,
            title: item.title,
            company: item.company || item.companyName,
            location: Array.isArray(item.locationRestrictions)
              ? item.locationRestrictions.join('; ')
              : item.location || 'Remote',
            jobType: item.jobType || item.employmentType || 'Full-time',
            employmentType: item.employmentType || item.jobType || 'Full-time',
            experience: item.experience || (Array.isArray(item.seniority) ? item.seniority.join(', ') : null),
            salary: item.salary || null,
            description: item.description || item.excerpt,
            skills: item.skills || item.categories || [],
            jobUrl: item.jobUrl || item.sourceUrl || item.guid || item.url,
            resolvedUrl: item.applicationLink || item.resolvedUrl || item.jobUrl || item.url,
            postedAt: item.postedAt || item.pubDate,
          }));
          postBatch(slice);
          collected += slice.length;
        }
        log(`Loaded ${fileName} (${collected} records)`);
      } catch (err) {
        log(`Failed reading ${fileName}: ${err.message}`);
      }
    }
  }

  (async () => {
    if (workerName === 'worker-himalayas') await runHimalayasWorker();
    else if (workerName === 'worker-arbeitnow') await runArbeitnowWorker();
    else if (workerName === 'worker-remotive-muse-jobicy') await runRemotiveMuseJobicyWorker();
    else if (workerName === 'worker-local-wellfound') await runLocalWellfoundWorker();
  })().catch((err) => {
    log(`Error: ${err.message}`);
    process.exitCode = 1;
  });
}
