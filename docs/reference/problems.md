# Problem types

The API reports every error as an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)
problem detail (`application/problem+json`). The `type` field is a URI that names
the kind of failure, and **it is the contract**: branch on `type`, never on
`title` or `detail`, which are prose that may be reworded.

```json
{
  "type": "https://khipu.money/problems/forbidden",
  "title": "Not permitted",
  "status": 403,
  "detail": "This token does not carry khipu.transactions.write.",
  "instance": "/api/transactions/42",
  "required_permission": "khipu.transactions.write"
}
```

Every type is `https://khipu.money/problems/<slug>`, the same on every
installation, so a client that stores one stores the same string whichever host it
asked. Visiting that address lands on this page, with an anchor for each slug
([ADR-0035](../adr/0035-problem-types-live-under-the-project-domain.md)). A slug is
never renamed or reused for a different failure once shipped; a new kind of
failure gets a new slug. The set is open, so treat a `type` you do not know as the
generic problem for its status.

| Slug | Status | Meaning |
|---|---|---|
| [`not-found`](#not-found) | 404 | No such resource |
| [`method-not-allowed`](#method-not-allowed) | 405 | Method not allowed |
| [`invalid-request`](#invalid-request) | 400 | The request breaks the contract |
| [`payload-too-large`](#payload-too-large) | 413 | The request body is too large |
| [`unsupported-media-type`](#unsupported-media-type) | 415 | Unsupported media type |
| [`unauthenticated`](#unauthenticated) | 401 | Authentication required |
| [`forbidden`](#forbidden) | 403 | Not permitted |
| [`refused`](#refused) | 422 | The operation declined the request |
| [`idempotency-key-reused`](#idempotency-key-reused) | 422 | The Idempotency-Key was used for a different request |
| [`idempotency-in-flight`](#idempotency-in-flight) | 409 | A request with this Idempotency-Key is still being processed |
| [`already-running`](#already-running) | 409 | That is already running |
| [`upstream-unavailable`](#upstream-unavailable) | 502 | A feed this operation reads did not answer |
| [`wrapped-not-open`](#wrapped-not-open) | 404 | The year has no Wrapped yet |
| [`not-wrapped`](#not-wrapped) | 404 | You have not wrapped this year |
| [`already-wrapped`](#already-wrapped) | 409 | The year is wrapped already |
| [`bank-consent-state-invalid`](#bank-consent-state-invalid) | 422 | This bank permission link is no longer valid |
| [`internal-error`](#internal-error) | 500 | Something went wrong on our side |

## not-found

**404. No such resource.** The path does not exist, or the thing it names is not there.

*What to do:* Check the path against the spec at `/api/openapi.yaml`, and the id against a list call.

## method-not-allowed

**405. Method not allowed.** The path exists, but not for this HTTP method. The `Allow` header lists the methods it does have.

*What to do:* Use one of the methods in `Allow`.

## invalid-request

**400. The request breaks the contract.** A parameter or the body breaks the contract. The `errors` array has one entry per broken rule, each with a `location` such as `query.limit` or `body.name` and a `message`.

*What to do:* Fix each entry in `errors` and send the request again.

## payload-too-large

**413. The request body is too large.** The body is over what the operation accepts: 10 MB of file for a Statement upload (a little more for the multipart framing around it), 1 MiB for any JSON body. The server stops reading at the limit.

*What to do:* Send less. A Statement larger than 10 MB is an export of more history than one file should carry: export it in parts.

## unsupported-media-type

**415. Unsupported media type.** The body is in a format this operation does not read.

*What to do:* Send the body as `application/json`, or as the type the operation's spec entry names.

## unauthenticated

**401. Authentication required.** There is no usable credential: the `Authorization` header is missing, malformed, expired or revoked.

*What to do:* Send `Authorization: Bearer <token>` with a valid Personal Access Token.

## forbidden

**403. Not permitted.** The credential is valid and does not allow this operation. The response names the `required_permission`.

*What to do:* Mint a token that carries that Permission, or stop asking for it. Grant only what the job needs.

## refused

**422. The operation declined the request.** The request is well formed and the operation declined it on its merits. The `detail` says why, in a sentence a person can act on.

*What to do:* Read `detail`. Retrying the same request will get the same answer.

## idempotency-key-reused

**422. The Idempotency-Key was used for a different request.** The `Idempotency-Key` was already used for a different request. A key names one request, and reusing it for another would hand back the first one's answer.

*What to do:* Use a new key for a new request, and the same key only to retry the same request.

## idempotency-in-flight

**409. A request with this Idempotency-Key is still being processed.** Another request with the same `Idempotency-Key` is still running.

*What to do:* Wait a moment and retry with the same key; you will get the first request's answer.

## already-running

**409. That is already running.** A job of this kind (a sync, a price refresh) is already running. The `detail` names it.

*What to do:* Wait for it rather than starting another; read its state with the job endpoint.

## upstream-unavailable

**502. A feed this operation reads did not answer.** A feed the operation reads from (a price provider, an exchange-rate source) did not answer. Nothing is wrong with the request.

*What to do:* Retry shortly.

## wrapped-not-open

**404. The year has no Wrapped yet.** The year has not reached the instance's Wrapped cutoff (`KHIPU_WRAPPED_CUTOFF`, default `12-22`), or it is before 2026, the first year with a story. A year opens on the day after its cutoff.

*What to do:* Ask again from the day after the cutoff.

## not-wrapped

**404. You have not wrapped this year.** The year is open, and there is no story for it until you wrap it.

*What to do:* `POST /wrapped/{year}` wraps it, then read it again when the job is done.

## already-wrapped

**409. The year is wrapped already.** A wrapped year is frozen and is never wrapped again, so nothing was recomputed.

*What to do:* Read it with `GET /wrapped/{year}`.

## bank-consent-state-invalid

**422. This bank permission link is no longer valid.** The `state` was already used, is more than thirty minutes old, or was not started here, by you and from this Khipu. The answer is the same for all three.

*What to do:* Start again with `POST /bank-consents`.

## internal-error

**500. Something went wrong on our side.** A bug. Nothing about it is the caller's to fix, and the response never carries the cause.

*What to do:* Retry once; if it persists, look in the server log and [open an issue](https://github.com/italolelis/khipu/issues) with the `instance` path and the time.
