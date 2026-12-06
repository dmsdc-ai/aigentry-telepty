ARG NODE_VERSION=20
FROM node:${NODE_VERSION}-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends python3 jq \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/compat-dependencies
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund \
    && node -e "require('node-pty')"
