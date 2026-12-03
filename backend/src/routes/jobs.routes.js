const express = require('express');
const controller = require('../controllers/jobs.controller');
const { requireIngestKey } = require('../middleware/ingest-auth.middleware');

const router = express.Router();
router.post('/', requireIngestKey, controller.createJobs);
router.post('/resolve-batch', requireIngestKey, controller.resolveBatch);
router.get('/', controller.listJobs);
router.get('/:id/resolve', controller.resolveJobUrl);
router.get('/:id/apply', controller.applyToJob);
router.get('/:id', controller.getJob);

module.exports = router;
