# CI verifies the isolated Android SDK and Gradle builder image.
FROM node:22-bookworm-slim
ENV ANDROID_HOME=/opt/android-sdk ANDROID_SDK_ROOT=/opt/android-sdk JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 PATH=/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools:/opt/gradle/bin:$PATH
RUN apt-get update && apt-get install -y --no-install-recommends openjdk-17-jdk-headless wget unzip git ca-certificates python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/android-sdk/cmdline-tools && wget -q https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip -O /tmp/cmdline.zip && unzip -q /tmp/cmdline.zip -d /opt/android-sdk/cmdline-tools && mv /opt/android-sdk/cmdline-tools/cmdline-tools /opt/android-sdk/cmdline-tools/latest && rm /tmp/cmdline.zip
RUN yes | sdkmanager --licenses >/dev/null && sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"
RUN wget -q https://services.gradle.org/distributions/gradle-8.14.3-bin.zip -O /tmp/gradle.zip && unzip -q /tmp/gradle.zip -d /opt && mv /opt/gradle-8.14.3 /opt/gradle && rm /tmp/gradle.zip
RUN mkdir -p /workspace /artifacts /run/secrets && chown -R node:node /workspace /artifacts
USER node
WORKDIR /workspace
ENTRYPOINT ["bash","-lc"]
