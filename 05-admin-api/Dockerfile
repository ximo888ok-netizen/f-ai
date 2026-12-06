FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY sdk ./sdk
COPY migrations ./migrations
ENV HOST=0.0.0.0 PORT=8082 FAI_SERVICE_ROLE=admin-api FAI_SERVE_STUDIO=none
EXPOSE 8082
CMD ["node", "src/server-admin.js"]
