import { traced } from "./tracing.js";

export class CircuitOpenError extends Error {}

export class CircuitBreaker {
  constructor(name, { threshold = 5, resetMs = 30_000, now = Date.now } = {}) {
    Object.assign(this, { name, threshold, resetMs, now, failures: 0, openedAt: 0, probing: false });
  }

  async run(fn) {
    if (this.openedAt) {
      // Half-open: after the cool-down exactly one caller is let through as a probe.
      if (this.probing || this.now() - this.openedAt < this.resetMs) {
        throw new CircuitOpenError(`${this.name} is temporarily unavailable.`);
      }
      this.probing = true;
    }
    try {
      const result = await traced(`external ${this.name}`, fn);
      this.failures = 0;
      this.openedAt = 0;
      return result;
    } catch (err) {
      // A browser closing an AI stream is not the provider failing.
      if (err?.name !== "AbortError") {
        this.failures += 1;
        if (this.probing || this.failures >= this.threshold) this.openedAt = this.now();
      }
      throw err;
    } finally {
      this.probing = false;
    }
  }
}

const breakers = new Map();
export function breaker(name) {
  if (!breakers.has(name)) breakers.set(name, new CircuitBreaker(name));
  return breakers.get(name);
}

/** fetch() behind a breaker: 5xx and 429 count as failures but the response is still returned. */
export function breakerFetch(name) {
  return async (url, options) => {
    let response;
    try {
      return await breaker(name).run(async () => {
        response = await fetch(url, options);
        if (response.status >= 500 || response.status === 429) throw new Error(`HTTP ${response.status}`);
        return response;
      });
    } catch (err) {
      if (response) return response;
      throw err;
    }
  };
}
