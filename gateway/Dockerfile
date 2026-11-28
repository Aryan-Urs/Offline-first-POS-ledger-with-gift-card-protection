FROM node:22-alpine AS web-build
WORKDIR /app/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY gateway ./gateway
COPY shared ./shared
COPY --from=web-build /app/web/dist ./gateway/public
EXPOSE 3101
CMD ["node", "gateway/server.js"]
