# App X — Native Android

This is a React Native + Expo application, not a WebView wrapper.

## Implemented
- Native dashboard and navigation
- HTTPS website URL validation (not a security audit)
- App name and Android package ID configuration
- Accent tint, orientation, link behavior, back-button behavior and full-screen preference
- On-device configuration history using AsyncStorage
- Build request submission to a configured server-side API endpoint
- Honest build status: queued is not completed

## Run

```sh
npm ci
npx expo start
```

## Build service

Set the GitHub Actions repository variable `EXPO_PUBLIC_BUILD_API_URL` to the deployed HTTPS `/api/build` endpoint to enable build submission. Keep GitHub tokens server-side; never embed them in the APK.

The existing API's repository/branch target must be checked before production use. Website analysis is only URL validation, not a security or mobile-compatibility certification.
