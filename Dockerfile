# ── Stage 1: Build the React viewer ─────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /app

# Install root deps (analyzer)
COPY package*.json ./
RUN npm ci

# Install viewer deps
COPY viewer-ui/package*.json ./viewer-ui/
RUN cd viewer-ui && npm ci

# Copy source
COPY . .

# Build the static viewer (flows.json must already exist in viewer-ui/public/)
RUN cd viewer-ui && npm run build

# ── Stage 2: Serve with nginx ────────────────────────────────────────────────
FROM nginx:alpine

COPY --from=builder /app/viewer-ui/dist /usr/share/nginx/html

# SPA fallback — all routes serve index.html
RUN echo 'server { \
  listen 80; \
  root /usr/share/nginx/html; \
  index index.html; \
  location / { try_files $uri $uri/ /index.html; } \
}' > /etc/nginx/conf.d/default.conf

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
