import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dotenv = require(path.resolve(__dirname, '../backend/node_modules/dotenv'));
dotenv.config({ path: path.resolve(__dirname, '../backend/.env') });

const prisma = require(path.resolve(__dirname, '../backend/src/config/database.js'));

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const daysArg = args.find((a) => a.startsWith('--days='));
const MAX_AGE_DAYS = Number(daysArg ? daysArg.split('=')[1] : process.env.MAX_JOB_AGE_DAYS || 90);

async function main() {
  const cutoffDate = new Date(Date.now() - MAX_AGE_DAYS * 86400000);
  const startCount = await prisma.jobScrape.count();

  console.log(`🧹 Skye Careers — Expired & Old Jobs Cleanup`);
  console.log(`   • Mode:          ${dryRun ? 'DRY RUN (no rows deleted)' : 'LIVE DELETE'}`);
  console.log(`   • Max job age:   ${MAX_AGE_DAYS} days (cutoff: ${cutoffDate.toISOString().split('T')[0]})`);
  console.log(`   • Current jobs:  ${startCount}`);

  // 1. Old postedDate (> MAX_AGE_DAYS)
  const oldPostedCount = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS cnt FROM job_scrape
    WHERE ("postedDate" IS NOT NULL AND "postedDate" < ${cutoffDate})
       OR ("postedDate" IS NULL AND "createdAt" < ${cutoffDate})
  `;

  // 2. Explicitly closed / expired wording in title or description (safe ILIKE patterns — zero regex escaping risk!)
  const explicitClosedCount = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS cnt FROM job_scrape
    WHERE description ILIKE '%no longer accepting applications%'
       OR description ILIKE '%this position has been filled%'
       OR description ILIKE '%this job has expired%'
       OR description ILIKE '%applications are now closed%'
       OR description ILIKE '%role is no longer open%'
       OR description ILIKE '%job posting has expired%'
       OR title ILIKE '%[closed]%'
       OR title ILIKE '%(closed)%'
       OR title ILIKE '%[expired]%'
       OR title ILIKE '%(expired)%'
       OR title ILIKE '%no longer accepting%'
  `;

  // 3. Corrupted future postedDate (> 2 days ahead)
  const futureDateCount = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS cnt FROM job_scrape
    WHERE "postedDate" > NOW() + INTERVAL '2 days'
  `;

  const oldCnt = oldPostedCount?.[0]?.cnt ?? 0;
  const closedCnt = explicitClosedCount?.[0]?.cnt ?? 0;
  const futureCnt = futureDateCount?.[0]?.cnt ?? 0;

  console.log(`\n📊 Matched candidates for cleanup:`);
  console.log(`   • Older than ${MAX_AGE_DAYS} days:            ${oldCnt}`);
  console.log(`   • Explicitly closed / expired:     ${closedCnt}`);
  console.log(`   • Invalid future posted dates:     ${futureCnt}`);

  // Also check explicit past deadlines stored in rawData (validThrough / deadline / closingDate / expirationDate)
  const rawDeadlineRows = await prisma.$queryRaw`
    SELECT id, title, company,
      COALESCE(
        "rawData"->>'validThrough',
        "rawData"->>'expirationDate',
        "rawData"->>'closingDate',
        "rawData"->>'deadline',
        "rawData"->>'expiryDate',
        "rawData"->>'applyBy'
      ) AS deadline_str
    FROM job_scrape
    WHERE "rawData" IS NOT NULL
      AND (
        "rawData" ? 'validThrough'
        OR "rawData" ? 'expirationDate'
        OR "rawData" ? 'closingDate'
        OR "rawData" ? 'deadline'
        OR "rawData" ? 'expiryDate'
        OR "rawData" ? 'applyBy'
      )
  `;

  const nowMs = Date.now();
  const expiredDeadlineIds = [];
  for (const r of rawDeadlineRows || []) {
    if (!r.deadline_str) continue;
    const ms = Date.parse(String(r.deadline_str));
    if (!Number.isNaN(ms) && ms < nowMs) {
      expiredDeadlineIds.push(r.id);
    }
  }
  console.log(`   • Past rawData apply deadlines:    ${expiredDeadlineIds.length}`);

  if (dryRun) {
    console.log(`\nℹ️ Dry run finished — re-run without --dry-run to remove expired jobs.`);
    return;
  }

  let totalDeleted = 0;

  // Delete 1: jobs older than MAX_AGE_DAYS
  const d1 = await prisma.$executeRaw`
    DELETE FROM job_scrape
    WHERE ("postedDate" IS NOT NULL AND "postedDate" < ${cutoffDate})
       OR ("postedDate" IS NULL AND "createdAt" < ${cutoffDate})
  `;
  totalDeleted += Number(d1 || 0);
  console.log(`   ✓ Deleted old (> ${MAX_AGE_DAYS}d) jobs: ${d1}`);

  // Delete 2: explicitly closed/expired text (safe ILIKE patterns)
  const d2 = await prisma.$executeRaw`
    DELETE FROM job_scrape
    WHERE description ILIKE '%no longer accepting applications%'
       OR description ILIKE '%this position has been filled%'
       OR description ILIKE '%this job has expired%'
       OR description ILIKE '%applications are now closed%'
       OR description ILIKE '%role is no longer open%'
       OR description ILIKE '%job posting has expired%'
       OR title ILIKE '%[closed]%'
       OR title ILIKE '%(closed)%'
       OR title ILIKE '%[expired]%'
       OR title ILIKE '%(expired)%'
       OR title ILIKE '%no longer accepting%'
  `;
  totalDeleted += Number(d2 || 0);
  console.log(`   ✓ Deleted explicitly closed jobs: ${d2}`);

  // Delete 3: past rawData deadlines
  if (expiredDeadlineIds.length > 0) {
    let d3 = 0;
    for (let i = 0; i < expiredDeadlineIds.length; i += 500) {
      const slice = expiredDeadlineIds.slice(i, i + 500);
      const res = await prisma.jobScrape.deleteMany({
        where: { id: { in: slice } },
      });
      d3 += res.count;
    }
    totalDeleted += d3;
    console.log(`   ✓ Deleted past-deadline jobs:     ${d3}`);
  }

  // Delete 4: fix invalid future posted dates by clamping or removing (only remove > 7 days ahead)
  if (futureCnt > 0) {
    const d4 = await prisma.$executeRaw`
      UPDATE job_scrape
      SET "postedDate" = "createdAt"
      WHERE "postedDate" > NOW() + INTERVAL '2 days'
    `;
    console.log(`   ✓ Fixed invalid future dates:     ${d4}`);
  }

  const finalCount = await prisma.jobScrape.count();
  console.log(`\n🎉 CLEANUP COMPLETE!`);
  console.log(`   • Before:  ${startCount}`);
  console.log(`   • Removed: ${totalDeleted}`);
  console.log(`   • After:   ${finalCount}`);
}

main()
  .catch((err) => {
    console.error('❌ Cleanup error:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
