# Putting herdr-web on your Cloudflare domain (free)

How a request reaches your PC:

```
phone ──HTTPS──▶ Cloudflare edge ──▶ Cloudflare Access (login: your email only)
                                           │ signed JWT
                                           ▼
           cloudflared (outbound tunnel, runs on your PC) ──▶ 127.0.0.1:7680 herdr-web
                                                                  │ verifies the JWT again
                                                                  ▼
                                                               herdr
```

- **No open ports.** `cloudflared` dials out to Cloudflare. Nothing on your router or Windows firewall changes.
- **Login before your PC sees a single byte.** Cloudflare Access blocks anyone who isn't you at the edge.
- **Defense in depth.** herdr-web checks the Access JWT's signature, audience, issuer, expiry and email itself. A misconfigured
  Access policy or a request that bypasses Cloudflare still gets nothing. The tunnel listener only binds to `127.0.0.1`,
  and it refuses every request until `access` is set in `config.json`.
- **HTTPS end to end to Cloudflare.** This also turns on clipboard paste, desktop notifications and Keyboard Lock in fullscreen
  (Ctrl+W/T/N go to herdr).

Everything below is on Cloudflare's free plans. The Zero Trust free plan covers up to 50 users. Signing up for it may ask for a card
even though it's $0.

## 1. Zero Trust team (one-time)

1. dash.cloudflare.com → **Zero Trust**. Pick a team name, e.g. `nick`. Your team domain is `nick.cloudflareaccess.com`.
2. Choose the **Free** plan.
3. **Settings → Authentication → Login methods.** **One-time PIN** (emailed code) works out of the box.
   GitHub or Google are nicer if you want them.

## 2. Tunnel

1. Zero Trust → **Networks → Tunnels → Create a tunnel** → **Cloudflared** → name it `herdr`.
2. On the install screen, copy the **token**: the long string after `cloudflared service install`. Don't run their command;
   the setup script does it.
3. **Public hostname**: subdomain `herdr` (or anything), your domain, path empty.
   Service **Type `HTTP`**, **URL `127.0.0.1:7680`**. Save.

## 3. Access application (the lock on the door)

1. Zero Trust → **Access → Applications → Add an application → Self-hosted**.
2. Name `herdr`. Domain: the same hostname as above. **Session duration: 24 hours** (shorter is safer).
3. Policy: name `me`, action **Allow**, include **Emails** → your email address. Nothing else.
4. Under the app's advanced settings, turn on **Enable binding cookie** and **HTTP Only**, and set **SameSite** to `Strict` or `Lax`.
   Leave **CORS** off.
5. Save, then open the application and copy its **Application Audience (AUD) Tag**.

## 4. Run the setup script (elevated PowerShell, in this folder)

```powershell
.\setup-cloudflare.ps1 -Hostname herdr.yourdomain.com -TeamDomain nick.cloudflareaccess.com `
  -Aud <AUD tag> -Email you@yourdomain.com -TunnelToken <token>
```

Add `-DisableLan` once the Cloudflare address works. That turns off the plain-HTTP LAN listener, so the only way in is
through Access. That's the most secure setup, and it works at home too.

Then run `.\install-autostart.ps1` (also elevated) if you haven't, so herdr-web starts when you log in.

## Optional hardening (also free)

- **Security → WAF → Custom rules** on your domain: block `hostname eq "herdr.yourdomain.com" and ip.geoip.country ne "AU"`
  (or your country).
- Access → the `herdr` app → **Policies**: add a **Require** rule for **Country**, or use a GitHub or Google login that has 2FA turned on.
- To rotate everything: delete the Access app's session in Zero Trust → **My Team → Users → Revoke**, and in Zero Trust → Tunnels → `herdr`
  → **Refresh token**, then run the setup script again with the new token.

## Checking it

- `herdr-web.log` lists every connection with the Access email, and every refused request with the reason.
- In the app: Start → **Connection & security…** should say `Cloudflare Tunnel → Access → this PC` and `TLS (HTTPS)`.
