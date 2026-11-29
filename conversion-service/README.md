# App X Native Conversion Service

Node.js 22+ HTTP service for accepting App X native conversion requests. It is separate from the legacy Ape-X WebView generator.

## Local run

```sh
cd conversion-service
npm ci
APPX_API_TOKEN='replace-with-a-long-random-secret' APPX_DATA_DIR='./data' npm start
```

Health: `GET /health`

Create a job: `POST /v1/conversions` with `Authorization: Bearer <APPX_API_TOKEN>`. The API accepts JSON for URL/GitHub/API modes and multipart form data for ZIP uploads. See [../native-android/CONVERSION_API.md](../native-android/CONVERSION_API.md).

Job lookup: `GET /v1/conversions/{buildId}` with the same bearer authorization.

## Persistence and deployment

Mount a persistent writable volume at `/data` and set `APPX_DATA_DIR=/data`. The current JSON job store is intended for a single service instance. It is not safe for horizontally scaled replicas or concurrent independent writers. Replace it with PostgreSQL before multi-instance production.

## Current scope

This service validates and durably receives conversion requests and stores uploaded ZIP archives. Uploaded ZIPs are inspected without extraction: path traversal, absolute paths, symlinks, encryption, unsupported compression, ZIP64, excessive entry counts, oversized expanded content and suspicious compression ratios are rejected. A bounded file manifest and likely project-entrypoint list are stored with the job. Small `package.json` and `app.json` files are checksum-verified and parsed without executing project code; the service records likely framework (Expo/React Native/web/unknown), package name, app name, entrypoint and relevant dependencies. Website URL modes now fetch and analyse one public HTTPS HTML page. The fetcher resolves DNS, rejects non-public addresses, pins the selected public IP for TLS requests, revalidates redirects, enforces a 2 MB response cap and 10-second timeout, and extracts page title, description, headings, same-origin links, images and forms. It does not recursively crawl linked pages or download assets. GitHub repository ingestion, API-doc analysis, AI reconstruction, React Native code generation and Android builds are still not implemented. Jobs remain in `received` state until a separately isolated worker is implemented.

## Security

- Set a long random `APPX_API_TOKEN`; never commit it.
- Do not embed this shared token in the mobile APK. Integrate user authentication and short-lived server-issued tokens before public release.
- Keep the data volume private and encrypted at rest.
- Run behind HTTPS and a reverse proxy with request-size/time limits.
- ZIP inspection reads archive metadata only; it does not extract or execute uploaded source code.\n- GitHub inputs are still only validated and queued; repository ingestion is not active.\n- Website analysis is single-page only; API-doc URLs are not yet analysed separately.\n- URL validation is not a substitute for DNS/IP-pinned egress controls. A future fetch worker must revalidate every redirect and resolved address before connecting.
- Do not connect this service to the legacy WebView workflow.
