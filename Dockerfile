FROM node:24-bookworm-slim
WORKDIR /app
RUN install -d -m 0700 -o node -g node /data
COPY --chown=node:node web ./web
COPY --chown=node:node server ./server
COPY --chown=node:node plugins ./plugins
ENV NODE_ENV=production BIND_HOST=0.0.0.0 DB_PATH=/data/common-ground.sqlite
USER node
EXPOSE 8080
CMD ["node", "server/index.mjs"]
