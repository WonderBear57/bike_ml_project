// Chart.js setup: no animation, light gridlines, no frames, mono axis labels, direct labels instead of legend boxes.
// Every colour is read from the CSS tokens (style.css :root), so the charts and the page cannot drift apart.
/* global Chart */

const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// Getters, so a colour is read when a chart is built (after the stylesheet has loaded), never copied at import
export const COLORS = {
  get ink() { return token('--ink'); },          // observed values
  get muted() { return token('--muted'); },      // "usual", Linear Regression, axis text
  get grid() { return token('--line'); },
  get deep() { return token('--deep'); },        // the main predicted series (RF, predicted, needed)
  get emberText() { return token('--ember-text'); },   // the fleet line and its label: the darker ember stays 3:1+ on the demand bands
  get plum() { return token('--plum'); },        // third run in a Studio comparison
  get white() { return token('--white'); },
};
const RAMP = () => ({ Low: token('--low'), Medium: token('--medium'), High: token('--high'), Peak: token('--peak') });
const MONO = () => token('--mono');

let configured = false;
function configure() {
  if (configured) return;
  configured = true;
  Chart.defaults.font.family = token('--sans');
  Chart.defaults.font.size = 11;
  Chart.defaults.color = COLORS.muted;
  Chart.defaults.animation = false;
  Chart.defaults.maintainAspectRatio = false;
  Chart.defaults.plugins.legend.display = false;
  Chart.defaults.plugins.tooltip.backgroundColor = COLORS.ink;
  Chart.defaults.plugins.tooltip.cornerRadius = 4;
  Chart.defaults.plugins.tooltip.titleFont = { family: MONO(), weight: 400 };
  Chart.defaults.elements.line.borderWidth = 1.75;
  Chart.defaults.elements.point.radius = 0;
  Chart.defaults.elements.point.hoverRadius = 3;
  Chart.defaults.elements.bar.borderRadius = 2;
}

// Diagonal hatch for Peak hours, so colour is not the only cue
function hatchPattern(ctx) {
  const tile = document.createElement('canvas');
  tile.width = 6; tile.height = 6;
  const t = tile.getContext('2d');
  t.fillStyle = RAMP().Peak; t.fillRect(0, 0, 6, 6);
  t.strokeStyle = token('--hatch'); t.lineWidth = 1;
  t.beginPath(); t.moveTo(0, 6); t.lineTo(6, 0); t.stroke();
  return ctx.createPattern(tile, 'repeat');
}

// Full-height demand bands behind a 24-hour chart: each hour's column is shaded by its KMeans profile, so the darker
// the grey, the higher the demand, and the letter L / M / H / P sits at the top of the column. Drawn before the grid
// and the lines (beforeDraw), and the ramp is pale, so every line stays readable on top. The chart reserves STRIP px of
// top padding for the letters, so they never sit under a line.
export const STRIP = 22;
const profileBands = {
  id: 'profileBands',
  beforeDraw(chart, args, options) {
    if (!options.profiles) return;
    const { ctx, chartArea: area, scales: { x } } = chart;
    const step = x.getPixelForValue(1) - x.getPixelForValue(0);
    const ramp = RAMP();
    const top = area.top - STRIP;
    ctx.save();
    ctx.font = `10px ${MONO()}`;
    ctx.textAlign = 'center';
    options.profiles.forEach((profile, i) => {
      const left = Math.max(area.left, x.getPixelForValue(i) - step / 2);
      const right = Math.min(area.right, x.getPixelForValue(i) + step / 2);
      ctx.fillStyle = profile === 'Peak' ? hatchPattern(ctx) : ramp[profile];
      ctx.fillRect(left, top, right - left, area.bottom - top);
      if (right - left < 9) return;                       // too narrow for a letter (phones): the colours and hatch remain
      ctx.fillStyle = token('--profile-text');
      ctx.fillText(profile[0], (left + right) / 2, top + 14);
    });
    ctx.restore();
  },
};

// Writes each line's name at its right end (direct labelling)
const endLabels = {
  id: 'endLabels',
  afterDatasetsDraw(chart, args, options) {
    if (!options.enabled) return;
    const { ctx } = chart;
    ctx.save();
    ctx.font = `11px ${MONO()}`;
    ctx.textAlign = 'left';
    const labels = chart.data.datasets.map((ds, i) => {
      const meta = chart.getDatasetMeta(i);
      const last = meta.data[meta.data.length - 1];
      if (!last || meta.hidden || ds.type === 'bar' || ds.endLabel === false) return null;
      return { ds, x: last.x + 6, y: last.y + 4 };
    }).filter(Boolean).sort((a, b) => a.y - b.y);
    // lines that end close together would print their names on top of each other: keep 12 px between them
    labels.forEach((l, k) => { if (k && l.y - labels[k - 1].y < 12) l.y = labels[k - 1].y + 12; });
    labels.forEach(({ ds, x, y }) => {
      ctx.fillStyle = ds.labelColor || ds.borderColor;     // a line colour too light for text names a darker one
      ctx.fillText(ds.label, x, y);
    });
    ctx.restore();
  },
};

export function makeChart(canvas, config) {
  configure();
  return new Chart(canvas, { ...config, plugins: [profileBands, endLabels, ...(config.plugins || [])] });
}

// Light gridlines, mono tick labels, sans axis titles
export const axis = (title, extra = {}) => ({
  grid: { color: COLORS.grid, drawTicks: false }, border: { display: false },
  ...extra,
  ticks: { padding: 6, autoSkipPadding: 12, font: { family: MONO(), size: 10 }, ...(extra.ticks || {}) },
  title: title ? { display: true, text: title, color: COLORS.muted } : undefined,
});

// A canvas inside a sized box, with an accessible description
export function chartBox(description, className = 'chart') {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', description);
  const box = document.createElement('div');
  box.className = className;
  box.append(canvas);
  return { box, canvas };
}
