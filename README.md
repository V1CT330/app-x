# App X — Native App Studio

App X converts accessible website and source-project information into Android applications built with Expo and React Native. Generated output uses native React Native components and navigation; the conversion engine does not use a WebView wrapper.

## Conversion modes

- **Website URL:** bounded crawl of robots.txt-permitted public HTTPS pages.
- **GitHub:** source analysis from a public repository and branch.
- **Source upload:** bounded ZIP inspection and safe extraction.
- **Website + API docs:** website analysis plus OpenAPI/Swagger JSON discovery.
- **Combined:** website, GitHub or ZIP source, and optional API documentation.

## Repository layout

- `App.tsx` — native App X client, account sign-in, conversion setup, build history and artifact download.
- `conversion-service/` — Node.js API, source analyzers, native project generator, asynchronous queue, Docker Android builder and artifact delivery.
- `native-android/` — client/API contract and Android-specific documentation.
- `.github/workflows/native-android.yml` — builds the App X client APK.
- `.github/workflows/native-conversion-service.yml` — tests service modules and conversion pipeline.

## Local development

Client:

```sh
npm ci
npx expo start
```

Conversion service:

```sh
cd conversion-service
npm ci
npm test
```

## Production prerequisites

The conversion service is not deployed yet. Production requires:

- A dedicated Linux Docker host with persistent storage and Docker Engine access.
- A Supabase project for user sign-in and owner-scoped conversion jobs.
- A public HTTPS service URL and a long random download-link signing secret.
- Optional OpenAI-compatible provider credentials for AI screen planning.
- Optional Android release keystore credentials for signed AAB output.

The native client must be built with `EXPO_PUBLIC_NATIVE_CONVERSION_API_URL`, `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`. Configure these as build-time variables; do not put server tokens, AI keys or signing keys in the APK.

See [native Android documentation](native-android/README.md), [API contract](native-android/CONVERSION_API.md) and [conversion-service deployment guide](conversion-service/README.md).

## Conversion limitations

App X is a bounded native reconstruction engine, not a pixel-perfect website compiler. Authenticated pages, client-only states, proprietary JavaScript behavior and undocumented APIs may not be reproducible. GitHub and ZIP ingestion currently extracts framework, route and UI-label signals rather than translating arbitrary components line-for-line. OpenAPI YAML and authenticated API operations are not currently executed. AI planning is optional and uses server-side credentials; deterministic screen planning is used otherwise.

APK output is debug-signed for sideloading/testing. AAB output requires server-side release signing. Final end-to-end acceptance testing and production deployment remain outstanding.
