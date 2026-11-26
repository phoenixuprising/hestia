port ENV.fetch("PORT", 8080), ENV.fetch("BIND_HOST", "127.0.0.1")
threads 4, 4
