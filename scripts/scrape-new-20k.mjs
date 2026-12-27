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
const OUTPUT_FILE = path.join(OUTPUT_DIR, 'jobs_extra_20k.json');
const TARGET_NEW_JOBS = Number(process.env.TARGET_NEW_JOBS || 20000);
const FLUSH_SIZE = 1000;
const SUB_BATCH = 400;

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ============================================================================
// EXPANDED NEW COMPANY SLUGS (broad global + India + enterprise + AI + SaaS)
// ============================================================================
const NEW_GREENHOUSE_BOARDS = [
  // Global tech, cloud, devtools, security, data
  'twilio', 'fastly', 'digitalocean', 'zscaler', 'crowdstrike', 'sentinelone', 'rubrik',
  'nutanix', 'paloaltonetworks', 'rapid7', 'qualys', 'tenable', 'okta', 'auth0', 'cyberark',
  'bitwarden', '1password', 'duo', 'snyk', 'harness', 'circleci', 'buildkite', 'pulumi',
  'astronomer', 'dagster', 'prefect', 'temporal', 'cockroachlabs', 'yugabyte', 'singlestore',
  'timescale', 'clickhouse', 'starburst', 'dremio', 'imply', 'pinecone', 'weaviate', 'qdrant',
  'chroma', 'langchain', 'llamaindex', 'anyscale', 'datarobot', 'h2oai', 'c3ai', 'sambanova',
  'groq', 'cerebras', 'togetherai', 'fireworks', 'deepgram', 'assemblyai', 'elevenlabs',
  'midjourney', 'stabilityai', 'adept', 'inflection', 'characterai', 'glean', 'jasper',
  'writer', 'notion', 'coda', 'smartsheet', 'wrike', 'teamwork', 'basecamp', 'linear',
  'shortcut', 'monday', 'zapier', 'make', 'tray', 'workato', 'boomi', 'mulesoft',
  'postman', 'browserstack', 'lambdatest', 'katalon', 'checkr', 'persona', 'alloy', 'socure',
  'sardine', 'unit', 'treasuryprime', 'modern-treasury', 'lithic', 'galileo', 'highnote',
  'paystack', 'flutterwave', 'dlocal', 'rapyd', 'airwallex', 'adyen', 'checkout', 'mollie',
  'n26', 'monzo', 'starlingbank', 'revolut', 'wise', 'nubank', 'mercadolibre', 'kavak',
  'rappi', 'brex', 'ramp', 'navan', 'divvy', 'tipalti', 'bill', 'coupa', 'avalara',
  'taxjar', 'anrok', 'vanta', 'drata', 'secureframe', 'laika', 'sprinto', 'thoropass',
  // SaaS, marketing, sales, CX, HR
  'braze', 'klaviyo', 'iterable', 'attentive', 'customerio', 'messagebird', 'vonage',
  'bandwidth', 'ringcentral', 'zoom', 'dialpad', 'aircall', 'talkdesk', 'five9', 'genesys',
  'gorgias', 'kustomer', 'helpscout', 'front', 'intercom', 'zendesk', 'freshworks',
  'drift', 'qualified', 'chilipiper', 'calendly', 'apollo', 'zoominfo', 'clearbit',
  '6sense', 'demandbase', 'hubspot', 'sprinklr', 'hootsuite', 'sproutsocial', 'khoros',
  'marketo', 'braze', 'appsflyer', 'adjust', 'branch', 'mparticle', 'rudderstack',
  'hightouch', 'census', 'tealium', 'treasuredata', 'fullstory', 'hotjar', 'heap',
  'pendo', 'gainsight', 'totango', 'churnzero', 'catalyst', 'docusign', 'pandadoc',
  'ironclad', 'linksquares', 'spotdraft', 'contractbook', 'dropbox', 'box', 'egnyte',
  'bamboohr', 'gusto', 'rippling', 'justworks', 'deel', 'oyster', 'remotecom', 'papaya',
  'lattice', 'cultureamp', 'leapsome', '15five', 'betterup', 'bonusly', 'gem', 'ashby',
  'greenhouse', 'lever', 'smartrecruiters', 'workday', 'cornerstone', 'degreed',
  // E-commerce, mobility, marketplaces, consumer
  'shopify', 'bigcommerce', 'squarespace', 'wix', 'faire', 'flexport', 'project44',
  'freightos', 'convoy', 'samsara', 'motive', 'keeptruckin', 'nuro', 'aurora', 'motional',
  'rivian', 'lucid', 'chargepoint', 'evgo', 'tesla', 'spacex', 'relativityspace', 'rocketlab',
  'planet', 'spire', 'capellaspace', 'blacksky', 'shieldai', 'skydio', 'zipline', 'wing',
  'joby', 'archer', 'beta', 'boom', 'anduril', 'palantir', 'deliveroo', 'wolt', 'glovo',
  'getir', 'gorillas', 'instacart', 'gopuff', 'thredup', 'poshmark', 'stockx', 'goat',
  'farfetch', 'ssense', 'revolve', 'allbirds', 'warbyparker', 'glossier', 'peloton',
  'gympass', 'classpass', 'mindbody', 'toast', 'lightspeed', 'spoton', 'olo', 'chownow',
  'booking', 'tripadvisor', 'hopper', 'kayak', 'skyscanner', 'getyourguide', 'klook',
  'viator', 'zillow', 'redfin', 'compass', 'opendoor', 'procore', 'autodesk', 'bentley',
  'buildops', 'servicetitan', 'housecallpro', 'jobber',
  // Healthcare, biotech, climate, energy
  'tempus', 'flatiron', 'guardant', 'grail', 'color', 'natera', 'invitae', 'verily',
  'recursion', 'insitro', 'benchling', 'ginkgo', 'twistbioscience', '10xgenomics',
  'moderna', 'illumina', 'ro', 'hims', 'noom', 'calm', 'headspace', 'lyrahealth',
  'springhealth', 'modernhealth', 'mavenclinic', 'progyny', 'carrotfertility', 'omadahealth',
  'teladoc', 'amwell', 'includedhealth', 'onemedical', 'carbonhealth', 'devotedhealth',
  'oscar', 'cloverhealth', 'alignmenthealth', 'collectivehealth', 'cedar', 'waystar',
  'commure', 'abridge', 'ambiencehealthcare', 'hippocraticai', 'formenergy', 'redwoodmaterials',
  'sila', 'northvolt', 'watershed', 'persefoni', 'patch', 'climeworks', 'crusoe', 'arcadia',
  // India & APAC high-growth companies
  'razorpay', 'chargebee', 'browserstack', 'clevertap', 'gupshup', 'druva', 'icertis',
  'mindtickle', 'hasura', 'cred', 'groww', 'meesho', 'swiggy', 'zomato', 'phonepe',
  'inmobi', 'zoho', 'postman', 'urbancompany', 'delhivery', 'policybazaar', 'nykaa',
  'unacademy', 'vedantu', 'upgrad', 'slice', 'jupiter', 'fi', 'smallcase', 'zerodha',
  'angelone', 'moengage', 'webengage', 'yellowai', 'observeai', 'sprinklr', 'highradius',
  'whatfix', 'wingify', 'lambdatest', 'testmu', 'hevodata', 'atlan', 'acceldata', 'siglens',
  'pixis', 'amagi', 'dream11', 'games24x7', 'mpl', 'grab', 'sea', 'coupang', 'carousell',
  'gojek', 'tokopedia', 'xendit', 'ninjavan', 'kredivo', 'carsome', 'canva', 'atlassian',
  'safetyculture', 'airwallex', 'immutable', 'rokt', 'employmenthero', 'deputy',
  // Enterprise, finance, media, gaming
  'stripe', 'coinbase', 'kraken', 'gemini', 'paxos', 'circle', 'anchorage', 'fireblocks',
  'chainalysis', 'elliptic', 'trmlabs', 'alchemy', 'infura', 'consensys', 'polygon',
  'optimism', 'arbitrum', 'solana', 'mystenlabs', 'aptos', 'avalabs', 'near',
  'janestreet', 'citadel', 'twosigma', 'deshaw', 'hudsonrivertrading', 'optiver', 'imc',
  'akuna', 'drw', 'jump', 'virtu', 'flowtraders', 'susquehanna', 'millennium', 'point72',
  'bridgewater', 'aqr', 'baincapital', 'blackstone', 'kkr', 'apollo', 'carlyle',
  'epicgames', 'riotgames', 'roblox', 'unity', 'niantic', 'scopely', 'supercell', 'zynga',
  'activision', 'ea', 'take2', 'bungie', 'naughtydog', 'respawn', 'discord', 'twitch',
  'spotify', 'soundcloud', 'bandcamp', 'substack', 'medium', 'patreon', 'reddit',
  'pinterest', 'snap', 'roku', 'tubi', 'plex', 'nytimes', 'washingtonpost', 'bloomberg',
  'reuters', 'theinformation', 'morningbrew', 'buzzfeed', 'voxmedia', 'axios',
  'accenture', 'thoughtworks', 'epam', 'globant', 'slalom', 'pariveda', 'westmonroe',
  // More high-volume Greenhouse boards
  'spacex', 'andurilindustries', 'scaleai', 'snorkelai', 'weightsandbiases', 'huggingface',
  'cohere', 'mistral', 'perplexity', 'runwayml', 'databricks', 'snowflake', 'confluent',
  'mongodb', 'elastic', 'redis', 'neo4j', 'planetscale', 'supabase', 'vercel', 'netlify',
  'cloudflare', 'datadog', 'newrelic', 'dynatrace', 'splunk', 'grafana', 'honeycomb',
  'pagerduty', 'sentry', 'launchdarkly', 'split', 'statsig', 'eppo', 'amplitude', 'mixpanel',
  'segment', 'fivetran', 'airbyte', 'dbtlabs', 'matillion', 'talend', 'informatica',
  'alation', 'collibra', 'montecarlo', 'great-expectations', 'sifflet', 'soda',
  'retool', 'appsmith', 'tooljet', 'budibase', 'bubble', 'webflow', 'framer', 'figma',
  'miro', 'mural', 'whimsical', 'excalidraw', 'loom', 'descript', 'kapwing', 'synthesia',
  'heygen', 'veed', 'riverside', 'squadcast', 'streamyard', 'restream',
  'affirm', 'klarna', 'afterpay', 'sezzle', 'zip', 'chime', 'sofi', 'current', 'dave',
  'moneyLion', 'brigit', 'earnin', 'step', 'greenlight', 'gohenry', 'wealthfront',
  'betterment', 'public', 'robinhood', 'webull', 'etrade', 'stash', 'acorns', 'titan',
  'mastercard', 'visa', 'adyen', 'stripe', 'paypal', 'block', 'square', 'cashapp',
  'gusto', 'carta', 'pulley', 'angelist', 'angellist', 'republic', 'seedinvest',
  'nextdoor', 'thumbtack', 'angi', 'homeadvisor', 'rover', 'wag', 'turo', 'getaround',
  'hyrecar', 'spin', 'lime', 'bird', 'tier', 'voi', 'dott', 'cabify', 'bolt', 'freenow',
  'careem', 'indriver', 'blablacar', 'omio', 'trainline', 'flixbus', 'breather', 'wework',
  'industrious', 'sonder', 'vacasa', 'evolve', 'avantstay', 'blueground', 'selina',
  'coursera', 'udemy', 'edx', 'udacity', 'pluralsight', 'codecademy', 'datacamp',
  'brilliant', 'masterclass', 'skillshare', 'duolingo', 'babbel', 'busuu', 'preply',
  'cambly', 'italki', 'chegg', 'quizlet', 'kahoot', 'tophat', 'gradescope', 'instructure',
  'canvas', 'clever', 'classdojo', 'remind', 'seesaw', 'outschool', 'applyboard',
  'handshake', 'wayup', 'ripplematch', 'forage', 'parkerdewey', 'springboard', 'lambdaschool',
  'bloomtech', 'multiverse', 'guild', 'degreed', 'docebo', 'absorb', 'lessonly', 'seismic',
  'highspot', 'showpad', 'mindtickle', 'allegro', 'otto', 'zalando', 'aboutyou', 'asos',
  'boohoo', 'gymshark', 'hellofresh', 'blueapron', 'marleyspoon', 'gousto', 'factor',
  'thrive', 'imperfectfoods', 'misfitsmarket', 'butcherbox', 'barkbox', 'chewy', 'petco',
  'farmerdog', 'ollie', 'nomnom', 'casper', 'purple', 'brooklinen', 'away', 'paraway',
  'glossier', 'ipsy', 'sephora', 'ulta', 'fenty', 'rituals', 'aesop', 'everlane', 'reformation',
  'bombas', 'rothys', 'cuts', 'vuori', 'gymshark', 'alo', 'fabletics', 'savagexfenty',
  'bonobos', 'untuckit', 'stitchfix', 'renttherunway', 'nuuly', 'vestiaire', 'therealreal',
  'grailed', 'depop', 'mercari', 'offerup', 'letgo', 'catawiki', 'vinted', 'wallapop',
  'leboncoin', 'kleinanzeigen', 'olx', 'avito', 'backmarket', 'swappa', 'decluttr',
  'carvana', 'vroom', 'shift', 'cazoo', 'auto1', 'motorway', 'cinch', 'acvauctions',
  'tekion', 'cdkglobal', 'reynolds', 'dealeron', 'coxauto', 'cargurus', 'cars', 'truecar',
  'edmunds', 'driveway', 'clearcover', 'root', 'metromile', 'lemonade', 'hippo', 'kin',
  'nextinsurance', 'coalition', 'atbay', 'cowbell', 'corvus', 'resilience', 'pieinsurance',
  'newfront', 'vouch', 'embroker', 'thimble', 'biberk', 'bestow', 'ethos', 'ladder',
  'fabric', 'havenlife', 'policygenius', 'insurify', 'thezebra', 'gabi', 'alan', 'wefox',
  'flocksafety', 'axon', 'verkada', 'rhombus', 'eagleeye', 'openpath', 'brivo', 'kisi',
  'latch', 'smartrent', 'butterflymx', 'appfolio', 'buildium', 'entrata', 'yardi', 'realpage',
  'costar', 'loopnet', 'crexi', 'reonomy', 'chtrbox', 'vts', 'jll', 'cbre', 'cushman',
  'prologis', 'flexe', 'shipbob', 'shiphero', 'shipmonk', 'deliverr', 'stord', 'flowspace',
  'flockfreight', 'uberfreight', 'loadsmart', 'transfix', 'nexttrucking', 'dat', 'truckstop',
  'triumph', 'relay', 'mudflap', 'atob', 'coast', 'corpay', 'wex', 'samsara', 'geotab',
  'lytx', 'netradyne', 'plus', 'tusimple', 'kodiak', 'gatik', 'einride', 'outider',
  'appliedintuition', 'scale', 'waabi', 'wayve', 'oxbotica', 'maymobility', 'beep',
  'pony', 'weride', 'cruise', 'waymo', 'zoox', 'mobileye', 'luminar', 'innoviz', 'ouster',
  'aeva', 'hesai', 'sila', 'quantumscape', 'solidpower', 'enovix', 'amprius', 'storeDot',
  'formenergy', 'ess', 'ambri', 'maltainc', 'antora', 'rondo', 'sunrun', 'sunnova',
  'aurora-solar', 'palmetto', 'span', 'lunar', 'basepower', 'octave', 'stem', 'fluence',
  'powin', 'enphase', 'solaredge', 'generac', 'fervo', 'eavor', 'oklo', 'nuscale', 'terrapower',
  'helion', 'commonwealthfusion', 'tae', 'zapenergy', 'firstlight', 'marvel', 'solstice',
  'watershed', 'patch', 'sylvera', 'pachama', 'ncx', 'carboncure', 'heirloom', 'charmindustrial',
  'twelve', 'lanzatech', 'solugen', 'genomatica', 'zymergen', 'amyris', 'ginkgo', 'arity',
];

const NEW_LEVER_BOARDS = [
  'netflix', 'spotify', 'palantir', 'plaid', 'figma', 'discord', 'twitch', 'benchling',
  'zoox', 'cruise', 'nuro', 'waymo', 'scale', 'verkada', 'brex', 'wealthfront',
  'robinhood', 'coinbase', 'kraken', 'ledger', 'anchorage', 'attentive', 'klaviyo',
  'highspot', 'gong', 'chorus', 'clari', 'outreach', 'drift', 'qualified',
  'netlify', 'vercel', 'sourcegraph', 'gitpod', 'replit', 'postman', 'sonarsource',
  'snyk', 'lacework', 'wiz', 'orca', 'armis', 'axonius', 'fivetran', 'hightouch',
  'census', 'rudderstack', 'hex', 'coda', 'superhuman', 'front', 'loom', 'descript',
  'kapwing', 'ro', 'noom', 'color', 'tempus', 'flatiron', 'grail', 'natera', 'invitae',
  'moderna', 'recursion', 'insitro', 'ginkgo', 'flexport', 'samsara', 'motive',
  'convoy', 'shipbob', 'shiphero', 'project44', 'faire', 'poshmark', 'stockx', 'goat',
  'allbirds', 'warbyparker', 'glossier', 'peloton', 'classpass', 'gympass', 'mindbody',
  'toast', 'lightspeed', 'olo', 'hopper', 'booking', 'expedia', 'tripadvisor', 'redfin',
  'opendoor', 'compass', 'procore', 'servicetitan', 'buildops', 'checkr', 'persona',
  'alloy', 'socure', 'sardine', 'unit', 'lithic', 'galileo', 'marqeta', 'ramp', 'mercury',
  'carta', 'pulley', 'gusto', 'rippling', 'deel', 'lattice', 'cultureamp', 'betterup',
  'remote', 'oyster', 'gem', 'ashby', 'lever', 'airtable', 'asana', 'clickup', 'monday',
  'miro', 'canva', 'webflow', 'framer', 'retool', 'supabase', 'planetscale', 'neon',
  'render', 'fly', 'railway', 'modal', 'posthog', 'sentry', 'honeycomb', 'grafana',
  'datadog', 'elastic', 'mongodb', 'redis', 'confluent', 'snowflake', 'databricks',
  'airbyte', 'dbt', 'prefect', 'dagster', 'temporal', 'pinecone', 'weaviate', 'cohere',
  'huggingface', 'weightsandbiases', 'runwayml', 'elevenlabs', 'deepgram', 'assemblyai',
  'stabilityai', 'midjourney', 'langchain', 'glean', 'jasper', 'writer', 'synthesia',
  'razorpay', 'cred', 'meesho', 'groww', 'swiggy', 'zomato', 'phonepe', 'browserstack',
  'chargebee', 'clevertap', 'moengage', 'druva', 'icertis', 'mindtickle', 'hasura',
  'atlan', 'observeai', 'yellowai', 'hevodata', 'amagi', 'dream11', 'games24x7',
  'shopify', 'squarespace', 'wix', 'docusign', 'pandadoc', 'ironclad', 'braze',
  'iterable', 'customerio', 'messagebird', 'bandwidth', 'dialpad', 'aircall', 'talkdesk',
  'gorgias', 'kustomer', 'intercom', 'zendesk', 'freshworks', 'apollo', 'zoominfo',
  '6sense', 'demandbase', 'calendly', 'chilipiper', 'fullstory', 'hotjar', 'amplitude',
  'mixpanel', 'mparticle', 'pendo', 'gainsight', 'twilio', 'cloudflare', 'fastly',
  'digitalocean', 'zscaler', 'crowdstrike', 'sentinelone', 'rubrik', 'harness', 'circleci',
  'pulumi', 'yugabyte', 'clickhouse', 'starburst', 'dremio', 'imply', 'datarobot',
  'c3ai', 'anduril', 'relativity', 'rocketlab', 'planet', 'zipline', 'skydio', 'shieldai',
  'joby', 'archer', 'rivian', 'lucid', 'chargepoint', 'kodiak', 'gatik', 'aurora',
  'appliedintuition', 'wayve', 'clearcover', 'lemonade', 'hippo', 'coalition', 'nextinsurance',
  'vouch', 'newfront', 'bestow', 'ethos', 'ladder', 'policygenius', 'alan', 'wefox',
  'nubank', 'revolut', 'monzo', 'wise', 'n26', 'adyen', 'checkout', 'mollie', 'airwallex',
  'dlocal', 'rapyd', 'flutterwave', 'paystack', 'remitly', 'payoneer', 'nium', 'flywire',
  'duolingo', 'coursera', 'udemy', 'pluralsight', 'codecademy', 'datacamp', 'masterclass',
  'skillshare', 'preply', 'quizlet', 'chegg', 'outschool', 'handshake', 'guild',
  'grab', 'sea', 'gojek', 'xendit', 'carousell', 'immutable', 'rokt', 'safetyculture',
];

const NEW_ASHBY_BOARDS = [
  'openai', 'ramp', 'linear', 'vercel', 'replit', 'vanta', 'deel', 'mercury', 'perplexity',
  'cursor', 'anysphere', 'modal', 'posthog', 'supabase', 'resend', 'clerk', 'convex',
  'liveblocks', 'partykit', 'cal', 'dub', 'raycast', 'warp', 'zed', 'browserbase',
  'firecrawl', 'e2b', 'together', 'baseten', 'replicate', 'neon', 'turso', 'upstash',
  'axiom', 'inngest', 'trigger', 'knock', 'novu', 'loops', 'mintlify', 'fern', 'stainless',
  'speakeasy', 'unkey', 'infisical', 'doppler', 'workos', 'descope', 'stytch', 'propelauth',
  'polar', 'lago', 'orb', 'metronome', 'autumn', 'stripe', 'sequence', 'puzzle', 'campfire',
  'numeric', 'rillet', 'klear', 'airbase', 'zip', 'nominal', 'tropic', 'vendr', 'sastrify',
  'pave', 'assemble', 'carta', 'pulley', 'attio', 'clay', 'commonroom', 'koala', 'default',
  'unify', 'cargo', 'warmly', 'rb2b', 'apollo', 'amplemarket', 'artisan', '11x', 'aisdr',
  'sierra', 'decagon', 'ada', 'forethought', 'pylon', 'plain', 'incident', 'rootly',
  'firehydrant', 'komodor', 'cast', 'plural', 'porter', 'render', 'railway', 'fly', 'encore',
  'sst', 'cloudflare', 'deno', 'bun', 'oven', 'astral', 'pydantic', 'marimo', 'modal',
  'runpod', 'lambda', 'coreweave', 'crusoe', 'fluidstack', 'tensordock', 'cerebras', 'groq',
  'sambanova', 'deepgram', 'cartesia', 'elevenlabs', 'playht', 'hume', 'livekit', 'daily',
  'pipecat', 'vapi', 'retell', 'bland', 'synthflow', 'langchain', 'langfuse', 'braintrust',
  'helicone', 'portkey', 'litellm', 'arize', 'whylabs', 'patronus', 'lakera', 'robust',
  'pangea', 'wiz', 'chainguard', 'socket', 'semgrep', 'endor', 'ox', 'aikido', 'drata',
  'secureframe', 'sprinto', 'thoropass', 'comply', 'coval', 'metric', 'factory', 'cognition',
  'magic', 'poolside', 'augment', 'codeium', 'windsurf', 'sourcegraph', 'sweep', 'aider',
  'continue', 'tabnine', 'supermaven', 'greptile', 'coderabbit', 'graphite', 'mergify',
  'linear', 'height', 'notion', 'coda', 'anytype', 'capacities', 'reflect', 'tana', 'craft',
  'granola', 'loom', 'screenstudio', 'tella', 'descript', 'capcut', 'opus', 'veed',
  'submagic', 'krea', 'luma', 'pika', 'runway', 'kling', 'fal', 'replicate', 'civitai',
  'midjourney', 'ideogram', 'recraft', 'figma', 'framer', 'webflow', 'rive', 'spline',
  'unicorn', 'Jitter', 'paper', 'penpot', 'tldraw', 'excalidraw', 'whimsical', 'eraser',
  'hex', 'deepnote', 'marimo', 'motherduck', 'duckdb', 'clickhouse', 'tinybird', 'questdb',
  'risingwave', 'materialize', 'confluent', 'redpanda', 'warpstream', 'buf', 'temporal',
  'hatchet', 'windmill', 'kestra', 'dagster', 'prefect', 'dbt', 'sqlmesh', 'tobikodata',
  'airbyte', 'fivetran', 'estuary', 'meroxa', 'artie', 'peerdb', 'sequin', 'electric',
  'powersync', 'zero', 'rocicorp', 'jazzy', 'instantdb', 'triplit', 'yjs', 'automerge',
  'browser-use', 'stagehand', 'skyvern', 'multion', 'adept', 'impressive', 'anthropic',
  'mistral', 'cohere', 'ai21', 'character', 'inflection', 'essential', 'ssi', 'worldlabs',
  'physicalintelligence', 'figure', '1x', 'apptronik', 'sanctuary', 'covariant', 'skild',
  'pi', 'harvey', 'hebbia', 'glean', 'elicit', 'consensus', 'perplexity', 'you', 'exa',
  'tavily', 'firecrawl', 'jina', 'nomic', 'voyage', 'pinecone', 'weaviate', 'qdrant',
  'turbopuffer', 'lancedb', 'chromadb', 'milvus', 'zilliz', 'vespa', 'meilisearch', 'typesense',
  'algolia', 'parade', 'harbor', 'atlan', 'alation', 'coalesce', 'secoda', 'omni', 'lightdash',
  'metabase', 'sigmacomputing', 'thoughtspot', 'mode', 'preset', 'superset', 'cube', 'malloy',
  'evidence', 'observable', 'streamlit', 'gradio', 'reflex', 'nicegui', 'solara', 'mesop',
  'retool', 'superblocks', 'airplane', 'tooljet', 'appsmith', 'windmill', 'budibase',
  'zapier', 'n8n', 'activepieces', 'pipedream', 'val', 'hookdeck', 'svix', 'convoy',
  'stripe', 'mercury', 'brex', 'ramp', 'column', 'increase', 'moov', 'modern-treasury',
  'lithic', 'unit', 'bond', 'synctera', 'crossriver', 'midbound', 'finix', 'stax', 'razorpay',
  'sarvam', 'krutrim', 'devrev', 'composio', 'portkey', 'truefoundry', 'e2e', 'hasura',
  'smallcase', 'cred', 'groww', 'slice', 'zeta', 'observeai', 'atlan', 'postman', 'render',
];

const SMARTRECRUITERS_COMPANIES = [
  'Visa', 'BoschGroup', 'Square', 'LinkedIn', 'Ubisoft2', 'Adidas', 'Skechers',
  'WesternDigital', 'Eurofins', 'Freshworks', 'PublicisGroupe', 'Nielsen', 'McDonalds',
  'Devoteam', 'AveryDennison', 'IKEA', 'Puma', 'Sephora', 'AbercrombieFitch', 'Accor',
  'AlibabaGroup', 'Allianz', 'AmericanExpress', 'Aon', 'Aramark', 'AstraZeneca', 'Atos',
  'Autodesk', 'AVEVA', 'AXA', 'BAE', 'BakerHughes', 'Baxter', 'Bayer', 'BBVA', 'BDO',
  'Bechtel', 'BectonDickinson', 'BlackBerry', 'BMW', 'BNPParibas', 'Booking', 'BostonScientific',
  'BP', 'BristolMyersSquibb', 'BritishTelecom', 'Broadcom', 'CactusCommunications', 'Capgemini',
  'Cargill', 'Carrefour', 'Caterpillar', 'CBRE', 'Celanese', 'CGI', 'Citi', 'ColgatePalmolive',
  'Comcast', 'Continental', 'Corning', 'CreditSuisse', 'Cummins', 'Danaher', 'Danone',
  'DassaultSystemes', 'Deloitte', 'DeutscheBank', 'DHL', 'Diageo', 'DXC', 'Eaton', 'Ecolab',
  'EDF', 'EdwardsLifesciences', 'EliLilly', 'Emerson', 'Enel', 'ENGIE', 'Ericsson', 'EsteeLauder',
  'Experian', 'ExxonMobil', 'EY', 'FedEx', 'Fidelity', 'Flex', 'Ford', 'Fortive', 'Fresenius',
  'Fujitsu', 'GE', 'GEHealthcare', 'Genpact', 'Givaudan', 'Glencore', 'GM', 'GoldmanSachs',
  'GSK', 'Halliburton', 'Heineken', 'Henkel', 'Hilti', 'Hitachi', 'Honeywell', 'HP', 'HPE',
  'HSBC', 'Huawei', 'IBM', 'Infosys', 'ING', 'Intel', 'IQVIA', 'Jabil', 'Jacobs', 'JLL',
  'JohnsonControls', 'JohnsonJohnson', 'JPMorganChase', 'KPMG', 'KraftHeinz', 'KuehneNagel',
  'LOréal', 'LOreal', 'Lenovo', 'Linde', 'LockheedMartin', 'Lowe', 'LVMH', 'Maersk', 'Magna',
  'Mars', 'Marriott', 'Mastercard', 'McKinsey', 'Medtronic', 'MercedesBenz', 'Merck', 'MetLife',
  'Micron', 'Microsoft', 'Mondelez', 'Moodys', 'MorganStanley', 'MotorolaSolutions', 'Nestle',
  'Nike', 'Nokia', 'NorthropGrumman', 'Novartis', 'NovoNordisk', 'NTT', 'NVIDIA', 'NXP',
  'Oracle', 'Orange', 'Otis', 'PepsiCo', 'Pfizer', 'Philips', 'Pirelli', 'PPG', 'Prada',
  'ProcterGamble', 'Prudential', 'PwC', 'Qualcomm', 'Ramboll', 'Raytheon', 'Reckitt', 'RedBull',
  'Renault', 'Richemont', 'RioTinto', 'Roche', 'RollsRoyce', 'Salesforce', 'Samsung', 'Sanofi',
  'SAP', 'SAS', 'SBMOffshore', 'Scania', 'Schlumberger', 'SchneiderElectric', 'Shell', 'Siemens',
  'SiemensEnergy', 'SiemensHealthineers', 'Signify', 'SocieteGenerale', 'Sodexo', 'Solvay',
  'Sony', 'Spotify', 'StandardChartered', 'StanleyBlackDecker', 'Stellantis', 'STMicroelectronics',
  'Stryker', 'SwissRe', 'Syngenta', 'Synopsys', 'Takeda', 'TCS', 'TechMahindra', 'Telefonica',
  'TetraPak', 'TexasInstruments', 'Thales', 'ThermoFisher', 'ThomsonReuters', 'Tiffany', 'TotalEnergies',
  'Toyota', 'Trane', 'UBS', 'Unilever', 'UPS', 'Valeo', 'Veolia', 'Verizon', 'Vestas', 'Vodafone',
  'Volkswagen', 'Volvo', 'Walmart', 'WarnerBros', 'WellsFargo', 'Whirlpool', 'Wipro', 'WoltersKluwer',
  'WSP', 'Xylem', 'ZF', 'Zurich', 'Swiggy', 'Zomato', 'Flipkart', 'Paytm', 'Nykaa', 'Meesho',
  'Canva', 'Atlassian', 'Xero', 'Wise', 'Revolut', 'Adyen', 'Klarna', 'DeliveryHero', 'Zalando',
  'HelloFresh', 'Bolt', 'Wolt', 'Doctolib', 'BackMarket', 'BlaBlaCar', 'Contentsquare', 'Dataiku',
  'Mirakl', 'Qonto', 'Alan', 'Swile', 'PayFit', 'Aircall', 'Sendinblue', 'Algolia', 'Datadog',
];

const WORKABLE_SLUGS = [
  'browserstack', 'chargebee', 'clevertap', 'moengage', 'whatfix', 'wingify', 'druva',
  'hasura', 'postman', 'icertis', 'hevodata', 'atlan', 'acceldata', 'pixis', 'amagi',
  'keka', 'darwinbox', 'leadsquared', 'freshworks', 'zoho', 'kissflow', 'superops',
  'atomicwork', 'sprinto', 'scrut', 'vanta', 'drata', 'secureframe', 'deel', 'oyster',
  'remote', 'turing', 'andela', 'toptal', 'crossover', 'canonical', 'automattic',
  'gitlab', 'doist', 'buffer', 'zapier', 'toggl', 'hotjar', 'basecamp', 'ghost',
  'supabase', 'appwrite', 'pocketbase', 'directus', 'strapi', 'payload', 'sanity',
  'contentful', 'hygraph', 'storyblok', 'prismic', 'builder', 'plasmic', 'webflow',
  'framer', 'typedream', 'softr', 'glide', 'bubble', 'retool', 'appsmith', 'tooljet',
  'budibase', 'n8n', 'activepieces', 'pipedream', 'windmill', 'trigger', 'inngest',
  'hugging-face', 'langchain', 'llamaindex', 'pinecone', 'qdrant', 'weaviate', 'milvus',
  'deepgram', 'assemblyai', 'elevenlabs', 'synthesia', 'heygen', 'runway', 'descript',
  'linear', 'raycast', 'warp', 'zed', 'replit', 'gitpod', 'coder', 'railway', 'render',
  'fly-io', 'deno', 'bun', 'vercel', 'netlify', 'cloudflare', 'fastly', 'planetscale',
  'neon', 'turso', 'upstash', 'clickhouse', 'duckdb', 'motherduck', 'tinybird', 'posthog',
  'plausible', 'fathom', 'umami', 'pirsch', 'sentry', 'axiom', 'grafana', 'honeycomb',
  'logtail', 'better-stack', 'checkly', 'cal-com', 'dub-co', 'resend', 'loops', 'knock',
  'novu', 'clerk', 'workos', 'stytch', 'kinde', 'supertokens', 'ory', 'fusionauth',
];

const RECRUITEE_SLUGS = [
  'bunq', 'mollie', 'messagebird', 'picnic', 'backbase', 'adyen', 'catawiki', 'miro',
  'framer', 'linear', 'hotjar', 'toggl', 'doist', 'buffer', 'gitlab', 'grafana',
  'snyk', 'contentful', 'personio', 'celonis', 'n26', 'flixbus', 'gorillas', 'tier',
  'deliveryhero', 'zalando', 'hellofresh', 'aboutyou', 'sumup', 'taxfix', 'sennder',
  'scalable', 'traderepublic', 'raisin', 'solaris', 'wefox', 'forto', 'enpal', '1komma5',
  'doctolib', 'qonto', 'alan', 'swile', 'payfit', 'aircall', 'brevo', 'algolia',
  'dataiku', 'mirakl', 'backmarket', 'blablacar', 'contentsquare', 'ledger', 'sorare',
  'pigment', 'spendesk', 'pennylane', 'dust', 'mistral', 'photoroom', 'huggingface',
  'bolt', 'wise', 'pipedrive', 'veriff', 'skeleton', 'starship', 'nordsecurity',
  'hostinger', 'vinted', 'turing', 'andela', 'remote', 'oyster', 'deel', 'papaya',
];

// Deduplicate slug arrays cleanly
const uniq = (arr) => Array.from(new Set(arr.map((s) => String(s).trim()).filter(Boolean)));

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

function buildStructuredFallbackJd({ title, company, location, employmentType, experience, skills }) {
  const skillText = skills.length ? skills.join(', ') : 'Relevant domain skills';
  return [
    `## Role Overview`,
    `${company} is hiring for ${title}${location ? ` in ${location}` : ''}.`,
    ``,
    `## Key Details`,
    `• Employment Type: ${employmentType || 'Full-time'}`,
    experience ? `• Experience Level: ${experience}` : null,
    `• Core Skills / Department: ${skillText}`,
    ``,
    `## How to Apply`,
    `Submit your application via Quick Apply on Skye Careers or directly on the company's official careers page.`,
  ]
    .filter(Boolean)
    .join('\n');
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

function parseLocationParts(locStr) {
  const loc = String(locStr || '').trim() || 'Remote';
  const parts = loc.split(/[,;·]/).map((p) => p.trim()).filter(Boolean);
  let city = null;
  let state = null;
  let country = null;
  if (/^remote$/i.test(loc)) {
    country = 'Remote';
  } else if (parts.length >= 3) {
    city = parts[0];
    state = parts[1];
    country = parts[parts.length - 1];
  } else if (parts.length === 2) {
    city = parts[0];
    country = parts[1];
  } else if (parts.length === 1) {
    country = parts[0];
  }
  return { location: loc, city, state, country };
}

function formatCompanyName(slug) {
  return String(slug || 'Company')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function parseIsoDate(raw) {
  if (!raw) return new Date().toISOString();
  if (typeof raw === 'number') {
    const d = new Date(raw < 1e12 ? raw * 1000 : raw);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const d = new Date(raw);
  if (!Number.isNaN(d.getTime())) return d.toISOString();
  return new Date().toISOString();
}

async function fetchJson(url, timeoutMs = 10000) {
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

async function runPool(items, concurrency, workerFn, onResult, shouldStop) {
  let idx = 0;
  async function worker() {
    while (idx < items.length && !shouldStop()) {
      const current = items[idx++];
      try {
        const res = await workerFn(current);
        if (Array.isArray(res) && res.length > 0) {
          await onResult(res);
        }
      } catch {
        // skip failing board gracefully
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
}

// ============================================================================
// SOURCE FETCHERS
// ============================================================================
async function fetchGreenhouse(slug) {
  const data = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`);
  if (!data || !Array.isArray(data.jobs)) return [];
  const company = formatCompanyName(slug);
  return data.jobs.map((j) => {
    const url = cleanTrackingParams(j.absolute_url || '');
    const skills = uniq((j.departments || []).map((d) => d.name).concat((j.offices || []).map((o) => o.name))).slice(0, 10);
    return {
      source: 'Greenhouse',
      jobId: `gh-${slug}-${j.id}`,
      title: j.title,
      company,
      location: j.location?.name || 'Remote',
      jobType: 'Full-time',
      employmentType: 'Full-time',
      description: cleanHtml(j.content),
      skills,
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Greenhouse',
      postedAt: j.updated_at || j.first_published || new Date().toISOString(),
    };
  });
}

async function fetchLever(slug) {
  const data = await fetchJson(`https://api.lever.co/v0/postings/${slug}?mode=json`);
  if (!Array.isArray(data)) return [];
  const company = formatCompanyName(slug);
  return data.map((j) => {
    const url = cleanTrackingParams(j.hostedUrl || j.applyUrl || '');
    const desc = [
      cleanHtml(j.descriptionPlain || j.description || ''),
      ...(Array.isArray(j.lists) ? j.lists.map((l) => `## ${l.text}\n${cleanHtml(l.content)}`) : []),
      cleanHtml(j.additionalPlain || j.additional || ''),
    ]
      .filter(Boolean)
      .join('\n\n');
    const skills = uniq([j.categories?.team, j.categories?.department, j.workplaceType]).slice(0, 10);
    return {
      source: 'Lever',
      jobId: `lv-${slug}-${j.id}`,
      title: j.text,
      company,
      location: j.categories?.location || j.workplaceType || 'Remote',
      jobType: j.categories?.commitment || 'Full-time',
      employmentType: j.categories?.commitment || 'Full-time',
      description: desc,
      skills,
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Lever',
      postedAt: j.createdAt,
    };
  });
}

async function fetchAshby(slug) {
  const data = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
  if (!data || !Array.isArray(data.jobs)) return [];
  const company = formatCompanyName(slug);
  return data.jobs.map((j) => {
    const url = cleanTrackingParams(j.applyUrl || j.jobUrl || '');
    const salary = j.compensation?.compensationTierSummary || null;
    return {
      source: 'Ashby',
      jobId: `ash-${slug}-${j.id}`,
      title: j.title,
      company,
      location: j.location || (j.isRemote ? 'Remote' : 'Hybrid'),
      jobType: j.employmentType || 'Full-time',
      employmentType: j.employmentType || 'Full-time',
      salary,
      description: cleanHtml(j.descriptionHtml || j.descriptionPlain || ''),
      skills: uniq([j.department, j.team]).slice(0, 10),
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Ashby',
      postedAt: j.publishedAt,
    };
  });
}

async function fetchSmartRecruiters(companySlug) {
  const jobs = [];
  for (let offset = 0; offset < 600; offset += 100) {
    const data = await fetchJson(
      `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(companySlug)}/postings?limit=100&offset=${offset}`
    );
    if (!data || !Array.isArray(data.content) || data.content.length === 0) break;
    for (const j of data.content) {
      const locParts = [j.location?.city, j.location?.region, j.location?.country].filter(Boolean);
      const locStr = j.location?.remote
        ? `Remote · ${locParts.join(', ') || 'Global'}`
        : locParts.join(', ') || 'Global';
      const applyUrl = `https://jobs.smartrecruiters.com/${companySlug}/${j.id}`;
      const skills = uniq([
        j.department?.label,
        j.function?.label,
        j.industry?.label,
        j.experienceLevel?.label,
      ]).slice(0, 10);
      jobs.push({
        source: 'SmartRecruiters',
        jobId: `sr-${companySlug}-${j.id}`,
        title: j.name,
        company: j.company?.name || formatCompanyName(companySlug),
        location: locStr,
        country: j.location?.country || null,
        state: j.location?.region || null,
        city: j.location?.city || null,
        jobType: j.typeOfEmployment?.label || 'Full-time',
        employmentType: j.typeOfEmployment?.label || 'Full-time',
        experience: j.experienceLevel?.label || null,
        description: [
          `## Role Overview`,
          `${j.company?.name || formatCompanyName(companySlug)} is hiring a **${j.name}** (${locStr}).`,
          j.department?.label ? `• Department: ${j.department.label}` : null,
          j.function?.label ? `• Function: ${j.function.label}` : null,
          j.typeOfEmployment?.label ? `• Employment Type: ${j.typeOfEmployment.label}` : null,
          j.experienceLevel?.label ? `• Experience Level: ${j.experienceLevel.label}` : null,
          j.industry?.label ? `• Industry: ${j.industry.label}` : null,
          `## Direct Careers Application`,
          `Apply directly on ${j.company?.name || formatCompanyName(companySlug)}'s official SmartRecruiters careers portal: ${applyUrl}`,
        ]
          .filter(Boolean)
          .join('\n'),
        skills,
        jobUrl: applyUrl,
        resolvedUrl: applyUrl,
        atsProvider: 'SmartRecruiters',
        postedAt: j.releasedDate,
      });
    }
    if (data.content.length < 100) break;
    await sleep(60);
  }
  return jobs;
}

async function fetchWorkable(slug) {
  const data = await fetchJson(`https://apply.workable.com/api/v1/widget/accounts/${slug}`);
  if (!data || !Array.isArray(data.jobs)) return [];
  const company = data.name || formatCompanyName(slug);
  return data.jobs.map((j) => {
    const locStr = [j.city, j.state, j.country].filter(Boolean).join(', ') || (j.telecommuting ? 'Remote' : 'Global');
    const url = cleanTrackingParams(j.url || j.application_url || `https://apply.workable.com/${slug}/j/${j.shortcode}/`);
    return {
      source: 'Workable',
      jobId: `wk-${slug}-${j.shortcode || j.id}`,
      title: j.title,
      company,
      location: j.telecommuting ? `Remote · ${locStr}` : locStr,
      country: j.country || null,
      state: j.state || null,
      city: j.city || null,
      jobType: j.employment_type || 'Full-time',
      employmentType: j.employment_type || 'Full-time',
      description: '',
      skills: uniq([j.department, j.education, j.employment_type]).slice(0, 10),
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Workable',
      postedAt: j.published_on || j.created_at,
    };
  });
}

async function fetchRecruitee(slug) {
  const data = await fetchJson(`https://${slug}.recruitee.com/api/offers/`);
  if (!data || !Array.isArray(data.offers)) return [];
  const company = formatCompanyName(slug);
  return data.offers.map((j) => {
    const url = cleanTrackingParams(j.careers_url || j.careers_apply_url || '');
    const locStr = [j.city, j.state_name, j.country].filter(Boolean).join(', ') || (j.remote ? 'Remote' : 'Global');
    return {
      source: 'Recruitee',
      jobId: `rc-${slug}-${j.id}`,
      title: j.title,
      company: j.company_name || company,
      location: j.remote ? `Remote · ${locStr}` : locStr,
      country: j.country || null,
      state: j.state_name || null,
      city: j.city || null,
      jobType: j.employment_type_code || 'Full-time',
      employmentType: j.employment_type_code || 'Full-time',
      experience: j.experience_code || null,
      salary: j.min_salary || j.max_salary ? `${j.salary_currency || 'EUR'} ${j.min_salary || ''} - ${j.max_salary || ''}` : null,
      description: cleanHtml(`${j.description || ''}\n\n${j.requirements || ''}`),
      skills: uniq([j.department, j.category_code, ...(Array.isArray(j.tags) ? j.tags : [])]).slice(0, 10),
      jobUrl: url,
      resolvedUrl: url,
      atsProvider: 'Recruitee',
      postedAt: j.published_at || j.created_at,
    };
  });
}

function normalizeStructuredJob(raw) {
  if (!raw || !raw.title) return null;
  const title = String(raw.title).replace(/\s+/g, ' ').trim();
  if (title.length < 2 || title.length > 260) return null;

  const company = String(raw.company || '').replace(/\s+/g, ' ').trim() || 'Tech Company';
  const source = String(raw.source || 'Direct').trim();
  const sourceJobId = raw.jobId ? String(raw.jobId).trim() : null;
  const sourceUrl = cleanTrackingParams(raw.jobUrl || raw.sourceUrl || '');
  const resolvedUrl = cleanTrackingParams(raw.resolvedUrl || sourceUrl || '');
  if (!sourceUrl && !resolvedUrl) return null;

  const locInfo = parseLocationParts(raw.location);
  const employmentType = normalizeEmploymentType(raw.employmentType || raw.jobType);
  const experience = normalizeExperience(raw.experience, title);
  const skills = uniq(Array.isArray(raw.skills) ? raw.skills : []).slice(0, 12);

  let description = cleanHtml(raw.description || '');
  if (!description || description.length < 40) {
    description = buildStructuredFallbackJd({
      title,
      company,
      location: locInfo.location,
      employmentType,
      experience,
      skills,
    });
  }

  return {
    source,
    jobId: sourceJobId,
    title,
    company,
    location: locInfo.location,
    country: raw.country || locInfo.country,
    state: raw.state || locInfo.state,
    city: raw.city || locInfo.city,
    jobType: employmentType,
    employmentType,
    experience,
    salary: raw.salary ? String(raw.salary).trim() : null,
    description,
    skills,
    jobUrl: sourceUrl || resolvedUrl,
    resolvedUrl: resolvedUrl || sourceUrl,
    atsProvider: raw.atsProvider || detectAtsProvider(resolvedUrl || sourceUrl) || 'Direct',
    postedAt: parseIsoDate(raw.postedAt),
  };
}

// ============================================================================
// MAIN ORCHESTRATOR
// ============================================================================
async function main() {
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const startDbCount = await prisma.jobScrape.count();
  console.log(`🚀 Starting Structured 20K New Jobs Pipeline`);
  console.log(`   • Current live DB jobs: ${startDbCount}`);
  console.log(`   • Target NEW unique jobs: ${TARGET_NEW_JOBS}`);

  // Pre-load existing dedupeKeys so we skip already-stored jobs immediately in RAM
  console.log(`   • Loading existing dedupe keys from PostgreSQL...`);
  const existingRows = await prisma.jobScrape.findMany({ select: { dedupeKey: true } });
  const knownKeys = new Set(existingRows.map((r) => r.dedupeKey));
  console.log(`   • Loaded ${knownKeys.size} existing dedupe keys.`);

  const newJobsSaved = [];
  let buffer = [];
  let totalNewInserted = 0;
  let totalDupes = 0;
  let chunkNum = 0;
  const sourceStats = {};

  const shouldStop = () => totalNewInserted + buffer.length >= TARGET_NEW_JOBS;

  async function flushBuffer(label) {
    if (!buffer.length) return;
    chunkNum += 1;
    const toInsert = buffer.splice(0, buffer.length);
    let inserted = 0;
    let dupes = 0;

    for (let i = 0; i < toInsert.length; i += SUB_BATCH) {
      const slice = toInsert.slice(i, i + SUB_BATCH);
      const res = await prisma.jobScrape.createMany({ data: slice, skipDuplicates: true });
      inserted += res.count;
      dupes += slice.length - res.count;
    }

    totalNewInserted += inserted;
    totalDupes += dupes;
    console.log(
      `✅ [Chunk #${chunkNum} | ${label}] +${inserted} NEW inserted (${dupes} dupes) | New Total: ${totalNewInserted}/${TARGET_NEW_JOBS} | DB Total: ${startDbCount + totalNewInserted}`
    );
  }

  async function ingest(rawList, label) {
    for (const raw of rawList) {
      if (totalNewInserted + buffer.length >= TARGET_NEW_JOBS) break;
      const norm = normalizeStructuredJob(raw);
      if (!norm) continue;
      const mapped = mapIncomingJob(norm);
      if (knownKeys.has(mapped.dedupeKey)) {
        totalDupes += 1;
        continue;
      }
      knownKeys.add(mapped.dedupeKey);
      buffer.push(mapped);
      newJobsSaved.push(norm);
      sourceStats[norm.source] = (sourceStats[norm.source] || 0) + 1;

      if (buffer.length >= FLUSH_SIZE) {
        await flushBuffer(label);
      }
    }
  }

  // 1. SmartRecruiters (huge global enterprise & tech boards — nearly all NEW!)
  const srList = uniq(SMARTRECRUITERS_COMPANIES);
  console.log(`\n[1/7] SmartRecruiters (${srList.length} companies)...`);
  await runPool(srList, 12, fetchSmartRecruiters, (r) => ingest(r, 'SmartRecruiters'), shouldStop);
  await flushBuffer('SmartRecruiters');

  // 2. Expanded Greenhouse boards
  const ghList = uniq(NEW_GREENHOUSE_BOARDS);
  if (!shouldStop()) {
    console.log(`\n[2/7] Greenhouse expansion (${ghList.length} boards)...`);
    await runPool(ghList, 12, fetchGreenhouse, (r) => ingest(r, 'Greenhouse'), shouldStop);
    await flushBuffer('Greenhouse');
  }

  // 3. Expanded Ashby boards
  const ashList = uniq(NEW_ASHBY_BOARDS);
  if (!shouldStop()) {
    console.log(`\n[3/7] Ashby expansion (${ashList.length} boards)...`);
    await runPool(ashList, 12, fetchAshby, (r) => ingest(r, 'Ashby'), shouldStop);
    await flushBuffer('Ashby');
  }

  // 4. Expanded Lever boards
  const lvList = uniq(NEW_LEVER_BOARDS);
  if (!shouldStop()) {
    console.log(`\n[4/7] Lever expansion (${lvList.length} boards)...`);
    await runPool(lvList, 12, fetchLever, (r) => ingest(r, 'Lever'), shouldStop);
    await flushBuffer('Lever');
  }

  // 5. Workable public boards
  const wkList = uniq(WORKABLE_SLUGS);
  if (!shouldStop()) {
    console.log(`\n[5/7] Workable (${wkList.length} boards)...`);
    await runPool(wkList, 10, fetchWorkable, (r) => ingest(r, 'Workable'), shouldStop);
    await flushBuffer('Workable');
  }

  // 6. Recruitee public boards
  const rcList = uniq(RECRUITEE_SLUGS);
  if (!shouldStop()) {
    console.log(`\n[6/7] Recruitee (${rcList.length} boards)...`);
    await runPool(rcList, 10, fetchRecruitee, (r) => ingest(r, 'Recruitee'), shouldStop);
    await flushBuffer('Recruitee');
  }

  // 7. Deep Arbeitnow + TheMuse + Jobicy sweep to top off if still under target
  if (!shouldStop()) {
    console.log(`\n[7/7] Deep Arbeitnow & TheMuse pagination...`);
    for (let page = 1; page <= 200 && !shouldStop(); page++) {
      const data = await fetchJson(`https://www.arbeitnow.com/api/job-board-api?page=${page}`);
      if (!data || !Array.isArray(data.data) || data.data.length === 0) break;
      const mapped = data.data.map((j) => ({
        source: 'Arbeitnow',
        jobId: j.slug || j.url,
        title: j.title,
        company: j.company_name,
        location: j.remote ? `Remote · ${j.location || 'Europe'}` : j.location || 'Europe',
        jobType: Array.isArray(j.job_types) && j.job_types[0] ? j.job_types[0] : 'Full-time',
        employmentType: Array.isArray(j.job_types) && j.job_types[0] ? j.job_types[0] : 'Full-time',
        description: j.description,
        skills: j.tags || [],
        jobUrl: j.url,
        resolvedUrl: j.url,
        atsProvider: 'Arbeitnow',
        postedAt: j.created_at ? j.created_at * 1000 : Date.now(),
      }));
      await ingest(mapped, 'Arbeitnow');
      await sleep(90);
    }

    for (let page = 1; page <= 250 && !shouldStop(); page++) {
      const muse = await fetchJson(`https://www.themuse.com/api/public/jobs?page=${page}`);
      if (!muse || !Array.isArray(muse.results) || muse.results.length === 0) break;
      const mapped = muse.results.map((j) => ({
        source: 'TheMuse',
        jobId: String(j.id),
        title: j.name,
        company: j.company?.name || 'Company',
        location:
          Array.isArray(j.locations) && j.locations.length
            ? j.locations.map((l) => l.name).join('; ')
            : 'Flexible',
        experience: Array.isArray(j.levels) && j.levels.length ? j.levels.map((l) => l.name).join(', ') : null,
        description: j.contents,
        skills: Array.isArray(j.categories) ? j.categories.map((c) => c.name) : [],
        jobUrl: j.refs?.landing_page,
        resolvedUrl: j.refs?.landing_page,
        atsProvider: 'TheMuse',
        postedAt: j.publication_date,
      }));
      await ingest(mapped, 'TheMuse');
      await sleep(90);
    }
    await flushBuffer('Arbeitnow/TheMuse');
  }

  // Final structured snapshot
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(newJobsSaved, null, 2), 'utf8');
  const finalDbCount = await prisma.jobScrape.count();

  console.log(`\n🎉 NEW 20K SCRAPE COMPLETE!`);
  console.log(`   • Start DB count:      ${startDbCount}`);
  console.log(`   • NEW unique inserted: ${totalNewInserted}`);
  console.log(`   • Duplicates skipped:  ${totalDupes}`);
  console.log(`   • Final DB count:      ${finalDbCount}`);
  console.log(`   • Snapshot saved to:   ${OUTPUT_FILE}`);
  console.log(`   • Breakdown by source:`, sourceStats);
}

main()
  .catch((err) => {
    console.error('❌ Pipeline error:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
