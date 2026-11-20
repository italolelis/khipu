# Security policy

Khipu holds a complete financial history and the credentials to read it, so a
security report is taken seriously and handled privately.

## Reporting a vulnerability

**Use GitHub's private vulnerability reporting.** On the repository page, open the
**Security** tab, choose **Report a vulnerability**, and describe what you found. Only the
maintainers can see it, and the report becomes a private advisory where a fix can be
prepared and credited before anything is public.

Please do not open a public issue, pull request or discussion for a vulnerability, and do
not post it anywhere else first. There is no email address for reports; the private
advisory is the channel.

Useful in a report: the version or commit, how it is deployed (Docker image or source;
single-user, OIDC or Auth0), the steps to reproduce, and what an attacker gains. **Do not
include real account numbers, balances or credentials in the report**; use invented data.

You will get an acknowledgement as soon as a maintainer reads it, and an update when the
issue is confirmed, fixed or declined. This is a small project, so there is no fixed
response time, but a confirmed vulnerability has priority over everything else.

## Supported versions

Only the **latest release** receives security fixes. Upgrade to it first and check whether
the problem remains. The container images on `main` track the repository's tip and are not
a supported release channel.

## What is in scope

- Authentication and sessions: the sign-in modes (Auth0, OIDC, single-user), session
  cookies, Personal Access Tokens and their Permissions, and the public API.
- **Isolation between readers.** Every table carries a `userId` and every query is scoped
  to it. Reading or changing another reader's data is a vulnerability.
- Handling of stored credentials and the encryption key.
- Injection, SSRF, path traversal, and unsafe parsing of an uploaded statement.
- The container images and the example deployment.

## What the design does and does not protect

Read this before you decide something is a bug in the design rather than a limit of it.

- **Credentials are encrypted at rest** with AES-256-GCM, verified before they are saved,
  and never returned to the browser, only a masked fingerprint.
- **The key lives beside the database** (a mode-0600 keyfile, or `KHIPU_KEY` from the
  environment). That defends against a stray copy of the database, not against someone who
  already has the machine or the container. Nothing in the app can defend against a
  compromised server, and the documentation says so rather than imply otherwise. The full
  threat model, and what it deliberately does not claim, is
  [docs/self-hosting/encryption.md](docs/self-hosting/encryption.md).
- **Single-user mode has no login.** It is meant for a machine or network you already trust.
  Exposing it to the internet is a deployment mistake, not a vulnerability; the docs and the
  example Compose file (which binds to loopback) say so. See
  [docs/getting-started/single-user-mode.md](docs/getting-started/single-user-mode.md).
- **An agent holding your Personal Access Token acts as you**
  ([ADR-0011](docs/adr/0011-an-agent-holding-your-token-acts-as-you.md)). Grant a token the
  fewest Permissions that do the job.
- Optional services (price and exchange-rate providers, an AI model provider) receive what
  the [README](README.md#ai-is-optional-and-you-can-see-what-leaves) lists, and nothing
  more.

## Handling your own data

Do not attach a database, a dump, a keyfile, a `.env.local` or a screenshot of your real
finances to an issue, ever. If you share a bug, reproduce it with the demo household
(`npm run seed:demo`) or with an invented statement.
