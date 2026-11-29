# App X — Native Android

App X is a React Native + Expo Android client. Conversion output is generated as a native React Native project; WebView/embedded-browser output is not an acceptable fallback.

## Conversion methods

1. **Website URL** — analyse up to eight accessible same-origin pages.
2. **GitHub repository** — inspect a public repository and selected branch.
3. **Source-code upload** — select a ZIP archive from the device.
4. **Website + API documentation** — combine website analysis with JSON OpenAPI/Swagger analysis.
5. **Combined conversion** — combine website, repository or ZIP source, and optional API documentation.

## Client features

- Five conversion-mode selectors and mode-specific input fields.
- GitHub repository and branch inputs.
- ZIP source archive selection using Expo Document Picker (100 MB client-side limit).
- Website and API documentation URL validation.
- Android package ID, theme, orientation, fullscreen and APK/AAB settings.
- Supabase email/password sign-in and account creation.
- Owner-authenticated job status checks and short-lived artifact download links.
- Local configuration and build history.

## Backend pipeline

The separate Node.js service in `conversion-service/` now includes:

- Supabase user-token verification and owner-scoped jobs.
- Website crawling with robots.txt compliance, DNS/IP and redirect checks, and response limits.
- Public GitHub source ingestion and bounded ZIP inspection/extraction.
- JSON OpenAPI analysis and safe public GET operation controls.
- Typed screen planning with optional server-side AI refinement.
- Native Expo / React Native project generation.
- A serialized queue with restart recovery.
- Ephemeral Docker Android build containers, APK/AAB artifact storage and download endpoints.

See [CONVERSION_API.md](CONVERSION_API.md) and [the service deployment guide](../conversion-service/README.md).

## Configuration required before a usable release

Set these values in the native build environment, then build a new client APK:

- `EXPO_PUBLIC_NATIVE_CONVERSION_API_URL` — full `/v1/conversions` endpoint.
- `EXPO_PUBLIC_SUPABASE_URL` — Supabase project URL.
- `EXPO_PUBLIC_SUPABASE_ANON_KEY` — Supabase public anon key.

Configure the conversion service separately with its persistent data directory, Docker Engine/socket access, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APPX_PUBLIC_BASE_URL` and `APPX_DOWNLOAD_SECRET`. AI planning and signed AAB output need their optional server-side provider/signing credentials.

The service has not been deployed and no environment variables or account settings have been changed. Do not embed a shared service token, AI key or Android signing key in the APK. The legacy `EXPO_PUBLIC_BUILD_API_URL` and WebView `/api/build` endpoint are not used.

## Conversion quality limits

This is a bounded native reconstruction engine, not a pixel-perfect website compiler. Authenticated pages, client-only states, proprietary JavaScript behavior and undocumented APIs cannot be inferred reliably. GitHub/ZIP source analysis currently extracts framework, route and UI-label signals; it does not translate arbitrary components line-for-line. OpenAPI YAML and authenticated API operations are not currently executed. AI screen planning requires optional server credentials; without them deterministic planning is used.

APK output is debug-signed for sideloading/testing. AAB output requires a server-side release keystore.

## Build the client

```sh
npm ci
npx expo start
```

GitHub Actions builds the App X client APK. That client build is separate from customer conversion jobs. Final manual end-to-end acceptance testing remains outstanding.
