// =====================================================================
// server/auth.js — Salted scrypt Hashing, HMAC-SHA256 JWT & Signatures
// Zero external dependencies — pure Node.js crypto!
// =====================================================================
const crypto = require("node:crypto");

const JWT_SECRET = process.env.JWT_SECRET || crypto.createHash("sha256")
  .update("paatis-pillbox-sprintathon-secret-change-in-prod-" + (process.env.USER || "local"))
  .digest("hex");

const COOKIE_NAME = "pillbox_session";
const TOKEN_TTL_SECONDS = 8 * 60 * 60;

function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(plain, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(plain, stored) {
  if (!plain || !stored || !stored.includes(":")) return false;
  const [salt, hex] = stored.split(":");
  const cand = crypto.scryptSync(plain, salt, 64);
  const orig = Buffer.from(hex, "hex");
  if (cand.length !== orig.length) return false;
  return crypto.timingSafeEqual(cand, orig);
}

function b64url(v) {
  return Buffer.from(v).toString("base64url");
}

function signToken(payload) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const body = b64url(JSON.stringify({ ...payload, iat: now, exp: now + TOKEN_TTL_SECONDS }));
  const input = `${header}.${body}`;
  const sig = crypto.createHmac("sha256", JWT_SECRET).update(input).digest("base64url");
  return `${input}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, b, sig] = parts;
  const expected = crypto.createHmac("sha256", JWT_SECRET).update(`${h}.${b}`).digest("base64url");
  const sb = Buffer.from(sig);
  const eb = Buffer.from(expected);
  if (sb.length !== eb.length || !crypto.timingSafeEqual(sb, eb)) return null;
  try {
    const payload = JSON.parse(Buffer.from(b, "base64url").toString("utf8"));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  header.split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i === -1) return;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function extractToken(req) {
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  const cookies = parseCookies(req.headers.cookie || "");
  if (cookies[COOKIE_NAME]) return cookies[COOKIE_NAME];
  return null;
}

function buildSessionCookie(token) {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${TOKEN_TTL_SECONDS}`;
}

function buildLogoutCookie() {
  return `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
}

function signPrescriptionPayload(obj) {
  return crypto.createHmac("sha256", JWT_SECRET).update(JSON.stringify(obj)).digest("hex");
}

function generateSixDigitCode() {
  return String(crypto.randomInt(100000, 999999));
}

module.exports = {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  extractToken,
  buildSessionCookie,
  buildLogoutCookie,
  signPrescriptionPayload,
  generateSixDigitCode
};
