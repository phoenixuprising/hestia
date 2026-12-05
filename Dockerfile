FROM node:26-bookworm-slim AS frontend
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.mjs ./
COPY build ./build
COPY web ./web
ARG HESTIA_BUILD_REVISION
ARG HESTIA_BUILD_REPOSITORY
RUN npm run build
COPY .storybook ./.storybook
RUN npm run build:storybook \
  && find storybook-static -type f \( -name '*.map' -o -name 'project.json' \) -delete

FROM ruby:4.0.10-slim-bookworm AS gems
RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY Gemfile Gemfile.lock ./
ENV BUNDLE_FROZEN=true
RUN bundle install

FROM gems AS storybook-manifest
COPY --from=frontend /app/storybook-static ./storybook-static
COPY build/storybook-csp-manifest.rb ./build/
RUN bundle exec ruby build/storybook-csp-manifest.rb

FROM ruby:4.0.10-slim-bookworm
WORKDIR /app
RUN useradd --uid 1000 --user-group --create-home hestia && install -d -m 0700 -o hestia -g hestia /data
COPY --chown=hestia:hestia --from=gems /usr/local/bundle /usr/local/bundle
COPY --chown=hestia:hestia Gemfile Gemfile.lock Rakefile config.ru ./
COPY --chown=hestia:hestia app ./app
COPY --chown=hestia:hestia bin ./bin
COPY --chown=hestia:hestia config ./config
COPY --chown=hestia:hestia db ./db
COPY --chown=hestia:hestia plugins ./plugins
COPY --chown=hestia:hestia web/common/builtins.json web/common/sample-data.json ./web/common/
COPY --chown=hestia:hestia --from=frontend /app/public ./public
COPY --chown=hestia:hestia --from=frontend /app/storybook-static ./public/storybook
COPY --chown=hestia:hestia --from=storybook-manifest /app/build/storybook-csp.json ./build/storybook-csp.json
ENV RAILS_ENV=production BUNDLE_FROZEN=true BIND_HOST=0.0.0.0 DB_PATH=/data/common-ground.sqlite
USER hestia
EXPOSE 8080
CMD ["bundle", "exec", "puma", "-C", "config/puma.rb"]
