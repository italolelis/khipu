# Khipu documentation

Organised by what you are trying to do. If you are new, read the first section and
stop when you have what you need.

## Start here

- **Just want to see it?** [Try the demo household](getting-started/demo.md), two
  minutes on a checkout, no real data.
- **Want to run it?** [Install](getting-started/install.md) with Docker, then
  [import your first account](getting-started/first-import.md).
- **Wondering about the login?** There is none until you want one:
  [single-user mode](getting-started/single-user-mode.md).

## Getting started

| Page | What it covers |
|---|---|
| [Install](getting-started/install.md) | The Docker path and the from-source path, and upgrading |
| [The demo household](getting-started/demo.md) | An invented household to look around in |
| [Your first import](getting-started/first-import.md) | Profile, first account, what to expect |
| [Single-user mode](getting-started/single-user-mode.md) | What it is, when it is enough, when it is not |
| [Import guides](guides/README.md) | Per institution: where each export lives, in the provider's own words |

## Self-hosting

| Page | What it covers |
|---|---|
| [Deploying](self-hosting/deploy.md) | The image contract: environment, secrets as files, probes, migrations, one replica, reverse proxy |
| [Example Compose file](../deploy/compose.yaml) | A production example: app, Postgres and the migration job |
| [Sign in with OIDC](self-hosting/oidc.md) | Authelia, Keycloak, Authentik and other providers |
| [Sign in with Auth0](self-hosting/auth0.md) | The hosted option, with passkeys |
| [Encryption](self-hosting/encryption.md) | What is encrypted, against whom, and what is not protected |
| [Backups](self-hosting/backups.md) | Postgres and SQLite, restoring, and the key |

## Reference

| Page | What it covers |
|---|---|
| [Environment variables](reference/environment.md) | Every variable, grouped by what it configures |
| [Command line](reference/cli.md) | Every `npm run` script |
| [API and MCP server](reference/api.md) | The public API, tokens, and the MCP server |
| [Problem types](reference/problems.md) | Every error `type` the API can return, with an anchor per slug |

## Concepts

| Page | What it covers |
|---|---|
| [Architecture in one page](concepts/architecture.md) | The rule, the ports, the layers |
| [What the numbers mean](concepts/what-the-numbers-mean.md) | Contractual floor, committed, savings rate, runway, returns |
| [Multi-tenancy](concepts/multi-tenancy.md) | How readers on one instance are kept apart |
| [Wrapped](concepts/wrapped.md) | The yearly story: when a year opens, what is frozen, what can be shared |
| [Design](concepts/design.md) | The page contract, the primitives, the design rules |
| [Glossary](../GLOSSARY.md) | The words Khipu uses precisely |
| [Decision records](adr/) | Numbered ADRs: what was decided and why |
| [Plugin seams](plugins/seams.md) | What each feature removed from core needed from it, for the plugin design |
| [Roadmap](roadmap.md) | What is unbuilt, and what the hard part of each is |
| [Research](research/) | The investigations behind features, kept for the reasoning |

## Contributing

| Page | What it covers |
|---|---|
| [CONTRIBUTING.md](../CONTRIBUTING.md) | Setup, tests, commits, adding an institution |
| [AGENTS.md](../AGENTS.md) | The rules and the incidents behind them; read before a first change |
| [docs/agents/](agents/) | Situational notes: Postgres, performance, navigation, reviews, releases |
| [SECURITY.md](../SECURITY.md) | Reporting a vulnerability |
| [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) | How we treat each other |
