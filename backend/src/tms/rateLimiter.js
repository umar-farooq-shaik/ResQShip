/**
 * Global priority rate limiter for Dellivery TMS API.
 * Enforces <= 28 requests/minute across ALL modules (safety margin under 30 req/min).
 */
export const PRIORITY = {
  HIGH: 0,   // Interactive writes & pincode checks
  MEDIUM: 1, // Shipment detail fetches & reconciliation
  LOW: 2,    // Background NDR polling
};

export class TmsRateLimiter {
  constructor({ maxRequests = 28, windowMs = 60_000, nowFn = () => Date.now() } = {}) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.nowFn = nowFn;
    this.timestamps = [];
    this.queues = {
      [PRIORITY.HIGH]: [],
      [PRIORITY.MEDIUM]: [],
      [PRIORITY.LOW]: [],
    };
    this.pausedUntil = 0;
    this.timer = null;
    this.processing = false;
  }

  /**
   * Pause all outgoing TMS requests globally (e.g., on HTTP 429 Retry-After).
   */
  pauseFor(ms) {
    const target = this.nowFn() + Math.max(0, ms);
    if (target > this.pausedUntil) {
      this.pausedUntil = target;
    }
  }

  getMetrics() {
    this._prune();
    return {
      usedInWindow: this.timestamps.length,
      maxRequests: this.maxRequests,
      queued:
        this.queues[PRIORITY.HIGH].length +
        this.queues[PRIORITY.MEDIUM].length +
        this.queues[PRIORITY.LOW].length,
      pausedUntil: this.pausedUntil > this.nowFn() ? this.pausedUntil : null,
    };
  }

  schedule(fn, priority = PRIORITY.MEDIUM) {
    return new Promise((resolve, reject) => {
      const bucket = this.queues[priority] ?? this.queues[PRIORITY.MEDIUM];
      bucket.push({ fn, resolve, reject });
      this._drain();
    });
  }

  _prune() {
    const cutoff = this.nowFn() - this.windowMs;
    while (this.timestamps.length > 0 && this.timestamps[0] <= cutoff) {
      this.timestamps.shift();
    }
  }

  _nextItem() {
    for (const p of [PRIORITY.HIGH, PRIORITY.MEDIUM, PRIORITY.LOW]) {
      if (this.queues[p].length > 0) {
        return this.queues[p].shift();
      }
    }
    return null;
  }

  _hasPending() {
    return (
      this.queues[PRIORITY.HIGH].length > 0 ||
      this.queues[PRIORITY.MEDIUM].length > 0 ||
      this.queues[PRIORITY.LOW].length > 0
    );
  }

  _scheduleNextDrain(delayMs) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this._drain();
    }, Math.max(10, delayMs));
  }

  _drain() {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this._hasPending()) {
        const now = this.nowFn();
        if (now < this.pausedUntil) {
          this._scheduleNextDrain(this.pausedUntil - now);
          break;
        }
        this._prune();
        if (this.timestamps.length >= this.maxRequests) {
          const waitMs = this.timestamps[0] + this.windowMs - now + 10;
          this._scheduleNextDrain(waitMs);
          break;
        }
        const item = this._nextItem();
        if (!item) break;
        this.timestamps.push(now);
        Promise.resolve()
          .then(() => item.fn())
          .then(item.resolve, item.reject);
      }
    } finally {
      this.processing = false;
    }
  }
}

// Single shared global instance across the entire backend
export const globalTmsRateLimiter = new TmsRateLimiter();
