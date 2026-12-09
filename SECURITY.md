# Security

## Privacy

- Every conversation is fully encrypted with the account's own key, in transit and at rest.
- No one at Cortad can open or read a conversation. Only Deming evaluates it.
- Zero data retention is built in: with it on, each conversation is deleted once Deming has judged it.
- Data is never sold. Helping improve Cortad is optional.

## Package integrity

Every npm release is built and published from this repository by GitHub Actions with build provenance.

Run `npm view cortad dist.attestations` to verify the published attestations.

PyPI releases use trusted publishing without a stored publishing token.

Both packages have zero dependencies and no installation scripts.

## Setup credentials

A setup code expires after 15 minutes and can be exchanged once for a setup session. The session lasts 24 hours and grants access only to setup endpoints.

## Local preview

The `describe` command opens only files that Git tracks or would track.

Hidden files and directories, including environment files, `.ssh` and `.aws`, are excluded. The same applies to vendored dependencies, build directories, lockfiles, key and certificate files, minified bundles, symbolic links, binaries and files larger than 512 KB.

The resulting preview is limited to 2 MB and remains on the machine until `cortad send` runs.

## Secret masking

Values resembling credentials are masked locally. The masking rules cover:

- Provider keys for OpenAI, Anthropic, Google, xAI, Groq, Hugging Face, Replicate and Perplexity.
- AWS keys and GitHub, Slack and Stripe tokens.
- Cortad API keys and JSON Web Tokens.
- Private key blocks and passwords embedded in URLs.
- Long random values assigned to names containing `KEY`, `SECRET`, `TOKEN`, `PASSWORD` or `CREDENTIAL`.

The `send` command scans the preview again. Submission is blocked if any entry still contains a detected credential. Cortad's server repeats this validation and rejects entries containing detected credentials.

Stored previews are encrypted with the account's own key using AES-256-GCM.

## Runtime authentication and identity

The API key remains inside the application. Requests are authenticated using HMAC signatures generated with that key.

A person's identifier leaves the application as the SHA-256 digest of `cortad:user:<id>`, the same digest `send-history` makes, and is stored by Cortad only as an HMAC digest generated with the account's key.

Application conversation identifiers are stored by Cortad only as HMAC digests generated with the account's key.

## OpenTelemetry

The exporter uses a token derived from the API key, restricted to trace ingestion.

Personal identifiers within spans travel over TLS and are stored by Cortad only as HMAC digests generated with the account's key.

## Session replay

The page tag masks every input. Its key contains no secret and, when configured with the application's address, is restricted to that site.

## Past conversations

The `send-history` command replaces conversation and personal identifiers with SHA-256 digests generated locally.

Every message passes through the same secret-masking rules used for the local preview.

Running the command with `--preview` transmits nothing.

## Network connections

All communication with Cortad goes to `https://cortad.com` over HTTPS.

## Where Cortad keeps data

- Database: Postgres, hosted by PlanetScale, reached only over TLS with the server's certificate
  checked.
- The words of production conversations: Cloudflare R2, reached only through the Cortad API.
  Conversations brought in from your own store are kept in the database instead, encrypted with
  your account's key.
- The Cortad API runs on Cloudflare Workers and Cloudflare Containers.
- No route of the Cortad API stores a model-provider key.

## Encryption

- In transit: HTTPS.
- Per account: each account has its own 256-bit key, stored only wrapped (AES-256-GCM).
- Each production conversation is encrypted with its own data key (AES-256-GCM), made new every
  time it is written. The data key is wrapped by the account's key, and the object's storage
  address is bound into the encryption, so an object moved elsewhere does not decrypt.
- Account records and short quotes taken from production conversations are in the database, which
  PlanetScale encrypts at rest. R2 also encrypts every object at rest (AES-256-GCM).

## Who processes your data

The current list of subprocessors, with what each one does, is at `trust.cortad.com`.

## Reporting a vulnerability

Report it privately through this repository: Security, then Report a vulnerability.
