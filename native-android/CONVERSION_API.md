# App X Native Conversion API Contract

Status: **intake API implemented; conversion worker and deployment are still outstanding.**

## Endpoint

`POST {EXPO_PUBLIC_NATIVE_CONVERSION_API_URL}`

The URL must point to the dedicated Node.js service in `conversion-service/`. It must not point to the legacy WebView endpoint. The service requires an `Authorization: Bearer <APPX_API_TOKEN>` header. Do not embed a shared service token in a public mobile build; user authentication and short-lived server-issued access tokens must be integrated before public release.

### JSON request

Used by `website_url`, `github`, and `api_docs` modes, and by `combined` when no ZIP is attached.

```json
{
  "engine": "react-native-native",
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

### Multipart request

Used by `source_upload` and `combined` when a ZIP archive is selected.

- `source`: ZIP file part.
- `config`: JSON string containing the same conversion fields, including `mode` and `sourceName`.

The client currently enforces a 100 MB limit. The server must independently enforce stricter request, decompressed-size, file-count and execution-time limits.

## Accepted response

Return HTTP 202 only after durable job creation. The current intake service writes job metadata to a persistent local data directory and returns status `received`; this is a single-instance intake queue, not yet a worker-backed conversion queue:

```json
{
  "accepted": true,
  "engine": "react-native-native",
  "buildId": "native-job-id",
  "status": "received"
}
```

The mobile client rejects responses that do not explicitly identify the native engine. A queued job is not a completed APK.

Errors should return a non-2xx status and JSON `{ "error": "Readable explanation" }`.

## Required processing stages

1. Authenticate caller, validate mode and enforce quotas.
2. Ingest the website/repository/archive/API specification.
3. Safely analyse routes, assets, UI structure, API operations and authentication requirements.
4. Produce a typed intermediate screen/navigation/data model.
5. Generate a React Native project from a maintained native template. No WebView, browser shell or HTML rendering fallback.
6. Run generated builds in isolated ephemeral workers with bounded resources and no signing secrets exposed to untrusted build scripts.
7. Compile APK/AAB, validate package ID, artifact type and signature policy.
8. Persist build status and artifact location; provide authenticated status and download endpoints.

## Mode-specific inputs

- `website_url`: public HTTPS website; crawler must respect robots/access policy and report pages it could not inspect.
- `github`: public repository URL and branch initially. Private repositories require a future OAuth/token flow; never ask users to paste personal access tokens into the app.
- `source_upload`: ZIP source archive selected in the client.
- `api_docs`: website URL plus public API documentation URL.
- `combined`: website URL plus repository or ZIP archive, with optional API documentation.

## Non-negotiable safety and quality controls

- URL fetching must prevent SSRF: reject loopback, private, link-local and metadata IPs; resolve and validate DNS; revalidate every redirect and connection target.
- ZIP extraction must prevent Zip Slip, symlink escape, decompression bombs and oversized file counts.
- Treat repository scripts, package lifecycle hooks and generated code as untrusted. Do not execute them in the API process.
- Build workers must be isolated, short-lived and least-privileged.
- Secrets, signing keys and provider credentials must never enter generated app source or logs.
- Report unsupported pages, missing backend contracts, inaccessible login flows and manual integration requirements.
- A successful analysis is not a successful build. Only a validated APK/AAB may be marked ready.

## Current gap

The native client UI and request contract exist. The server endpoint, ingestion pipeline, AI analysis, React Native project generator, isolated build orchestration, job-status API and artifact delivery are **not implemented**. Do not configure the app to call the legacy WebView endpoint as a workaround.
