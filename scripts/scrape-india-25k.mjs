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

const OUTPUT_DIR = path.resolve(__dirname, '../output');
const OUTPUT_FILE = path.join(OUTPUT_DIR, 'india_jobs_25k.json');
const TARGET_NEW_INDIA = Number(process.env.TARGET_INDIA_JOBS || 25000);
const MAX_JOB_AGE_DAYS = Number(process.env.MAX_JOB_AGE_DAYS || 90);
const CUTOFF_MS = Date.now() - MAX_JOB_AGE_DAYS * 86400000;
const FLUSH_SIZE = 500;
const SUB_BATCH = 300;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const INDIA_REGEX =
  /\b(india|bengaluru|bangalore|hyderabad|pune|mumbai|navi mumbai|thane|delhi|new delhi|ncr|noida|greater noida|gurugram|gurgaon|chennai|kolkata|ahmedabad|gandhinagar|jaipur|kochi|cochin|ernakulam|chandigarh|mohali|panchkula|indore|coimbatore|nagpur|bhubaneswar|lucknow|thiruvananthapuram|trivandrum|vadodara|baroda|surat|mysore|mysuru|mangalore|mangaluru|visakhapatnam|vizag|vijayawada|bhopal|patna|dehradun|guwahati|raipur|ranchi|kanpur|nashik|aurangabad|rajkot|faridabad|ghaziabad|madurai|trichy|tiruchirappalli|salem|warangal|goa|panaji|udaipur|jodhpur|amritsar|ludhiana|jalandhar|agartala|shillong|imphal|karnataka|maharashtra|telangana|tamil nadu|haryana|uttar pradesh|west bengal|gujarat|kerala|rajasthan|madhya pradesh|punjab|odisha|bihar|andhra pradesh)\b/i;

function isIndiaLocation(loc, country) {
  const c = String(country || '').trim().toLowerCase();
  if (c === 'in' || c === 'ind' || c === 'india') return true;
  const l = String(loc || '');
  if (!l) return false;
  if (INDIA_REGEX.test(l)) return true;
  if (/\bIN\b/.test(l) && !/indianapolis|indiana|\bUS\b|united states/i.test(l)) return true;
  return false;
}

const uniq = (arr) => Array.from(new Set(arr.map((s) => String(s).trim()).filter(Boolean)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanHtml(html) {
  if (!html || typeof html !== 'string') return '';
  return html
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/gi, '\n\n## $1\n')
    .replace(/<li[^>]*>(.*?)<\/li>/gi, '• $1\n')
    .replace(/<\/p>|<\/div>|<\/section>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseIsoDate(raw) {
  if (!raw) return null;
  if (typeof raw === 'number') {
    const d = new Date(raw < 1e12 ? raw * 1000 : raw);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const s = String(raw).trim();
  // Workday relative dates like "Posted Today", "Posted Yesterday", "Posted 3 Days Ago", "Posted 30+ Days Ago"
  const lower = s.toLowerCase();
  if (lower.includes('today') || lower.includes('just')) return new Date().toISOString();
  if (lower.includes('yesterday')) return new Date(Date.now() - 86400000).toISOString();
  const dMatch = lower.match(/(\d+)\s*\+?\s*day/);
  if (dMatch) return new Date(Date.now() - Number(dMatch[1]) * 86400000).toISOString();
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toISOString();
  return null;
}

function normalizeEmploymentType(raw) {
  const t = String(raw || '').toLowerCase();
  if (/intern|trainee|apprentice/.test(t)) return 'Internship';
  if (/part.?time/.test(t)) return 'Part-time';
  if (/contract|freelance|consult|temp/.test(t)) return 'Contract';
  return 'Full-time';
}

function normalizeExperience(raw, title = '') {
  const t = `${raw || ''} ${title}`.toLowerCase();
  if (/director|vp\b|vice president|head of|staff|principal|chief|exec/.test(t)) return 'Lead / Staff';
  if (/senior|sr\.|sr\b|lead|architect|manager/.test(t)) return 'Senior (5+ yrs)';
  if (/intern|fresher|entry|junior|jr\.|jr\b|graduate|associate|trainee/.test(t)) return 'Entry Level (0-1 yr)';
  return 'Mid Level (2-4 yrs)';
}

function formatCompanyName(slug) {
  return String(slug || 'Company')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

async function fetchJson(url, opts = {}, timeoutMs = 12000) {
  try {
    const res = await fetch(url, {
      ...opts,
      headers: {
        'User-Agent': UA,
        Accept: 'application/json',
        ...(opts.headers || {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// ============================================================================
// 1. SMARTRECRUITERS INDIA (?country=in) — MASSIVE ENTERPRISE INDIA HUBS
// ============================================================================
const SMARTRECRUITERS_IN = uniq([
  'BoschGroup', 'Visa', 'Capgemini', 'Accenture', 'Deloitte', 'EY', 'KPMG', 'PwC',
  'IBM', 'Infosys', 'TCS', 'Wipro', 'TechMahindra', 'HCL', 'Cognizant', 'Genpact',
  'Siemens', 'SiemensEnergy', 'SiemensHealthineers', 'SchneiderElectric', 'Eurofins',
  'Freshworks', 'PublicisGroupe', 'Nielsen', 'Ericsson', 'Nokia', 'Qualcomm', 'NVIDIA',
  'Intel', 'Oracle', 'SAP', 'Microsoft', 'Adobe', 'WesternDigital', 'LinkedIn',
  'Square', 'Ubisoft2', 'Adidas', 'Skechers', 'AveryDennison', 'IKEA', 'Puma',
  'Sephora', 'AbercrombieFitch', 'Accor', 'Allianz', 'AmericanExpress', 'Aon',
  'Aramark', 'AstraZeneca', 'Atos', 'Autodesk', 'AVEVA', 'AXA', 'BakerHughes',
  'Baxter', 'Bayer', 'BBVA', 'BDO', 'Bechtel', 'BectonDickinson', 'BlackBerry',
  'BMW', 'BNPParibas', 'Booking', 'BostonScientific', 'BP', 'BristolMyersSquibb',
  'BritishTelecom', 'Broadcom', 'CactusCommunications', 'Cargill', 'Caterpillar',
  'CBRE', 'Celanese', 'CGI', 'Citi', 'ColgatePalmolive', 'Comcast', 'Continental',
  'Corning', 'Cummins', 'Danaher', 'Danone', 'DassaultSystemes', 'DeutscheBank',
  'Devoteam', 'DHL', 'Diageo', 'DXC', 'Eaton', 'Ecolab', 'EdwardsLifesciences',
  'EliLilly', 'Emerson', 'Enel', 'ENGIE', 'EsteeLauder', 'Experian', 'ExxonMobil',
  'FedEx', 'Fidelity', 'Flex', 'Ford', 'Fortive', 'Fresenius', 'Fujitsu', 'GE',
  'GEHealthcare', 'Givaudan', 'Glencore', 'GM', 'GoldmanSachs', 'GSK', 'Halliburton',
  'Heineken', 'Henkel', 'Hilti', 'Hitachi', 'Honeywell', 'HP', 'HPE', 'HSBC',
  'Huawei', 'ING', 'IQVIA', 'Jabil', 'Jacobs', 'JLL', 'JohnsonControls',
  'JohnsonJohnson', 'JPMorganChase', 'KraftHeinz', 'KuehneNagel', 'LOreal',
  'Lenovo', 'Linde', 'Lowe', 'LVMH', 'Maersk', 'Magna', 'Mars', 'Marriott',
  'Mastercard', 'McKinsey', 'Medtronic', 'MercedesBenz', 'Merck', 'MetLife',
  'Micron', 'Mondelez', 'Moodys', 'MorganStanley', 'MotorolaSolutions', 'Nestle',
  'Nike', 'Novartis', 'NovoNordisk', 'NTT', 'NXP', 'Orange', 'Otis', 'PepsiCo',
  'Pfizer', 'Philips', 'Pirelli', 'PPG', 'ProcterGamble', 'Prudential', 'Ramboll',
  'Reckitt', 'RedBull', 'Renault', 'RioTinto', 'Roche', 'RollsRoyce', 'Salesforce',
  'Samsung', 'Sanofi', 'SAS', 'Scania', 'Schlumberger', 'Shell', 'Signify',
  'SocieteGenerale', 'Sodexo', 'Solvay', 'Sony', 'Spotify', 'StandardChartered',
  'StanleyBlackDecker', 'Stellantis', 'STMicroelectronics', 'Stryker', 'SwissRe',
  'Syngenta', 'Synopsys', 'Takeda', 'Telefonica', 'TetraPak', 'TexasInstruments',
  'Thales', 'ThermoFisher', 'ThomsonReuters', 'TotalEnergies', 'Toyota', 'Trane',
  'UBS', 'Unilever', 'UPS', 'Valeo', 'Veolia', 'Verizon', 'Vestas', 'Vodafone',
  'Volkswagen', 'Volvo', 'Walmart', 'WellsFargo', 'Whirlpool', 'WoltersKluwer',
  'WSP', 'Xylem', 'ZF', 'Zurich', 'Swiggy', 'Zomato', 'Flipkart', 'Paytm', 'Nykaa',
  'Meesho', 'Canva', 'Atlassian', 'Wise', 'Revolut', 'Adyen', 'Klarna', 'DeliveryHero',
  'Zalando', 'HelloFresh', 'Bolt', 'Algolia', 'Datadog', 'Dataiku', 'Aircall',
  'LTI', 'LTIMindtree', 'Mphasis', 'Persistent', 'Coforge', 'Hexaware', 'Zensar',
  'Birlasoft', 'KPIT', 'TataElxsi', 'Cyient', 'LTTS', 'Mindtree', 'HappiestMinds',
  'Virtusa', 'UST', 'Nagarro', 'EPAM', 'Globant', 'Thoughtworks', 'PublicisSapient',
  'EXL', 'WNS', 'MuSigma', 'Fractal', 'TigerAnalytics', 'LatentView', 'Tredence',
  'PhonePe', 'Razorpay', 'CRED', 'Groww', 'Zerodha', 'Ola', 'Uber', 'Zoho',
  'InMobi', 'BrowserStack', 'Chargebee', 'CleverTap', 'Druva', 'Icertis', 'Postman',
  'Sutherland', 'Teleperformance', 'Concentrix', 'Foundever', 'Firstsource', 'Hinduja',
  'Reliance', 'Jio', 'Airtel', 'VodafoneIdea', 'TataMotors', 'Mahindra', 'Bajaj',
  'HDFCBank', 'ICICIBank', 'AxisBank', 'Kotak', 'SBI', 'BajajFinserv', 'Delhivery',
  'BigBasket', 'Blinkit', 'Zepto', 'Myntra', 'Ajio', 'UrbanCompany', 'MakeMyTrip',
  'PolicyBazaar', 'Lenskart', 'Boat', 'FirstCry', 'Oyo', 'Byjus', 'Unacademy',
  'UpGrad', 'Vedantu', 'PhysicsWallah', 'TCS', 'Infosys', 'Microland', 'Sasken',
  'Sonata', 'Mastek', 'Newgen', 'Ramco', 'Subex', 'Tanla', 'RouteMobile', 'Intellect',
  'Daimler', 'Schaeffler', 'ZF', 'Harman', 'Aptiv', 'Valeo', 'Marelli', 'Faurecia',
  'ABB', 'Alstom', 'BHEL', 'LT', 'LarsenToubro', 'SiemensGamesa', 'Vestas', 'GEVernova',
  'SaintGobain', '3M', 'HoneywellAutomation', 'RockwellAutomation', 'EmersonElectric',
  'AppliedMaterials', 'LamResearch', 'KLA', 'Cadence', 'Synopsys', 'Marvell', 'AMD',
  'MediaTek', 'Arm', 'Renesas', 'Infineon', 'NXP', 'Microchip', 'ONSemiconductor',
  'ServiceNow', 'Workday', 'CrowdStrike', 'PaloAltoNetworks', 'Zscaler', 'Nutanix',
  'VMware', 'Rubrik', 'Cohesity', 'Commvault', 'NetApp', 'PureStorage', 'Teradata',
  'Informatica', 'BMC', 'CA', 'PTC', 'Ansys', 'Bentley', 'Hexagon', 'Trimble',
  'S&PGlobal', 'Morningstar', 'FactSet', 'Bloomberg', 'Refinitiv', 'IHS', 'Gartner',
  'Forrester', 'IDC', 'Kantar', 'Ipsos', 'Syneos', 'Parexel', 'PPD', 'Icon', 'Medpace',
  'Fortrea', 'Labcorp', 'CharlesRiver', 'ThermoFisherScientific', 'Agilent', 'Waters',
  'PerkinElmer', 'BioRad', 'MerckGroup', 'Biocon', 'DrReddys', 'Cipla', 'Lupin', 'SunPharma',
]);

async function fetchSmartRecruitersIndia(slug) {
  const jobs = [];
  for (let offset = 0; offset < 1200; offset += 100) {
    const data = await fetchJson(
      `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings?country=in&limit=100&offset=${offset}`
    );
    if (!data || !Array.isArray(data.content) || data.content.length === 0) break;
    for (const j of data.content) {
      const postedIso = parseIsoDate(j.releasedDate);
      if (postedIso && Date.parse(postedIso) < CUTOFF_MS) continue;
      const locParts = [j.location?.city, j.location?.region, 'India'].filter(Boolean);
      const locStr = j.location?.remote
        ? `Remote · ${locParts.join(', ')}`
        : locParts.join(', ');
      const applyUrl = `https://jobs.smartrecruiters.com/${slug}/${j.id}`;
      const skills = uniq([
        j.department?.label,
        j.function?.label,
        j.industry?.label,
        j.experienceLevel?.label,
      ]).slice(0, 10);
      jobs.push({
        source: 'SmartRecruiters',
        jobId: `sr-${slug}-${j.id}`,
        title: j.name,
        company: j.company?.name || formatCompanyName(slug),
        location: locStr,
        country: 'India',
        state: j.location?.region || null,
        city: j.location?.city || null,
        jobType: j.typeOfEmployment?.label || 'Full-time',
        employmentType: j.typeOfEmployment?.label || 'Full-time',
        experience: j.experienceLevel?.label || null,
        description: [
          `## Role Overview`,
          `${j.company?.name || formatCompanyName(slug)} is hiring a ${j.name} based in ${locStr}.`,
          j.department?.label ? `• Department: ${j.department.label}` : null,
          j.function?.label ? `• Function: ${j.function.label}` : null,
          j.typeOfEmployment?.label ? `• Employment Type: ${j.typeOfEmployment.label}` : null,
          j.experienceLevel?.label ? `• Experience Level: ${j.experienceLevel.label}` : null,
          j.industry?.label ? `• Industry: ${j.industry.label}` : null,
          `## Apply Directly`,
          `Apply on the official ${j.company?.name || formatCompanyName(slug)} careers site: ${applyUrl}`,
        ]
          .filter(Boolean)
          .join('\n'),
        skills,
        jobUrl: applyUrl,
        resolvedUrl: applyUrl,
        atsProvider: 'SmartRecruiters',
        postedAt: postedIso || new Date().toISOString(),
      });
    }
    if (data.content.length < 100) break;
    await sleep(40);
  }
  return jobs;
}

// ============================================================================
// 2. VERIFIED WORKDAY CXS INDIA PORTALS
// ============================================================================
const WORKDAY_IN_SITES = [
  ['nvidia', 'wd5', 'NVIDIAExternalCareerSite'],
  ['adobe', 'wd5', 'external_experienced'],
  ['paypal', 'wd1', 'jobs'],
  ['mastercard', 'wd1', 'CorporateCareers'],
  ['cisco', 'wd5', 'CiscoCareers'],
  ['target', 'wd5', 'targetcareers'],
  ['salesforce', 'wd12', 'External_Career_Site'],
  ['broadcom', 'wd1', 'External_Career'],
  ['capitalone', 'wd12', 'Capital_One'],
  ['dell', 'wd1', 'External'],
  ['walmart', 'wd5', 'WalmartExternal'],
  ['intel', 'wd1', 'External'],
  ['qualcomm', 'wd5', 'External'],
  ['barclays', 'wd3', 'External_Career_Site_Barclays'],
  ['citi', 'wd5', '2'],
  ['accenture', 'wd103', 'AccentureCareers'],
  ['pwc', 'wd3', 'Global_Experienced_Careers'],
  ['hp', 'wd5', 'ExternalCareerSite'],
  ['hpe', 'wd5', 'Jobsathpe'],
  ['philips', 'wd3', 'jobs-and-careers'],
  ['novartis', 'wd3', 'Novartis_Careers'],
  ['sanofi', 'wd3', 'SanofiCareers'],
  ['lowes', 'wd5', 'LWS_External_CS'],
  ['thomsonreuters', 'wd5', 'External_Career_Site'],
  ['fidelity', 'wd1', 'FidelityCareers'],
  ['blackrock', 'wd1', 'BlackRock_Professional'],
  ['wellsfargo', 'wd1', 'WellsFargoJobs'],
  ['spglobal', 'wd5', 'SPGI_Careers'],
  ['nasdaq', 'wd1', 'Global_External_Site'],
  ['thermofisher', 'wd5', 'ThermoFisherCareers'],
  ['danaher', 'wd1', 'DanaherJobs'],
  ['medtronic', 'wd1', 'MedtronicCareers'],
  ['abbott', 'wd5', 'abbottcareers'],
  ['pfizer', 'wd1', 'PfizerCareers'],
  ['merck', 'wd5', 'SearchJobs'],
  ['gsk', 'wd5', 'GSKCareers'],
  ['caterpillar', 'wd5', 'catcareers'],
  ['deere', 'wd5', 'JohnDeere'],
  ['boeing', 'wd1', 'EXTERNAL_CAREERS'],
  ['eaton', 'wd5', 'eatoncareers'],
  ['honeywell', 'wd5', 'Honeywell'],
  ['amex', 'wd5', 'AmericanExpress'],
  ['iqvia', 'wd1', 'IQVIA'],
  ['nike', 'wd1', 'nke'],
  ['ebay', 'wd5', 'apply'],
  ['comcast', 'wd5', 'Comcast_Careers'],
];

async function fetchWorkdayIndia([tenant, wd, site]) {
  const jobs = [];
  const baseUrl = `https://${tenant}.${wd}.myworkdayjobs.com`;
  const endpoint = `${baseUrl}/wday/cxs/${tenant}/${site}/jobs`;

  for (let offset = 0; offset < 600; offset += 20) {
    const data = await fetchJson(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appliedFacets: {}, limit: 20, offset, searchText: 'India' }),
      },
      10000
    );
    if (!data || !Array.isArray(data.jobPostings) || data.jobPostings.length === 0) break;

    for (const j of data.jobPostings) {
      const loc = j.locationsText || 'India';
      if (!isIndiaLocation(loc, '') && !/india/i.test(j.title || '') && !/multiple locations/i.test(loc)) {
        continue;
      }
      const postedIso = parseIsoDate(j.postedOn);
      if (postedIso && Date.parse(postedIso) < CUTOFF_MS) continue;
      const extPath = j.externalPath || '';
      const applyUrl = extPath.startsWith('http')
        ? extPath
        : `${baseUrl}/en-US/${site}${extPath}`;
      const jobId = `wd-${tenant}-${(j.bulletFields && j.bulletFields[0]) || extPath.slice(-30)}`;
      jobs.push({
        source: 'Workday',
        jobId,
        title: j.title,
        company: formatCompanyName(tenant),
        location: isIndiaLocation(loc, '') ? loc : `${loc}, India`,
        country: 'India',
        jobType: 'Full-time',
        employmentType: 'Full-time',
        description: [
          `## Role Overview`,
          `${formatCompanyName(tenant)} is hiring for ${j.title} (${loc}).`,
          j.postedOn ? `• Posted: ${j.postedOn}` : null,
          `• Portal: Official ${formatCompanyName(tenant)} Workday Careers`,
          `## Apply Directly`,
          `Apply on the official careers site: ${applyUrl}`,
        ]
          .filter(Boolean)
          .join('\n'),
        skills: ['India', formatCompanyName(tenant)],
        jobUrl: applyUrl,
        resolvedUrl: applyUrl,
        atsProvider: 'Workday',
        postedAt: postedIso || new Date().toISOString(),
      });
    }
    if (offset + 20 >= (data.total || 0) || data.jobPostings.length < 20) break;
    await sleep(60);
  }
  return jobs;
}

// ============================================================================
// 3. GREENHOUSE + LEVER + ASHBY INDIA BOARDS
// ============================================================================
const GREENHOUSE_IN = uniq([
  'stripe', 'coinbase', 'databricks', 'snowflake', 'confluent', 'mongodb', 'elastic',
  'cloudflare', 'datadog', 'twilio', 'okta', 'zscaler', 'crowdstrike', 'sentinelone',
  'rubrik', 'nutanix', 'paloaltonetworks', 'rapid7', 'qualys', 'snyk', 'harness',
  'postman', 'browserstack', 'lambdatest', 'razorpay', 'chargebee', 'clevertap',
  'gupshup', 'druva', 'icertis', 'mindtickle', 'hasura', 'cred', 'groww', 'meesho',
  'swiggy', 'zomato', 'phonepe', 'inmobi', 'zoho', 'urbancompany', 'delhivery',
  'policybazaar', 'nykaa', 'unacademy', 'vedantu', 'upgrad', 'slice', 'jupiter',
  'fi', 'smallcase', 'zerodha', 'angelone', 'moengage', 'webengage', 'yellowai',
  'observeai', 'sprinklr', 'highradius', 'whatfix', 'wingify', 'hevodata', 'atlan',
  'acceldata', 'pixis', 'amagi', 'dream11', 'games24x7', 'mpl', 'airbnb', 'uber',
  'doordash', 'instacart', 'pinterest', 'reddit', 'dropbox', 'box', 'hubspot',
  'intercom', 'zendesk', 'freshworks', 'asana', 'clickup', 'monday', 'miro', 'canva',
  'grammarly', 'duolingo', 'coursera', 'udemy', 'chegg', 'affirm', 'plaid', 'marqeta',
  'ramp', 'mercury', 'carta', 'gusto', 'rippling', 'deel', 'remotecom', 'lattice',
  'cultureamp', 'gong', 'outreach', 'salesloft', 'amplitude', 'mixpanel', 'sentry',
  'launchdarkly', 'cockroachlabs', 'fivetran', 'airbyte', 'dbtlabs', 'webflow',
  'netlify', 'vercel', 'supabase', 'gitlab', 'hashicorp', 'digitalocean', 'fastly',
  'flexport', 'samsara', 'toast', 'block', 'square', 'robinhood', 'sofi', 'chime',
  'adyen', 'checkout', 'airwallex', 'wise', 'revolut', 'nubank', 'dlocal', 'rapyd',
  'payoneer', 'remitly', 'flywire', 'nium', 'braze', 'klaviyo', 'iterable', 'attentive',
  'zoominfo', 'apollo', '6sense', 'demandbase', 'calendly', 'docusign', 'ironclad',
  'spotdraft', 'vanta', 'drata', 'sprinto', 'tekion', 'thoughtworks', 'globant', 'epam',
  'accenture', 'slalom', 'scaleai', 'anthropic', 'cohere', 'huggingface', 'weightsandbiases',
  'tempus', 'benchling', 'illumina', 'moderna', 'procore', 'autodesk', 'servicetitan',
  'unity', 'epicgames', 'riotgames', 'roblox', 'zynga', 'scopely', 'spotify', 'discord',
  'twitch', 'roku', 'booking', 'tripadvisor', 'agoda', 'klook', 'grab', 'sea', 'coupang',
  'gojek', 'xendit', 'carousell', 'safetyculture', 'akuna', 'imc', 'optiver', 'towerresearch',
  'deshaw', 'worldquant', 'citadel', 'millennium', 'point72', 'two sigma', 'arcesium',
  'payu', 'bharatpe', 'pinelabs', 'mobikwik', 'juspay', 'setu', 'cashfree', 'decentro',
  'perfios', 'signzy', 'hyperverge', 'idfy', 'karza', 'acko', 'digit', 'turtlemint',
  'pb', 'paisabazaar', 'lendingkart', 'kreditbee', 'moneyview', 'navi', 'indmoney',
  'kuvera', 'scripbox', 'wintwealth', 'grip', 'jar', 'gullak', 'zolve', 'niyo', 'fampay',
  'akudo', 'junio', 'yulu', 'ather', 'olas', 'bluSmart', 'rapido', 'porter', 'blackbuck',
  'rivigo', 'elasticrun', 'udaan', 'ninjacart', 'waycool', 'dehaat', 'agribazaar',
  'ofbusiness', 'zetwerk', 'moglix', 'infra', 'bizongo', 'lenskart', 'purplle', 'sugar',
  'mamaearth', 'boat', 'noise', 'wakefit', 'pepperfry', 'urbanladder', 'livspace',
  'homelane', 'nobroker', '99acres', 'magicbricks', 'housing', 'squareyards', 'oyorooms',
  'treebo', 'fabhotels', 'cleartrip', 'ixigo', 'easemytrip', 'yatra', 'goibibo',
  'pharmeasy', '1mg', 'netmeds', 'practo', 'cult', 'curefit', 'healthifyme', 'pristyncare',
  'carDekho', 'cars24', 'spinny', 'droom', 'ackodrive', 'shiprocket', 'shadowfax',
  'xpressbees', 'ecomexpress', 'dunzo', 'blinkit', 'zepto', 'bigbasket', 'swiggyinstamart',
  'sharechat', 'moj', 'josh', 'dailyhunt', 'inshorts', 'kuku', 'pocketfm', 'stage',
  'khatabook', 'okcredit', 'vyapar', 'mybillbook', 'zaggle', 'happay', 'volopay',
  'karbon', 'fyle', 'plum', 'onsurity', 'nova', 'pazcare', 'loop', 'even', 'kenko',
  'keka', 'darwinbox', 'greytip', 'springverify', 'ongrid', 'authbridge', 'apna',
  'workindia', 'cutshort', 'instahyre', 'hirist', 'internshala', 'unstop', 'hackerrank',
  'hackerearth', 'interviewbit', 'scaler', 'codingninjas', 'masai', 'newton', 'almabetter',
  'simplilearn', 'greatlearning', 'eruditus', 'emeritus', 'lead', 'classplus', 'teachmint',
  'toppr', 'doubtnut', 'cuemath', 'whitehatjr', 'campk12', 'turing', 'andela', 'deel',
  'devrev', 'glean', 'sarvam', 'krutrim', 'pixxel', 'agnikul', 'skyroot', 'bellatrix',
  'ideaforge', 'log9', 'exponent', 'ultraviolette', 'komaki', 'tork', 'matter',
  'singleStore', 'yugabyte', 'tidb', 'pinecone', 'qdrant', 'weaviate', 'siglens',
  'last9', 'parseable', 'cube', 'cubejs', 'appsmith', 'tooljet', 'budibase', 'dyte',
  '100ms', 'hms', 'hmstech', 'videocrypt', 'vdocipher', 'gumlet', 'imagekit', 'mux',
  'freshdesk', 'leadsquared', 'exotel', 'knowlarity', 'ozonetel', 'myoperator',
  'gupshup', 'karix', 'kaleyra', 'routemobile', 'tanla', 'netcore', 'webengage',
  'moengage', 'cleverTap', 'vwo', 'wingify', 'browserstack', 'lambdatest', 'pcloudy',
  'testsigma', 'accelq', 'mabl', 'katalon', 'postman', 'hoppscotch', 'apidog', 'kong',
  'tyk', 'hasura', 'supabase', 'appwrite', 'dgraph', 'surrealdb', 'turso', 'upstash',
  'rubrik', 'druva', 'cohesity', 'veeam', 'commvault', 'cloudera', 'informatica',
  'talend', 'alation', 'collibra', 'atlan', 'acceldata', 'hevodata', 'airbyte', 'fivetran',
  'dbt', 'matillion', 'datastax', 'scylladb', 'redis', 'mongodb', 'elastic', 'splunk',
  'sumologic', 'newrelic', 'dynatrace', 'appdynamics', 'datadog', 'honeycomb', 'grafana',
  'chronosphere', 'cribl', 'mezmo', 'coralogix', 'signoz', 'middleware', 'openobserve',
  'zscaler', 'crowdstrike', 'sentinelone', 'wiz', 'snyk', 'lacework', 'orca', 'aquasec',
  'sysdig', 'qualys', 'rapid7', 'tenable', 'cyberark', 'okta', 'pingidentity', 'forgerock',
  'sailpoint', 'saviynt', 'netskope', 'cloudflare', 'akamai', 'fastly', 'f5', 'fortinet',
  'checkpoint', 'juniper', 'arista', 'cisco', 'nvidia', 'amd', 'intel', 'qualcomm',
  'broadcom', 'marvell', 'micron', 'arm', 'synopsys', 'cadence', 'siemens', 'ansys',
]);

async function fetchGreenhouseIndia(slug) {
  const data = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`);
  if (!data || !Array.isArray(data.jobs)) return [];
  const company = formatCompanyName(slug);
  const out = [];
  for (const j of data.jobs) {
    const loc = j.location?.name || '';
    if (!isIndiaLocation(loc, '')) continue;
    const postedIso = parseIsoDate(j.updated_at || j.first_published);
    if (postedIso && Date.parse(postedIso) < CUTOFF_MS) continue;
    const url = cleanTrackingParams(j.absolute_url || '');
    out.push({
      source: 'Greenhouse',
      jobId: `gh-${slug}-${j.id}`,
      title: j.title,
      company,
      location: loc,
      country: 'India',
      jobType: 'Full-time',
      employmentType: 'Full-time',
      description: cleanHtml(j.content),
      skills: uniq((j.departments || []).map((d) => d.name).concat((j.offices || []).map((o) => o.name))).slice(0, 10),
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Greenhouse',
      postedAt: postedIso || new Date().toISOString(),
    });
  }
  return out;
}

const LEVER_IN = uniq([
  'razorpay', 'cred', 'meesho', 'groww', 'swiggy', 'zomato', 'phonepe', 'browserstack',
  'chargebee', 'clevertap', 'moengage', 'druva', 'icertis', 'mindtickle', 'hasura',
  'atlan', 'observeai', 'yellowai', 'hevodata', 'amagi', 'dream11', 'games24x7',
  'postman', 'whatfix', 'wingify', 'lambdatest', 'keka', 'darwinbox', 'leadsquared',
  'plaid', 'figma', 'discord', 'twitch', 'benchling', 'verkada', 'brex', 'robinhood',
  'coinbase', 'kraken', 'attentive', 'klaviyo', 'highspot', 'gong', 'outreach',
  'netlify', 'vercel', 'replit', 'snyk', 'wiz', 'armis', 'axonius', 'fivetran',
  'hightouch', 'rudderstack', 'flexport', 'samsara', 'motive', 'project44', 'faire',
  'toast', 'procore', 'servicetitan', 'checkr', 'persona', 'socure', 'sardine',
  'marqeta', 'ramp', 'mercury', 'gusto', 'rippling', 'deel', 'lattice', 'cultureamp',
  'remote', 'airtable', 'asana', 'clickup', 'miro', 'canva', 'webflow', 'supabase',
  'posthog', 'sentry', 'grafana', 'datadog', 'elastic', 'mongodb', 'redis', 'confluent',
  'snowflake', 'databricks', 'airbyte', 'cohere', 'huggingface', 'docusign', 'ironclad',
  'spotdraft', 'braze', 'iterable', 'twilio', 'cloudflare', 'zscaler', 'crowdstrike',
  'sentinelone', 'rubrik', 'harness', 'yugabyte', 'clickhouse', 'thoughtworks', 'epam',
  'globant', 'nagarro', 'uber', 'grab', 'sea', 'gojek', 'xendit', 'paytm', 'nykaa',
  'bharatpe', 'pinelabs', 'juspay', 'cashfree', 'setu', 'perfios', 'acko', 'digit',
  'lendingkart', 'kreditbee', 'moneyview', 'navi', 'indmoney', 'zolve', 'porter',
  'blackbuck', 'udaan', 'ninjacart', 'zetwerk', 'moglix', 'lenskart', 'purplle',
  'livspace', 'nobroker', 'ixigo', 'cleartrip', 'pharmeasy', 'practo', 'spinny',
  'cars24', 'shiprocket', 'shadowfax', 'sharechat', 'khatabook', 'vyapar', 'plum',
  'hackerrank', 'scaler', 'simplilearn', 'upgrad', 'unacademy', 'appsmith', 'tooljet',
  '100ms', 'exotel', 'netcore', 'webengage', 'siglens', 'last9', 'coralogix', 'signoz',
]);

async function fetchLeverIndia(slug) {
  const data = await fetchJson(`https://api.lever.co/v0/postings/${slug}?mode=json`);
  if (!Array.isArray(data)) return [];
  const company = formatCompanyName(slug);
  const out = [];
  for (const j of data) {
    const loc = j.categories?.location || j.workplaceType || '';
    const allLocs = [loc, ...(Array.isArray(j.categories?.allLocations) ? j.categories.allLocations : [])].join('; ');
    if (!isIndiaLocation(allLocs, '')) continue;
    const postedIso = parseIsoDate(j.createdAt);
    if (postedIso && Date.parse(postedIso) < CUTOFF_MS) continue;
    const url = cleanTrackingParams(j.hostedUrl || j.applyUrl || '');
    const desc = [
      cleanHtml(j.descriptionPlain || j.description || ''),
      ...(Array.isArray(j.lists) ? j.lists.map((l) => `## ${l.text}\n${cleanHtml(l.content)}`) : []),
      cleanHtml(j.additionalPlain || j.additional || ''),
    ]
      .filter(Boolean)
      .join('\n\n');
    out.push({
      source: 'Lever',
      jobId: `lv-${slug}-${j.id}`,
      title: j.text,
      company,
      location: loc || 'India',
      country: 'India',
      jobType: j.categories?.commitment || 'Full-time',
      employmentType: j.categories?.commitment || 'Full-time',
      description: desc,
      skills: uniq([j.categories?.team, j.categories?.department, j.workplaceType]).slice(0, 10),
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Lever',
      postedAt: postedIso || new Date().toISOString(),
    });
  }
  return out;
}

const ASHBY_IN = uniq([
  'openai', 'ramp', 'linear', 'vercel', 'replit', 'vanta', 'deel', 'mercury', 'perplexity',
  'supabase', 'resend', 'clerk', 'browserbase', 'firecrawl', 'together', 'baseten', 'neon',
  'turso', 'upstash', 'inngest', 'trigger', 'novu', 'mintlify', 'workos', 'descope',
  'stytch', 'metronome', 'zip', 'pave', 'attio', 'clay', 'apollo', 'sierra', 'decagon',
  'pylon', 'rootly', 'coreweave', 'deepgram', 'elevenlabs', 'livekit', 'langchain',
  'langfuse', 'braintrust', 'portkey', 'arize', 'chainguard', 'semgrep', 'drata',
  'secureframe', 'sprinto', 'coderabbit', 'notion', 'coda', 'descript', 'figma', 'framer',
  'webflow', 'clickhouse', 'temporal', 'dagster', 'prefect', 'dbt', 'airbyte', 'fivetran',
  'qdrant', 'weaviate', 'pinecone', 'algolia', 'atlan', 'metabase', 'retool', 'appsmith',
  'tooljet', 'n8n', 'zapier', 'razorpay', 'sarvam', 'krutrim', 'devrev', 'composio',
  'truefoundry', 'hasura', 'smallcase', 'cred', 'groww', 'slice', 'zeta', 'observeai',
  'postman', 'render', 'sentry', 'posthog', 'sigmacomputing', 'cohere', 'mistral',
]);

async function fetchAshbyIndia(slug) {
  const data = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
  if (!data || !Array.isArray(data.jobs)) return [];
  const company = formatCompanyName(slug);
  const out = [];
  for (const j of data.jobs) {
    const loc = j.location || '';
    const secLocs = (j.secondaryLocations || []).map((l) => l.location).join('; ');
    if (!isIndiaLocation(`${loc}; ${secLocs}`, '')) continue;
    const postedIso = parseIsoDate(j.publishedAt);
    if (postedIso && Date.parse(postedIso) < CUTOFF_MS) continue;
    const url = cleanTrackingParams(j.applyUrl || j.jobUrl || '');
    out.push({
      source: 'Ashby',
      jobId: `ash-${slug}-${j.id}`,
      title: j.title,
      company,
      location: isIndiaLocation(loc, '') ? loc : `${loc}, India`,
      country: 'India',
      jobType: j.employmentType || 'Full-time',
      employmentType: j.employmentType || 'Full-time',
      salary: j.compensation?.compensationTierSummary || null,
      description: cleanHtml(j.descriptionHtml || j.descriptionPlain || ''),
      skills: uniq([j.department, j.team]).slice(0, 10),
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Ashby',
      postedAt: postedIso || new Date().toISOString(),
    });
  }
  return out;
}

const WORKABLE_IN = uniq([
  'browserstack', 'chargebee', 'clevertap', 'moengage', 'whatfix', 'wingify', 'druva',
  'hasura', 'postman', 'icertis', 'hevodata', 'atlan', 'acceldata', 'pixis', 'amagi',
  'keka', 'darwinbox', 'leadsquared', 'freshworks', 'zoho', 'kissflow', 'superops',
  'atomicwork', 'sprinto', 'scrut', 'vanta', 'drata', 'secureframe', 'deel', 'oyster',
  'remote', 'turing', 'andela', 'toptal', 'canonical', 'automattic', 'gitlab', 'zapier',
  'razorpay', 'cred', 'groww', 'meesho', 'swiggy', 'zomato', 'phonepe', 'nykaa',
  'paytm', 'delhivery', 'policybazaar', 'lenskart', 'nobroker', 'urbancompany',
  'nagarro', 'persistent', 'coforge', 'hexaware', 'zensar', 'happiestminds', 'mphasis',
]);

async function fetchWorkableIndia(slug) {
  const data = await fetchJson(`https://apply.workable.com/api/v1/widget/accounts/${slug}`);
  if (!data || !Array.isArray(data.jobs)) return [];
  const company = data.name || formatCompanyName(slug);
  const out = [];
  for (const j of data.jobs) {
    const locStr = [j.city, j.state, j.country].filter(Boolean).join(', ');
    if (!isIndiaLocation(locStr, j.country)) continue;
    const postedIso = parseIsoDate(j.published_on || j.created_at);
    if (postedIso && Date.parse(postedIso) < CUTOFF_MS) continue;
    const url = cleanTrackingParams(j.url || j.application_url || `https://apply.workable.com/${slug}/j/${j.shortcode}/`);
    out.push({
      source: 'Workable',
      jobId: `wk-${slug}-${j.shortcode || j.id}`,
      title: j.title,
      company,
      location: j.telecommuting ? `Remote · ${locStr}` : locStr,
      country: 'India',
      state: j.state || null,
      city: j.city || null,
      jobType: j.employment_type || 'Full-time',
      employmentType: j.employment_type || 'Full-time',
      description: '',
      skills: uniq([j.department, j.education, j.employment_type]).slice(0, 10),
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Workable',
      postedAt: postedIso || new Date().toISOString(),
    });
  }
  return out;
}

// ============================================================================
// 4. HIMALAYAS & ARBEITNOW & THE MUSE (India-friendly roles)
// ============================================================================
async function fetchHimalayasIndia(ingest) {
  let cursor = null;
  for (let i = 0; i < 120; i++) {
    const url = new URL('https://himalayas.app/jobs/api');
    url.searchParams.set('limit', '20');
    if (cursor) url.searchParams.set('cursor', cursor);
    const data = await fetchJson(url.toString());
    if (!data || !Array.isArray(data.jobs) || data.jobs.length === 0) break;
    const filtered = [];
    for (const j of data.jobs) {
      const locs = Array.isArray(j.locationRestrictions) ? j.locationRestrictions.join('; ') : '';
      if (!isIndiaLocation(locs, '') && locs.trim() !== '') continue;
      const postedIso = parseIsoDate(j.pubDate);
      if (postedIso && Date.parse(postedIso) < CUTOFF_MS) continue;
      filtered.push({
        source: 'Himalayas',
        jobId: j.guid || j.id,
        title: j.title,
        company: j.companyName,
        location: locs || 'Remote, India / Worldwide',
        country: 'India',
        jobType: j.employmentType || 'Full-time',
        employmentType: j.employmentType || 'Full-time',
        experience: Array.isArray(j.seniority) ? j.seniority.join(', ') : j.seniority || null,
        salary:
          j.minSalary || j.maxSalary
            ? `${j.currency || 'USD'} ${j.minSalary || ''} - ${j.maxSalary || ''}`
            : null,
        description: j.description || j.excerpt,
        skills: j.categories || [],
        jobUrl: j.guid || j.applicationLink,
        resolvedUrl: j.applicationLink || j.guid,
        atsProvider: 'Himalayas',
        postedAt: postedIso || new Date().toISOString(),
      });
    }
    if (filtered.length > 0) await ingest(filtered, 'Himalayas');
    cursor = data.nextCursor;
    if (!cursor) break;
    await sleep(100);
  }
}

async function fetchMuseIndia(ingest) {
  for (let page = 1; page <= 120; page++) {
    const data = await fetchJson(`https://www.themuse.com/api/public/jobs?location=India&page=${page}`);
    if (!data || !Array.isArray(data.results) || data.results.length === 0) break;
    const batch = [];
    for (const j of data.results) {
      const postedIso = parseIsoDate(j.publication_date);
      if (postedIso && Date.parse(postedIso) < CUTOFF_MS) continue;
      const locs = Array.isArray(j.locations) ? j.locations.map((l) => l.name).join('; ') : 'India';
      batch.push({
        source: 'TheMuse',
        jobId: `muse-${j.id}`,
        title: j.name,
        company: j.company?.name || 'Company',
        location: locs,
        country: 'India',
        experience: Array.isArray(j.levels) ? j.levels.map((l) => l.name).join(', ') : null,
        description: j.contents,
        skills: Array.isArray(j.categories) ? j.categories.map((c) => c.name) : [],
        jobUrl: j.refs?.landing_page,
        resolvedUrl: j.refs?.landing_page,
        atsProvider: 'TheMuse',
        postedAt: postedIso || new Date().toISOString(),
      });
    }
    if (batch.length > 0) await ingest(batch, 'TheMuse');
    await sleep(80);
  }
}

// ============================================================================
// NORMALIZER + ORCHESTRATOR
// ============================================================================
function normalizeJob(raw) {
  if (!raw || !raw.title) return null;
  const title = String(raw.title).replace(/\s+/g, ' ').trim();
  if (title.length < 2 || title.length > 260) return null;
  const company = String(raw.company || '').replace(/\s+/g, ' ').trim() || 'Tech Company';
  const sourceUrl = cleanTrackingParams(raw.jobUrl || raw.sourceUrl || '');
  const resolvedUrl = cleanTrackingParams(raw.resolvedUrl || sourceUrl || '');
  if (!sourceUrl && !resolvedUrl) return null;

  const emp = normalizeEmploymentType(raw.employmentType || raw.jobType);
  const exp = normalizeExperience(raw.experience, title);
  const skills = uniq(Array.isArray(raw.skills) ? raw.skills : []).slice(0, 12);
  let description = cleanHtml(raw.description || '');
  if (!description || description.length < 40) {
    description = [
      `## Role Overview`,
      `${company} is hiring for ${title} in ${raw.location || 'India'}.`,
      `• Employment Type: ${emp}`,
      `• Experience Level: ${exp}`,
      skills.length ? `• Skills / Department: ${skills.join(', ')}` : null,
      `## Apply Directly`,
      `Submit via Quick Apply on Skye Careers or directly on the official careers portal.`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  return {
    source: raw.source || 'Direct',
    jobId: raw.jobId ? String(raw.jobId) : null,
    title,
    company,
    location: raw.location || 'India',
    country: 'India',
    state: raw.state || null,
    city: raw.city || null,
    jobType: emp,
    employmentType: emp,
    experience: exp,
    salary: raw.salary || null,
    description,
    skills,
    jobUrl: sourceUrl || resolvedUrl,
    resolvedUrl: resolvedUrl || sourceUrl,
    atsProvider: raw.atsProvider || detectAtsProvider(resolvedUrl || sourceUrl) || 'Direct',
    postedAt: raw.postedAt || new Date().toISOString(),
  };
}

async function runPool(items, concurrency, fn, onBatch, shouldStop) {
  let idx = 0;
  async function worker() {
    while (idx < items.length && !shouldStop()) {
      const current = items[idx++];
      try {
        const res = await fn(current);
        if (Array.isArray(res) && res.length > 0) await onBatch(res);
      } catch {}
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
}

async function main() {
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const startCount = await prisma.jobScrape.count();
  console.log(`🇮🇳 Starting Structured India Jobs Scraper`);
  console.log(`   • Current total DB jobs: ${startCount}`);
  console.log(`   • Target NEW India jobs: ${TARGET_NEW_INDIA}`);
  console.log(`   • Skipping expired jobs older than ${MAX_JOB_AGE_DAYS} days`);

  const existing = await prisma.jobScrape.findMany({ select: { dedupeKey: true } });
  const knownKeys = new Set(existing.map((r) => r.dedupeKey));
  console.log(`   • Loaded ${knownKeys.size} existing dedupe keys.`);

  const saved = [];
  let buffer = [];
  let totalInserted = 0;
  let totalDupes = 0;
  let chunkSeq = 0;
  let flushChain = Promise.resolve();
  const sourceStats = {};
  const shouldStop = () => totalInserted + buffer.length >= TARGET_NEW_INDIA;

  async function flush(label) {
    if (!buffer.length) return;
    const batch = buffer.splice(0, buffer.length);
    flushChain = flushChain.then(async () => {
      const id = ++chunkSeq;
      let ins = 0;
      let dup = 0;
      for (let i = 0; i < batch.length; i += SUB_BATCH) {
        const slice = batch.slice(i, i + SUB_BATCH);
        const res = await prisma.jobScrape.createMany({ data: slice, skipDuplicates: true });
        ins += res.count;
        dup += slice.length - res.count;
      }
      totalInserted += ins;
      totalDupes += dup;
      console.log(
        `✅ [IN #${id} | ${label}] +${ins} NEW (${dup} dupes) | India Added: ${totalInserted}/${TARGET_NEW_INDIA} | DB: ${startCount + totalInserted}`
      );
    });
    await flushChain;
  }

  async function ingest(list, label) {
    for (const raw of list) {
      if (totalInserted + buffer.length >= TARGET_NEW_INDIA) break;
      const norm = normalizeJob(raw);
      if (!norm) continue;
      const mapped = mapIncomingJob(norm);
      if (knownKeys.has(mapped.dedupeKey)) {
        totalDupes += 1;
        continue;
      }
      knownKeys.add(mapped.dedupeKey);
      buffer.push(mapped);
      saved.push(norm);
      sourceStats[norm.source] = (sourceStats[norm.source] || 0) + 1;
      if (buffer.length >= FLUSH_SIZE) {
        await flush(label);
      }
    }
  }

  console.log(`\n[1/6] SmartRecruiters India (${SMARTRECRUITERS_IN.length} companies)...`);
  await runPool(SMARTRECRUITERS_IN, 12, fetchSmartRecruitersIndia, (r) => ingest(r, 'SmartRecruiters-IN'), shouldStop);
  await flush('SmartRecruiters-IN');

  if (!shouldStop()) {
    console.log(`\n[2/6] Workday CXS India (${WORKDAY_IN_SITES.length} portals)...`);
    await runPool(WORKDAY_IN_SITES, 8, fetchWorkdayIndia, (r) => ingest(r, 'Workday-IN'), shouldStop);
    await flush('Workday-IN');
  }

  if (!shouldStop()) {
    console.log(`\n[3/6] Greenhouse India (${GREENHOUSE_IN.length} boards)...`);
    await runPool(GREENHOUSE_IN, 12, fetchGreenhouseIndia, (r) => ingest(r, 'Greenhouse-IN'), shouldStop);
    await flush('Greenhouse-IN');
  }

  if (!shouldStop()) {
    console.log(`\n[4/6] Lever India (${LEVER_IN.length} boards)...`);
    await runPool(LEVER_IN, 12, fetchLeverIndia, (r) => ingest(r, 'Lever-IN'), shouldStop);
    await flush('Lever-IN');
  }

  if (!shouldStop()) {
    console.log(`\n[5/6] Ashby & Workable India (${ASHBY_IN.length + WORKABLE_IN.length} boards)...`);
    await runPool(ASHBY_IN, 10, fetchAshbyIndia, (r) => ingest(r, 'Ashby-IN'), shouldStop);
    await runPool(WORKABLE_IN, 10, fetchWorkableIndia, (r) => ingest(r, 'Workable-IN'), shouldStop);
    await flush('Ashby/Workable-IN');
  }

  if (!shouldStop()) {
    console.log(`\n[6/6] TheMuse India + Himalayas India-eligible remote roles...`);
    await fetchMuseIndia(ingest);
    if (!shouldStop()) await fetchHimalayasIndia(ingest);
    await flush('TheMuse/Himalayas-IN');
  }

  await flushChain;
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(saved, null, 2), 'utf8');
  const finalCount = await prisma.jobScrape.count();

  console.log(`\n🎉 INDIA JOBS SCRAPE COMPLETE!`);
  console.log(`   • Start DB count:       ${startCount}`);
  console.log(`   • NEW India inserted:   ${totalInserted}`);
  console.log(`   • Duplicates skipped:   ${totalDupes}`);
  console.log(`   • Final DB count:       ${finalCount}`);
  console.log(`   • Snapshot saved to:    ${OUTPUT_FILE}`);
  console.log(`   • Breakdown by source:`, sourceStats);
}

main()
  .catch((err) => {
    console.error('❌ India scraper error:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
