# Architecture

Hestia runs on Ruby on Rails with SQLite and a browser frontend built by Vite. Ruby was chosen primarily for readability. Contributors should be able to trace a request through its route, authorization checks, application logic, and database writes.

## Backend

- Rails routes the same-origin JSON API to a controller that handles setup, accounts, sessions, and circle requests. [Routes](../config/routes.rb) · [API controller](../app/controllers/api_controller.rb)
- Request middleware checks the origin and size of write requests and requires a JSON object. Circle membership and organizer permissions control access to circle data and actions. [Request middleware](../app/services/request_boundary.rb)
- The account and circle stores handle persistence. Workspace rules govern activities, commitments, and messages. [Account store](../app/services/account_store.rb) · [Circle store](../app/services/circle_store.rb) · [Workspace](../app/services/workspace.rb)
- Hestia hashes passwords with scrypt and session and invitation tokens with SHA-256. Session cookies are HTTP-only and SameSite, with the Secure flag on HTTPS. [Security](../app/services/security.rb)
- Hestia initializes the SQLite schema on startup. SQLite stores account, membership, session, and invitation records in tables and each circle’s workspace as JSON. Write transactions keep operations such as invitation redemption and capacity checks atomic. [Database](../app/services/database.rb) · [Schema](../db/schema.sql)

## Frontend

Vite builds the browser app from `web/` into `public/`, where Rails serves it alongside the API. The standalone demo builds into `dist/` and stores its changes in the browser. The app and demo share utility manifests and sample fixtures. [Vite configuration](../vite.config.mjs)

## Runtime

Puma runs Rails. The Docker image builds assets with Node.js and copies them into the Ruby runtime image. When developing from source, Node.js runs Vite and the HTTP integration test suite. [Setup and configuration](../README.md#run-with-docker-compose)
