ARG BUILDPLATFORM
# The bot has no native dependencies, so the build stage runs on the build host and the
# runtime stage takes the target platform (linux/arm64 on Fargate).
FROM --platform=$BUILDPLATFORM node:24-alpine AS builder
WORKDIR /app
COPY service/package.json service/package-lock.json service/tsconfig.json ./
RUN npm ci
COPY service/src/ ./src/
RUN npm run build
RUN npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder --chown=node:node /app/package.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
USER node
CMD ["node", "dist/src/main.js"]
