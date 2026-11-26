FROM node:24-bookworm-slim AS frontend
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.mjs ./
COPY web ./web
RUN npm run build

FROM ruby:3.4.9-slim-bookworm AS gems
RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY Gemfile Gemfile.lock ./
ENV BUNDLE_FROZEN=true
RUN bundle install

FROM ruby:3.4.9-slim-bookworm
WORKDIR /app
RUN useradd --create-home hestia && install -d -m 0700 -o hestia -g hestia /data
COPY --from=gems /usr/local/bundle /usr/local/bundle
COPY Gemfile Gemfile.lock Rakefile config.ru ./
COPY app ./app
COPY bin ./bin
COPY config ./config
COPY db ./db
COPY plugins ./plugins
COPY web/common/builtins.json web/common/sample-data.json ./web/common/
COPY --from=frontend /app/public ./public
ENV RAILS_ENV=production BUNDLE_FROZEN=true BIND_HOST=0.0.0.0 DB_PATH=/data/common-ground.sqlite
USER hestia
EXPOSE 8080
CMD ["bundle", "exec", "puma", "-C", "config/puma.rb"]
