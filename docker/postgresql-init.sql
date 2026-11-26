DO $$
BEGIN
  EXECUTE format(
    'CREATE ROLE hestia LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L',
    regexp_replace(pg_read_file('/run/secrets/hestia_password'), E'\\r?\\n$', '')
  );
END
$$;

CREATE DATABASE hestia OWNER hestia;
