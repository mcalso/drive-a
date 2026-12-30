FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public

RUN mkdir -p /data && chown -R node:node /app /data
USER node

ENV HOST=0.0.0.0 \
    PORT=3500 \
    DATA_DIR=/data \
    LEASE_SECONDS=300 \
    WRITE_PROTECT_SECONDS=21600 \
    MIN_FORMAT_HOLD_SECONDS=60 \
    FORMAT_STEP_MS=300

EXPOSE 3500
VOLUME ["/data"]

CMD ["node", "src/index.mjs"]
