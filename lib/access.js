// Verifies Cloudflare Access JWTs (RS256) so the origin trusts nothing it hasn't checked itself.
// https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
'use strict';

const crypto = require('crypto');

const b64urlJson = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

class AccessVerifier {
  constructor({ teamDomain, aud, allowedEmails = [] }) {
    if (!teamDomain || !aud) throw new Error('access.teamDomain and access.aud are required');
    this.team = teamDomain.replace(/^https?:\/\//, '').replace(/\/+$/, '');
    this.issuer = 'https://' + this.team;
    this.aud = Array.isArray(aud) ? aud : [aud];
    this.allowed = allowedEmails.map((e) => e.toLowerCase());
    this.keys = new Map(); this.fetchedAt = 0; this.fetching = null;
  }

  async _loadKeys(force) {
    const fresh = Date.now() - this.fetchedAt < 60 * 60 * 1000;
    if (!force && fresh && this.keys.size) return;
    if (force && Date.now() - this.fetchedAt < 30 * 1000) return; // unknown kid: refetch at most every 30s
    if (!this.fetching) {
      this.fetching = (async () => {
        const res = await fetch(`${this.issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`Access certs fetch failed: ${res.status}`);
        const { keys } = await res.json();
        const map = new Map();
        for (const jwk of keys || []) {
          if (jwk.kty === 'RSA' && jwk.kid) map.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
        }
        if (!map.size) throw new Error('Access certs contained no RSA keys');
        this.keys = map; this.fetchedAt = Date.now();
      })().finally(() => { this.fetching = null; });
    }
    return this.fetching;
  }

  // Returns { email, sub } or throws.
  async verify(token) {
    if (!token || typeof token !== 'string') throw new Error('missing Access token');
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('malformed token');
    const header = b64urlJson(parts[0]);
    const claims = b64urlJson(parts[1]);
    if (header.alg !== 'RS256') throw new Error('unexpected alg');

    await this._loadKeys(false);
    let key = this.keys.get(header.kid);
    if (!key) { await this._loadKeys(true); key = this.keys.get(header.kid); }
    if (!key) throw new Error('unknown signing key');

    const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'));
    if (!ok) throw new Error('bad signature');

    const now = Math.floor(Date.now() / 1000), skew = 60;
    if (claims.iss !== this.issuer) throw new Error('wrong issuer');
    const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!auds.some((a) => this.aud.includes(a))) throw new Error('wrong audience');
    if (typeof claims.exp !== 'number' || claims.exp < now - skew) throw new Error('token expired');
    if (typeof claims.nbf === 'number' && claims.nbf > now + skew) throw new Error('token not yet valid');

    const email = String(claims.email || '').toLowerCase();
    if (this.allowed.length && !this.allowed.includes(email)) throw new Error(`email not allowed: ${email || '(none)'}`);
    return { email: email || claims.sub, sub: claims.sub };
  }
}

module.exports = { AccessVerifier };
