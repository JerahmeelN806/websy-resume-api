FROM node:22-bookworm-slim

ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
WORKDIR /app
COPY package*.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci --ignore-scripts && npx playwright-core install --with-deps chromium
COPY src ./src
COPY tsconfig.json ./
RUN DATABASE_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder npm run build \
    && npm prune --omit=dev --omit=optional --ignore-scripts && chown -R node:node /app /opt/playwright

ENV NODE_ENV=production
USER node
EXPOSE 4000
CMD ["npm", "start"]
