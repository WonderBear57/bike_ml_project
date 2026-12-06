// Real-time inputs: the 24 hourly weather values and the calendar fields for one date.
const express = require('express');
const { allow } = require('../auth');
const { holidayService } = require('../services/calendar');
const { weatherService } = require('../services/weather');
const v = require('../validate');

const router = express.Router();

router.get('/weather', allow('realtime'), async (req, res) => {
  res.json(await weatherService().getDay(v.date(req.query.date)));
});

router.get('/calendar', allow('realtime'), async (req, res) => {
  res.json(await holidayService().dayFeatures(v.date(req.query.date)));
});

module.exports = router;
