// Overview data for the landing page (admin and planner): one request, saved data only.
// What each role gets, and the rule that the admin never sees a draft, live in services/overview.js.
const express = require('express');
const { query } = require('../db');
const { allow } = require('../auth');
const { loadOverview } = require('../services/overview');

const router = express.Router();

router.get('/overview', allow('overview'), async (req, res) => {
  res.json(await loadOverview(query, req.user));
});

module.exports = router;
