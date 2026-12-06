import json
import math
import os
from pathlib import Path

import joblib
import pandas as pd
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

app = FastAPI(
    title="Bike Demand Forecasting API",
    description="Model service: turns calendar + weather rows into predicted hourly bike demand",
    version="1.1"
)

# lets a JavaScript page (hosted somewhere else) call this API from the browser
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

# Loaded ONCE, when the server starts (not on every request).
# The path is relative to this file, so the service works from any working directory.
ARTIFACTS = Path(__file__).parent / "artifacts"
model           = joblib.load(ARTIFACTS / "demand_model.pkl")      # Random Forest
scaler          = joblib.load(ARTIFACTS / "scaler.pkl")            # StandardScaler fitted on the training data
feature_columns = joblib.load(ARTIFACTS / "feature_columns.pkl")   # the exact 47 columns, in the exact order
slots           = joblib.load(ARTIFACTS / "slots.pkl")             # usual demand and demand profile of each (weekday, hour)

def load_buffer():
    # the calibrated buffer written by the notebook's export section (the same value the web app uses);
    # a plain 10% margin if the file is missing
    try:
        with open(Path(__file__).parent / "exports" / "buffer.json") as f:
            return float(json.load(f)["multiplier"])
    except (OSError, KeyError, ValueError):
        return 1.10


SAFETY_FACTOR = load_buffer()     # bikes_needed = ceil(predicted demand x buffer)

def clamp(value, low, high):
    return max(low, min(high, value))


def build_features(rows):
    """rows: list of dicts in human units (temp C, hum %, windspeed km/h) -> the 47 model columns.

    UCI normalisation: temp (t + 8) / 47, hum / 100, wind / 67. Values are first clamped to the range
    seen in training (-8..39 C, 1..100 %, 0..67), because a Random Forest cannot extrapolate beyond it.
    Humidity starts at 1 because the notebook replaced 0% (impossible in nature) by forward fill.
    """
    table = pd.DataFrame([{
        "season": r["season"],
        "yr": r["yr"],
        "mnth": r["mnth"],
        "hr": r["hr"],
        "holiday": r["holiday"],
        "weekday": r["weekday"],
        "workingday": r["workingday"],
        "weathersit": r["weathersit"],
        "temp": (clamp(r["temp"], -8, 39) + 8) / 47,
        "hum": clamp(r["hum"], 1, 100) / 100,
        "windspeed": clamp(r["windspeed"], 0, 67) / 67,
    } for r in rows])

    # one-hot encode (no drop_first here: reindex below removes the first category of each column)
    table = pd.get_dummies(table, columns=["season", "weathersit", "hr", "mnth"])

    # same 47 columns in the same order as in training (missing columns are filled with 0)
    return table.reindex(columns=feature_columns, fill_value=0)


def predict_counts(rows):
    raw = model.predict(scaler.transform(build_features(rows)))
    return [max(0, round(float(value))) for value in raw]          # demand cannot be negative


class DemandInput(BaseModel):
    season: int     = Field(ge=1, le=4, description="1 = winter, 2 = spring, 3 = summer, 4 = fall")
    yr: int         = Field(default=1, ge=0, le=1, description="0 = 2011, 1 = 2012")
    mnth: int       = Field(ge=1, le=12, description="month, 1 to 12")
    hr: int         = Field(ge=0, le=23, description="hour of the day, 0 to 23")
    holiday: int    = Field(ge=0, le=1, description="1 = holiday, 0 = not")
    weekday: int    = Field(ge=0, le=6, description="0 = Sunday, 1 = Monday ... 6 = Saturday")
    workingday: int = Field(ge=0, le=1, description="1 = neither weekend nor holiday, 0 = otherwise")
    weathersit: int = Field(ge=1, le=4, description="1 = clear, 2 = mist/cloudy, 3 = light rain/snow, 4 = heavy rain/snow")
    temp_celsius: float     = Field(ge=-8, le=39, description="temperature in degrees Celsius")
    humidity_percent: float = Field(ge=1, le=100, description="humidity in percent")
    windspeed: float        = Field(ge=0, le=67, description="wind speed (0 to 67)")


class BatchRow(BaseModel):
    # categorical inputs must be valid; weather values are clamped to the training range instead of rejected
    mnth: int       = Field(ge=1, le=12)
    weekday: int    = Field(ge=0, le=6, description="0 = Sunday")
    season: int     = Field(ge=1, le=4)
    holiday: int    = Field(ge=0, le=1)
    workingday: int = Field(ge=0, le=1)
    hr: int         = Field(ge=0, le=23)
    temp: float      = Field(description="degrees Celsius")
    hum: float       = Field(description="relative humidity, percent")
    windspeed: float = Field(description="km/h")
    weathersit: int = Field(ge=1, le=4)
    yr: int         = Field(default=1, ge=0, le=1, description="1 = 2012 adoption level")


class BatchInput(BaseModel):
    rows: list[BatchRow] = Field(min_length=1, max_length=500)


# same rule as in the notebook
def get_recommendation(demand, usual):
    difference = demand - usual
    change_percent = difference / usual * 100

    if change_percent > 15 and difference >= 10:
        return "Add bikes"
    elif change_percent < -15 and difference <= -10:
        return "Remove bikes"
    else:
        return "No change"


@app.get("/")
def home():
    return {
        "message": "Bike Demand Forecasting API is running",
        "documentation": "/docs"
    }


@app.get("/health")
def health():
    return {"status": "running", "features": len(feature_columns)}


@app.post("/predict-batch")
def predict_batch(data: BatchInput):
    # Used by the Node app: many hours in one call, prediction only (no business rules here)
    return {"predictions": predict_counts([row.model_dump() for row in data.rows])}


@app.post("/predict")
def predict_demand(data: DemandInput):
    row = data.model_dump()
    row["temp"], row["hum"] = row.pop("temp_celsius"), row.pop("humidity_percent")
    predicted = predict_counts([row])[0]

    # usual demand and demand profile of this weekday and hour
    slot    = slots[(slots["weekday"] == data.weekday) & (slots["hr"] == data.hr)].iloc[0]
    usual   = max(1, round(float(slot["avg_demand"])))
    profile = slot["demand_profile"]

    return {
        "predicted_demand": predicted,
        "usual_demand": usual,
        "demand_profile": profile,
        "change_percent": round((predicted - usual) / usual * 100, 1),
        "recommendation": get_recommendation(predicted, usual),
        "bikes_needed": math.ceil(round(predicted * SAFETY_FACTOR, 6))     # round first: 150 x 1.62 = 243.00000000000003
    }


if __name__ == "__main__":
    import uvicorn
    # 127.0.0.1: only the Node app on the same machine needs to reach the model service
    uvicorn.run(app, host="127.0.0.1", port=int(os.getenv("MODEL_PORT", "8001")))
