# ---- Build stage: bundle the React app ----
FROM node:25-alpine AS build
WORKDIR /usr/src/app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- Runtime stage: serve static files with Nginx ----
FROM nginx:alpine
RUN apk add --no-cache openssl
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY invento-locations.conf /etc/nginx/invento-locations.conf
# Runs before nginx starts (official image entrypoint): creates / renews the local HTTPS certificate
COPY --chmod=755 tls/10-invento-tls.sh /docker-entrypoint.d/10-invento-tls.sh
COPY --from=build /usr/src/app/dist /usr/share/nginx/html
EXPOSE 80 443
CMD ["nginx", "-g", "daemon off;"]
