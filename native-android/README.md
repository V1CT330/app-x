# App X — Native Android

App X is a React Native + Expo Android client. It must generate native React Native screens and navigation; WebView/embedded-browser output is not an acceptable conversion result.

## Conversion methods in the client

1. **Website URL** — AI-assisted analysis of accessible public pages.
2. **GitHub repository** — source inspection using a repository URL and branch.
3. **Source-code upload** — ZIP archive selected from the device.
4. **Website + API documentation** — website analysis plus API contract discovery.
5. **Combined conversion** — website, repository or ZIP source, and optional API documentation.

All five modes use one native conversion request contract. See [CONVERSION_API.md](CONVERSION_API.md).

## Current implementation

- Native React Native dashboard, project setup and local history.
- Five conversion-mode selectors with mode-specific input fields.
- GitHub repository and branch input.
- ZIP source archive selection using Expo Document Picker (100 MB client-side limit).
- Website and API documentation URL validation.
- Android package ID, theme, orientation, fullscreen and APK/AAB settings.
- Request submission is gated behind `EXPO_PUBLIC_NATIVE_CONVERSION_API_URL`.
- The client requires the server to confirm `engine: "react-native-native"` and `accepted: true` before it records a native build as queued.
- A separate Node.js intake service validates requests, stores ZIP uploads and exposes job lookup. Its jobs remain `received`; it does not yet generate apps or APKs.

## Important: conversion engine and mobile authentication are not finished

The old `EXPO_PUBLIC_BUILD_API_URL` endpoint is intentionally not used. The existing legacy endpoint dispatches to the old WebView generator in `V1CT330/ape-x-builds`; it must never be connected to this native client.

The new Node.js service in `conversion-service/` is an intake foundation only. It has not been deployed, has no job worker or AI/native generator, and requires bearer authentication. App X does not yet have user authentication or short-lived token issuance connected to this service. Do not embed a shared service token in the APK and do not point the native conversion variable at the legacy `/api/build` route.

## Build the client

```sh
npm ci
npx expo start
```

The GitHub Actions workflow builds a debug APK of the App X client. It does not yet build customer apps from submitted websites or source archives.

## Security requirements for the conversion service

- Keep GitHub and AI-provider credentials on the server.
- Authenticate users and enforce per-user quotas before dispatching builds.
- Block localhost, private, link-local and cloud metadata addresses during URL fetches; re-check every redirect and resolved IP.
- Treat source archives and repositories as untrusted input. Inspect in isolated ephemeral workers; reject path traversal, symlinks escaping the workspace, oversized archives and malicious build scripts.
- Never run submitted code in the API process or expose signing credentials to generated application code.
- Do not claim complete parity for inaccessible, protected or unsupported website behavior.
- Only mark a build ready after native Android compilation and artifact validation succeed.
