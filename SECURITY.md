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

A person's and a conversation's identifiers leave the application as the HMAC-SHA256 of `cortad:user:<id>` and `cortad:conversation:<id>`, keyed with the API key, the same digests `send-history` makes. Cortad holds only the SHA-256 of that key, so it cannot test a guessed identifier, such as an email address or a phone number, against what arrives. Cortad keys each digest again with the account's own key before storing it.

The person is the one the application names with `identify`, or the user its own sign-in verified and left on the request. An application behind its own gateway can name the header that gateway sets in `CORTAD_USER_HEADER`. Nothing else a request carries names a person.

`CORTAD_USER_HEADER` is safe only when all three of these hold; otherwise a client can name any person it likes:

- The gateway overwrites the header on every request and never appends to it.
- The gateway strips any copy a client sends, including spellings with underscores (`X_User_Id` for `X-User-Id`), or the application server drops headers with underscores. PHP, Python WSGI and Ruby Rack read both spellings as the same `HTTP_X_USER_ID`, so the application cannot tell them apart.
- The application cannot be reached except through the gateway.

## The register line

`import "cortad/register"` reads what passes through the app's process and changes none of it.

- Outbound model calls, recognised by their path, over HTTP/1.1, HTTP/2 or gRPC: the request and response bodies, kept in memory up to 4 MiB a call and 64 MiB in all, and read on the background flush. Of their headers, only the response's content type and encoding are read, and gRPC's status; none is kept or sent, and the provider key in the request's headers is never read.
- Realtime model sockets (OpenAI, Azure, Gemini Live): the events on them except audio, up to 2,000 a socket.
- Other outbound requests made while a turn is open: the method, host, path without its query, status and timing. Never a body, a header or a query string.
- Incoming requests: when the response closes, the ids the app's framework already parsed are read (route parameters, query, body fields named as a conversation id), the user the app's sign-in left on the request, the header named in `CORTAD_USER_HEADER` when there is one (safe only under the three conditions in Runtime authentication and identity), and the page tag's visit. A JSON body, up to 256 KiB, is kept as the app reads it, for the conversation id it names; the body itself is never sent.
- Sockets the app serves (ws, Socket.IO): each text message, up to 256 KiB, for the conversation id it names; the person from the upgrade request as above, or the user Socket.IO's middleware left on the socket.
- What the person received: the bytes the app writes after the turn's first model call, for text, JSON and event streams, or the messages it sends on the socket, up to 128 KiB, read back to text on the flush.
- Before anything leaves the app, every string of words a turn carries is masked for keys, tokens, emails, phone numbers, card numbers (Luhn-checked), IBANs, social security numbers and IP addresses, and an email address under an id or a name is masked too. An image or a sound sent inline leaves as its size. Cortad's server masks again on receipt.
- With `CORTAD_MASK=health`, the identifiers a health conversation carries are masked too, before anything leaves the app, each labelled by its HIPAA Safe Harbor category (45 CFR 164.514(b)(2)(i)):
  - `name`: where a cue marks it (a title such as Dr. or Mrs., "my name is", "Name:", "Patient:", a greeting, a relative such as "my son"), and any value under a key `name`, but one that names a tool, a function, an error or a signal.
  - `address`: street addresses, ZIP and postal codes, a state with its ZIP, and a city, town or county after "City:", "County:" or "lives in", or before "County".
  - `date` and `age`: full dates, numeric and written; a day and month after "admitted", "discharged", "died", "born", "DOB" or "date of birth"; ages over 89.
  - `phone`, `fax`, `email`, `ssn`: by their format, and after "Phone:", "Fax:", "SSN:" and the like.
  - `mrn`, `health-plan`, `account`, `license`, `vehicle`, `device`: the number after its label (MRN, NHS number, member ID, policy, claim, group number, account, invoice, licence, certificate, passport, VIN, plate, serial, IMEI and the like), and Medicare beneficiary identifiers, vehicle identification numbers and MAC addresses wherever they stand.
  - `url` and `ip`: web addresses, and IPv4 and IPv6 addresses.
  - `biometric`: the value after "fingerprint:", "voiceprint:", "biometric template:" and the like, and audio sent inline as a data URL.
  - `photo`: images and video sent inline as a data URL.
  - `id`: any other number of six digits or more, and the value after "ID:", "case number" or "reference number".
- In JSON, a value under a key such as `name`, `first_name`, `dob`, `zip`, `phone`, `mrn`, `member_id`, `vin` or `photo` is masked whole with everything under it, in a body and in JSON written out as text. Object keys are masked as values are, so a lookup keyed by a date or a patient's name leaves neither.
- The rules lean toward masking: a version such as 18.17.10 reads as a date, a capitalized word after "this is" reads as a name, and a word after "call me" reads as a name in any case.
- These rules do not find: a name said with no cue that the app did not hide; a city, county or other place named in free text with no cue; a date written in words with no digits; an unlabelled identifier shorter than six digits; a face, a voice or another characteristic described in words; base64 media that is not a data URL, unless it is over 2 KB under the key `data`, beyond the tokens the base list finds in it. Images and audio are never read: a data URL, or base64 under the key `data`, over 2 KB leaves as its size whatever the setting.
- `deming.hide(...)` (`hide` in every runtime) names words the app knows, such as the patient's own name from its records. They are masked wherever they appear in the current request's turn, keys included, in any case, with or without `CORTAD_MASK`, and are kept only in the app's memory. It holds at most 100 phrases of 200 characters each. Outside a request, or once the request's turn has ended, it masks nothing and warns once; past its limits it warns once.
- `CORTAD_MASK` and `hide` do not reach spans the app's own OpenTelemetry exporter sends with `deming.otlp()`. Those never pass through these masks, so an app that records prompt content on its `gen_ai` spans sends it to Cortad unmasked.
- A conversation the app gives no id is joined by digests of the openings of its answers, never their text.

## OpenTelemetry

The exporter uses a token derived from the API key, restricted to trace ingestion.

Personal identifiers within spans travel over TLS and are stored by Cortad only as HMAC digests generated with the account's key.

## Session replay

The page tag masks every input. Its key contains no secret and, when configured with the application's address, is restricted to that site.

## Past conversations

The `send-history` command replaces conversation and personal identifiers with the HMAC-SHA256 digests the application's own runtime makes, keyed with the `CORTAD_API_KEY` it is run with.

Every message passes through the same secret-masking rules used for the local preview. With `CORTAD_MASK` set, each message is also masked for the personal and health identifiers listed above, in the preview and in the send, with the same warning for a value other than `health`.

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
