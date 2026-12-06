-- Smart Mobility database (MySQL 8). Loaded by `npm run setup` into a freshly created database.
-- Naming: one table per entity, snake_case, surrogate INT ids for things users create,
-- natural keys (date, hr) / (weekday, hr) for reference data that already has one.

-- ---------------------------------------------------------------- people and sessions
CREATE TABLE users (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  name            VARCHAR(80)  NOT NULL,
  email           VARCHAR(120) NOT NULL UNIQUE,
  password_hash   CHAR(60)     NOT NULL,                      -- bcrypt hash, never the password
  role            ENUM('admin', 'planner', 'supervisor') NOT NULL,
  failed_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,        -- consecutive wrong passwords
  locked_until    DATETIME NULL,                              -- set after 5 failures, cleared by admin or time
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sessions (
  token_hash CHAR(64) PRIMARY KEY,                            -- SHA-256 of the cookie value
  user_id    INT NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------- historical data and model outputs
CREATE TABLE hourly_demand (                                  -- UCI hour.csv in human units
  date       DATE NOT NULL,
  hr         TINYINT NOT NULL,
  yr         TINYINT NOT NULL,                                -- 0 = 2011, 1 = 2012 (kept: it is a model input)
  mnth       TINYINT NOT NULL,
  weekday    TINYINT NOT NULL,                                -- 0 = Sunday
  season     TINYINT NOT NULL,                                -- 1 winter, 2 spring, 3 summer, 4 fall
  holiday    TINYINT NOT NULL,
  workingday TINYINT NOT NULL,
  weathersit TINYINT NOT NULL,
  temp       DECIMAL(5,2) NOT NULL,                           -- degrees C  = t * 47 - 8
  hum        DECIMAL(5,2) NOT NULL,                           -- percent    = h * 100
  windspeed  DECIMAL(7,4) NOT NULL,                           -- km/h       = w * 67
  cnt        SMALLINT UNSIGNED NOT NULL,                      -- rentals in that hour
  PRIMARY KEY (date, hr),
  CHECK (hr BETWEEN 0 AND 23),
  CHECK (mnth BETWEEN 1 AND 12),
  CHECK (weekday BETWEEN 0 AND 6),
  CHECK (season BETWEEN 1 AND 4),
  CHECK (weathersit BETWEEN 1 AND 4),
  CHECK (holiday IN (0, 1) AND workingday IN (0, 1))
);

CREATE TABLE demand_profiles (                                -- KMeans (k = 4) on the 168 weekday-hour slots
  weekday    TINYINT NOT NULL,
  hr         TINYINT NOT NULL,
  avg_demand DECIMAL(8,3) NOT NULL,                           -- "usual" demand, training period only
  profile    ENUM('Low', 'Medium', 'High', 'Peak') NOT NULL,
  PRIMARY KEY (weekday, hr),
  CHECK (weekday BETWEEN 0 AND 6 AND hr BETWEEN 0 AND 23)
);

CREATE TABLE model_metrics (                                  -- test period, from the notebook export
  model      VARCHAR(40) PRIMARY KEY,
  rmse       DECIMAL(8,2) NOT NULL,
  mae        DECIMAL(8,2) NOT NULL,
  r2         DECIMAL(6,3) NOT NULL,
  test_hours INT NOT NULL,
  test_start DATE NOT NULL,
  test_end   DATE NOT NULL
);

CREATE TABLE test_predictions (                               -- one row per test hour
  date    DATE NOT NULL,
  hr      TINYINT NOT NULL,
  actual  SMALLINT UNSIGNED NOT NULL,
  rf_pred SMALLINT UNSIGNED NOT NULL,                         -- Random Forest (final model)
  lr_pred DECIMAL(7,1) NOT NULL,                              -- Linear Regression baseline
  PRIMARY KEY (date, hr),
  FOREIGN KEY (date, hr) REFERENCES hourly_demand(date, hr) ON DELETE CASCADE
);

CREATE TABLE feature_importance (                             -- one-hot columns summed back to the original feature
  feature    VARCHAR(20) PRIMARY KEY,
  importance DECIMAL(7,5) NOT NULL CHECK (importance >= 0)
);

CREATE TABLE app_settings (                                   -- read-only system values (the buffer)
  setting_key   VARCHAR(40)  PRIMARY KEY,
  setting_value VARCHAR(40)  NOT NULL,
  note          VARCHAR(255) NOT NULL,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------- caches for the real-time inputs
CREATE TABLE weather_cache (
  date         DATE NOT NULL,
  hr           TINYINT NOT NULL,
  temp         DECIMAL(5,2) NOT NULL,
  hum          DECIMAL(5,2) NOT NULL,
  windspeed    DECIMAL(6,2) NOT NULL,
  weather_code SMALLINT NOT NULL,                             -- WMO code from Open-Meteo
  weathersit   TINYINT NOT NULL CHECK (weathersit BETWEEN 1 AND 4),
  endpoint     ENUM('forecast', 'archive') NOT NULL,          -- forecast rows go stale, archive rows do not
  fetched_at   DATETIME NOT NULL,
  PRIMARY KEY (date, hr),
  CHECK (hr BETWEEN 0 AND 23)
);

CREATE TABLE holiday_cache (
  holiday_date DATE PRIMARY KEY,
  year         SMALLINT NOT NULL,
  name         VARCHAR(120) NOT NULL,
  source       ENUM('nager', 'rules') NOT NULL,               -- rules = coded fallback, retried later
  fetched_at   DATETIME NOT NULL,
  INDEX (year)
);

-- ---------------------------------------------------------------- planner work
CREATE TABLE forecast_runs (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  user_id    INT NOT NULL,
  title      VARCHAR(120) NOT NULL,
  start_date DATE NOT NULL,
  end_date   DATE NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CHECK (DATEDIFF(end_date, start_date) BETWEEN 0 AND 9)      -- 1 to 10 days
);

CREATE TABLE forecast_hours (
  run_id         INT NOT NULL,
  date           DATE NOT NULL,
  hr             TINYINT NOT NULL,
  holiday        TINYINT NOT NULL,
  workingday     TINYINT NOT NULL,
  temp           DECIMAL(5,2) NOT NULL,
  hum            DECIMAL(5,2) NOT NULL,
  windspeed      DECIMAL(6,2) NOT NULL,
  weathersit     TINYINT NOT NULL,
  weather_source ENUM('live', 'cached', 'typical') NOT NULL,
  predicted      SMALLINT UNSIGNED NOT NULL,
  profile        ENUM('Low', 'Medium', 'High', 'Peak') NOT NULL,  -- profile at forecast time (kept with the run)
  PRIMARY KEY (run_id, date, hr),
  FOREIGN KEY (run_id) REFERENCES forecast_runs(id) ON DELETE CASCADE,
  CHECK (hr BETWEEN 0 AND 23 AND weathersit BETWEEN 1 AND 4)
);

CREATE TABLE capacity_plans (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  planner_id   INT NOT NULL,
  run_id       INT NULL,                                      -- source forecast; plan keeps its own copy of the hours
  plan_date    DATE NOT NULL,
  title        VARCHAR(120) NOT NULL,
  fleet        INT UNSIGNED NOT NULL,                         -- bikes on the street
  buffer_used  DECIMAL(4,2) NOT NULL,                         -- buffer at creation time, never changes
  status       ENUM('draft', 'submitted', 'approved', 'rejected', 'completed') NOT NULL DEFAULT 'draft',
  review_note  VARCHAR(500) NULL,
  reviewed_by  INT NULL,
  reviewed_at  DATETIME NULL,
  completed_by INT NULL,
  completed_at DATETIME NULL,
  delivery     ENUM('full', 'short') NULL,                    -- how the supervisor completed it: all bikes, or a shortfall
  delivery_note VARCHAR(120) NULL,                            -- optional, only with a shortfall
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (planner_id)   REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (run_id)       REFERENCES forecast_runs(id) ON DELETE SET NULL,
  FOREIGN KEY (reviewed_by)  REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (completed_by) REFERENCES users(id) ON DELETE SET NULL,
  CHECK (fleet BETWEEN 1 AND 100000),
  CHECK (buffer_used BETWEEN 1 AND 3),
  CHECK (status <> 'rejected'  OR review_note IS NOT NULL),   -- a rejection always explains itself
  CHECK (status <> 'completed' OR completed_at IS NOT NULL),
  CHECK ((status = 'completed') = (delivery IS NOT NULL)),    -- every completed plan says how it went, no other plan does
  CHECK (delivery_note IS NULL OR delivery <=> 'short'),      -- <=> so a NULL delivery cannot slip a note through
  INDEX (status)
);

CREATE TABLE capacity_plan_hours (
  plan_id        INT NOT NULL,
  hr             TINYINT NOT NULL,
  predicted      SMALLINT UNSIGNED NOT NULL,
  usual          SMALLINT UNSIGNED NOT NULL,
  profile        ENUM('Low', 'Medium', 'High', 'Peak') NOT NULL,
  bikes_needed   INT UNSIGNED NOT NULL,                                   -- ceil(predicted x buffer_used)
  balance        INT NOT NULL,                                            -- fleet - bikes_needed (< 0 = shortage)
  action         ENUM('Add bikes', 'No change') NOT NULL,                 -- Add bikes when the fleet is short
  PRIMARY KEY (plan_id, hr),
  FOREIGN KEY (plan_id) REFERENCES capacity_plans(id) ON DELETE CASCADE,
  CHECK (hr BETWEEN 0 AND 23)
);

-- ---------------------------------------------------------------- admin prediction studio
CREATE TABLE demo_cases (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  title       VARCHAR(60)  NOT NULL UNIQUE,
  description VARCHAR(255) NOT NULL,
  source_date DATE NOT NULL,
  source_hr   TINYINT NOT NULL,
  FOREIGN KEY (source_date, source_hr) REFERENCES hourly_demand(date, hr)
);

CREATE TABLE prediction_trials (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  user_id    INT NOT NULL,
  case_id    INT NULL,                                        -- NULL for a custom scenario
  plan_id    INT NULL,                                        -- the approved plan a 'plan' run came from
  label      VARCHAR(120) NOT NULL,
  source     ENUM('sample', 'edited', 'custom', 'plan') NOT NULL,
  inputs     JSON NOT NULL,                                   -- the model inputs used
  result     JSON NOT NULL,                                   -- prediction, profile, sweep ...
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (case_id) REFERENCES demo_cases(id) ON DELETE SET NULL,
  FOREIGN KEY (plan_id) REFERENCES capacity_plans(id) ON DELETE SET NULL   -- the run keeps its copied numbers
);

CREATE TABLE service_bookings (                                -- jobs a supervisor books into a Low-hour window of an approved plan
  id            INT AUTO_INCREMENT PRIMARY KEY,
  plan_id       INT NOT NULL,
  supervisor_id INT NOT NULL,                                  -- who booked it: the only one who may edit or cancel it
  window_start  TINYINT NOT NULL,                              -- first hour of the window
  window_end    TINYINT NOT NULL,                              -- hour the window ends (exclusive)
  job_type      ENUM('Battery swap', 'Repair', 'Cleaning', 'Inspection') NOT NULL,
  bikes         SMALLINT UNSIGNED NOT NULL,                    -- at most the plan's fleet (checked in the API)
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (plan_id)       REFERENCES capacity_plans(id) ON DELETE CASCADE,
  FOREIGN KEY (supervisor_id) REFERENCES users(id) ON DELETE CASCADE,   -- provisional, like the user-delete policy
  INDEX idx_bookings_plan (plan_id),
  CHECK (window_start < window_end),
  CHECK (bikes >= 1)
);

