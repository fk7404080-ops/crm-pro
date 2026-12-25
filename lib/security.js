import crypto from "node:crypto";
import { hashSync, verifySync } from "@node-rs/argon2";
import { ValidationError } from "./errors.js";

export class PasswordHasher {
  static hash(password) {
    // Argon2id is the library default.
    return hashSync(String(password), { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  }

  static verify(storedHash, password) {
    if (typeof storedHash !== "string" || typeof password !== "string") return false;
    if (storedHash.startsWith("$argon2id$")) return verifySync(storedHash, password);
    const parts = storedHash.split("$");
    if (parts.length !== 3 || parts[0] !== "scrypt") return false;
    const [, salt, hex] = parts;
    const expected = Buffer.from(hex, "hex");
    const actual = crypto.scryptSync(password, salt, expected.length);
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  }
}

const PASSWORD_PATTERN = /^(?=.*[A-Za-z])(?=.*\d).{10,128}$/;

export class PasswordPolicy {
  static check(password) {
    if (!PASSWORD_PATTERN.test(password || "")) {
      throw new ValidationError("Password must be 10-128 characters and contain a letter and a digit.");
    }
    return password;
  }
}

export class TokenBucket {
  static MAX_KEYS = 10_000;

  constructor(capacity, refillPerSecond) {
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
    this._state = new Map();
  }

  peek(key) {
    const now = Date.now() / 1000;
    const prev = this._state.get(key) || [this.capacity, now];
    const tokens = Math.min(this.capacity, prev[0] + (now - prev[1]) * this.refillPerSecond);
    return tokens >= 1.0;
  }

  consume(key) {
    return this.allow(key);
  }

  reset(key) {
    this._state.delete(key);
  }

  allow(key) {
    const now = Date.now() / 1000;
    const prev = this._state.get(key) || [this.capacity, now];
    const tokens = Math.min(this.capacity, prev[0] + (now - prev[1]) * this.refillPerSecond);
    const allowed = tokens >= 1.0;
    this._state.set(key, [allowed ? tokens - 1.0 : tokens, now]);
    if (this._state.size > TokenBucket.MAX_KEYS) {
      const stale = [...this._state.entries()]
        .sort((a, b) => a[1][1] - b[1][1])
        .slice(0, Math.floor(TokenBucket.MAX_KEYS / 10));
      for (const [k] of stale) this._state.delete(k);
    }
    return allowed;
  }
}

export class TooManyAttempts extends Error {}
export class BlockedIpError extends Error {}

export class LoginThrottle {
  constructor(blockedIps = new Set()) {
    this.blockedIps = blockedIps;
    this._byIp = new TokenBucket(10, 10 / 300);
    this._byAccount = new TokenBucket(5, 5 / 300);
  }

  check(ip, email) {
    if (this.blockedIps.has(ip)) {
      throw new BlockedIpError(ip);
    }
    const acctKey = `account:${String(email).trim().toLowerCase()}`;
    if (!this._byIp.peek(`ip:${ip}`) || !this._byAccount.peek(acctKey)) {
      throw new TooManyAttempts(ip);
    }
  }

  recordFailure(ip, email) {
    const acctKey = `account:${String(email).trim().toLowerCase()}`;
    this._byIp.consume(`ip:${ip}`);
    this._byAccount.consume(acctKey);
  }

  recordSuccess(email) {
    const acctKey = `account:${String(email).trim().toLowerCase()}`;
    this._byAccount.reset(acctKey);
  }
}

const CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const FORMULA_PREFIXES = ["=", "+", "-", "@", "\t", "\r"];

export class InputCleaner {
  static text(value, maxLength = 500, fieldName = "Field", required = true) {
    if (value === undefined || value === null) {
      if (!required) return "";
      throw new ValidationError(`${fieldName} is required.`);
    }
    const cleaned = String(value).replace(CONTROL_CHARS, "").trim();
    if (!cleaned && !required) return "";
    if (!cleaned || cleaned.length > maxLength) {
      throw new ValidationError(`${fieldName} must be 1 to ${maxLength} characters.`);
    }
    return cleaned;
  }

  static email(value) {
    const email = this.text(value, 254, "Email").toLowerCase();
    if (!EMAIL_RE.test(email)) {
      throw new ValidationError("Enter a valid email address.");
    }
    return email;
  }

  static integer(value, low, high, fieldName = "Value") {
    const str = String(value ?? "").trim();
    if (!/^-?\d+$/.test(str)) {
      throw new ValidationError(`${fieldName} must be a number.`);
    }
    const num = Number.parseInt(str, 10);
    if (num < low || num > high) {
      throw new ValidationError(`${fieldName} must be between ${low} and ${high}.`);
    }
    return num;
  }
}

export function csvSafe(value) {
  if (typeof value === "string") {
    const trimmed = value.replace(/^[ \t\r\n]+/, "");
    if (FORMULA_PREFIXES.some((p) => value.startsWith(p) || trimmed.startsWith(p))) {
      return "'" + value;
    }
  }
  return value;
}
