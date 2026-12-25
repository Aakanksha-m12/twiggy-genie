# Twiggy Genie — production image (Node 22.18+ for built-in TypeScript stripping and node:sqlite).
FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

# Install production dependencies first so Docker can cache this layer.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# App source, dataset and built frontend (see .dockerignore: no .env, no DB files).
COPY . .

ENV PORT=3000 \
    HOST=0.0.0.0 \
    DB_PATH=/tmp/twiggy.db
EXPOSE 3000

RUN chown -R node:node /app
USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=8s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(function (r) { process.exit(r.ok ? 0 : 1); }).catch(function () { process.exit(1); })"

CMD ["npm", "start"]
