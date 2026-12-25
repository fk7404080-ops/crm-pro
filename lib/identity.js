import crypto from "node:crypto";
import { breakerFetch } from "./breaker.js";
import { IdentityError } from "./errors.js";

export class PkcePair {
  constructor(verifier, challenge) {
    this.verifier = verifier;
    this.challenge = challenge;
  }

  static create() {
    const verifier = crypto.randomBytes(48).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
    return new PkcePair(verifier, challenge);
  }
}

export class GoogleIdentityProvider {
  static AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
  static TOKEN_URL = "https://oauth2.googleapis.com/token";
  static USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

  constructor(clientId, clientSecret, timeoutMs = 10000) {
    this._clientId = clientId;
    this._clientSecret = clientSecret;
    this._timeoutMs = timeoutMs;
  }

  get isConfigured() {
    return Boolean(this._clientId && this._clientSecret);
  }

  authorizationUrl(redirectUri, state, codeChallenge) {
    const params = new URLSearchParams({
      client_id: this._clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    return `${GoogleIdentityProvider.AUTH_URL}?${params.toString()}`;
  }

  async profileFromCode(code, redirectUri, codeVerifier) {
    const form = new URLSearchParams({
      code,
      client_id: this._clientId,
      client_secret: this._clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: codeVerifier,
    });
    const token = await this._fetchJson(GoogleIdentityProvider.TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const accessToken = token.access_token;
    if (!accessToken) throw new IdentityError("Google did not return an access token.");

    const info = await this._fetchJson(GoogleIdentityProvider.USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const email = String(info.email || "").trim().toLowerCase();
    if (!email || info.email_verified !== true) {
      throw new IdentityError("Your Google email is missing or not verified.");
    }
    return { email, name: String(info.name || "").trim() };
  }

  async _fetchJson(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this._timeoutMs);
    try {
      const res = await breakerFetch("google")(url, { ...options, signal: controller.signal });
      if (!res.ok) throw new IdentityError("Could not reach Google. Please try again.");
      return await res.json();
    } catch (err) {
      if (err instanceof IdentityError) throw err;
      throw new IdentityError("Could not reach Google. Please try again.");
    } finally {
      clearTimeout(timer);
    }
  }
}
