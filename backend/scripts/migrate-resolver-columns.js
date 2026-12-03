require('dotenv').config();
const prisma = require('../src/config/database');

async function main() {
  await prisma.$executeRawUnsafe(
    'ALTER TABLE job_scrape ADD COLUMN IF NOT EXISTS "resolvedUrl" TEXT, ADD COLUMN IF NOT EXISTS "atsProvider" TEXT, ADD COLUMN IF NOT EXISTS "resolvedAt" TIMESTAMP(3);'
  );
  console.log('Successfully ensured resolvedUrl, atsProvider, resolvedAt columns on job_scrape');
}

main()
  .catch((err) => {
    console.error('Migration error:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
