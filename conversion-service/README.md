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

This service validates and durably receives conversion requests and stores uploaded ZIP archives. It does not yet execute website crawling, Git operations, AI reconstruction, React Native code generation or Android builds. Jobs remain in `received` state until a separately isolated worker is implemented.

## Security

- Set a long random `APPX_API_TOKEN`; never commit it.
- Do not embed this shared token in the mobile APK. Integrate user authentication and short-lived server-issued tokens before public release.
- Keep the data volume private and encrypted at rest.
- Run behind HTTPS and a reverse proxy with request-size/time limits.
- The service does not currently fetch submitted URLs or execute uploaded source code.
- Do not connect this service to the legacy WebView workflow.
