FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build
RUN npm prune --omit=dev

FROM node:22-slim
# Fonts are for the numbered sheets the AI checks pictures on.
RUN apt-get update && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/dist ./dist
RUN mkdir -p /app/data && chown node:node /app/data
ENV HOST=0.0.0.0 PORT=8787 DATA_DIR=/app/data NODE_ENV=production
USER node
EXPOSE 8787
VOLUME /app/data
CMD ["node", "server/main.ts"]
