FROM node:22-bookworm-slim
ENV NODE_ENV=production
ENV PORT=8787
ENV APPX_DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
RUN mkdir -p /data && chown -R node:node /app /data
USER node
EXPOSE 8787
VOLUME ["/data"]
CMD ["npm","start"]
