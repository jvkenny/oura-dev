import "dotenv/config";
import cookieParser from "cookie-parser";
import cors from "cors";
import crypto from "crypto";
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const app = express();

const PORT = Number(process.env.PORT || 8787);
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || "http://localhost:5173";
const OURA_CLIENT_ID = process.env.OURA_CLIENT_ID;
const OURA_CLIENT_SECRET = process.env.OURA_CLIENT_SECRET;
const OURA_REDIRECT_URI = process.env.OURA_REDIRECT_URI;
const OURA_SCOPES =
  process.env.OURA_SCOPES ||
  "email personal daily heartrate workout tag session spo2Daily";
const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_NAME || "oura_session";

if (!OURA_CLIENT_ID || !OURA_CLIENT_SECRET || !OURA_REDIRECT_URI) {
  console.warn(
    "Missing OURA_CLIENT_ID/OURA_CLIENT_SECRET/OURA_REDIRECT_URI env vars."
  );
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const logsDir = path.join(__dirname, "..", "logs");
const dataLogPath = path.join(logsDir, "oura-data.log");

if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

const appendDataLog = async (entry) => {
  const line = `${JSON.stringify(entry)}\n`;
  await fs.promises.appendFile(dataLogPath, line, "utf8");
};

const safeJsonParse = (value) => {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const sessionStore = new Map();

app.use(express.json());
app.use(
  cors({
    origin: CLIENT_ORIGIN,
    credentials: true,
  })
);
app.use(cookieParser());

const getSessionId = (req, res, createIfMissing = false) => {
  let sessionId = req.cookies[SESSION_COOKIE_NAME];
  if (!sessionId && createIfMissing) {
    sessionId = crypto.randomUUID();
    res.cookie(SESSION_COOKIE_NAME, sessionId, {
      httpOnly: true,
      sameSite: "lax",
      secure: false,
    });
  }
  return sessionId;
};

const getSession = (req) => {
  const sessionId = req.cookies[SESSION_COOKIE_NAME];
  if (!sessionId) return null;
  return sessionStore.get(sessionId) || null;
};

const setSession = (req, res, data) => {
  const sessionId = getSessionId(req, res, true);
  sessionStore.set(sessionId, data);
  return sessionId;
};

const buildAuthorizeUrl = (state) => {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: OURA_CLIENT_ID,
    redirect_uri: OURA_REDIRECT_URI,
    scope: OURA_SCOPES,
    state,
  });
  return `https://cloud.ouraring.com/oauth/authorize?${params.toString()}`;
};

const tokenRequest = async (bodyParams) => {
  const basicAuth = Buffer.from(
    `${OURA_CLIENT_ID}:${OURA_CLIENT_SECRET}`
  ).toString("base64");

  const response = await fetch("https://api.ouraring.com/oauth/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(bodyParams),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Token request failed: ${response.status} ${text}`);
  }

  return response.json();
};

const refreshIfNeeded = async (session) => {
  if (!session?.refresh_token) return session;
  const safetyWindowMs = 60 * 1000;
  if (session.expires_at && Date.now() < session.expires_at - safetyWindowMs) {
    return session;
  }

  const refreshed = await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: session.refresh_token,
  });

  return {
    ...session,
    access_token: refreshed.access_token,
    refresh_token: refreshed.refresh_token || session.refresh_token,
    scope: refreshed.scope || session.scope,
    expires_at: Date.now() + refreshed.expires_in * 1000,
  };
};

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/auth/login", (req, res) => {
  const state = crypto.randomBytes(16).toString("hex");
  setSession(req, res, { state });
  res.redirect(buildAuthorizeUrl(state));
});

app.get("/auth/callback", async (req, res) => {
  const { code, state, error } = req.query;
  if (error) {
    return res.redirect(`${CLIENT_ORIGIN}?error=${encodeURIComponent(error)}`);
  }

  const session = getSession(req);
  if (!session || session.state !== state) {
    return res.status(400).send("Invalid state");
  }

  try {
    const tokenData = await tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: OURA_REDIRECT_URI,
    });

    setSession(req, res, {
      access_token: tokenData.access_token,
      refresh_token: tokenData.refresh_token,
      scope: tokenData.scope,
      expires_at: Date.now() + tokenData.expires_in * 1000,
    });

    return res.redirect(`${CLIENT_ORIGIN}?connected=1`);
  } catch (err) {
    console.error(err);
    return res.redirect(
      `${CLIENT_ORIGIN}?error=${encodeURIComponent("token_exchange_failed")}`
    );
  }
});

app.get("/auth/status", (req, res) => {
  const session = getSession(req);
  res.json({ connected: Boolean(session?.access_token), scope: session?.scope });
});

app.post("/auth/logout", (req, res) => {
  const sessionId = req.cookies[SESSION_COOKIE_NAME];
  if (sessionId) {
    sessionStore.delete(sessionId);
  }
  res.clearCookie(SESSION_COOKIE_NAME);
  res.json({ ok: true });
});

app.get("/api/oura", async (req, res) => {
  const session = getSession(req);
  if (!session?.access_token) {
    return res.status(401).json({ error: "Not connected" });
  }

  const path = req.query.path;
  if (!path || typeof path !== "string" || !path.startsWith("/v2/")) {
    return res.status(400).json({ error: "Invalid path" });
  }

  let currentSession = session;
  try {
    currentSession = await refreshIfNeeded(currentSession);
    if (currentSession !== session) {
      setSession(req, res, currentSession);
    }

    const query = { ...req.query };
    delete query.path;
    const queryString = new URLSearchParams(query).toString();
    const url = `https://api.ouraring.com${path}${
      queryString ? `?${queryString}` : ""
    }`;

    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${currentSession.access_token}`,
      },
    });

    const text = await response.text();
    appendDataLog({
      timestamp: new Date().toISOString(),
      path,
      query,
      status: response.status,
      response: safeJsonParse(text),
    }).catch((err) => {
      console.error("Failed to write data log", err);
    });
    res.status(response.status);
    res.setHeader("Content-Type", "application/json");
    return res.send(text);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Oura request failed" });
  }
});

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
