const prisma = require('../config/database');

const ATS_PATTERNS = [
  { name: 'Greenhouse', regex: /boards\.greenhouse\.io|job-boards\.greenhouse\.io/i },
  { name: 'Lever', regex: /jobs\.lever\.co/i },
  { name: 'Ashby', regex: /jobs\.ashbyhq\.com/i },
  { name: 'Workday', regex: /myworkdayjobs\.com/i },
  { name: 'SmartRecruiters', regex: /jobs\.smartrecruiters\.com/i },
  { name: 'Workable', regex: /apply\.workable\.com/i },
  { name: 'BambooHR', regex: /\.bamboohr\.com\/careers/i },
  { name: 'iCIMS', regex: /\.icims\.com/i },
  { name: 'Recruitee', regex: /\.recruitee\.com/i },
  { name: 'Teamtailor', regex: /\.teamtailor\.com/i },
  { name: 'Rippling', regex: /ats\.rippling\.com/i },
  { name: 'JazzHR', regex: /applytojob\.com/i },
  { name: 'Personio', regex: /\.personio\.de|\.personio\.com/i },
  { name: 'BreezyHR', regex: /\.breezy\.hr/i },
  { name: 'Comeet', regex: /comeet\.com\/jobs/i },
];

const AGGREGATOR_HOSTS = [
  'himalayas.app',
  'wellfound.com',
  'angel.co',
  'remotive.com',
  'arbeitnow.com',
  'jobicy.com',
  'remoteok.com',
  'remoteok.io',
  'themuse.com',
];

const TRACKING_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'source',
  'fbclid',
  'gclid',
];

function detectAtsProvider(urlString) {
  if (!urlString) return 'Direct';
  for (const ats of ATS_PATTERNS) {
    if (ats.regex.test(urlString)) return ats.name;
  }
  try {
    const host = new URL(urlString).hostname.toLowerCase();
    if (AGGREGATOR_HOSTS.some((agg) => host.includes(agg))) {
      return 'Aggregator';
    }
    return 'Direct';
  } catch {
    return 'Direct';
  }
}

function cleanTrackingParams(urlString) {
  if (!urlString) return null;
  try {
    const parsed = new URL(urlString);
    for (const param of TRACKING_PARAMS) {
      parsed.searchParams.delete(param);
    }
    return parsed.toString();
  } catch {
    return urlString;
  }
}

function isAggregatorUrl(urlString) {
  if (!urlString) return false;
  try {
    const host = new URL(urlString).hostname.toLowerCase();
    return AGGREGATOR_HOSTS.some((agg) => host.includes(agg));
  } catch {
    return false;
  }
}

/**
 * Extracts a direct ATS or external apply URL from an aggregator HTML page
 */
function extractDirectUrlFromHtml(html, baseUrl) {
  if (!html || typeof html !== 'string') return null;

  // 1. Direct ATS links anywhere in HTML
  const hrefRegex = /href=["'](https?:\/\/[^"'\s>]+)["']/gi;
  let match;
  while ((match = hrefRegex.exec(html)) !== null) {
    const candidate = match[1];
    if (ATS_PATTERNS.some((ats) => ats.regex.test(candidate))) {
      return cleanTrackingParams(candidate);
    }
  }

  // 2. JSON-LD or embedded JSON applicationLink / applyUrl / directApplyUrl
  const jsonUrlRegex = /"(?:applicationLink|applyUrl|directApplyUrl|externalUrl|companyWebsiteUrl)"\s*:\s*"(https?:[^"\\]+)"/i;
  const jsonMatch = jsonUrlRegex.exec(html);
  if (jsonMatch && jsonMatch[1] && !isAggregatorUrl(jsonMatch[1])) {
    return cleanTrackingParams(jsonMatch[1]);
  }

  // 3. Anchor tags with "Apply" text pointing outside the aggregator
  const applyAnchorRegex = /<a[^>]+href=["'](https?:\/\/[^"'\s>]+)["'][^>]*>[^<]*(?:apply|application)[^<]*<\/a>/gi;
  while ((match = applyAnchorRegex.exec(html)) !== null) {
    const candidate = match[1];
    if (!isAggregatorUrl(candidate) && (!baseUrl || !candidate.startsWith(baseUrl))) {
      return cleanTrackingParams(candidate);
    }
  }

  return null;
}

/**
 * Resolves a single raw/aggregator URL to a direct employer/ATS URL when possible
 */
async function resolveTargetUrl(rawUrl, timeoutMs = 8000) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { resolvedUrl: null, atsProvider: 'Unknown', isDirectAts: false };
  }

  const normalizedInput = cleanTrackingParams(rawUrl.trim());
  const initialProvider = detectAtsProvider(normalizedInput);

  // Already a direct ATS link — no network hop needed
  if (initialProvider !== 'Aggregator' && initialProvider !== 'Direct') {
    return {
      resolvedUrl: normalizedInput,
      atsProvider: initialProvider,
      isDirectAts: true,
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const response = await fetch(normalizedInput, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      },
    });
    clearTimeout(timer);

    const finalUrl = cleanTrackingParams(response.url || normalizedInput);
    const finalProvider = detectAtsProvider(finalUrl);

    if (finalProvider !== 'Aggregator') {
      return {
        resolvedUrl: finalUrl,
        atsProvider: finalProvider,
        isDirectAts: finalProvider !== 'Direct',
      };
    }

    // Still on aggregator host — inspect HTML for direct apply URL
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      const html = await response.text();
      const extracted = extractDirectUrlFromHtml(html, finalUrl);
      if (extracted) {
        const extractedProvider = detectAtsProvider(extracted);
        return {
          resolvedUrl: extracted,
          atsProvider: extractedProvider,
          isDirectAts: extractedProvider !== 'Direct' && extractedProvider !== 'Aggregator',
        };
      }
    }

    return {
      resolvedUrl: finalUrl,
      atsProvider: finalProvider,
      isDirectAts: false,
    };
  } catch {
    return {
      resolvedUrl: normalizedInput,
      atsProvider: initialProvider,
      isDirectAts: false,
    };
  }
}

/**
 * Resolves and caches the apply URL for a database job record
 */
async function resolveJobUrlById(jobId, { force = false } = {}) {
  const job = await prisma.jobScrape.findUnique({ where: { id: jobId } });
  if (!job) return null;

  const candidateUrl =
    job.resolvedUrl ||
    job.rawData?.applicationLink ||
    job.rawData?.applyUrl ||
    job.sourceUrl ||
    job.rawData?.url ||
    null;

  if (!force && job.resolvedUrl) {
    const provider = job.atsProvider || detectAtsProvider(job.resolvedUrl);
    return {
      jobId: job.id,
      title: job.title,
      company: job.company,
      sourceUrl: job.sourceUrl,
      resolvedUrl: job.resolvedUrl,
      atsProvider: provider,
      isDirectAts: provider !== 'Aggregator' && provider !== 'Unknown',
      internalApplyUrl: `/api/jobs/${job.id}/apply`,
      cached: true,
    };
  }

  const resolution = await resolveTargetUrl(candidateUrl);
  const finalResolved = resolution.resolvedUrl || job.sourceUrl || candidateUrl;

  if (finalResolved) {
    await prisma.jobScrape.update({
      where: { id: job.id },
      data: {
        resolvedUrl: finalResolved,
        atsProvider: resolution.atsProvider,
        resolvedAt: new Date(),
      },
    }).catch(() => {});
  }

  return {
    jobId: job.id,
    title: job.title,
    company: job.company,
    sourceUrl: job.sourceUrl,
    resolvedUrl: finalResolved,
    atsProvider: resolution.atsProvider,
    isDirectAts: resolution.isDirectAts,
    internalApplyUrl: `/api/jobs/${job.id}/apply`,
    cached: false,
  };
}

/**
 * Batch resolves unresolved jobs in the database
 */
async function resolveBatch({ limit = 50, concurrency = 5 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 250);
  const jobs = await prisma.jobScrape.findMany({
    where: { resolvedUrl: null, sourceUrl: { not: null } },
    take: safeLimit,
    orderBy: { createdAt: 'desc' },
    select: { id: true, sourceUrl: true, rawData: true },
  });

  let resolvedCount = 0;
  for (let i = 0; i < jobs.length; i += concurrency) {
    const chunk = jobs.slice(i, i + concurrency);
    await Promise.all(
      chunk.map(async (job) => {
        const res = await resolveJobUrlById(job.id, { force: true });
        if (res?.resolvedUrl) resolvedCount += 1;
      })
    );
  }

  return { processed: jobs.length, resolved: resolvedCount };
}

module.exports = {
  detectAtsProvider,
  cleanTrackingParams,
  resolveTargetUrl,
  resolveJobUrlById,
  resolveBatch,
};
