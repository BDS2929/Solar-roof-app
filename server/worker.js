// My Solar Project server (Cloudflare Worker, free plan). Deployed by .github/workflows/server.yml.
import { DurableObject } from 'cloudflare:workers';
import { reserve, refund, usage } from './limits.js';
import { handle } from './handler.js';

/* One counter for the whole app: a Durable Object runs one request at a time, so counts never clash. */
export class UsageCounter extends DurableObject {
  reserve(ip, now) { return reserve(this.ctx.storage, ip, now); }
  refund(now) { return refund(this.ctx.storage, now); }
  usage(now) { return usage(this.ctx.storage, now); }
}

export default {
  fetch(request, env) { return handle(request, env); }
};
