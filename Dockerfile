FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium xvfb xauth tini fonts-liberation fonts-noto-color-emoji ca-certificates \
 && rm -rf /var/lib/apt/lists/*

LABEL org.opencontainers.image.source="https://github.com/flesheatingbug/mbridge"

WORKDIR /app
COPY package.json entrypoint.sh ./
COPY server ./server

ENV HOME=/config
VOLUME /config
EXPOSE 4488
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:'+(process.env.MBRIDGE_PORT||4488)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["tini", "-g", "--", "sh", "/app/entrypoint.sh"]
