# herdr-web

A browser control pane for your running herdr session, styled as a dark-navy XP-era desktop with TUI insides.
It works on desktop and on phones.

- **Agents**: every pane, grouped by workspace, with live status (◐ working, ! needs input, ✓ done, · idle).
  Keyboard: ↑↓/jk to move, Enter to open, s to show in Session.
- **Pane windows**: open any pane.
  - **Live** mirrors it exactly, read-only. You can type straight into it.
  - **Log** reflows recent output to fit your screen, best on a phone.
  - The composer sends prompts to the agent. The key chips send Esc, Enter, arrows, ^C, 1/2/3, y/n and so on.
- **Session**: the full herdr TUI, as its own attached client.
- **Tray**: balloon tips and optional desktop notifications when an agent finishes or needs input. The badge counts them.
- **Start menu**: tile windows, text size, notifications, connection and security info, log off.

## Security model

| Route | Listener | Auth |
|---|---|---|
| Cloudflare (recommended) | `127.0.0.1:7680`, never reachable from the network | Cloudflare Access at the edge, then the server re-verifies the Access JWT (RS256 signature, aud, iss, exp, email allowlist) |
| LAN (optional) | `lan.host:lan.port`, plain HTTP | random token → HttpOnly SameSite=Strict cookie. Logins are throttled |

Both routes:
- WebSockets require a same-origin `Origin`.
- Strict CSP, `frame-ancestors 'none'`, no-referrer, COOP/CORP.
- The browser can only reach an allowlist of actions (watch, input, prompt, read, focus tab) with validated pane and tab ids.
  There's no generic command passthrough, and nothing can close panes or stop herdr.
- Every connection and every refusal is logged to `herdr-web.log`.

Set it up: see **[CLOUDFLARE.md](CLOUDFLARE.md)**.

## Run

```powershell
npm start                     # foreground
.\install-autostart.ps1       # elevated: start hidden at logon (+ firewall rule only if LAN is on)
```

## config.json

```jsonc
{
  "session": "",                                   // named herdr session, "" = default
  "tunnel": { "enabled": true, "port": 7680, "publicHost": "herdr.example.com" },
  "access": { "teamDomain": "team.cloudflareaccess.com", "aud": "<AUD tag>", "allowedEmails": ["you@example.com"] },
  "lan":    { "enabled": false, "host": "0.0.0.0", "port": 7681, "token": "<generated>" }
}
```

To rotate the LAN token, delete `lan.token` and restart; every LAN device is signed out.
