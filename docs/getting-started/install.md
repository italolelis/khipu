# Install Khipu

There are two ways to run Khipu. Pick by what you want to do.

| You want to | Use | You need |
|---|---|---|
| Run it for real, for you or your household | [Docker](#with-docker-the-way-to-run-it) | Docker with Compose |
| Look around, develop, or contribute | [A checkout](#from-source) | Node 26 and npm |

Both start in **single-user mode**: no login page, and the person who reaches the
port is the reader. That is the right start. [Single-user mode](single-user-mode.md)
says when it stops being enough.

## With Docker, the way to run it

The published images run on Postgres. The example Compose file starts the app, a
Postgres and the one-shot migration job, with the database password in a file
rather than in an environment variable.

```bash
git clone https://github.com/italolelis/khipu.git
cd khipu

mkdir -p deploy/secrets && chmod 700 deploy/secrets
openssl rand -hex 24 > deploy/secrets/db_password
chmod 0644 deploy/secrets/db_password

docker compose -f deploy/compose.yaml up -d
```

Then open <http://localhost:3000>.

The first start takes a little longer, because the migration job creates the
schema before the app is allowed to report ready. `docker compose -f
deploy/compose.yaml ps` shows `migrate` exiting with code 0 and `khipu` becoming
healthy.

`deploy/secrets` is mode 700 on purpose: Postgres, the migration job and the app
each read the password file as a different user, so the file itself has to be
world-readable, and the directory is what keeps other users on the host out.

Three things about this file are worth knowing before you rely on it:

- **It publishes the port on loopback only** (`127.0.0.1:3000`). Anyone who can
  reach the port can read everything, because there is no login. To reach it from
  another machine, put an authenticating reverse proxy in front, or
  [configure sign-in](../self-hosting/oidc.md).
- **It follows the current minor release** (for example `0.9`), so `docker compose
  pull` brings patch fixes. Set `KHIPU_VERSION` to an exact version to hold still,
  or to `main` for the tip of the repository. It sets both images at once.
- **The data lives in two named volumes**, the database and the encryption key
  with it. Back both up: [Backups](../self-hosting/backups.md).

### Upgrading

```bash
docker compose -f deploy/compose.yaml pull
docker compose -f deploy/compose.yaml up -d
```

The migration job runs first, and the app waits for it. Take a
[snapshot](../self-hosting/backups.md) before upgrading.

More on running it properly (probes, secrets, reverse proxy, one replica):
[Deploying](../self-hosting/deploy.md).

## From source

For trying it out, developing, or contributing. Node 26 and npm; no Docker needed,
because it runs on a single SQLite file.

```bash
git clone https://github.com/italolelis/khipu.git
cd khipu
npm install
npm run db:push          # create the database at data/khipu.db
npm run dev              # http://localhost:3000
```

To see it with data before you connect anything of your own, load
[the demo household](demo.md) instead of running `db:push`.

`npm run dev` is the development server. `npm run preview` builds for production
and serves on port 3200 with no login and no automatic bank or price pulls, which
is the better way to look at a real database.

Everything under `data/` is yours and is gitignored. Do not commit it.
