const jobsService = require('../services/jobs.service');
const urlResolverService = require('../services/url-resolver.service');
const { parsePagination } = require('../utils/pagination');

async function createJobs(req, res, next) {
  try {
    const jobs = await jobsService.createJobs(req.body?.jobs);
    return res.status(201).json({ success: true, ...jobs });
  } catch (error) {
    return next(error);
  }
}

async function listJobs(req, res, next) {
  try {
    const pagination = parsePagination(req.query);
    const result = await jobsService.listJobs(req.query, pagination);
    const response = {
      success: true,
      totalJobs: result.totalJobs,
      data: result.jobs,
    };
    if (result.pagination) {
      response.pagination = result.pagination;
    }
    res.json(response);
  } catch (error) {
    next(error);
  }
}

async function getJob(req, res, next) {
  try {
    if (!req.params.id || req.params.id.length > 100) {
      return res.status(400).json({ success: false, message: 'Invalid job ID' });
    }
    const job = await jobsService.getJobById(req.params.id);
    if (!job) return res.status(404).json({ success: false, message: 'Job not found' });
    return res.json({ success: true, data: job });
  } catch (error) {
    return next(error);
  }
}

async function resolveJobUrl(req, res, next) {
  try {
    if (!req.params.id || req.params.id.length > 100) {
      return res.status(400).json({ success: false, message: 'Invalid job ID' });
    }
    const force = req.query.force === 'true';
    const data = await urlResolverService.resolveJobUrlById(req.params.id, { force });
    if (!data) return res.status(404).json({ success: false, message: 'Job not found' });
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
}

async function applyToJob(req, res, next) {
  try {
    if (!req.params.id || req.params.id.length > 100) {
      return res.status(400).json({ success: false, message: 'Invalid job ID' });
    }
    const data = await urlResolverService.resolveJobUrlById(req.params.id);
    if (!data) return res.status(404).json({ success: false, message: 'Job not found' });

    const targetUrl = data.resolvedUrl || data.sourceUrl;
    if (!targetUrl) {
      return res.status(404).json({ success: false, message: 'No application URL available for this job' });
    }

    if (req.query.format === 'json') {
      return res.json({ success: true, data });
    }
    return res.redirect(302, targetUrl);
  } catch (error) {
    return next(error);
  }
}

async function resolveBatch(req, res, next) {
  try {
    const limit = req.body?.limit ?? req.query?.limit ?? 50;
    const concurrency = req.body?.concurrency ?? 5;
    const result = await urlResolverService.resolveBatch({ limit, concurrency });
    return res.json({ success: true, ...result });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  createJobs,
  listJobs,
  getJob,
  resolveJobUrl,
  applyToJob,
  resolveBatch,
};
