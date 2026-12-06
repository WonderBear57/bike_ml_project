# Bike Demand Forecasting API

A FastAPI service that predicts **hourly bike-sharing demand** with a Random Forest model and tells you whether to **add bikes, remove bikes, or leave the fleet as is** for that hour.

Built as part of the SDC-I project *Smart Mobility Demand Forecasting and Capacity Allocation*.

---

## What it does

Given the time, calendar and weather conditions for an hour, the API:

1. Predicts the expected number of bike rentals.
2. Compares it with the **usual demand** for the same weekday and hour.
3. Returns a recommendation (`Add bikes`, `Remove bikes` or `No change`).
4. Returns the number of bikes to keep available, using a safety buffer.

## Project structure

```
bike_ml_project/
├── main.py               # FastAPI app (loads the model and serves /predict)
├── demand_model.pkl      # Trained Random Forest model
├── scaler.pkl            # StandardScaler fitted on the training data
├── feature_columns.pkl   # The exact 47 feature columns, in training order
├── slots.pkl             # Usual demand + demand profile for each (weekday, hour)
└── requirements.txt      # Python dependencies
```

## Getting started

### 1. Clone and install

```bash
git clone https://github.com/WonderBear57/bike_ml_project.git
cd bike_ml_project
python -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
```

### 2. Run the server

```bash
uvicorn main:app --reload
```

The API runs at `http://127.0.0.1:8000`. Interactive docs (Swagger UI) are at `http://127.0.0.1:8000/docs`.

> Run the command from the project folder, since the `.pkl` files are loaded using relative paths.

## API reference

### `GET /`
Returns a short message confirming the API is running.

### `GET /health`
```json
{ "status": "running" }
```

### `POST /predict`

**Request body**

| Field | Type | Range | Description |
|---|---|---|---|
| `season` | int | 1–4 | 1 = winter, 2 = spring, 3 = summer, 4 = fall |
| `yr` | int | 0–1 | 0 = 2011, 1 = 2012 (default `1`) |
| `mnth` | int | 1–12 | Month |
| `hr` | int | 0–23 | Hour of the day |
| `holiday` | int | 0–1 | 1 = holiday |
| `weekday` | int | 0–6 | 0 = Sunday … 6 = Saturday |
| `workingday` | int | 0–1 | 1 = neither weekend nor holiday |
| `weathersit` | int | 1–4 | 1 = clear, 2 = mist/cloudy, 3 = light rain/snow, 4 = heavy rain/snow |
| `temp_celsius` | float | -8 to 39 | Temperature in °C |
| `humidity_percent` | float | 1–100 | Humidity in % |
| `windspeed` | float | 0–67 | Wind speed |

**Example request**

```bash
curl -X POST http://127.0.0.1:8000/predict \
  -H "Content-Type: application/json" \
  -d '{
    "season": 3,
    "yr": 1,
    "mnth": 7,
    "hr": 8,
    "holiday": 0,
    "weekday": 2,
    "workingday": 1,
    "weathersit": 1,
    "temp_celsius": 28,
    "humidity_percent": 55,
    "windspeed": 12
  }'
```

**Response fields**

| Field | Description |
|---|---|
| `predicted_demand` | Predicted rentals for that hour (never below 0) |
| `usual_demand` | Average demand for the same weekday and hour |
| `demand_profile` | Demand profile (cluster label) of that weekday and hour |
| `change_percent` | How far the prediction is from usual demand, in % |
| `recommendation` | `Add bikes`, `Remove bikes` or `No change` |
| `bikes_needed` | `ceil(predicted_demand × 1.57)` |

## How it works

**Prediction pipeline** (in `main.py`):

1. Temperature, humidity and wind speed are converted back to the 0–1 scale used in the training dataset.
2. `season`, `weathersit`, `hr` and `mnth` are one-hot encoded.
3. The row is reindexed to the saved 47 feature columns (missing columns filled with 0).
4. Features are scaled with the saved `StandardScaler`.
5. The Random Forest predicts demand.

**Recommendation rule**

Compared with the usual demand for that weekday and hour:

- `Add bikes` if demand is more than **15% above** usual **and** at least **10 bikes** higher
- `Remove bikes` if demand is more than **15% below** usual **and** at least **10 bikes** lower
- `No change` otherwise

**Safety buffer:** `bikes_needed = ceil(predicted_demand × 1.57)`.

## Tech stack

- Python
- FastAPI + Uvicorn
- scikit-learn (Random Forest, StandardScaler)
- pandas, joblib
- Pydantic (input validation)

CORS is enabled for all origins, so a JavaScript frontend hosted elsewhere can call the API directly from the browser. Restrict `allow_origins` in `main.py` before deploying to production.

## Notes

- The model, scaler, feature list and slots file must stay in sync. If you retrain the model, regenerate all four `.pkl` files together.
- Input ranges are validated by Pydantic; out-of-range values return a `422` response.

## Author

[WonderBear57](https://github.com/WonderBear57)
