FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p /app/data/.cybervps /app/logs
VOLUME ["/app/data"]
EXPOSE 8080
ENV PORT=8080
ENV NODE_ENV=production
ENV CYBERVPS_HOST=0.0.0.0
ENV DATA_DIR=/app/data
ENV CYBERVPS_DATA_DIR=/app/data/.cybervps
ENV ENABLE_TUNNEL=false
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "services/server.js"]
