FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    ONEX_HOST=0.0.0.0 \
    ONEX_PORT=3000

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
  && npx playwright install chromium --with-deps \
  && rm -rf /var/lib/apt/lists/* /root/.npm

COPY dist ./dist
COPY README.md LICENSE ./

RUN chown -R node:node /app /ms-playwright
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.ONEX_PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/cli.cjs", "serve", "--host", "0.0.0.0", "--port", "3000"]
