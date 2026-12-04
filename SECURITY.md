# Security Policy

JC ROYAL is a play-money Texas Hold'em site. Chips have no cash value, but accounts, the chip ledger,
fair dealing and the admin console still matter, and reports about them are welcome.

## Supported versions

The project ships continuously: every green push to `main` is deployed to production
(https://jc-royal.site and its admin console). Only the code on `main`, as currently deployed, is supported.
There are no older release lines to patch.

## Reporting a vulnerability

**Please do not report security problems in public issues, pull requests or discussions.**

Report them privately through GitHub's private vulnerability reporting:

1. Go to https://github.com/fdrn9999/jc-royal/security/advisories/new
   (or the repository's **Security** tab → **Report a vulnerability**).
2. Describe the problem, the affected part (web site, admin console, API, game worker, poker engine adapter),
   the steps to reproduce it, and the impact you expect.

Only the maintainer and you can see the report. If you cannot use GitHub, open a public issue that says only
that you have a security report and asks for a private channel, without any details.

## What to expect

- An initial response within **14 days** of the report.
- An assessment and, if the report is confirmed, a fix plan. Confirmed issues of medium or higher severity are
  fixed and deployed as soon as practical, and in any case within 60 days.
- Credit in the fix's pull request or advisory, if you want it.

## Scope

In scope: the code in this repository and its deployment at jc-royal.site — for example authentication and sessions,
authorization and admin permissions, the chip ledger and its integrity checks, information a player should not see
(other players' hole cards, the deck), and injection or cross-site issues.

Out of scope: volumetric denial-of-service, social engineering, reports that need a compromised device, and issues
in third-party services (Cloudflare, GitHub) that should go to those vendors.

Please test only against your own local instance (`docs/DEVELOPMENT.md`) or your own accounts, and do not access or
change other users' data.
