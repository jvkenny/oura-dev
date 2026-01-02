import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchOura, fetchStatus, logout } from "./api.js";

const defaultEndpoints = [
  { key: "daily_sleep", path: "/v2/usercollection/daily_sleep" },
  { key: "daily_activity", path: "/v2/usercollection/daily_activity" },
  { key: "daily_readiness", path: "/v2/usercollection/daily_readiness" },
  { key: "sleep", path: "/v2/usercollection/sleep" },
  { key: "activity", path: "/v2/usercollection/activity" },
  { key: "heart_rate", path: "/v2/usercollection/heartrate" },
  { key: "workout", path: "/v2/usercollection/workout" },
  { key: "tag", path: "/v2/usercollection/tag" },
  { key: "session", path: "/v2/usercollection/session" },
  { key: "daily_spo2", path: "/v2/usercollection/daily_spo2" }
];

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:8787";

const formatDate = (date) => date.toISOString().slice(0, 10);

const getPreferredDateKey = (item) => {
  const candidates = [
    "day",
    "date",
    "timestamp",
    "start_datetime",
    "end_datetime",
    "start_time",
    "end_time",
  ];
  return candidates.find((key) => key in item);
};

const parseDateValue = (value) => {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
};

const getNumericKeys = (item) =>
  Object.keys(item).filter((key) => {
    if (key.toLowerCase().includes("id")) return false;
    return typeof item[key] === "number" && Number.isFinite(item[key]);
  });

const getDefaultMetricKey = (item) => {
  const numericKeys = getNumericKeys(item);
  return numericKeys[0] || null;
};

const LineChart = ({ series, metricKey }) => {
  const cleaned = series.filter(
    (point) => typeof point.value === "number" && Number.isFinite(point.value)
  );
  const [hoverIndex, setHoverIndex] = useState(null);

  if (!cleaned.length || !metricKey) {
    return <div className="chart-empty">No numeric series found</div>;
  }

  const width = 280;
  const height = 120;
  const padding = 16;
  const values = cleaned.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;

  const points = cleaned.map((point, index) => {
    const x =
      padding +
      (index / Math.max(cleaned.length - 1, 1)) * (width - padding * 2);
    const y =
      height -
      padding -
      ((point.value - min) / range) * (height - padding * 2);
    return `${x},${y}`;
  });

  const firstLabel = cleaned[0]?.label || "";
  const lastLabel = cleaned[cleaned.length - 1]?.label || "";
  const hoverPoint = hoverIndex !== null ? cleaned[hoverIndex] : null;

  return (
    <div className="chart">
      <div className="chart-meta">
        <span>{metricKey}</span>
        <span>
          {min.toFixed(1)} - {max.toFixed(1)}
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} aria-label={metricKey}>
        <polyline
          fill="none"
          stroke="#0c5ce5"
          strokeWidth="2"
          points={points.join(" ")}
        />
        <line
          x1={padding}
          y1={height - padding}
          x2={width - padding}
          y2={height - padding}
          stroke="#d6dee6"
          strokeWidth="1"
        />
        {cleaned.map((point, index) => {
          const [x, y] = points[index].split(",").map(Number);
          return (
            <g key={index}>
              <circle
                className="chart-point"
                cx={x}
                cy={y}
                r="3"
                onMouseEnter={() => setHoverIndex(index)}
                onMouseLeave={() => setHoverIndex(null)}
              />
              <circle
                className="chart-point-hit"
                cx={x}
                cy={y}
                r="10"
                onMouseEnter={() => setHoverIndex(index)}
                onMouseLeave={() => setHoverIndex(null)}
              />
            </g>
          );
        })}
      </svg>
      <div className="chart-axis">
        <span>{firstLabel}</span>
        <span>{lastLabel}</span>
      </div>
      <div className="chart-tooltip">
        {hoverPoint
          ? `${hoverPoint.label}: ${hoverPoint.value.toFixed(2)}`
          : "Hover a point to see details"}
      </div>
    </div>
  );
};

const getDefaultRange = () => {
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - 7);
  return { start, end };
};

export default function App() {
  const [{ start, end }, setRange] = useState(getDefaultRange);
  const [status, setStatus] = useState({ connected: false });
  const [loadingKey, setLoadingKey] = useState(null);
  const [results, setResults] = useState({});
  const [metricSelection, setMetricSelection] = useState({});
  const [collapsedRaw, setCollapsedRaw] = useState({});
  const [error, setError] = useState("");

  const dateParams = useMemo(
    () => ({
      start_date: formatDate(start),
      end_date: formatDate(end),
    }),
    [start, end]
  );

  const loadStatus = async () => {
    try {
      const data = await fetchStatus();
      setStatus(data);
    } catch (err) {
      setStatus({ connected: false });
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

  const onFetch = useCallback(
    async (endpoint) => {
    setError("");
    setLoadingKey(endpoint.key);
    try {
      const data = await fetchOura(endpoint.path, dateParams);
      setResults((prev) => ({ ...prev, [endpoint.key]: data }));
      if (collapsedRaw[endpoint.key] === undefined) {
        setCollapsedRaw((prev) => ({ ...prev, [endpoint.key]: true }));
      }
      if (data?.data?.length) {
        const defaultMetric = getDefaultMetricKey(data.data[0]);
        if (defaultMetric && !metricSelection[endpoint.key]) {
          setMetricSelection((prev) => ({
            ...prev,
            [endpoint.key]: defaultMetric,
          }));
        }
      }
    } catch (err) {
      setError(err.message || "Request failed");
    } finally {
      setLoadingKey(null);
    }
    },
    [dateParams, metricSelection, collapsedRaw]
  );

  const onFetchAll = useCallback(async () => {
    for (const endpoint of defaultEndpoints) {
      // Sequential to avoid rate spikes during first-time auth.
      // eslint-disable-next-line no-await-in-loop
      await onFetch(endpoint);
    }
  }, [onFetch]);

  useEffect(() => {
    if (!status.connected) return undefined;
    const intervalId = setInterval(() => {
      onFetchAll();
    }, 30 * 60 * 1000);
    return () => clearInterval(intervalId);
  }, [status.connected, onFetchAll]);

  const onLogout = async () => {
    await logout();
    setStatus({ connected: false });
    setResults({});
  };

  return (
    <div className="page">
      <header className="header">
        <div>
          <h1>Oura Connection Dashboard</h1>
          <p>
            Simple proof-of-connection view for your Oura data. Adjust scopes and
            styling later.
          </p>
        </div>
        <div className="auth">
          {status.connected ? (
            <>
              <span className="badge">Connected</span>
              <button className="ghost" onClick={onLogout}>
                Sign out
              </button>
            </>
          ) : (
            <a className="primary" href={`${API_BASE}/auth/login`}>
              Connect Oura
            </a>
          )}
        </div>
      </header>

      <section className="controls">
        <div className="control">
          <label>Start date</label>
          <input
            type="date"
            value={formatDate(start)}
            onChange={(event) =>
              setRange((prev) => ({
                ...prev,
                start: new Date(event.target.value),
              }))
            }
          />
        </div>
        <div className="control">
          <label>End date</label>
          <input
            type="date"
            value={formatDate(end)}
            onChange={(event) =>
              setRange((prev) => ({
                ...prev,
                end: new Date(event.target.value),
              }))
            }
          />
        </div>
        <button
          className="secondary"
          onClick={onFetchAll}
          disabled={!status.connected || loadingKey}
        >
          Fetch all
        </button>
        <button className="ghost" onClick={loadStatus}>
          Refresh status
        </button>
      </section>

      {error && <div className="error">{error}</div>}

      <section className="grid">
        {defaultEndpoints.map((endpoint) => {
          const endpointData = results[endpoint.key];
          const dataArray = endpointData?.data || [];
          const numericKeys = dataArray[0] ? getNumericKeys(dataArray[0]) : [];
          const metricKey =
            metricSelection[endpoint.key] ||
            (dataArray[0] ? getDefaultMetricKey(dataArray[0]) : null);
          const isCollapsed = collapsedRaw[endpoint.key] ?? true;

          return (
            <div className="card" key={endpoint.key}>
            <div className="card-header">
              <div>
                <h2>{endpoint.key}</h2>
                <p>{endpoint.path}</p>
              </div>
              <button
                className="ghost"
                onClick={() => onFetch(endpoint)}
                disabled={!status.connected || loadingKey === endpoint.key}
              >
                {loadingKey === endpoint.key ? "Loading..." : "Fetch"}
                </button>
            </div>
            {dataArray.length ? (
              <>
                <div className="chart-controls">
                  <label htmlFor={`metric-${endpoint.key}`}>Metric</label>
                  <select
                    id={`metric-${endpoint.key}`}
                    value={metricKey || ""}
                    onChange={(event) =>
                      setMetricSelection((prev) => ({
                        ...prev,
                        [endpoint.key]: event.target.value,
                      }))
                    }
                  >
                    {numericKeys.length ? null : (
                      <option value="">No numeric fields</option>
                    )}
                    {numericKeys.map((key) => (
                      <option key={key} value={key}>
                        {key}
                      </option>
                    ))}
                  </select>
                </div>
                <LineChart
                  series={dataArray.map((item, index) => {
                    const dateKey = getPreferredDateKey(item);
                    const dateValue = dateKey ? parseDateValue(item[dateKey]) : null;
                    const label = dateValue
                      ? formatDate(dateValue)
                      : `#${index + 1}`;
                    return {
                      label,
                      value: item[metricKey],
                    };
                  })}
                  metricKey={metricKey}
                />
              </>
            ) : null}
            <div className="raw-header">
              <h3>Raw data</h3>
              <button
                className="ghost"
                onClick={() =>
                  setCollapsedRaw((prev) => ({
                    ...prev,
                    [endpoint.key]: !isCollapsed,
                  }))
                }
              >
                {isCollapsed ? "Show" : "Hide"}
              </button>
            </div>
            {!isCollapsed ? (
              <pre className="card-body">
                {endpointData
                  ? JSON.stringify(endpointData, null, 2)
                  : "No data yet"}
              </pre>
            ) : (
              <div className="card-body card-body-collapsed">Collapsed</div>
            )}
          </div>
          );
        })}
      </section>
    </div>
  );
}
