# App X Native Conversion API Contract

Status: **conversion pipeline implemented in the working branch; production deployment and credentials are not configured.**

## Client configuration

Build the Android client with:

- `EXPO_PUBLIC_NATIVE_CONVERSION_API_URL=https://YOUR-CONVERSION-HOST/v1/conversions`
- `EXPO_PUBLIC_SUPABASE_URL=https://YOUR-PROJECT.supabase.co`
- `EXPO_PUBLIC_SUPABASE_ANON_KEY=YOUR-PUBLIC-ANON-KEY`

The app includes email/password sign-in and account creation using Supabase Auth. It stores the user session locally and refreshes expired access tokens. The conversion service validates each user access token through Supabase Auth. Do not place `APPX_API_TOKEN`, AI keys, download signing secrets or Android keystores in the APK.

## Endpoints

All job endpoints require a valid Supabase access token in `Authorization: Bearer <access_token>`. A server-only `APPX_API_TOKEN` is also accepted for controlled administration.

- `GET /health` — public health check.
- `POST /v1/conversions` — create a conversion job.
- `GET /v1/conversions/{buildId}` — get owner-scoped job status.
- `GET /v1/conversions/{buildId}/download-link` — create a ten-minute signed artifact URL.
- `GET /v1/conversions/{buildId}/artifact?token=...` — download a completed APK/AAB using that signed URL.

The download-link endpoint requires `APPX_DOWNLOAD_SECRET` and `APPX_PUBLIC_BASE_URL` on the service.

## JSON request

Used by website, GitHub and API-doc modes, and combined mode without a ZIP:

```json
{
  "mode": "website_url",
  "website": "https://example.com",
  "repository": "",
  "branch": "main",
  "apiDocs": "",
  "appName": "Example",
  "packageId": "mw.example.app",
  "themeColor": "#9B8CFF",
  "orientation": "Portrait",
  "fullscreen": false,
  "outputFormat": "apk"
}
```

Allowed modes: `website_url`, `github`, `source_upload`, `api_docs`, `combined`.
Allowed outputs: `apk`, `aab`.

## Multipart request

Used for ZIP upload and combined mode when a ZIP is attached:

- `source`: ZIP file part.
- `config`: JSON string containing the same conversion fields.

The server enforces a 100 MB archive limit and validates/extracts the archive in a private workspace.

## Accepted response

HTTP 202 is returned after the job record and uploaded source are durably stored:

```json
{
  "accepted": true,
  "engine": "react-native-native",
  "buildId": "uuid",
  "status": "queued"
}
```

Job states: `queued`, `analysing`, `generating`, `building`, `ready`, `failed`.

The client stores the build ID, can request status from History, and can open the short-lived artifact download link once the job is ready.

## Implemented processing stages

1. Supabase user authentication and owner-scoped jobs.
2. Public HTTPS website crawling (up to eight same-origin pages), with DNS/IP checks, redirect revalidation, response limits and timeouts.
3. Public GitHub branch/tree/blob ingestion (bounded to 40 supported source files).
4. ZIP inspection and safe extraction with Zip Slip, symlink, checksum and decompression controls.
5. OpenAPI/Swagger JSON analysis, including server URLs, operations, auth requirements and safe public GET operations.
6. Typed native screen model and optional server-side AI screen planning.
7. Expo / React Native project generation from a maintained native template; no WebView fallback.
8. Ephemeral Docker Android build container with memory, CPU and process limits.
9. APK/AAB artifact validation, persistent storage and authenticated status/download APIs.
10. Serialized build queue with recovery of unfinished jobs after service restart.

## Current functional limitations

- Public GitHub repositories only; private repository OAuth is not implemented.
- OpenAPI JSON only; YAML is not currently parsed.
- Website reconstruction is based on accessible HTML signals, not a pixel-perfect capture of client-side behavior.
- Source repositories and ZIP archives are profiled for routes, framework and UI labels; arbitrary source components are not translated line-for-line.
- AI planning is optional and requires server-side `APPX_AI_API_URL`, `APPX_AI_API_KEY` and `APPX_AI_MODEL`. Without these, deterministic screen planning is used.
- Only public GET operations without required path parameters or authentication are invoked by generated apps. Other operations remain documented, not executed.
- APK output is debug-signed for sideloading. AAB output requires server-side release keystore environment variables.

## Deployment requirements

The service requires a dedicated Linux Docker host with Docker Engine and a persistent volume. The service container needs access to the host Docker socket to launch ephemeral Android builders. Mount the persistent data directory at the same absolute path inside the service container and on the host, so Docker bind mounts resolve correctly. See [conversion-service/README.md](../conversion-service/README.md) for the deployment outline and required server-side variables.

The JSON job store is single-instance only. Use PostgreSQL and a durable external queue before horizontal scaling. Do not point this client at the legacy WebView `/api/build` endpoint.
