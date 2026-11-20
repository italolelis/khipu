# Single-user mode

When no sign-in provider is configured, Khipu runs in **single-user mode**. There
is no login page and no account to create: the app opens straight onto your data.
It is what you get from the example Compose file, from `npm run dev`, and from any
install that sets no `AUTH0_*` and no `OIDC_*` variable.

## What it is, precisely

One reader, who is whoever can reach the port. There is nothing to sign in to
because the app has no way to tell people apart. It is the beginner path on
purpose: you can run Khipu with no identity provider, no domain and no email.

## When it is the right choice

- A laptop or a desktop, reached from `localhost`.
- A home server or Raspberry Pi on a network you trust, behind a firewall.
- An instance behind a VPN, or behind a reverse proxy that already authenticates
  every request (forward-auth, basic auth, a zero-trust tunnel).

## When it is not

**Never expose the port to the internet in this mode.** Anyone who finds it can read
your accounts, your transactions and your net worth, and can use any bank
connection you have saved. The example Compose file publishes the port on loopback
only for this reason.

If more than one person should use the instance, or the instance must be reachable
without a VPN, configure a sign-in provider:

- [OpenID Connect](../self-hosting/oidc.md): Authelia, Keycloak, Authentik and other
  providers you may already run.
- [Auth0](../self-hosting/auth0.md): a hosted option with passkeys.

With a provider configured, every reader gets their own data, isolated by design
([multi-tenancy](../concepts/multi-tenancy.md)). Both providers set together is a
startup error.

## Moving from single-user to a provider

Switching creates a **new, empty user** for each person who signs in; the data you
entered in single-user mode stays with its original user. Claiming or migrating that
account is not built yet ([ADR-0018](../adr/0018-configured-sign-in-provider.md)),
so decide before you invest a lot in the first mode, or keep the old instance for
reference.
