# Long-Tail Exit & Wallet Guardian — deployable package (Render free tier).
# Build:  docker build -t longtail-guardian .
# Run:    docker run -p 3000:3000 --env-file .env longtail-guardian
# Secrets come ONLY from the runtime environment / .env file, never the image.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:24-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:24-alpine AS run
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/.next ./.next
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/next.config.mjs ./next.config.mjs
COPY --from=build /app/samples ./samples
COPY --from=build /app/src ./src
EXPOSE 3000
# Render injects $PORT; bind all interfaces.
CMD ["sh", "-c", "npm run start -- -p ${PORT:-3000} -H 0.0.0.0"]
