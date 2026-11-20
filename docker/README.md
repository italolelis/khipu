# `docker/`

Configuration for the local development Postgres in `compose.yaml`. Nothing
here is used in production: the production example is `deploy/compose.yaml`.

## `postgres-password.dev`

The password for the local container, in a file rather than an environment
variable, because `DATABASE_PASSWORD_FILE` is the path Swarm and Kubernetes
take and a path nobody exercises locally is a path that breaks in production.

**It is committed deliberately and it is not a credential.** It guards a
throwaway container published on `127.0.0.1` only, and its contents say as
much. Anything real belongs in `.env.local`, which is gitignored, or in an
orchestrator secret.
