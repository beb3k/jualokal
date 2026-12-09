FROM node:24-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ARG VITE_FIREBASE_USE_EMULATORS=false
ARG VITE_FIREBASE_PROJECT_ID=
ARG VITE_FIREBASE_API_KEY=
ARG VITE_FIREBASE_AUTH_DOMAIN=
ARG VITE_FIREBASE_APP_ID=

RUN npx vite build

FROM node:24-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
  HOST=0.0.0.0 \
  PORT=8080

COPY --from=builder --chown=node:node /app/.output ./.output

USER node

EXPOSE 8080

CMD ["node", ".output/server/index.mjs"]
