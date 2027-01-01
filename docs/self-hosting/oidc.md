# Sign in with an OpenID Connect provider

Khipu has three sign-in modes, and you pick one by what you configure:

| Mode | When | Configure |
|---|---|---|
| **Single-user** | You run Khipu for yourself on a machine or network you already trust | Nothing. This is the default. |
| **OIDC** | You already run an identity provider (Authelia, Keycloak, Authentik, ...) | The `OIDC_*` variables below. |
| **Auth0** | You want a hosted provider | [Auth0](auth0.md). |

In single-user mode there is no login page: whoever can reach the port is the
reader. That is fine on a laptop or behind a VPN, and wrong on the open internet.
Put Khipu behind a reverse proxy that authenticates, or use one of the other two
modes. [ADR-0018](../adr/0018-configured-sign-in-provider.md) is the reasoning.

Choose Auth0 **or** OIDC; leave both unset for single-user mode. Auth0 keeps its
existing opt-in (`AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`). A
complete Auth0 configuration together with any OIDC setting is a startup error.
A partial OIDC block fails with the missing variable names.

```dotenv
OIDC_ISSUER=https://auth.example.com
OIDC_CLIENT_ID=khipu
APP_BASE_URL=https://app.example.com
OIDC_CLIENT_SECRET_FILE=/run/secrets/khipu_oidc_client_secret
OIDC_SESSION_SECRET_FILE=/run/secrets/khipu_oidc_session_secret
OIDC_LOGOUT_URL=https://auth.example.com/logout
```

The issuer is the provider's issuer URL, not its discovery-document URL.
`OIDC_ISSUER` and `APP_BASE_URL` must be `https://`; plain `http://` is accepted
only for a loopback host (`localhost`, `127.0.0.1`, `[::1]`), and anything else
fails startup naming the variable. The
session cookie is `__Host-` and so Secure, which a browser keeps only over HTTPS
(or on a loopback address it treats as secure). Set `OIDC_ISSUER` to the
provider's `issuer` exactly as its discovery document states it; a mismatch fails
every sign-in with the provider error page. (For an issuer that is a bare origin,
a trailing slash is tolerated, and readers are keyed on the issuer the provider
signs into its tokens, so either spelling reaches the same users.)
`OIDC_CLIENT_SECRET` and `OIDC_SESSION_SECRET` are the environment alternatives.
As with `DATABASE_PASSWORD_FILE`, each file wins over its environment value,
its contents are trimmed, and an unreadable or empty file fails startup. Values
are never combined.

The session secret encrypts Khipu's own session cookie and must be at least 32
bytes, whichever form it arrives in. Generate it on its own, never reusing the
client secret, with `openssl rand -base64 32`, and mount it as a Docker/Swarm
secret readable by the container's user.

Switching an existing single-user or Auth0 install to OIDC creates a new, empty
Khipu user. Existing data stays with its original user; claiming or migrating
that account is outside this feature.

For an existing Authelia OIDC provider, add a confidential client and a policy
that admits only the `khipu` group. The example hosts and secret hash below are
placeholders. Register the exact redirect URI `https://<host>/auth/callback`:

```yaml
identity_providers:
  oidc:
    authorization_policies:
      khipu_members:
        default_policy: deny
        rules:
          - policy: two_factor
            subject: 'group:khipu'
    clients:
      - client_id: khipu
        client_name: Khipu
        client_secret: '<Authelia-supported hash of the client secret>'
        public: false
        authorization_policy: khipu_members
        redirect_uris:
          - https://app.example.com/auth/callback
        scopes: [openid, profile, email]
        response_types: [code]
        grant_types: [authorization_code]
        require_pkce: true
        pkce_challenge_method: S256
        token_endpoint_auth_method: client_secret_basic
```

Keep `client_secret_basic`, Authelia's default for a confidential client. Khipu
authenticates at the token endpoint with HTTP Basic whenever the provider
advertises it, and uses `client_secret_post` only for a provider that advertises
nothing else. A client registered for a different method than the one Khipu
sends can refuse the token request, which shows as "Sign-in could not be
completed" with the provider's reason in Khipu's log.

Put the **plaintext** client secret in Khipu's mounted secret and its supported
hash in Authelia. See Authelia's [client configuration reference](https://www.authelia.com/configuration/identity-providers/openid-connect/clients/)
for secret hashing and client policies. Admission belongs to that OIDC client
policy; Khipu ignores `groups`. Each admitted subject gets their own Khipu user,
and changing providers does not migrate existing accounts by email.

No `claims_policy` is needed for the email claims. A provider may keep `email`,
`email_verified` and `name` out of the ID token and serve them from userinfo
instead; when the ID token has no `email_verified`, Khipu asks userinfo once during
sign-in, and a failed read counts as unconfirmed. Without a confirmed email from
either, a new reader waits at "Confirm your email to finish", which points them
back to the provider, so confirm that the account's email is verified there.

Authelia advertises no `end_session_endpoint`, so set `OIDC_LOGOUT_URL` to its
`/logout`. A provider that does advertise one (Keycloak, Authentik) is sent
`post_logout_redirect_uri=https://<host>/login`, so register that URI on the client
as well; providers commonly refuse a post-logout redirect they do not know.

A reader the client policy does not admit comes back with `access_denied`; Khipu
says the provider did not let them in and offers sign-out, and logs the provider's
reason. Khipu clears its own session first, then uses a discovered end-session
endpoint if present, otherwise that override, otherwise its sign-in page.
OIDC does not enable provider access tokens on `/api` or MCP: use Personal
Access Tokens, as before. The native app needs nothing here either: it signs in
through this same client and holds its own App Session
([ADR-0045](../adr/0045-a-native-app-holds-an-app-session.md)). It does need the
provider to send `auth_time`, as minting a token does.
